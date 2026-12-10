"""Shared feature module. ONE entry point: build_features().

Rule: the row stamped t uses ONLY information available at or before t.
  - X-ray bins are right-labelled: row t summarises minutes in (t-1h, t].
  - Flares are used only once confirmed (peak <= t - CONFIRM_LAG).
  - Daily SRS / F10.7 are joined as-of their publication ("available") time.
"""
import numpy as np
import pandas as pd
from .constants import *
from .flares import detect_flares

WINDOWS_H = (1, 3, 6, 12, 24, 48, 72)
TREND_WINDOWS_H = (3, 6, 12, 24, 48, 72)


def _to_ns(x) -> np.ndarray:
    return pd.DatetimeIndex(x).tz_convert("UTC").tz_localize(None).astype("datetime64[ns]").astype("int64")


def _slope(y: np.ndarray) -> float:
    """Least-squares slope (dex per hour) ignoring NaNs; NaN if < half the points."""
    m = np.isfinite(y)
    if m.sum() < max(3, 0.5 * len(y)):
        return np.nan
    x = np.arange(len(y), dtype=float)[m]
    yy = y[m]
    xc = x - x.mean()
    return float((xc * yy).sum() / (xc * xc).sum())


def hourly_xrs(xrs1m: pd.DataFrame) -> pd.DataFrame:
    """1-min (xrsa, xrsb) on a UTC grid -> hourly summaries, bin (t-1h, t] labelled t."""
    logb = np.log10(xrs1m["xrsb"].clip(lower=XRS_FLOOR))
    loga = np.log10(xrs1m["xrsa"].clip(lower=XRS_FLOOR))
    kw = dict(label="right", closed="right")
    rs = lambda s: s.resample("1h", **kw)
    return pd.DataFrame({
        "logb_mean": rs(logb).mean(),
        "logb_max": rs(logb).max(),
        "logb_min": rs(logb).min(),
        "hard_mean": rs(loga - logb).mean(),       # log10(xrsa/xrsb) = hardness ratio, 0.5-4 A over 1-8 A (log10)
        "coverage": rs(xrs1m["xrsb"].notna().astype(float)).mean(),
    })


def _count_between(sorted_ns, lo_ns, hi_ns):
    return np.searchsorted(sorted_ns, hi_ns, "right") - np.searchsorted(sorted_ns, lo_ns, "right")


def flare_features(index: pd.DatetimeIndex, flares: pd.DataFrame) -> pd.DataFrame:
    t = _to_ns(index)
    cutoff = t - int(CONFIRM_LAG.value)                 # only confirmed peaks
    pk = flares["peak_flux"].to_numpy()
    pt = _to_ns(flares["peak_time"]) if len(flares) else np.array([], dtype="int64")
    c_ns = np.sort(pt[(pk >= C_THRESH) & (pk < M_THRESH)])
    m_ns = np.sort(pt[pk >= M_THRESH])
    H = 3600 * 10**9
    out = pd.DataFrame(index=index)
    for w in (24, 72):
        out[f"n_c_{w}h"] = _count_between(c_ns, cutoff - w * H, cutoff)
        out[f"n_m_{w}h"] = _count_between(m_ns, cutoff - w * H, cutoff)
    pos = np.searchsorted(m_ns, cutoff, "right") - 1
    has = pos >= 0
    hrs = np.where(has, (t - m_ns[np.maximum(pos, 0)]) / H, np.inf) if len(m_ns) else np.full(len(t), np.inf)
    out["hrs_since_m"] = np.minimum(hrs, HOURS_SINCE_M_CAP)
    out["no_m_within_cap"] = (hrs >= HOURS_SINCE_M_CAP)
    out["log_hrs_since_m"] = np.log1p(out["hrs_since_m"])
    return out


_MAG_SCORE = lambda s: (("beta" in s) * 1 + ("gamma" in s) * 1 + ("delta" in s) * 2) if isinstance(s, str) else 0
_MCI = {"A": 1, "H": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6}


