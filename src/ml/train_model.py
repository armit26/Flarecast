"""Train, calibrate, evaluate, and export the FlareCast 24h M/X-flare model.

Validation protocol (strictly causal, zero leakage):
1. 3 expanding chronological folds across 2023 (each separated by a 24h embargo)
   select the optimal tree count and generate out-of-fold (OOF) 2023 probabilities.
2. Platt calibration is fitted strictly on 2023 OOF log-odds.
3. The final LightGBM model is refitted on all pre-2024 data (<= 2023-12-31 UTC)
   using the median fold iteration count.
4. All headline metrics are evaluated on completely untouched 2024 (>= 2024-01-02 UTC).
"""
from __future__ import annotations

import json
import warnings
from datetime import datetime, timezone
from pathlib import Path

import joblib
import lightgbm as lgb
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from scipy.special import logit
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score,
    brier_score_loss,
    confusion_matrix,
    roc_auc_score,
)

from src.ml.predict import FEATURE_LABELS, FlarePredictor, calibrate_probs

DATA_PATH = Path("data/processed/hourly_features_labels.parquet")
MODELS_DIR = Path("models")
BUNDLE_PATH = MODELS_DIR / "flarecast_bundle.joblib"
METRICS_PATH = MODELS_DIR / "metrics.json"
REPLAYS_PATH = MODELS_DIR / "storm_replays.json"
CAL_PLOT_PATH = MODELS_DIR / "calibration_curve.png"

NON_FEATURE_COLS = {"timestamp_utc", "y", "coverage"}

PRE2024_END = pd.Timestamp("2023-12-31 23:00:00+00:00")
TEST_START = pd.Timestamp("2024-01-02 00:00:00+00:00")  # 24h embargo after 2023-12-31

# 3 strictly causal expanding folds across 2023 (each with >= 24h embargo)
EXPANDING_FOLDS_2023 = [
    ("2022-12-31 23:00:00+00:00", "2023-01-02 00:00:00+00:00", "2023-04-30 23:00:00+00:00"),
    ("2023-04-30 23:00:00+00:00", "2023-05-02 00:00:00+00:00", "2023-08-31 23:00:00+00:00"),
    ("2023-08-31 23:00:00+00:00", "2023-09-02 00:00:00+00:00", "2023-12-31 23:00:00+00:00"),
]

LGBM_PARAMS = dict(
    objective="binary",
    learning_rate=0.02,
    num_leaves=15,
    max_depth=4,
    min_child_samples=120,
    subsample=0.8,
    subsample_freq=1,
    colsample_bytree=0.8,
    reg_alpha=2.0,
    reg_lambda=10.0,
    random_state=42,
    n_jobs=-1,
    verbose=-1,
)


def compute_tss(y_true: np.ndarray, y_pred_bin: np.ndarray) -> dict[str, float]:
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred_bin, labels=[0, 1]).ravel()
    tpr = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    tss = tpr - fpr
    denom = (tp + fn) * (fn + tn) + (tp + fp) * (fp + tn)
    hss = (2.0 * (tp * tn - fn * fp) / denom) if denom > 0 else 0.0
    return {
        "tss": round(float(tss), 4),
        "hss": round(float(hss), 4),
        "tpr_recall": round(float(tpr), 4),
        "fpr": round(float(fpr), 4),
        "precision": round(float(precision), 4),
        "tp": int(tp),
        "fp": int(fp),
        "tn": int(tn),
        "fn": int(fn),
    }


def reliability_bins(y_true: np.ndarray, probs: np.ndarray, n_bins: int = 10) -> tuple[list[dict], float]:
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    bins_out = []
    ece = 0.0
    n_total = len(y_true)
    for i in range(n_bins):
        lo, hi = edges[i], edges[i + 1]
        mask = (probs >= lo) & (probs <= hi if i == n_bins - 1 else probs < hi)
        cnt = int(mask.sum())
        if cnt == 0:
            continue
        mean_pred = float(probs[mask].mean())
        obs_freq = float(y_true[mask].mean())
        ece += (cnt / n_total) * abs(obs_freq - mean_pred)
        bins_out.append(
            {
                "bin_low": round(float(lo), 2),
                "bin_high": round(float(hi), 2),
                "count": cnt,
                "mean_predicted": round(mean_pred, 4),
                "observed_frequency": round(obs_freq, 4),
            }
        )
    return bins_out, round(float(ece), 4)


