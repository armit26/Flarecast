import numpy as np, pandas as pd, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from flarefeat import *
from flarefeat.cleaning import despike, fill_short_gaps, clean_xrs_channel
from flarefeat.features import hourly_xrs
from flarefeat.labels import flux_max_label
from flarefeat.synthetic import *


def test_unscale():
    df = pd.DataFrame({"xrsa": [0.85e-7], "xrsb": [0.7e-5]})
    out = undo_swpc_scaling(df)
    assert np.isclose(out.xrsb[0], 1e-5) and np.isclose(out.xrsa[0], 1e-7)


def test_despike_removes_glitch_keeps_flare():
    x = make_synthetic_xrs(days=2, flares_per_day=0, seed=3)["xrsb"].copy()
    # real flare: 8-min rise, slow decay
    t = np.arange(120); shape = np.where(t < 8, t / 8, np.exp(-(t - 8) / 25))
    x.iloc[600:720] += 3e-5 * shape
    x.iloc[200] *= 100                       # single-sample glitch
    cleaned = despike(np.log10(x))
    assert np.isnan(cleaned.iloc[200])
    assert np.nanmax(cleaned.iloc[600:720]) > np.log10(2.5e-5)   # flare peak survived


def test_fill_only_short_gaps():
    s = pd.Series(np.linspace(-7, -6, 200)); s.iloc[50:55] = np.nan; s.iloc[100:130] = np.nan
    out, mask = fill_short_gaps(s, max_gap=10)
    assert out.iloc[50:55].notna().all()
    assert out.iloc[100:130].isna().all()
    assert mask.sum() == 5


def test_clean_channel_grid_utc():
    x = make_synthetic_xrs(days=1)["xrsb"]
    x = x.drop(x.index[300:304])
    c, filled = clean_xrs_channel(x)
    assert c.index.tz is not None and c.index.freq is not None
    assert filled.sum() == 4 and c.notna().all()


def test_flare_detection_recovers_big_flares():
    df = make_synthetic_xrs(days=20, seed=5)
    fl = detect_flares(df["xrsb"])
    assert len(fl) > 10
    # every M+ peak should come from a genuinely high-flux minute
    m = fl[fl.peak_flux >= 1e-5]
    assert (df["xrsb"].reindex(m.peak_time).to_numpy() >= 1e-5).all()
    assert flux_to_class(1.2e-5) == "M1.2" and flux_to_class(3.4e-6).startswith("C3")


def test_features_no_future_leakage():
    df = make_synthetic_xrs(days=25, seed=7)
    reg = make_synthetic_regions(days=25); f107 = make_synthetic_f107(days=100)
    full, _, _ = build_features(df, reg, f107)
    rng = np.random.default_rng(0)
    for t in rng.choice(full.index[24 * 4:-24], 8, replace=False):
        trunc, _, _ = build_features(df.loc[:t], reg, f107)      # data after t removed
        a, b = full.loc[t], trunc.loc[t]
        pd.testing.assert_series_equal(a, b, check_names=False, check_exact=False, rtol=1e-9, atol=1e-9)


def test_labels_window_and_coverage():
    idx = pd.date_range("2021-01-01 01:00", periods=72, freq="1h", tz="UTC")
    fl = pd.DataFrame({"peak_time": [pd.Timestamp("2021-01-02 12:30", tz="UTC")], "peak_flux": [2e-5]})
    cov = pd.Series(1.0, index=idx)
    y = make_labels(idx, fl, cov)
    t_hit_first = pd.Timestamp("2021-01-01 12:30", tz="UTC")     # peak is within 24h after t >= this
    assert y[idx > pd.Timestamp("2021-01-02 12:30", tz="UTC")].dropna().eq(0).all()
    assert y[(idx >= pd.Timestamp("2021-01-01 13:00", tz="UTC")) & (idx < pd.Timestamp("2021-01-02 12:30", tz="UTC"))].eq(1).all()
    assert y[idx < pd.Timestamp("2021-01-01 12:30", tz="UTC")].eq(0).all()
    # no claim of "no flare" where the future was unobserved
    cov2 = cov.copy(); cov2.iloc[:] = 0.2
    y2 = make_labels(idx, fl, cov2)
    assert y2[y2.notna()].eq(1).all()


