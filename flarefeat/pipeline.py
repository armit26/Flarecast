"""Raw per-satellite frames -> the contract table (one row per UTC hour)."""
import numpy as np
import pandas as pd
from .constants import *
from .cleaning import merge_raw, clean_satellite
from .features import build_features
from .labels import make_flux_labels

TIME_COL = "timestamp_utc"
WARMUP_H = 72          # first rows lack a full 72h history


def build_table(per_sat: dict, regions=None, f107=None, priority=(16, 18),
                min_future_cov=MIN_FUTURE_COVERAGE):
    """Returns (table indexed by timestamp_utc, clean_1min_xrs, flares).

    Order matters: merge raw satellites (G16 primary, G18 fills) -> drop spikes ->
    fill gaps <= 30 min only -> hourly features (backward-looking) -> future-window label.
    """
    merged = merge_raw(per_sat, priority)
    xrs = clean_satellite(merged[["xrsa", "xrsb"]]).join(merged["sat"])
    feats, flares, hourly = build_features(xrs, regions, f107)
    table = feats.copy()
    table["y"] = make_flux_labels(hourly["logb_max"], hourly["coverage"], min_cov=min_future_cov)
    table = table.iloc[WARMUP_H:]                 # drop warm-up (incomplete 72h history)
    table = table.iloc[:-HORIZON_H]               # drop final 24h: future window incomplete
    table.index.name = TIME_COL
    validate_contract(table)
    return table, xrs, flares


def validate_contract(table: pd.DataFrame) -> None:
    idx = table.index
    assert idx.name == TIME_COL, f"index must be named {TIME_COL}"
    assert idx.tz is not None and str(idx.tz) == "UTC", "timestamps must be tz-aware UTC"
    assert idx.is_unique, "duplicate timestamps"
    assert idx.is_monotonic_increasing, "timestamps not ascending"
    d = idx.to_series().diff().dropna()
    assert (d == pd.Timedelta(hours=1)).all(), "grid is not uniform 1-hour"
    assert set(table["y"].dropna().unique()) <= {0.0, 1.0}, "y must be 0/1/NaN"


def summarize(table: pd.DataFrame) -> str:
    t = table.reset_index() if table.index.name == TIME_COL else table
    lab = t["y"].notna().sum()
    miss = (t.isna().mean() * 100).round(2)
    lines = [f"rows: {len(t):,}",
             f"date range (UTC): {t[TIME_COL].min()} -> {t[TIME_COL].max()}",
             f"columns ({len(t.columns)}): {list(t.columns)}",
             f"positive class rate: {(t['y'] == 1).sum() / max(lab, 1) * 100:.2f}% of {lab:,} labelled rows "
             f"({(t['y'] == 1).sum():,} positives; {len(t) - lab:,} rows unlabelled/NaN)",
             "missing-value % per column:"]
    lines += [f"  {c:<22s}{v:6.2f}" for c, v in miss.sort_values(ascending=False).items()]
    return "\n".join(lines)
