"""Live NOAA -> flarefeat -> FlarePredictor inference pipeline (zero train/serve skew)."""
from __future__ import annotations

import io
import json
import logging
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

from flarefeat.cleaning import clean_satellite
from flarefeat.features import build_features
from flarefeat.io import load_swpc_xrays_json, parse_dsd_text, parse_srs_text
from src.ml.predict import FlarePredictor, risk_profile

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_BUNDLE_PATH = REPO_ROOT / "models" / "flarecast_bundle.joblib"
DEFAULT_METRICS_PATH = REPO_ROOT / "models" / "metrics.json"
DEFAULT_REPLAYS_PATH = REPO_ROOT / "models" / "storm_replays.json"
STUB_PROBABILITY = 0.25


def format_utc_iso(ts: pd.Timestamp | datetime) -> str:
    """Format a datetime or pandas Timestamp as 'YYYY-MM-DDTHH:MM:SSZ'."""
    dt = ts.to_pydatetime() if isinstance(ts, pd.Timestamp) else ts
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def flux_to_flare_class(flux_wm2: float | None) -> str:
    """Convert GOES 1-8 Angstrom X-ray flux (W/m^2) to NOAA flare class (e.g. 'C1.4', 'M2.3')."""
    if flux_wm2 is None or not math.isfinite(flux_wm2) or flux_wm2 <= 0.0:
        return "A0.0"

    if flux_wm2 < 1e-7:
        letter, scale, cap = "A", 1e-8, True
    elif flux_wm2 < 1e-6:
        letter, scale, cap = "B", 1e-7, True
    elif flux_wm2 < 1e-5:
        letter, scale, cap = "C", 1e-6, True
    elif flux_wm2 < 1e-4:
        letter, scale, cap = "M", 1e-5, True
    else:
        letter, scale, cap = "X", 1e-4, False

    magnitude = flux_wm2 / scale
    if cap:
        magnitude = min(9.9, magnitude)
    return f"{letter}{magnitude:.1f}"


def parse_swpc_probabilities(raw_json: str | None) -> dict[str, Any] | None:
    """Extract latest official NOAA SWPC 24h M/X-class probabilities if available."""
    if not raw_json:
        return None
    try:
        rows = json.loads(raw_json)
        if not isinstance(rows, list) or not rows:
            return None
        latest = rows[0]
        m_pct = latest.get("m_class_1_day")
        x_pct = latest.get("x_class_1_day")
        return {
            "date": latest.get("date"),
            "m_class_1_day_prob": round(float(m_pct) / 100.0, 4) if m_pct is not None else None,
            "x_class_1_day_prob": round(float(x_pct) / 100.0, 4) if x_pct is not None else None,
        }
    except Exception:
        logger.warning("Could not parse SWPC solar_probabilities.json", exc_info=True)
        return None