def test_labels_agree_with_flux_max():
    df = make_synthetic_xrs(days=30, seed=11)
    f, fl, h = build_features(df)
    y = make_labels(f.index, fl, f["coverage"])
    chk = flux_max_label(h["logb_max"])
    both = pd.concat([y, chk], axis=1).dropna()
    assert (both.iloc[:, 0] == both.iloc[:, 1]).mean() > 0.97


# ======================= data-contract tests =======================
from flarefeat.pipeline import build_table, validate_contract, summarize, TIME_COL
from flarefeat.cleaning import merge_raw, clean_satellite
from flarefeat.labels import make_flux_labels
from flarefeat.features import region_features, f107_features


def _two_sat_frames(days=20):
    g16 = make_synthetic_xrs(days=days, seed=21)
    g18 = g16 * 1.0                                    # identical values so we can tell who supplied what
    g16 = g16.drop(g16.index[2000:2020])               # 20-min gap in G16 only  -> G18 should fill
    g16 = g16.drop(g16.index[5000:5040])               # 40-min gap in BOTH       -> must stay NaN
    g18 = g18.drop(g18.index[5000 + 20:5040 + 20])     # (index shift after first drop)
    return {16: g16, 18: g18}


def test_g18_fills_g16_gaps_and_long_outage_stays_nan():
    frames = _two_sat_frames()
    m = merge_raw(frames, priority=(16, 18))
    gap_times = frames[18].index.difference(frames[16].index)
    assert (m.loc[gap_times, "sat"] == 18).all()                   # G18 only where G16 missing
    assert (m.loc[m.index.difference(gap_times), "sat"].dropna() == 16).all()
    clean = clean_satellite(m[["xrsa", "xrsb"]])
    full_idx = make_synthetic_xrs(days=20, seed=21).index
    double_gap = full_idx[5020:5060]                      # 40 min missing in BOTH satellites
    assert m.loc[double_gap, "xrsb"].isna().all()
    assert clean.loc[double_gap, "xrsb"].isna().all()     # > 30 min: stays NaN, no flat line invented
    assert clean.loc[full_idx[2000:2020], "xrsb"].notna().all()   # filled with real G18 values


def test_gap_rule_30_minutes():
    s = pd.Series(np.linspace(-7, -6, 300))
    s.iloc[50:80] = np.nan      # 30 min -> filled
    s.iloc[150:181] = np.nan    # 31 min -> stays NaN
    out, _ = fill_short_gaps(s)  # default limit from constants
    assert out.iloc[50:80].notna().all()
    assert out.iloc[150:181].isna().all()


def test_nonpositive_and_flagged_removed():
    df = make_synthetic_xrs(days=2, seed=2)
    df.iloc[100, 1] = 0.0
    df.iloc[101, 1] = -5.0
    m = merge_raw({16: df})
    assert np.isnan(m["xrsb"].iloc[100]) and np.isnan(m["xrsb"].iloc[101])


def test_table_contract_and_parquet_roundtrip(tmp_path):
    frames = _two_sat_frames(days=25)
    reg, f107 = make_synthetic_regions(days=25), make_synthetic_f107(days=120)
    table, xrs, fl = build_table(frames, reg, f107)
    validate_contract(table)
    idx = table.index
    assert idx.is_monotonic_increasing and idx.is_unique and idx.tz is not None
    assert (idx.to_series().diff().dropna() == pd.Timedelta(hours=1)).all()
    # final 24h dropped: last row's future window (t, t+24h] must still lie inside the data
    assert idx[-1] + pd.Timedelta(hours=24) <= xrs.index[-1] + pd.Timedelta(minutes=1)
    p = tmp_path / "flare_dataset.parquet"
    table.reset_index().to_parquet(p, index=False)
    back = pd.read_parquet(p)
    assert TIME_COL in back.columns and str(back[TIME_COL].dt.tz) == "UTC"
    assert "y" in back.columns and back["y"].isin([0.0, 1.0]).sum() > 0
    s = summarize(back)
    assert "positive class rate" in s and "missing-value %" in s


