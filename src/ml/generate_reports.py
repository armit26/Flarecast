"""Generate 95% 3-day block-bootstrap CIs and slide-ready PNG charts for FlareCast.

Does NOT retrain or alter models/flarecast_bundle.joblib.
Updates models/metrics.json additively and writes:
  - models/solar_cycle_surge.png
  - models/feature_importance.png
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.metrics import brier_score_loss, roc_auc_score

from src.ml.predict import FlarePredictor
from src.ml.train_model import (
    BUNDLE_PATH,
    DATA_PATH,
    METRICS_PATH,
    MODELS_DIR,
    PRE2024_END,
    TEST_START,
    compute_tss,
)

SURGE_PLOT_PATH = MODELS_DIR / "solar_cycle_surge.png"
IMPORTANCE_PLOT_PATH = MODELS_DIR / "feature_importance.png"

NAVY = "#0b1f4d"
ORANGE = "#f97316"
BLUE = "#2f6fd6"
SLATE = "#64748b"


def wilson_ci(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson score interval for a binomial proportion (calibration bins)."""
    if n <= 0:
        return 0.0, 1.0
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return round(max(0.0, center - half), 4), round(min(1.0, center + half), 4)


def block_bootstrap_2024(
    y_true: np.ndarray,
    cal_probs: np.ndarray,
    pers_probs: np.ndarray,
    pers_bin: np.ndarray,
    clim_prob: float,
    threshold: float,
    block_hours: int = 72,
    n_resamples: int = 1000,
    seed: int = 42,
) -> dict:
    """Resample 2024 in non-overlapping 3-day (72h) blocks to preserve flare autocorrelation."""
    n = len(y_true)
    n_blocks = n // block_hours
    trimmed = n_blocks * block_hours

    blocks_idx = np.arange(trimmed).reshape(n_blocks, block_hours)
    rng = np.random.default_rng(seed)

    fc_brier, fc_bss_pers, fc_bss_clim, fc_auc, fc_tss = [], [], [], [], []
    p_brier, p_auc, p_tss = [], [], []
    c_brier = []

    cal_bin = (cal_probs >= threshold).astype(int)
    clim_arr = np.full(trimmed, clim_prob, dtype=np.float64)

    for _ in range(n_resamples):
        chosen = rng.integers(0, n_blocks, size=n_blocks)
        idx = blocks_idx[chosen].ravel()
        yt = y_true[idx]
        if yt.min() == yt.max():
            continue

        cp = cal_probs[idx]
        pp = pers_probs[idx]
        cb = cal_bin[idx]
        pb = pers_bin[idx]

        b_fc = float(brier_score_loss(yt, cp))
        b_p = float(brier_score_loss(yt, pp))
        b_c = float(brier_score_loss(yt, clim_arr[: len(yt)]))

        fc_brier.append(b_fc)
        p_brier.append(b_p)
        c_brier.append(b_c)
        fc_bss_pers.append(1.0 - b_fc / b_p if b_p > 0 else 0.0)
        fc_bss_clim.append(1.0 - b_fc / b_c if b_c > 0 else 0.0)
        fc_auc.append(float(roc_auc_score(yt, cp)))
        p_auc.append(float(roc_auc_score(yt, pp)))
        fc_tss.append(compute_tss(yt, cb)["tss"])
        p_tss.append(compute_tss(yt, pb)["tss"])

    def pct_ci(vals: list[float]) -> list[float]:
        lo, hi = np.percentile(vals, [2.5, 97.5])
        return [round(float(lo), 4), round(float(hi), 4)]

    return {
        "method": "non_overlapping_block_bootstrap",
        "block_hours": block_hours,
        "n_blocks": n_blocks,
        "n_resamples": len(fc_brier),
        "flarecast_calibrated": {
            "brier_score_ci": pct_ci(fc_brier),
            "brier_skill_vs_persistence_ci": pct_ci(fc_bss_pers),
            "brier_skill_vs_clim_ci": pct_ci(fc_bss_clim),
            "roc_auc_ci": pct_ci(fc_auc),
            "tss_ci": pct_ci(fc_tss),
        },
        "persistence": {
            "brier_score_ci": pct_ci(p_brier),
            "roc_auc_ci": pct_ci(p_auc),
            "tss_binary_ci": pct_ci(p_tss),
        },
        "climatology_2023": {
            "brier_score_ci": pct_ci(c_brier),
        },
    }


