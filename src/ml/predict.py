"""Production inference + TreeSHAP explainability for FlareCast."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from scipy.special import logit

DEFAULT_BUNDLE_PATH = Path("models/flarecast_bundle.joblib")

FEATURE_LABELS: dict[str, str] = {
    "logb_last": "Current GOES X-ray flux",
    "logb_diff_1h": "1h X-ray flux jump",
    "logb_max_1h": "1h peak X-ray flux",
    "logb_max_3h": "3h peak X-ray flux",
    "logb_max_6h": "6h peak X-ray flux",
    "logb_max_12h": "12h peak X-ray flux",
    "logb_max_24h": "24h peak X-ray flux",
    "logb_max_48h": "48h peak X-ray flux",
    "logb_max_72h": "72h peak X-ray flux",
    "logb_min_24h": "24h background X-ray floor",
    "logb_trend_3h": "3h X-ray flux trend",
    "logb_trend_6h": "6h X-ray flux trend",
    "logb_trend_12h": "12h X-ray flux trend",
    "logb_trend_24h": "24h X-ray flux trend",
    "logb_trend_48h": "48h X-ray flux trend",
    "logb_trend_72h": "72h X-ray flux trend",
    "hardness_1h": "1h spectral hardness (short/long X-ray)",
    "hardness_6h": "6h spectral hardness",
    "hardness_24h": "24h spectral hardness",
    "hardness_max_24h": "24h peak spectral hardness",
    "n_c_24h": "C-class flares (last 24h)",
    "n_m_24h": "M/X-class flares (last 24h)",
    "n_c_72h": "C-class flares (last 72h)",
    "n_m_72h": "M/X-class flares (last 72h)",
    "hrs_since_m": "Hours since last M/X flare",
    "no_m_within_cap": "No M/X flare in last 30 days",
    "log_hrs_since_m": "Time since last M/X flare (log)",
    "n_regions": "Active sunspot region count",
    "region_area_total": "Total sunspot area",
    "region_area_max": "Largest sunspot region area",
    "region_spots_total": "Total sunspot count",
    "n_beta_gamma": "Beta-Gamma magnetic regions",
    "n_delta": "Delta-class magnetic regions",
    "mag_score_sum": "Total magnetic complexity score",
    "mag_score_max": "Peak region magnetic complexity",
    "mcintosh_max": "Max McIntosh sunspot complexity",
    "f107": "Daily F10.7 solar radio flux",
    "f107_81d_mean": "81-day mean F10.7 solar flux",
    "ssn": "Daily sunspot number",
}


def risk_profile(prob: float) -> dict[str, Any]:
    """Translate calibrated M/X-flare probability into plain-English alerts."""
    if prob >= 0.70:
        return {
            "risk_level": "SEVERE",
            "color": "#ef4444",
            "headline": "High likelihood of M/X-class solar flare within 24 hours",
            "advisories": {
                "hf_radio_aviation": "Expect R2–R3 HF radio blackouts on sunlit side; monitor polar flight routes.",
                "leo_satellites": "Elevated upper-atmosphere drag and single-event upsets; avoid critical maneuvers.",
                "power_grids_gnss": "Prepare for potential GNSS precision degradation and watch follow-on CME alerts.",
            },
        }
    if prob >= 0.45:
        return {
            "risk_level": "HIGH",
            "color": "#f97316",
            "headline": "Elevated M-class flare risk over the next 24 hours",
            "advisories": {
                "hf_radio_aviation": "Possible R1–R2 minor-to-moderate HF radio fadeouts on sunlit frequencies.",
                "leo_satellites": "Monitor telemetry and star-tracker noise; minor drag increase possible.",
                "power_grids_gnss": "Low direct grid impact from flare alone; track NOAA for CME confirmation.",
            },
        }
    if prob >= 0.20:
        return {
            "risk_level": "MODERATE",
            "color": "#eab308",
            "headline": "Moderate chance of an isolated M-class flare in the next 24 hours",
            "advisories": {
                "hf_radio_aviation": "Brief, localized R1 HF signal dips possible; normal aviation operations.",
                "leo_satellites": "Standard operations; keep routine space-weather watch active.",
                "power_grids_gnss": "Nominal power grid and GNSS conditions expected.",
            },
        }
    return {
        "risk_level": "LOW",
        "color": "#22c55e",
        "headline": "Quiet solar conditions — low M/X-flare risk for the next 24 hours",
        "advisories": {
            "hf_radio_aviation": "Nominal HF radio propagation across sunlit regions.",
            "leo_satellites": "Nominal orbital environment.",
            "power_grids_gnss": "Nominal power grid and GNSS performance.",
        },
    }


def _to_feature_frame(
    features: pd.DataFrame | pd.Series | dict[str, Any],
    feature_names: list[str],
) -> pd.DataFrame:
    if isinstance(features, dict):
        df = pd.DataFrame([features])
    elif isinstance(features, pd.Series):
        df = pd.DataFrame([features.to_dict()])
    else:
        df = features.copy()

    out = pd.DataFrame(index=df.index)
    for col in feature_names:
        if col in df.columns:
            out[col] = pd.to_numeric(df[col], errors="coerce").astype(np.float64)
        else:
            out[col] = np.nan
    return out


def calibrate_probs(raw_probs: np.ndarray, calibrator: Any) -> np.ndarray:
    clipped = np.clip(np.asarray(raw_probs, dtype=np.float64), 1e-6, 1.0 - 1e-6)
    if calibrator is None:
        return clipped
    raw_logits = logit(clipped).reshape(-1, 1)
    return calibrator.predict_proba(raw_logits)[:, 1]


class FlarePredictor:
    """Thread-safe wrapper around models/flarecast_bundle.joblib."""

    def __init__(self, bundle_path: str | Path = DEFAULT_BUNDLE_PATH) -> None:
        self.bundle_path = Path(bundle_path)
        self.bundle = joblib.load(self.bundle_path)
        self.model = self.bundle["model"]
        self.calibrator = self.bundle.get("calibrator")
        self.feature_names: list[str] = list(self.bundle["feature_names"])
        self.decision_threshold: float = float(self.bundle.get("decision_threshold", 0.5))
        self.model_version: str = str(self.bundle.get("model_version", "1.0.0"))

    def predict_proba_df(self, df: pd.DataFrame) -> np.ndarray:
        X = _to_feature_frame(df, self.feature_names)
        raw = self.model.predict_proba(X)[:, 1]
        return calibrate_probs(raw, self.calibrator)

    def predict_row(
        self,
        features: pd.Series | dict[str, Any] | pd.DataFrame,
        top_k: int = 5,
    ) -> dict[str, Any]:
        X = _to_feature_frame(features, self.feature_names).iloc[[-1]]
        raw_prob = float(self.model.predict_proba(X)[:, 1][0])
        cal_prob = float(calibrate_probs(np.array([raw_prob]), self.calibrator)[0])

        # Exact TreeSHAP contributions in log-odds space (built into LightGBM)
        contribs = np.asarray(self.model.booster_.predict(X, pred_contrib=True))[0]
        feat_contribs = contribs[:-1]
        order = np.argsort(np.abs(feat_contribs))[::-1][:top_k]

        top_drivers = []
        for idx in order:
            name = self.feature_names[idx]
            val = X.iloc[0, idx]
            impact = float(feat_contribs[idx])
            top_drivers.append(
                {
                    "feature": name,
                    "label": FEATURE_LABELS.get(name, name),
                    "value": None if pd.isna(val) else round(float(val), 4),
                    "impact_log_odds": round(impact, 4),
                    "direction": "increases_risk" if impact >= 0 else "decreases_risk",
                }
            )

        profile = risk_profile(cal_prob)
        return {
            "probability_24h": round(cal_prob, 4),
            "raw_probability_24h": round(raw_prob, 4),
            "alert_triggered": bool(cal_prob >= self.decision_threshold),
            "decision_threshold": round(self.decision_threshold, 4),
            "model_version": self.model_version,
            "missing_feature_count": int(X.isna().sum(axis=1).iloc[0]),
            **profile,
            "top_drivers": top_drivers,
        }
