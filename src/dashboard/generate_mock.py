"""Generate mock_data/forecast.json so the dashboard can be built before the API exists.

All numbers are MOCK. They mirror the Slide 6 layout (34% forecast, NOAA 30%,
persistence 0%, SHAP drivers summing to base 12% + 22% = 34%).
Replace by pointing the app at Anuroopa's API (FLARECAST_API_URL).
"""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

rng = np.random.default_rng(42)

now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
step_min = 5
n = 48 * 60 // step_min
times = [now - timedelta(minutes=step_min * (n - 1 - i)) for i in range(n)]
hours_ago = np.array([(n - 1 - i) * step_min / 60 for i in range(n)])


def burst(center_h, peak_log, width_h):
    """Fast rise, slow decay, in log10 flux."""
    d = hours_ago - center_h  # positive => before the burst peak in time
    rise = np.exp(-((d / (width_h * 0.25)) ** 2)) * (d > 0)
    decay = np.exp(-(np.abs(d) / width_h)) * (d <= 0)
    return peak_log * (rise + decay)


log_long = np.full(n, -6.35) + rng.normal(0, 0.015, n)
for center, height, width in [(24, 0.55, 0.6), (11.5, 1.0, 0.9), (5.5, 0.6, 0.5), (0, 0.2, 2.0)]:
    log_long += burst(center, height, width)
log_long = np.minimum(log_long, -4.2)
log_long[-1] = np.log10(3.0e-6)  # "now" reads C3.0

ratio = 0.22 + 0.05 * np.clip(burst(11.5, 1, 0.5), 0, 1) + rng.normal(0, 0.004, n)
ratio[-12:] = np.linspace(ratio[-12], 0.30, 12)  # hardness rising into "now"
log_short = log_long + np.log10(ratio)

mock = {
    "meta": {"mock": True, "issued_utc": now.isoformat(), "satellite": "GOES-18"},
    "current": {
        "flux_wm2": float(10 ** log_long[-1]),
        "hardness_ratio": float(ratio[-1]),
        "hardness_change_pct": 42,
    },
    "forecast": {
        "probability": 0.34,
        "ci_low": 0.29,
        "ci_high": 0.39,
        "climatology": 0.12,
    },
    "benchmark": {"noaa_swpc": 0.30, "persistence": 0.0},
    "profiles": {"HF Radio": 0.15, "Polar Aviation": 0.30, "Satellite Ops": 0.55},
    "shap": {
        "base_rate": 0.12,
        "drivers": [
            {"label": "Hardness ratio spike", "value": 0.094},
            {"label": "3 C-class flares in 24 h", "value": 0.072},
            {"label": "Sunspot AR3842 (βγδ)", "value": 0.055},
            {"label": "12-h background flux", "value": 0.031},
            {"label": "Hours since last M+ (>48 h)", "value": -0.032},
        ],
    },
    "flux": {
        "time": [t.isoformat() for t in times],
        "long": [float(10 ** v) for v in log_long],
        "short": [float(10 ** v) for v in log_short],
    },
    "metrics": {
        "note": "Placeholder values until the real walk-forward evaluation is run.",
        "table": [
            {"model": "Persistence", "brier": 0.150, "bss": 0.00, "bss_ci": [0.00, 0.00], "tss": 0.55, "tss_ci": [0.50, 0.60]},
            {"model": "Climatology", "brier": 0.105, "bss": 0.30, "bss_ci": [0.27, 0.33], "tss": 0.00, "tss_ci": [0.00, 0.00]},
            {"model": "Logistic Regression", "brier": 0.092, "bss": 0.39, "bss_ci": [0.35, 0.43], "tss": 0.62, "tss_ci": [0.57, 0.67]},
            {"model": "LightGBM + Isotonic", "brier": 0.080, "bss": 0.47, "bss_ci": [0.43, 0.51], "tss": 0.70, "tss_ci": [0.65, 0.75]},
            {"model": "NOAA SWPC (reference)", "brier": 0.086, "bss": 0.43, "bss_ci": [0.39, 0.47], "tss": 0.66, "tss_ci": [0.61, 0.71]},
        ],
        "reliability": {
            "bin_center": [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95],
            "observed": [0.04, 0.16, 0.24, 0.37, 0.43, 0.58, 0.63, 0.78, 0.84, 0.93],
            "ci_low": [0.03, 0.13, 0.20, 0.32, 0.37, 0.50, 0.54, 0.68, 0.74, 0.82],
            "ci_high": [0.05, 0.19, 0.28, 0.42, 0.49, 0.66, 0.72, 0.88, 0.94, 1.00],
            "count": [5200, 1800, 900, 600, 420, 300, 220, 150, 90, 40],
        },
    },
}

out = Path(__file__).parent / "mock_data"
out.mkdir(exist_ok=True)
(out / "forecast.json").write_text(json.dumps(mock))
print(f"wrote {out / 'forecast.json'}")