def save_solar_cycle_surge_plot(df: pd.DataFrame, path: Path) -> None:
    yearly = (
        df.assign(year=df["timestamp_utc"].dt.year)
        .groupby("year")["y"]
        .mean()
        .mul(100.0)
    )
    years = [str(y) for y in yearly.index]
    rates = yearly.to_numpy()
    colors = [SLATE if y < 2022 else (BLUE if y < 2024 else ORANGE) for y in yearly.index]

    fig, ax = plt.subplots(figsize=(7.6, 4.4), dpi=180)
    bars = ax.bar(years, rates, color=colors, width=0.62, edgecolor="none")
    for bar, val in zip(bars, rates):
        ax.text(
            bar.get_x() + bar.get_width() / 2.0,
            val + 1.8,
            f"{val:.1f}%",
            ha="center",
            va="bottom",
            fontsize=10,
            fontweight="bold",
            color=NAVY,
        )

    ax.set_ylabel("Hours with M/X-Class Flare in Next 24h (%)", fontsize=10.5, color=NAVY)
    ax.set_xlabel("Year (GOES Satellite Record — 61,000+ Labelled Hours)", fontsize=10.5, color=NAVY)
    ax.set_title("Solar Cycle 25 Surge: 230× Jump in Active Flare Windows (2018–2024)", fontsize=12, fontweight="bold", color=NAVY, pad=12)
    ax.set_ylim(0, max(rates) + 12)
    ax.grid(axis="y", alpha=0.25)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.annotate(
        "Untouched 2024\nTest Year",
        xy=(len(years) - 1, rates[-1]),
        xytext=(len(years) - 2.35, rates[-1] - 4),
        arrowprops=dict(arrowstyle="->", color=ORANGE, lw=1.6),
        fontsize=9.5,
        fontweight="bold",
        color=ORANGE,
    )
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def save_feature_importance_plot(top_features: list[dict], path: Path, top_n: int = 8) -> None:
    items = list(reversed(top_features[:top_n]))
    labels = [it["label"] for it in items]
    vals = [it["gain_pct"] for it in items]
    colors = [ORANGE if i >= len(items) - 2 else BLUE for i in range(len(items))]

    fig, ax = plt.subplots(figsize=(7.6, 4.5), dpi=180)
    bars = ax.barh(labels, vals, color=colors, height=0.64)
    for bar, val in zip(bars, vals):
        ax.text(
            val + 0.5,
            bar.get_y() + bar.get_height() / 2.0,
            f"{val:.1f}%",
            va="center",
            ha="left",
            fontsize=9.5,
            fontweight="bold",
            color=NAVY,
        )

    ax.set_xlabel("Share of Model Predictive Gain (%)", fontsize=10.5, color=NAVY)
    ax.set_title("What Drives FlareCast? Top 8 Physical Predictors (LightGBM Gain)", fontsize=12, fontweight="bold", color=NAVY, pad=12)
    ax.set_xlim(0, max(vals) + 6)
    ax.grid(axis="x", alpha=0.25)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def main() -> None:
    df = pd.read_parquet(DATA_PATH).sort_values("timestamp_utc").reset_index(drop=True)
    df = df[df["y"].notna()].copy()
    df["y"] = df["y"].astype(int)

    pre2024_df = df[df["timestamp_utc"] <= PRE2024_END].copy()
    test_df = df[df["timestamp_utc"] >= TEST_START].copy()

    predictor = FlarePredictor(BUNDLE_PATH)
    cal_probs = predictor.predict_proba_df(test_df)
    y_test = test_df["y"].to_numpy()

    # Exact causal 2023 baselines matching train_model.py
    df_2023 = pre2024_df[pre2024_df["timestamp_utc"] >= pd.Timestamp("2023-01-01 00:00:00+00:00")]
    clim_prob_2023 = float(df_2023["y"].mean())
    pers_2023_flag = df_2023["n_m_24h"].to_numpy() > 0
    p_given_m = float(df_2023["y"].to_numpy()[pers_2023_flag].mean())
    p_given_no_m = float(df_2023["y"].to_numpy()[~pers_2023_flag].mean())

    pers_bin_test = (test_df["n_m_24h"].to_numpy() > 0).astype(int)
    pers_probs_test = np.where(pers_bin_test == 1, p_given_m, p_given_no_m)

    ci_block = block_bootstrap_2024(
        y_true=y_test,
        cal_probs=cal_probs,
        pers_probs=pers_probs_test,
        pers_bin=pers_bin_test,
        clim_prob=clim_prob_2023,
        threshold=predictor.decision_threshold,
    )

    metrics = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
    metrics["test_2024_evaluation"]["confidence_intervals_95"] = ci_block

    # Add Wilson 95% CI bounds to each reliability bin for error bars in Streamlit
    for model_key in ("flarecast_calibrated", "flarecast_raw"):
        for b in metrics["test_2024_evaluation"][model_key]["reliability_bins"]:
            k = int(round(b["observed_frequency"] * b["count"]))
            lo, hi = wilson_ci(k, int(b["count"]))
            b["ci_low"] = lo
            b["ci_high"] = hi

    METRICS_PATH.write_text(json.dumps(metrics, indent=2), encoding="utf-8")

    save_solar_cycle_surge_plot(df, SURGE_PLOT_PATH)
    save_feature_importance_plot(metrics["top_global_features"], IMPORTANCE_PLOT_PATH)

    fc_ci = ci_block["flarecast_calibrated"]
    p_ci = ci_block["persistence"]
    print("================ 95% BLOCK-BOOTSTRAP CIs (72h blocks, n=1000) ================")
    print(f"FlareCast Brier       : {metrics['test_2024_evaluation']['flarecast_calibrated']['brier_score']:.4f}  95% CI {fc_ci['brier_score_ci']}")
    print(f"FlareCast BSS vs Pers : {metrics['test_2024_evaluation']['brier_skill_vs_persistence']:+.4f}  95% CI {fc_ci['brier_skill_vs_persistence_ci']}")
    print(f"FlareCast ROC-AUC     : {metrics['test_2024_evaluation']['flarecast_calibrated']['roc_auc']:.4f}  95% CI {fc_ci['roc_auc_ci']}")
    print(f"FlareCast TSS         : {metrics['test_2024_evaluation']['flarecast_calibrated']['at_warning_threshold']['tss']:.4f}  95% CI {fc_ci['tss_ci']}")
    print(f"Persistence Brier     : {metrics['test_2024_evaluation']['persistence_probabilistic']['brier_score']:.4f}  95% CI {p_ci['brier_score_ci']}")
    print(f"Persistence TSS (bin) : {metrics['test_2024_evaluation']['persistence_binary_tss']['tss']:.4f}  95% CI {p_ci['tss_binary_ci']}")
    print(f"\nUpdated: {METRICS_PATH}")
    print(f"Saved  : {SURGE_PLOT_PATH}, {IMPORTANCE_PLOT_PATH}")


if __name__ == "__main__":
    main()