def evaluate_predictions(
    y_true: np.ndarray,
    probs: np.ndarray,
    threshold: float,
    ref_brier: float,
) -> dict:
    brier = float(brier_score_loss(y_true, probs))
    bss = 1.0 - (brier / ref_brier) if ref_brier > 0 else 0.0
    bins, ece = reliability_bins(y_true, probs)
    return {
        "brier_score": round(brier, 4),
        "brier_skill_score_vs_clim": round(float(bss), 4),
        "roc_auc": round(float(roc_auc_score(y_true, probs)), 4),
        "pr_auc": round(float(average_precision_score(y_true, probs)), 4),
        "ece": ece,
        "at_warning_threshold": {
            "threshold": round(float(threshold), 4),
            **compute_tss(y_true, (probs >= threshold).astype(int)),
        },
        "at_0_50_threshold": {
            "threshold": 0.5,
            **compute_tss(y_true, (probs >= 0.5).astype(int)),
        },
        "reliability_bins": bins,
    }


def save_calibration_plot(
    raw_bins: list[dict],
    cal_bins: list[dict],
    raw_brier: float,
    cal_brier: float,
    raw_ece: float,
    cal_ece: float,
    path: Path,
) -> None:
    fig, ax = plt.subplots(figsize=(6.8, 5.2), dpi=160)
    ax.plot([0, 1], [0, 1], "k--", linewidth=1.3, label="Perfect Calibration")
    ax.plot(
        [b["mean_predicted"] for b in raw_bins],
        [b["observed_frequency"] for b in raw_bins],
        "o--",
        color="#94a3b8",
        linewidth=1.6,
        markersize=5,
        label=f"Raw LightGBM (Brier={raw_brier:.4f}, ECE={raw_ece:.4f})",
    )
    ax.plot(
        [b["mean_predicted"] for b in cal_bins],
        [b["observed_frequency"] for b in cal_bins],
        "o-",
        color="#f97316",
        linewidth=2.5,
        markersize=7,
        label=f"FlareCast Calibrated (Brier={cal_brier:.4f}, ECE={cal_ece:.4f})",
    )
    ax.set_xlabel("Predicted 24h M/X-Flare Probability", fontsize=11)
    ax.set_ylabel("Observed Flare Frequency (Untouched 2024 Test Set)", fontsize=11)
    ax.set_title("FlareCast Reliability Diagram — Out-of-Sample 2024", fontsize=12, fontweight="bold")
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.grid(alpha=0.25)
    ax.legend(loc="upper left", frameon=True, fontsize=9.5)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def build_storm_replays(test_df: pd.DataFrame, predictor: FlarePredictor) -> list[dict]:
    """Extract 3 real 2024 historical windows for the live dashboard demo toggle."""
    scenarios = [
        {
            "id": "oct_2024_x9_superflare",
            "name": "Oct 3, 2024 — X9.0 Solar Cycle 25 Superflare",
            "description": "Strongest flare of Solar Cycle 25 (X9.0 from AR 3842). Watch FlareCast escalate risk ahead of peak eruption.",
            "start": "2024-10-01 00:00:00+00:00",
            "end": "2024-10-04 12:00:00+00:00",
            "highlight_ts": "2024-10-03 10:00:00+00:00",
        },
        {
            "id": "may_2024_g5_storm",
            "name": "May 10, 2024 — Historic G5 Superstorm (AR 3664)",
            "description": "Monster active region AR 3664 unleashed repeated X-class flares and global auroras.",
            "start": "2024-05-08 00:00:00+00:00",
            "end": "2024-05-12 00:00:00+00:00",
            "highlight_ts": "2024-05-10 06:00:00+00:00",
        },
        {
            "id": "quiet_2024_baseline",
            "name": "April 2024 — Quiet Solar Window",
            "description": "Shows FlareCast staying calm with low false-alarm probability during quiet solar conditions.",
            "start": "2024-04-04 00:00:00+00:00",
            "end": "2024-04-07 12:00:00+00:00",
            "highlight_ts": "2024-04-06 00:00:00+00:00",
        },
    ]

    replays = []
    for sc in scenarios:
        sub = test_df[
            (test_df["timestamp_utc"] >= pd.Timestamp(sc["start"]))
            & (test_df["timestamp_utc"] <= pd.Timestamp(sc["end"]))
        ].copy()
        if sub.empty:
            continue

        sub["pred_prob"] = predictor.predict_proba_df(sub)
        target_ts = pd.Timestamp(sc["highlight_ts"])
        idx_closest = (sub["timestamp_utc"] - target_ts).abs().idxmin()
        snap_row = sub.loc[idx_closest]
        snap_pred = predictor.predict_row(snap_row)

        timeline = [
            {
                "timestamp_utc": row["timestamp_utc"].isoformat(),
                "xrsb_flux": round(float(10.0 ** row["logb_last"]), 11) if pd.notna(row["logb_last"]) else None,
                "logb_last": round(float(row["logb_last"]), 4) if pd.notna(row["logb_last"]) else None,
                "probability_24h": round(float(row["pred_prob"]), 4),
                "actual_m_flare_next_24h": int(row["y"]),
            }
            for _, row in sub.iterrows()
        ]

        replays.append(
            {
                "id": sc["id"],
                "name": sc["name"],
                "description": sc["description"],
                "snapshot_timestamp_utc": snap_row["timestamp_utc"].isoformat(),
                "actual_m_flare_next_24h": int(snap_row["y"]),
                "prediction": snap_pred,
                "timeline": timeline,
            }
        )
    return replays


