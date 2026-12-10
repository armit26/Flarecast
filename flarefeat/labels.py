"""Hourly target: y=1 if an M1.0+ flare PEAKS in (t, t+24h]."""
import numpy as np
import pandas as pd
from .constants import *


def make_labels(index: pd.DatetimeIndex, flares: pd.DataFrame, coverage: pd.Series,
                horizon_h=HORIZON_H, m_thresh=M_THRESH, min_cov=MIN_FUTURE_COVERAGE) -> pd.Series:
    """
    index    : hourly UTC timestamps t (feature time)
    flares   : DataFrame with peak_time, peak_flux (TRUE flux)
    coverage : hourly fraction of valid 1-min flux (same index; bin (t-1h, t])
    Returns float Series: 1.0, 0.0, or NaN when the future window was too poorly
    observed to claim "no flare" (we only trust a 0 if >= min_cov of the window has data).
    """
    m = flares.loc[flares["peak_flux"] >= m_thresh, "peak_time"]
    m_ns = np.sort(pd.DatetimeIndex(m).tz_convert("UTC").tz_localize(None).astype("datetime64[ns]").astype("int64"))
    t_ns = index.tz_convert("UTC").tz_localize(None).astype("datetime64[ns]").astype("int64")
    pos = np.searchsorted(m_ns, t_ns, side="right")            # first peak strictly after t
    nxt = np.where(pos < len(m_ns), m_ns[np.minimum(pos, max(len(m_ns) - 1, 0))] if len(m_ns) else 0, np.iinfo("int64").max)
    if len(m_ns) == 0:
        nxt = np.full(len(t_ns), np.iinfo("int64").max)
    hit = nxt <= t_ns + int(horizon_h * 3600 * 1e9)

    cov = coverage.reindex(index)
    future_cov = cov.rolling(horizon_h).mean().shift(-horizon_h)   # mean coverage over t+1..t+24h
    y = pd.Series(np.where(hit, 1.0, 0.0), index=index, name="y")
    y[(~hit) & ~(future_cov >= min_cov).to_numpy()] = np.nan
    return y


def flux_max_label(h_logb_max: pd.Series, horizon_h=HORIZON_H, m_thresh=M_THRESH) -> pd.Series:
    """Independent cross-check: did max hourly xrsb in (t, t+24h] reach M1.0?"""
    rev = h_logb_max[::-1].rolling(horizon_h, min_periods=1).max()[::-1].shift(-1)
    return (rev >= np.log10(m_thresh)).astype(float).where(rev.notna())


def make_flux_labels(logb_max: pd.Series, coverage: pd.Series, horizon_h=HORIZON_H,
                     m_thresh=M_THRESH, min_cov=MIN_FUTURE_COVERAGE) -> pd.Series:
    """Contract label: y(t)=1 if max xrsb over the STRICTLY future window (t, t+24h] >= 1e-5.

    logb_max / coverage are hourly, right-labelled (bin t = minutes in (t-1h, t]), so
    the bins t+1h .. t+24h are exactly (t, t+24h]; the bin holding timestamp t itself is never used.
    y = 0 only if the future window was observed (>= min_cov of its minutes valid). Otherwise NaN,
    so an outage is never mislabelled as "no flare". Set min_cov=0 for the literal "else 0" rule.
    The final `horizon_h` rows have an incomplete future window: callers must drop them.
    """
    fmax = logb_max[::-1].rolling(horizon_h, min_periods=1).max()[::-1].shift(-1)
    fcov = coverage.rolling(horizon_h).mean().shift(-horizon_h)
    hit = fmax >= np.log10(m_thresh)
    y = pd.Series(np.where(hit, 1.0, 0.0), index=logb_max.index, name="y")
    y[(~hit.to_numpy()) & ~(fcov >= min_cov).to_numpy()] = np.nan
    return y