def region_features(index: pd.DatetimeIndex, regions: pd.DataFrame) -> pd.DataFrame:
    """regions: one row per region per daily SRS with columns
    issue_time (UTC), area, n_spots, mcintosh, mag_type."""
    cols = ["n_regions", "region_area_total", "region_area_max", "region_spots_total",
            "n_beta_gamma", "n_delta", "mag_score_sum", "mag_score_max", "mcintosh_max"]
    if regions is None or len(regions) == 0:
        return pd.DataFrame(np.nan, index=index, columns=cols)
    r = regions.copy()
    mt = r["mag_type"].astype(str).str.lower()
    r["mag_score"] = mt.map(_MAG_SCORE)
    r["is_bg"] = mt.str.contains("gamma")
    r["is_delta"] = mt.str.contains("delta")
    r["mci"] = r["mcintosh"].astype(str).str[:1].str.upper().map(_MCI).fillna(0)
    g = r.groupby("issue_time")
    agg = pd.DataFrame({
        "n_regions": g.size(),
        "region_area_total": g["area"].sum(),
        "region_area_max": g["area"].max(),
        "region_spots_total": g["n_spots"].sum(),
        "n_beta_gamma": g["is_bg"].sum(),
        "n_delta": g["is_delta"].sum(),
        "mag_score_sum": g["mag_score"].sum(),
        "mag_score_max": g["mag_score"].max(),
        "mcintosh_max": g["mci"].max(),
    }).sort_index().reset_index().rename(columns={"issue_time": "available_time"})
    agg["available_time"] = pd.to_datetime(agg["available_time"], utc=True).astype("datetime64[ns, UTC]")
    left = pd.DataFrame({"time_utc": pd.to_datetime(index, utc=True).astype("datetime64[ns, UTC]")})
    m = pd.merge_asof(left, agg, left_on="time_utc", right_on="available_time",
                      direction="backward", tolerance=SRS_MAX_AGE)
    return m.drop(columns=["time_utc", "available_time"]).set_index(index)


def f107_features(index: pd.DatetimeIndex, f107: pd.DataFrame) -> pd.DataFrame:
    """f107: columns date (UTC midnight), f107, ssn (optional).
    A day's value is treated as available at the END of that UTC day (conservative)."""
    cols = ["f107", "f107_81d_mean", "ssn"]
    if f107 is None or len(f107) == 0:
        return pd.DataFrame(np.nan, index=index, columns=cols)
    d = f107.sort_values("date").copy()
    d["f107_81d_mean"] = d["f107"].rolling(81, min_periods=20).mean()
    if "ssn" not in d:
        d["ssn"] = np.nan
    d["available_time"] = (pd.to_datetime(d["date"], utc=True) + pd.Timedelta(days=1)).astype("datetime64[ns, UTC]")
    left = pd.DataFrame({"time_utc": pd.to_datetime(index, utc=True).astype("datetime64[ns, UTC]")})
    m = pd.merge_asof(left, d[["available_time"] + cols], left_on="time_utc",
                      right_on="available_time", direction="backward",
                      tolerance=pd.Timedelta(days=5))
    return m.drop(columns=["time_utc", "available_time"]).set_index(index)


def prepare_xrs(xrs: pd.DataFrame) -> pd.DataFrame:
    """Make any (live or historical) X-ray frame safe: UTC index, sorted, no duplicates, flux<=0 -> NaN."""
    x = xrs[["xrsa", "xrsb"]].copy()
    idx = pd.DatetimeIndex(x.index)
    x.index = idx.tz_localize("UTC") if idx.tz is None else idx.tz_convert("UTC")
    x = x[~x.index.duplicated(keep="first")].sort_index()
    return x.where(x > 0)


def build_features(xrs1m: pd.DataFrame, regions=None, f107=None, flares=None):
    """xrs1m: cleaned 1-min frame (xrsa, xrsb, UTC index). Returns (features, flares, hourly).
    Pass `flares` only if you already have a flare list; otherwise it is detected."""
    xrs1m = prepare_xrs(xrs1m)
    if flares is None:
        flares = detect_flares(xrs1m["xrsb"])
    h = hourly_xrs(xrs1m)
    f = pd.DataFrame(index=h.index)
    f["logb_last"] = h["logb_mean"]
    f["logb_diff_1h"] = h["logb_mean"].diff()
    for w in WINDOWS_H:
        f[f"logb_max_{w}h"] = h["logb_max"].rolling(w, min_periods=max(1, w // 2)).max()
    f["logb_min_24h"] = h["logb_min"].rolling(24, min_periods=12).min()   # background level
    for w in TREND_WINDOWS_H:
        f[f"logb_trend_{w}h"] = h["logb_mean"].rolling(w, min_periods=max(3, w // 2)).apply(_slope, raw=True)
    f["hardness_1h"] = h["hard_mean"]
    f["hardness_6h"] = h["hard_mean"].rolling(6, min_periods=3).mean()
    f["hardness_24h"] = h["hard_mean"].rolling(24, min_periods=12).mean()
    f["hardness_max_24h"] = h["hard_mean"].rolling(24, min_periods=12).max()
    f = f.join(flare_features(h.index, flares))
    f = f.join(region_features(h.index, regions))
    f = f.join(f107_features(h.index, f107))
    f["coverage"] = h["coverage"]
    return f, flares, h