def test_label_window_excludes_t_itself():
    idx = pd.date_range("2021-01-01", periods=5 * 1440, freq="1min", tz="UTC")
    flux = pd.Series(1e-7, index=idx)
    t0 = pd.Timestamp("2021-01-02 12:00", tz="UTC")
    flux[t0 - pd.Timedelta(minutes=20): t0] = 5e-5          # M-class, last high minute is exactly t0
    df = pd.DataFrame({"xrsa": flux * 0.01, "xrsb": flux})
    h = hourly_xrs(df)
    y = make_flux_labels(h["logb_max"], h["coverage"], min_cov=0)
    assert y[t0] == 0.0                                           # t itself is NOT in (t, t+24h]
    assert y[t0 - pd.Timedelta(hours=1)] == 1.0                   # the hour before sees it in its window
    assert y[t0 - pd.Timedelta(hours=24)] == 1.0                  # 24h before: peak at t+24h is included
    assert y[t0 - pd.Timedelta(hours=25)] == 0.0                  # 25h before: outside the window


def test_labels_ignore_data_at_or_before_t():
    df = make_synthetic_xrs(days=12, seed=31)
    h = hourly_xrs(df)
    y_full = make_flux_labels(h["logb_max"], h["coverage"])
    t = h.index[150]
    df2 = df.copy()
    df2.loc[:t, "xrsb"] = 1e-4 * np.random.default_rng(0).random((df2.index <= t).sum()) + 1e-4   # wreck the past
    h2 = hourly_xrs(df2)
    y2 = make_flux_labels(h2["logb_max"], h2["coverage"])
    assert y_full[t] == y2[t]


def test_build_features_on_minimal_live_frame():
    live = make_synthetic_xrs(days=3, seed=41)[["xrsa", "xrsb"]]       # nothing but flux, like the SWPC feed
    live.index = live.index.tz_convert("UTC")
    f, fl, h = build_features(live)                                     # no regions, no f107
    assert len(f) > 48 and f.index.tz is not None
    for c in ("logb_max_24h", "logb_trend_6h", "hardness_1h", "n_m_24h", "hrs_since_m", "n_regions", "f107"):
        assert c in f.columns
    assert f["logb_max_24h"].iloc[-1] == f["logb_max_24h"].iloc[-1]    # last row computed (not NaN)
    assert f[["n_regions", "f107"]].isna().all().all()                 # missing context is NaN, not an error
    # also tolerates a tz-naive index (raw JSON parsing)
    naive = live.copy(); naive.index = naive.index.tz_localize(None)
    f2, _, _ = build_features(naive)
    assert len(f2) == len(f)


def test_daily_products_are_lagged_by_availability():
    idx = pd.date_range("2021-01-05", periods=72, freq="1h", tz="UTC")
    reg = pd.DataFrame({"issue_time": [pd.Timestamp("2021-01-06 00:30", tz="UTC")], "region": [1],
                        "area": [100], "n_spots": [5], "mcintosh": ["Dai"], "mag_type": ["Beta"]})
    r = region_features(idx, reg)
    assert r.loc[pd.Timestamp("2021-01-06 00:00", tz="UTC"), "n_regions"] != 1       # before issue time -> unseen
    assert np.isnan(r.loc[pd.Timestamp("2021-01-06 00:00", tz="UTC"), "n_regions"])
    assert r.loc[pd.Timestamp("2021-01-06 01:00", tz="UTC"), "n_regions"] == 1       # after issue time -> visible
    f = pd.DataFrame({"date": [pd.Timestamp("2021-01-06", tz="UTC")], "f107": [999.0], "ssn": [1.0]})
    ff = f107_features(idx, f)
    assert np.isnan(ff.loc[pd.Timestamp("2021-01-06 23:00", tz="UTC"), "f107"])      # same UTC day -> unseen
    assert ff.loc[pd.Timestamp("2021-01-07 00:00", tz="UTC"), "f107"] == 999.0       # next day -> visible
