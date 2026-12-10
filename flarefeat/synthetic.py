"""Synthetic data for tests and for a no-download smoke run."""
import numpy as np
import pandas as pd


def make_synthetic_xrs(start="2021-01-01", days=60, seed=0, flares_per_day=2.0):
    rng = np.random.default_rng(seed)
    idx = pd.date_range(start, periods=days * 1440, freq="1min", tz="UTC", name="time_utc")
    n = len(idx)
    flux = 10 ** (-7.3 + 0.3 * np.sin(np.arange(n) / (1440 * 9)))
    k = int(days * flares_per_day)
    starts = rng.integers(0, n - 400, k)
    for s, pl in zip(starts, rng.uniform(-6.3, -4.2, k)):
        rise = int(rng.integers(4, 15)); decay = rng.uniform(10, 40)
        t = np.arange(300)
        shape = np.where(t < rise, t / rise, np.exp(-(t - rise) / decay))
        flux[s:s + 300] += 10 ** pl * shape
    flux = flux * 10 ** rng.normal(0, 0.01, n)
    xrsa = np.maximum(flux * 10 ** rng.normal(-1.7, 0.05, n), 1e-9)
    return pd.DataFrame({"xrsa": xrsa, "xrsb": flux}, index=idx)


def make_synthetic_regions(start="2021-01-01", days=60, seed=1):
    rng = np.random.default_rng(seed)
    rows = []
    for d in pd.date_range(start, periods=days, freq="1D", tz="UTC"):
        for rid in range(int(rng.integers(1, 6))):
            rows.append(dict(issue_time=d + pd.Timedelta(minutes=30), region=2700 + rid,
                             area=int(rng.integers(0, 600)), n_spots=int(rng.integers(1, 30)),
                             mcintosh=str(rng.choice(["Axx", "Cso", "Dai", "Ekc", "Fkc"])),
                             mag_type=str(rng.choice(["Alpha", "Beta", "Beta-Gamma", "Beta-Gamma-Delta"]))))
    return pd.DataFrame(rows)


def make_synthetic_f107(start="2021-01-01", days=120, seed=2):
    rng = np.random.default_rng(seed)
    d = pd.date_range(pd.Timestamp(start, tz="UTC") - pd.Timedelta(days=60), periods=days, freq="1D")
    return pd.DataFrame({"date": d, "f107": 80 + 15 * rng.random(len(d)), "ssn": rng.integers(0, 80, len(d))})