class InferenceEngine:
    """Runs flarefeat preprocessing + FlarePredictor scoring (with stub fallback)."""

    def __init__(self, bundle_path: Path = DEFAULT_BUNDLE_PATH) -> None:
        self.bundle_path = Path(bundle_path)
        self._predictor: FlarePredictor | None = None
        self._bundle_mtime: float | None = None

    def _get_predictor(self) -> FlarePredictor | None:
        """Load or hot-reload FlarePredictor when models/flarecast_bundle.joblib exists."""
        if not self.bundle_path.exists():
            self._predictor = None
            self._bundle_mtime = None
            return None

        mtime = self.bundle_path.stat().st_mtime
        if self._predictor is not None and self._bundle_mtime == mtime:
            return self._predictor

        self._predictor = FlarePredictor(self.bundle_path)
        self._bundle_mtime = mtime
        logger.info(
            "Loaded %s (threshold=%.4f, features=%d)",
            self._predictor.model_version,
            self._predictor.decision_threshold,
            len(self._predictor.feature_names),
        )
        return self._predictor

    @property
    def model_status(self) -> str:
        try:
            return "loaded" if self._get_predictor() is not None else "stub"
        except Exception:
            logger.exception("Failed to load FlarePredictor; falling back to stub.")
            return "stub"

    @property
    def model_version(self) -> str | None:
        try:
            pred = self._get_predictor()
            return pred.model_version if pred is not None else "stub"
        except Exception:
            return "stub"

    def _stub_prediction(self, latest_row: pd.Series) -> dict[str, Any]:
        profile = risk_profile(STUB_PROBABILITY)
        drivers = []
        for col in ("logb_last", "logb_max_24h", "logb_max_12h", "hardness_24h", "region_area_total"):
            if col in latest_row.index and pd.notna(latest_row[col]):
                drivers.append(
                    {
                        "feature": col,
                        "label": col,
                        "value": round(float(latest_row[col]), 4),
                        "impact_log_odds": 0.0,
                        "direction": "increases_risk",
                    }
                )
        return {
            "probability_24h": STUB_PROBABILITY,
            "raw_probability_24h": STUB_PROBABILITY,
            "alert_triggered": False,
            "decision_threshold": 0.5,
            "model_version": "stub",
            "missing_feature_count": int(latest_row.isna().sum()),
            **profile,
            "top_drivers": drivers,
        }

    def run_live_inference(
        self,
        xrays_raw_json: str,
        srs_raw_text: str | None,
        dsd_raw_text: str | None,
        swpc_probs_raw_json: str | None,
        data_source: str,
    ) -> tuple[dict[str, Any], list[tuple[str, float, float | None]]]:
        """
        Execute exact training-aligned preprocessing & inference:
          1. load_swpc_xrays_json -> clean_satellite (1-min UTC grid, despiked, <=30m gap fill)
          2. parse_srs_text + parse_dsd_text
          3. build_features(xrs1m, regions, f107) -> exact 39 model features
          4. FlarePredictor.predict_row() -> calibrated prob + TreeSHAP drivers

        Returns:
          (prediction_dict, history_rows[(timestamp_utc, xrsb_flux, xrsa_flux)])
        """
        # Wrap JSON string in StringIO to avoid pandas FutureWarning on literal JSON strings
        raw_xrs = load_swpc_xrays_json(io.StringIO(xrays_raw_json))
        xrs1m = clean_satellite(raw_xrs)

        valid_xrs = xrs1m.dropna(subset=["xrsb"])
        if valid_xrs.empty:
            raise ValueError("Cleaned GOES X-ray frame contains no valid xrsb observations.")

        latest_ts = valid_xrs.index[-1]
        current_xrsb = float(valid_xrs["xrsb"].iloc[-1])
        latest_xrsa_raw = valid_xrs["xrsa"].iloc[-1]
        current_xrsa = float(latest_xrsa_raw) if pd.notna(latest_xrsa_raw) else None

        # Heating signal: spectral hardness ratio (0.5-4 A / 1-8 A) and % change vs 6h median baseline
        raw_hardness_ratio: float | None = (
            current_xrsa / current_xrsb
            if (current_xrsa is not None and current_xrsb > 0)
            else None
        )
        current_hardness_ratio: float | None = (
            round(raw_hardness_ratio, 6) if raw_hardness_ratio is not None else None
        )
        hardness_change_6h_pct: float | None = None
        if raw_hardness_ratio is not None:
            valid_ratio_df = valid_xrs.dropna(subset=["xrsa", "xrsb"])
            valid_ratio_df = valid_ratio_df[
                (valid_ratio_df["xrsa"] > 0) & (valid_ratio_df["xrsb"] > 0)
            ]
            win_6h = valid_ratio_df.loc[
                valid_ratio_df.index >= (latest_ts - pd.Timedelta(hours=6))
            ]
            if len(win_6h) >= 2:
                baseline_6h = float((win_6h["xrsa"] / win_6h["xrsb"]).median())
                if baseline_6h > 0 and math.isfinite(baseline_6h):
                    hardness_change_6h_pct = round(
                        ((raw_hardness_ratio - baseline_6h) / baseline_6h) * 100.0,
                        2,
                    )

        # Keep last 72h of 1-min cleaned flux in SQLite so /history?hours=24..72 works offline
        cutoff_ts = latest_ts - pd.Timedelta(hours=72)
        recent_xrs = valid_xrs.loc[valid_xrs.index >= cutoff_ts]
        history_rows = [
            (
                format_utc_iso(ts),
                float(b),
                float(a) if pd.notna(a) else None,
            )
            for ts, b, a in zip(recent_xrs.index, recent_xrs["xrsb"], recent_xrs["xrsa"])
        ]

        regions = parse_srs_text(srs_raw_text) if srs_raw_text else None
        f107 = parse_dsd_text(dsd_raw_text) if dsd_raw_text else None

        feats, _flares, _hourly = build_features(xrs1m, regions=regions, f107=f107)
        valid_feats = feats.dropna(subset=["logb_last"])
        if valid_feats.empty:
            raise ValueError("build_features() produced no valid hourly feature rows.")

        latest_feature_row = valid_feats.iloc[[-1]]

        predictor = self._get_predictor()
        if predictor is not None:
            model_out = predictor.predict_row(latest_feature_row, top_k=5)
            status = "loaded"
        else:
            model_out = self._stub_prediction(latest_feature_row.iloc[0])
            status = "stub"

        # Simple 24h persistence benchmark: did an M1.0+ flare occur in the last 24h?
        n_m_24h = latest_feature_row["n_m_24h"].iloc[0] if "n_m_24h" in latest_feature_row else 0
        persistence_m_24h = bool(pd.notna(n_m_24h) and float(n_m_24h) >= 1.0)

        prediction: dict[str, Any] = {
            "timestamp_utc": format_utc_iso(latest_ts),
            "feature_hour_utc": format_utc_iso(valid_feats.index[-1]),
            "current_flux_xrsb": current_xrsb,
            "current_flux_xrsa": current_xrsa,
            "current_hardness_ratio": current_hardness_ratio,
            "hardness_change_6h_pct": hardness_change_6h_pct,
            "current_class": flux_to_flare_class(current_xrsb),
            "model_status": status,
            "data_source": data_source,
            "benchmarks": {
                "swpc_official": parse_swpc_probabilities(swpc_probs_raw_json),
                "persistence_m_last_24h": persistence_m_24h,
            },
            **model_out,
        }
        return prediction, history_rows