def main() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    df = pd.read_parquet(DATA_PATH).sort_values("timestamp_utc").reset_index(drop=True)
    df = df[df["y"].notna()].copy()
    df["y"] = df["y"].astype(int)

    feature_names = [c for c in df.columns if c not in NON_FEATURE_COLS]
    for col in feature_names:
        df[col] = pd.to_numeric(df[col], errors="coerce").astype(np.float64)

    pre2024_df = df[df["timestamp_utc"] <= PRE2024_END].copy()
    test_df = df[df["timestamp_utc"] >= TEST_START].copy()
    assert (test_df["timestamp_utc"].min() - pre2024_df["timestamp_utc"].max()) >= pd.Timedelta(hours=24)

    # 1. Expanding-window 2023 CV (24h embargo per fold) for tree count + OOF calibration
    oof_probs_list, oof_y_list, best_iters, fold_summaries = [], [], [], []
    for i, (tr_end, va_start, va_end) in enumerate(EXPANDING_FOLDS_2023, start=1):
        tr = pre2024_df[pre2024_df["timestamp_utc"] <= pd.Timestamp(tr_end)]
        va = pre2024_df[
            (pre2024_df["timestamp_utc"] >= pd.Timestamp(va_start))
            & (pre2024_df["timestamp_utc"] <= pd.Timestamp(va_end))
        ]
        assert (va["timestamp_utc"].min() - tr["timestamp_utc"].max()) >= pd.Timedelta(hours=24)

        fold_model = lgb.LGBMClassifier(n_estimators=1500, **LGBM_PARAMS)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            fold_model.fit(
                tr[feature_names],
                tr["y"].to_numpy(),
                eval_set=[(va[feature_names], va["y"].to_numpy())],
                eval_metric="binary_logloss",
                callbacks=[lgb.early_stopping(stopping_rounds=75, verbose=False)],
            )
        p_va = fold_model.predict_proba(va[feature_names])[:, 1]
        y_va = va["y"].to_numpy()
        oof_probs_list.append(p_va)
        oof_y_list.append(y_va)
        best_iters.append(int(fold_model.best_iteration_))
        fold_summaries.append(
            {
                "fold": i,
                "train_rows": int(len(tr)),
                "val_rows": int(len(va)),
                "val_pos_rate": round(float(y_va.mean()), 4),
                "best_iteration": int(fold_model.best_iteration_),
                "val_roc_auc": round(float(roc_auc_score(y_va, p_va)), 4),
            }
        )

    oof_raw = np.concatenate(oof_probs_list)
    oof_y = np.concatenate(oof_y_list)
    n_trees = int(np.median(best_iters))

    # 2. Platt calibration fitted strictly on full-2023 causal OOF log-odds
    platt = LogisticRegression(C=1e6, solver="lbfgs")
    platt.fit(logit(np.clip(oof_raw, 1e-6, 1.0 - 1e-6)).reshape(-1, 1), oof_y)

    # Strictly causal warning threshold: calibrated image of the neutral 0.50 raw boundary
    warning_threshold = float(calibrate_probs(np.array([0.50]), platt)[0])

    # 3. Refit final LightGBM on ALL pre-2024 data using median OOF tree count
    final_model = lgb.LGBMClassifier(n_estimators=n_trees, **LGBM_PARAMS)
    final_model.fit(pre2024_df[feature_names], pre2024_df["y"].to_numpy())

    # 4. Evaluate on completely untouched 2024 test year
    X_test, y_test = test_df[feature_names], test_df["y"].to_numpy()
    test_raw_probs = final_model.predict_proba(X_test)[:, 1]
    test_cal_probs = calibrate_probs(test_raw_probs, platt)

    # Causal baselines fitted strictly on 2023 (never peeking at 2024)
    df_2023 = pre2024_df[pre2024_df["timestamp_utc"] >= pd.Timestamp("2023-01-01 00:00:00+00:00")]
    clim_prob_2023 = float(df_2023["y"].mean())
    clim_brier = float(brier_score_loss(y_test, np.full_like(y_test, clim_prob_2023, dtype=np.float64)))

    pers_2023_flag = df_2023["n_m_24h"].to_numpy() > 0
    p_given_m = float(df_2023["y"].to_numpy()[pers_2023_flag].mean())
    p_given_no_m = float(df_2023["y"].to_numpy()[~pers_2023_flag].mean())

    pers_bin_test = (test_df["n_m_24h"].to_numpy() > 0).astype(int)
    pers_probs_test = np.where(pers_bin_test == 1, p_given_m, p_given_no_m)

    raw_metrics = evaluate_predictions(y_test, test_raw_probs, 0.50, clim_brier)
    cal_metrics = evaluate_predictions(y_test, test_cal_probs, warning_threshold, clim_brier)
    pers_metrics = evaluate_predictions(y_test, pers_probs_test, 0.50, clim_brier)
    pers_hard_tss = compute_tss(y_test, pers_bin_test)

    # Top global feature importances (gain)
    gains = final_model.booster_.feature_importance(importance_type="gain")
    gain_pct = gains / np.maximum(gains.sum(), 1e-12) * 100.0
    top_features = sorted(
        [
            {
                "feature": f,
                "label": FEATURE_LABELS.get(f, f),
                "gain_pct": round(float(g), 2),
            }
            for f, g in zip(feature_names, gain_pct)
        ],
        key=lambda x: x["gain_pct"],
        reverse=True,
    )[:12]

    # Save production bundle
    bundle = {
        "model": final_model,
        "calibrator": platt,
        "feature_names": feature_names,
        "decision_threshold": round(warning_threshold, 4),
        "model_version": "flarecast-lgbm-v2.0",
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
        "n_trees": n_trees,
        "fold_best_iterations": best_iters,
        "platt_coef": round(float(platt.coef_[0][0]), 4),
        "platt_intercept": round(float(platt.intercept_[0]), 4),
    }
    joblib.dump(bundle, BUNDLE_PATH)

    # Save reliability diagram PNG
    save_calibration_plot(
        raw_metrics["reliability_bins"],
        cal_metrics["reliability_bins"],
        raw_metrics["brier_score"],
        cal_metrics["brier_score"],
        raw_metrics["ece"],
        cal_metrics["ece"],
        CAL_PLOT_PATH,
    )

    # Export real 2024 historical storm replays
    predictor = FlarePredictor(BUNDLE_PATH)
    replays = build_storm_replays(test_df, predictor)
    REPLAYS_PATH.write_text(json.dumps({"replays": replays}, indent=2))

    # Save metrics report for dashboard & pitch deck
    metrics_payload = {
        "model_version": bundle["model_version"],
        "trained_at_utc": bundle["trained_at_utc"],
        "dataset": {
            "total_labelled_rows": int(len(df)),
            "num_features": len(feature_names),
            "embargo_hours": 24,
            "train_pre2024": {
                "start": str(pre2024_df["timestamp_utc"].min()),
                "end": str(pre2024_df["timestamp_utc"].max()),
                "rows": int(len(pre2024_df)),
                "pos_rate": round(float(pre2024_df["y"].mean()), 4),
            },
            "test_2024": {
                "start": str(test_df["timestamp_utc"].min()),
                "end": str(test_df["timestamp_utc"].max()),
                "rows": int(len(test_df)),
                "pos_rate": round(float(y_test.mean()), 4),
            },
            "expanding_cv_2023": fold_summaries,
        },
        "test_2024_evaluation": {
            "flarecast_calibrated": cal_metrics,
            "flarecast_raw": raw_metrics,
            "persistence_probabilistic": pers_metrics,
            "persistence_binary_tss": pers_hard_tss,
            "climatology_2023_brier": round(clim_brier, 4),
            "brier_skill_vs_persistence": round(
                1.0 - (cal_metrics["brier_score"] / pers_metrics["brier_score"]), 4
            ),
        },
        "top_global_features": top_features,
    }
    METRICS_PATH.write_text(json.dumps(metrics_payload, indent=2))

    print("\n================ 2024 HELD-OUT TEST RESULTS (v2.0) ================")
    print(f"Pre-2024 Train: {len(pre2024_df):,} rows | Untouched 2024 Test: {len(test_df):,} rows (pos={y_test.mean():.3f})")
    print(f"2023 Expanding CV trees: {best_iters} -> median n_trees={n_trees} | Causal warning threshold={warning_threshold:.4f}")
    print(f"Climatology (2023 base rate)   | Brier: {clim_brier:.4f}")
    print(
        f"Persistence (24h M-flare)      | Brier: {pers_metrics['brier_score']:.4f} | "
        f"ROC-AUC: {pers_metrics['roc_auc']:.4f} | TSS (binary): {pers_hard_tss['tss']:.4f}"
    )
    print(
        f"Raw LightGBM                   | Brier: {raw_metrics['brier_score']:.4f} | "
        f"ECE: {raw_metrics['ece']:.4f} | ROC-AUC: {raw_metrics['roc_auc']:.4f}"
    )
    print(
        f"FlareCast Calibrated (Platt)   | Brier: {cal_metrics['brier_score']:.4f} | "
        f"ECE: {cal_metrics['ece']:.4f} | ROC-AUC: {cal_metrics['roc_auc']:.4f} | "
        f"PR-AUC: {cal_metrics['pr_auc']:.4f} | TSS@{warning_threshold:.2f}: {cal_metrics['at_warning_threshold']['tss']:.4f} | "
        f"BSS vs Clim: {cal_metrics['brier_skill_score_vs_clim']:+.4f} | "
        f"BSS vs Pers: {metrics_payload['test_2024_evaluation']['brier_skill_vs_persistence']:+.4f}"
    )
    print("\nTop 6 Global Drivers (Gain %):")
    for tf in top_features[:6]:
        print(f"  - {tf['label']:<38s} {tf['gain_pct']:5.2f}%")
    print(f"\nSaved: {BUNDLE_PATH} ({BUNDLE_PATH.stat().st_size / 1024:.1f} KB)")
    print(f"Saved: {METRICS_PATH}, {REPLAYS_PATH}, {CAL_PLOT_PATH}")


if __name__ == "__main__":
    main()
