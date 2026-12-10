"""XRS cleaning: unscale legacy data, drop spikes, fill SHORT gaps only, one UTC grid."""
import numpy as np
import pandas as pd
from .constants import *


def undo_swpc_scaling(df: pd.DataFrame) -> pd.DataFrame:
    """Convert operational GOES-8..15 fluxes back to true W/m^2.

    Only call this on data that is still on the SWPC-scaled convention.
    NCEI 'sci_*' reprocessed files and all GOES-R (16+) data are already true.
    """
    out = df.copy()
    out["xrsb"] = out["xrsb"] / SWPC_SCALE_LONG
    out["xrsa"] = out["xrsa"] / SWPC_SCALE_SHORT
    return out


def despike(logx: pd.Series, window=SPIKE_WINDOW_MIN, k=SPIKE_K,
            floor=SPIKE_FLOOR_DEX, max_run=SPIKE_MAX_RUN_MIN) -> pd.Series:
    """Set isolated outliers (<= max_run minutes) to NaN, in log10 space.

    A real flare departs from the rolling median for many minutes; a glitch
    returns to baseline within 1-2 samples. Only short runs are removed.
    """
    med = logx.rolling(window, center=True, min_periods=window // 2).median()
    resid = logx - med
    scale = np.maximum(1.4826 * resid.abs().rolling(61, center=True, min_periods=15).median(), floor)
    flag = (resid.abs() > k * scale).fillna(False)
    grp = (flag != flag.shift()).cumsum()
    runlen = flag.groupby(grp).transform("sum")
    spike = flag & (runlen <= max_run)
    out = logx.copy()
    out[spike] = np.nan
    return out


def fill_short_gaps(s: pd.Series, max_gap=MAX_FILL_GAP_MIN):
    """Linear (log-space) interpolation, but ONLY for NaN runs of <= max_gap samples
    that have valid data on both sides. Longer gaps stay NaN. Returns (filled, mask)."""
    isn = s.isna()
    grp = (isn != isn.shift()).cumsum()
    runlen = isn.groupby(grp).transform("sum")
    interp = s.interpolate(method="linear", limit_area="inside")
    mask = isn & (runlen <= max_gap) & interp.notna()
    out = s.copy()
    out[mask] = interp[mask]
    return out, mask


def clean_xrs_channel(x: pd.Series):
    """x: linear flux on any index. Returns (clean_linear_on_1min_UTC_grid, is_filled)."""
    x = x[~x.index.duplicated(keep="first")].sort_index()
    x = x.where(x > 0)                                   # non-positive -> NaN
    grid = pd.date_range(x.index[0].ceil("min"), x.index[-1].floor("min"), freq="1min", tz="UTC")
    x = x.reindex(grid)
    logx = np.log10(x.clip(lower=XRS_FLOOR))
    logx = despike(logx)
    logx, filled = fill_short_gaps(logx)
    return 10 ** logx, filled


def clean_satellite(df: pd.DataFrame) -> pd.DataFrame:
    """df: columns xrsa, xrsb on a UTC index (already in TRUE flux units)."""
    b, fb = clean_xrs_channel(df["xrsb"])
    a, fa = clean_xrs_channel(df["xrsa"])
    out = pd.DataFrame({"xrsa": a, "xrsb": b, "is_filled": fa | fb})
    out.index.name = "time_utc"
    return out


def combine_satellites(frames: dict, priority: list) -> pd.DataFrame:
    """Merge per-satellite clean frames onto ONE grid. For each minute, the first
    satellite in `priority` that has a valid xrsb wins. Adds a 'sat' column."""
    start = min(f.index[0] for f in frames.values())
    end = max(f.index[-1] for f in frames.values())
    grid = pd.date_range(start, end, freq="1min", tz="UTC", name="time_utc")
    out = pd.DataFrame(index=grid, columns=["xrsa", "xrsb", "is_filled", "sat"])
    out = out.astype({"xrsa": float, "xrsb": float, "is_filled": bool, "sat": float})
    out["is_filled"] = False
    out["sat"] = np.nan
    for sat in priority:
        if sat not in frames:
            continue
        f = frames[sat].reindex(grid)
        take = out["xrsb"].isna() & f["xrsb"].notna()
        out.loc[take, ["xrsa", "xrsb"]] = f.loc[take, ["xrsa", "xrsb"]]
        out.loc[take, "is_filled"] = f.loc[take, "is_filled"].astype(bool)
        out.loc[take, "sat"] = sat
    return out


def merge_raw(frames: dict, priority=(16, 18)) -> pd.DataFrame:
    """Merge RAW (unscaled-to-true, flag-masked) per-satellite frames onto one 1-min UTC grid.

    For each minute the first satellite in `priority` with a valid xrsb wins, so a lower-priority
    satellite (GOES-18) only fills minutes where the primary (GOES-16) has NO valid data.
    Merge BEFORE gap-filling so real GOES-18 data is preferred over interpolation.
    Returns columns xrsa, xrsb, sat (NaN where nobody has data).
    """
    prep = {}
    for sat, df in frames.items():
        d = df[["xrsa", "xrsb"]].copy()
        d.index = pd.DatetimeIndex(d.index).tz_convert("UTC").floor("min")
        d = d[~d.index.duplicated(keep="first")].sort_index()
        prep[sat] = d.where(d > 0)                        # <= 0 flux is invalid
    order = [s for s in priority if s in prep]
    if not order:
        raise ValueError(f"none of the priority satellites {list(priority)} are present: {list(prep)}")
    grid = pd.date_range(min(prep[s].index[0] for s in order), max(prep[s].index[-1] for s in order),
                         freq="1min", tz="UTC", name="time_utc")
    out = pd.DataFrame({"xrsa": np.nan, "xrsb": np.nan, "sat": np.nan}, index=grid)
    for s in order:
        f = prep[s].reindex(grid)
        take = out["xrsb"].isna() & f["xrsb"].notna()
        out.loc[take, ["xrsa", "xrsb"]] = f.loc[take, ["xrsa", "xrsb"]].to_numpy()
        out.loc[take, "sat"] = s
    return out
