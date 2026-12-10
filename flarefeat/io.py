"""Readers for the raw NOAA files. Each returns plain DataFrames with UTC times."""
import re, glob, os
import numpy as np
import pandas as pd
from .cleaning import undo_swpc_scaling


def _first(ds, names):
    for n in names:
        if n in ds:
            return ds[n].values.astype("float64")
    raise KeyError(f"none of {names} in {list(ds.variables)}")


def load_xrs_nc(path: str, mask_flags: bool = True):
    """NCEI/NGDC XRS avg1m NetCDF -> (sat_number, DataFrame[xrsa, xrsb] in TRUE W/m^2).

    - `sci_*` science-quality files (GOES-R and reprocessed GOES 8-15) are already unscaled.
    - Anything else from GOES <= 15 is assumed to be on the SWPC-scaled convention and
      is unscaled here (xrsb/0.7, xrsa/0.85). Check the file's README if unsure.
    - Rows with a non-zero quality flag are masked (set mask_flags=False to keep them).
    """
    import xarray as xr
    base = os.path.basename(path)
    sat = int(re.search(r"_g(\d{2})_", base).group(1))
    ds = xr.open_dataset(path)
    try:
        t = pd.to_datetime(ds["time"].values, utc=True)
        a = _first(ds, ["xrsa_flux", "a_flux", "xrsa"])
        b = _first(ds, ["xrsb_flux", "b_flux", "xrsb"])
        if mask_flags:
            for arr, name in ((a, "xrsa_flag"), (b, "xrsb_flag")):
                if name in ds:
                    bad = ~np.isfinite(ds[name].values.astype("float64")) | (ds[name].values != 0)
                    arr[bad] = np.nan
    finally:
        ds.close()
    df = pd.DataFrame({"xrsa": a, "xrsb": b}, index=pd.DatetimeIndex(t, name="time_utc"))
    df = df.where(df > 0)
    if sat <= 15 and not base.startswith("sci_"):
        df = undo_swpc_scaling(df)
    return sat, df


def load_all_xrs(raw_dir: str, mask_flags=True) -> dict:
    """Read every *.nc under raw_dir; concatenate files of the same satellite."""
    per_sat = {}
    for p in sorted(glob.glob(os.path.join(raw_dir, "**", "*.nc"), recursive=True)):
        if "avg1m" not in os.path.basename(p):
            continue
        # skip mission-length files if yearly files for the same sat are present (avoid duplicates)
        sat, df = load_xrs_nc(p, mask_flags)
        per_sat.setdefault(sat, []).append(df)
    return {s: pd.concat(v).sort_index().pipe(lambda d: d[~d.index.duplicated()]) for s, v in per_sat.items()}


# ---------------- SWPC live JSON (same schema as the historical frames) ----------------
def load_swpc_xrays_json(src: str) -> pd.DataFrame:
    """xrays-1-day.json / xrays-7-day.json (URL or file) -> DataFrame[xrsa, xrsb] on UTC index.
    Short channel energy='0.05-0.4nm' (0.5-4 A) -> xrsa; long '0.1-0.8nm' (1-8 A) -> xrsb."""
    d = pd.read_json(src)
    d["time_utc"] = pd.to_datetime(d["time_tag"], utc=True)
    d["ch"] = np.where(d["energy"].astype(str).str.startswith("0.05"), "xrsa", "xrsb")
    w = d.pivot_table(index="time_utc", columns="ch", values="flux", aggfunc="first")
    return w[["xrsa", "xrsb"]].sort_index()


# ---------------- SRS (Solar Region Summary) ----------------
_ISSUED = re.compile(r":Issued:\s+(\d{4})\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})")
_ROW = re.compile(r"^\s*(\d{4})\s+([NS]\d{2}[EW]\d{2})\s+(\d+)\s+(\d{3,4})\s+([A-Za-z]{3})\s+(\d+)\s+(\d+)\s+(\S+)")


def parse_srs_text(text: str) -> pd.DataFrame:
    """Parse section I ('Regions with Sunspots') of one SRS text file."""
    m = _ISSUED.search(text)
    if not m:
        return pd.DataFrame()
    issue = pd.to_datetime(f"{m.group(1)} {m.group(2)} {m.group(3)} {m.group(4)}", format="%Y %b %d %H%M", utc=True)
    rows, in_sec = [], False
    for line in text.splitlines():
        if line.startswith("I.") and "Regions with Sunspots" in line:
            in_sec = True; continue
        if in_sec and re.match(r"^(IA\.|II\.)", line):
            break
        if in_sec:
            r = _ROW.match(line)
            if r:
                rows.append(dict(issue_time=issue, region=int(r.group(1)), location=r.group(2),
                                 area=int(r.group(4)), mcintosh=r.group(5), n_spots=int(r.group(7)),
                                 mag_type=r.group(8)))
    return pd.DataFrame(rows)


def load_srs_dir(raw_dir: str) -> pd.DataFrame:
    frames = []
    for p in sorted(glob.glob(os.path.join(raw_dir, "**", "*SRS.txt"), recursive=True)):
        with open(p, errors="ignore") as fh:
            f = parse_srs_text(fh.read())
        if len(f):
            frames.append(f)
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(
        columns=["issue_time", "region", "location", "area", "mcintosh", "n_spots", "mag_type"])


# ---------------- Daily solar data (F10.7) ----------------
def parse_dsd_text(text: str) -> pd.DataFrame:
    """Parse a *_DSD.txt (daily solar data). Row layout:
    YYYY MM DD  F10.7  SESC_SSN  AREA  NEW  STANFORD_FIELD  XRAY_BKGD  ... flare counts"""
    rows = []
    for line in text.splitlines():
        if not line.strip() or line[0] in ":#":
            continue
        p = line.split()
        if len(p) >= 6 and re.fullmatch(r"\d{4}", p[0]) and re.fullmatch(r"\d{1,2}", p[1]) and re.fullmatch(r"\d{1,2}", p[2]):
            try:
                f107, ssn, area = float(p[3]), float(p[4]), float(p[5])
            except ValueError:
                continue
            rows.append(dict(date=pd.Timestamp(int(p[0]), int(p[1]), int(p[2]), tz="UTC"),
                             f107=np.nan if f107 <= 0 else f107,
                             ssn=np.nan if ssn < 0 else ssn, spot_area=np.nan if area < 0 else area))
    return pd.DataFrame(rows)


def load_dsd_dir(raw_dir: str) -> pd.DataFrame:
    frames = []
    for p in sorted(glob.glob(os.path.join(raw_dir, "**", "*DSD.txt"), recursive=True)):
        with open(p, errors="ignore") as fh:
            f = parse_dsd_text(fh.read())
        if len(f):
            frames.append(f)
    if not frames:
        return pd.DataFrame(columns=["date", "f107", "ssn", "spot_area"])
    return pd.concat(frames).drop_duplicates("date").sort_values("date").reset_index(drop=True)
