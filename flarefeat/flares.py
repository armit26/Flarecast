"""Flare list derived from the CLEANED xrsb flux (true-flux convention everywhere)."""
import numpy as np
import pandas as pd
from scipy.signal import find_peaks
from .constants import *


def flux_to_class(flux: float) -> str:
    """True-flux class string, e.g. 1.2e-5 -> 'M1.2'."""
    if not np.isfinite(flux) or flux <= 0:
        return ""
    for letter, lo in (("X", 1e-4), ("M", 1e-5), ("C", 1e-6), ("B", 1e-7), ("A", 0.0)):
        if flux >= lo:
            base = lo if lo > 0 else 1e-8
            return f"{letter}{flux / base:.1f}"
    return ""


def detect_flares(xrsb: pd.Series, min_flux=C_THRESH) -> pd.DataFrame:
    """Find flare peaks >= C1.0 on a 1-min xrsb series.

    A peak must stand out by PEAK_MIN_RISE_RATIO (x1.4) over its local base within a
    +/-30 min window, so it needs ~30 min of later data to be confirmed.
    build_features() accounts for this with CONFIRM_LAG.
    """
    v = xrsb.to_numpy(dtype=float)
    valid = np.isfinite(v)
    y = np.log10(np.clip(np.where(valid, v, XRS_FLOOR), XRS_FLOOR, None))
    peaks, _ = find_peaks(y, prominence=np.log10(PEAK_MIN_RISE_RATIO),
                          wlen=PEAK_WLEN_MIN, distance=5)
    peaks = peaks[valid[peaks] & (v[peaks] >= min_flux)]
    t = xrsb.index[peaks]
    out = pd.DataFrame({"peak_time": t, "peak_flux": v[peaks]})
    out["flare_class"] = [flux_to_class(f) for f in out["peak_flux"]]
    out["peak_time"] = pd.to_datetime(out["peak_time"], utc=True)
    return out.reset_index(drop=True)
