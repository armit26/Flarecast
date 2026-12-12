"""Live NOAA -> flarefeat -> FlarePredictor inference pipeline (zero train/serve skew)."""
from __future__ import annotations

import io
import json
import logging
import math
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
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
        self._last_feature_row: pd.DataFrame | None = None

    def _get_predictor(self) -> FlarePredictor | None:
        """Load or hot-reload FlarePredictor when models/flarecast_bundle.joblib exists."""
        if not self.bundle_path.exists():
            self._predictor = None
            self._bundle_mtime = None
            return None

        mtime = self.bundle_path.stat().st_mtime
        if self._predictor is not None and self._bundle_mtime == mtime:
            return self._predictor

        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", category=UserWarning, module="sklearn")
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
        self._last_feature_row = latest_feature_row.copy()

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

    def get_simulation_defaults(self) -> dict[str, float]:
        """Return current live solar physics values (or calm defaults) to seed the What-If Lab."""
        defaults = {
            "logb_last": -6.3,
            "logb_max_12h": -5.9,
            "region_area_total": 250.0,
            "n_c_72h": 3.0,
            "n_m_24h": 0.0,
        }
        row = self._last_feature_row
        if row is None or row.empty:
            return defaults
        s = row.iloc[0]
        for key in list(defaults.keys()):
            if key in s.index and pd.notna(s[key]):
                val = float(s[key])
                if math.isfinite(val):
                    defaults[key] = round(val, 2)
        return defaults

    def simulate_scenario(
        self,
        *,
        logb_last: float,
        logb_max_12h: float,
        region_area_total: float,
        n_c_72h: float,
        n_m_24h: float,
        hardness_ratio: float | None = None,
        use_live_base: bool = True,
    ) -> dict[str, Any]:
        """Run real calibrated LightGBM v2.0 + TreeSHAP inference on a coherent 39-feature solar state."""
        t0 = time.perf_counter()
        predictor = self._get_predictor()

        if use_live_base and self._last_feature_row is not None and not self._last_feature_row.empty:
            sim_df = self._last_feature_row.copy()
        else:
            cols = list(predictor.feature_names) if predictor is not None else [
                "logb_last", "logb_max_12h", "logb_max_24h", "region_area_total", "n_c_72h", "n_m_24h",
            ]
            sim_df = pd.DataFrame([{c: np.nan for c in cols}])

        sim_df = sim_df.apply(pd.to_numeric, errors="coerce").astype(float)

        # Physically coherent derived quantities across all 39 GOES / SRS / F10.7 features
        lb = float(logb_last)
        peak_12h = max(lb, float(logb_max_12h))
        peak_24h = max(peak_12h, lb + 0.15)
        peak_72h = max(peak_24h, peak_24h + 0.10)
        bg_24h = max(-8.2, lb - 0.30)
        bg_72h = max(-8.2, lb - 0.45)
        mean_24h = 0.60 * lb + 0.40 * bg_24h
        mean_6h = 0.75 * lb + 0.25 * peak_12h

        activity_frac = max(0.0, min(1.0, (lb - (-6.8)) / (-4.2 - (-6.8))))
        area = float(region_area_total)
        area_frac = max(0.0, min(1.5, area / 1200.0))
        m24 = float(n_m_24h)
        c72 = float(n_c_72h)
        storm_idx = max(0.0, min(1.0, 0.45 * activity_frac + 0.30 * min(1.0, area_frac) + 0.25 * min(1.0, m24 / 3.0)))

        # Hotter flare plasma hardens the 0.5-4 A / 1-8 A ratio (~0.02 quiet -> ~0.28 M/X storm)
        hr = float(hardness_ratio) if hardness_ratio is not None else round(0.02 + 0.24 * (activity_frac ** 1.15), 4)
        hr_max = min(0.45, hr * 1.35)
        loga_last = lb + math.log10(max(0.01, hr))
        loga_peak = peak_24h + math.log10(max(0.01, hr_max))

        # Daily solar indices & active-region magnetic complexity scaled with sunspot area
        f107_est = round(95.0 + 150.0 * min(1.2, 0.5 * area_frac + 0.5 * activity_frac), 1)
        ssn_est = round(max(0.0, 12.0 + 220.0 * min(1.2, area_frac)), 1)
        n_regions = 0.0 if area <= 0 else float(max(1, min(14, round(area / 160.0))))
        max_area = round(area * 0.58, 1)
        has_delta = 1.0 if (area >= 650.0 or m24 >= 2.0 or lb >= -4.8) else 0.0
        has_beta_gamma = 1.0 if (area >= 350.0 or m24 >= 1.0 or lb >= -5.3) else 0.0
        mag_score = 4.0 if has_delta else (3.0 if has_beta_gamma else (2.0 if area >= 100.0 else 1.0))

        # Flare counts & recency across rolling windows
        n_c_24h = float(round(c72 / 3.0))
        n_c_12h = float(round(c72 / 6.0))
        n_c_6h = float(round(c72 / 12.0))
        n_m_72h = float(round(m24 * 1.6))
        n_m_12h = float(round(m24 * 0.6))
        n_m_6h = float(round(m24 * 0.35))
        n_x_24h = float(max(1 if peak_12h >= -4.0 else 0, 1 if m24 >= 4.0 else 0))
        n_x_72h = float(max(n_x_24h, 2.0 if peak_12h >= -3.6 else n_x_24h))
        hrs_since_m = max(0.5, round(16.0 / (m24 + 1.0), 1)) if m24 >= 1.0 else (30.0 if peak_12h >= -5.0 else 168.0)
        hrs_since_c = max(0.5, round(36.0 / (c72 + 1.0), 1)) if c72 >= 1.0 else 168.0
        hrs_since_x = 4.0 if n_x_24h >= 1.0 else 168.0

        # Dynamically populate every matching column in the 39-feature frame
        for idx, col in enumerate(sim_df.columns):
            low = col.lower()
            val: float | None = None

            # 1. Time-since-flare recency features
            if any(k in low for k in ("since", "recency", "age_")):
                if "_x" in low or "x_" in low:
                    val = hrs_since_x
                elif "_m" in low or "m_" in low:
                    val = hrs_since_m
                elif "_c" in low or "c_" in low:
                    val = hrs_since_c
                else:
                    val = hrs_since_m

            # 2. Flare counts (C / M / X across 6h, 12h, 24h, 72h)
            elif any(low.startswith(p) for p in ("n_c", "n_m", "n_x", "c_count", "m_count", "x_count", "flares_")) or ("flare" in low and any(k in low for k in ("count", "num", "n_", "24", "72", "12", "6"))):
                if "_x" in low or low.startswith("x_") or "n_x" in low:
                    val = n_x_72h if "72" in low else n_x_24h
                elif "_m" in low or low.startswith("m_") or "n_m" in low:
                    if "72" in low:
                        val = n_m_72h
                    elif "12" in low:
                        val = n_m_12h
                    elif "6" in low:
                        val = n_m_6h
                    else:
                        val = m24
                elif "_c" in low or low.startswith("c_") or "n_c" in low:
                    if "72" in low:
                        val = c72
                    elif "12" in low:
                        val = n_c_12h
                    elif "6" in low:
                        val = n_c_6h
                    else:
                        val = n_c_24h
                else:
                    val = c72 + m24

            # 3. Spectral hardness & XRS-A short-band features
            elif "hard" in low or "ratio" in low:
                if any(k in low for k in ("slope", "diff", "change", "delta", "trend")):
                    val = round(-0.04 + 0.22 * activity_frac, 4)
                elif any(k in low for k in ("max", "peak", "p9", "q9")):
                    val = round(hr_max, 4)
                else:
                    val = round(hr, 4)
            elif "loga" in low or "xrsa" in low:
                if any(k in low for k in ("max", "peak")):
                    val = loga_peak
                else:
                    val = loga_last

            # 4. Main GOES XRS-B flux features (peaks, floors, means, std, slopes, fluence)
            elif any(k in low for k in ("logb", "xrsb", "flux_b", "bg_", "_bg", "floor")):
                if any(k in low for k in ("slope", "diff", "change", "delta", "trend", "rise", "minus", "excess", "above")):
                    val = round(0.05 + 0.55 * activity_frac, 3)
                elif any(k in low for k in ("std", "iqr", "var", "range")):
                    val = round(0.08 + 0.48 * storm_idx, 3)
                elif any(k in low for k in ("fluence", "energy", "integ")):
                    val = round(peak_24h + 3.4, 3)
                elif any(k in low for k in ("last", "now", "curr")):
                    val = lb
                elif any(k in low for k in ("max", "peak", "p9", "q9")):
                    if "72" in low or "48" in low:
                        val = peak_72h
                    elif "24" in low:
                        val = peak_24h
                    elif "12" in low:
                        val = peak_12h
                    else:
                        val = max(lb, peak_12h - 0.10)
                elif any(k in low for k in ("bg", "floor", "min", "p10", "q10", "p20", "q20", "p05", "q05", "base")):
                    val = bg_72h if "72" in low else bg_24h
                elif any(k in low for k in ("mean", "med", "avg", "p50", "q50")):
                    val = mean_6h if "6" in low else mean_24h
                else:
                    val = lb

            # 5. Active sunspot regions & magnetic complexity
            elif "area" in low:
                if "log" in low:
                    val = round(math.log1p(max(0.0, area)), 3)
                elif any(k in low for k in ("max", "largest", "top")):
                    val = max_area
                elif any(k in low for k in ("diff", "change", "delta")):
                    val = round(area * 0.12 * activity_frac, 1)
                else:
                    val = area
            elif "delta" in low or "bgd" in low:
                val = has_delta
            elif "gamma" in low:
                val = has_beta_gamma
            elif any(k in low for k in ("mag", "hale", "complex", "mcintosh", "zurich")):
                val = mag_score
            elif "region" in low and any(k in low for k in ("n_", "count", "num")):
                val = n_regions
            elif "spot" in low:
                val = ssn_est if ("num" in low or "ssn" in low) else round(area / 18.0, 1)

            # 6. F10.7 solar radio flux & sunspot number
            elif "f107" in low or "107" in low or "radio" in low:
                if any(k in low for k in ("diff", "change", "slope", "delta")):
                    val = round(18.0 * storm_idx, 1)
                else:
                    val = f107_est
            elif "ssn" in low:
                val = ssn_est

            if val is not None:
                sim_df.iloc[0, idx] = val

        if predictor is not None:
            model_out = predictor.predict_row(sim_df, top_k=5)
            status = "loaded"
        else:
            model_out = self._stub_prediction(sim_df.iloc[0])
            status = "stub"

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        flux_wm2 = float(10.0 ** lb)

        return {
            "timestamp_utc": format_utc_iso(datetime.now(timezone.utc)),
            "current_flux_xrsb": flux_wm2,
            "current_class": flux_to_flare_class(flux_wm2),
            "model_status": status,
            "data_source": "simulation",
            "inference_ms": elapsed_ms,
            "simulated_inputs": {
                "logb_last": round(lb, 2),
                "logb_max_12h": round(peak_12h, 2),
                "region_area_total": round(area, 1),
                "n_c_72h": round(c72, 1),
                "n_m_24h": round(m24, 1),
            },
            "benchmarks": {
                "persistence_m_last_24h": bool(m24 >= 1.0),
            },
            **model_out,
        }
