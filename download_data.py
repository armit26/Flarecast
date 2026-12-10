#!/usr/bin/env python
"""Download raw NOAA files into data/raw/. Safe to re-run (skips existing files).
Run this on YOUR machine / Colab - it needs open internet + FTP.

  python download_data.py --goesr 16 18 --years 2018 2024          # GOES-R yearly files (small, start here)
  python download_data.py --legacy 15 --years 2012 2016            # GOES-13/14/15 daily files (many)
  python download_data.py --srs --dsd --years 2018 2024            # sunspot regions + F10.7
  python download_data.py --live                                   # snapshot the 4 live SWPC feeds
"""
import argparse, os, re, time
from concurrent.futures import ThreadPoolExecutor
import requests

NGDC = "https://data.ngdc.noaa.gov/platforms/solar-space-observing-satellites/goes"
NCEI_LEGACY = "https://www.ncei.noaa.gov/data/goes-space-environment-monitor/access/science/xrs"
LIVE = ["https://services.swpc.noaa.gov/json/goes/primary/xrays-1-day.json",
        "https://services.swpc.noaa.gov/json/goes/primary/xrays-7-day.json",
        "https://services.swpc.noaa.gov/json/goes/primary/xray-flares-7-day.json",
        "https://services.swpc.noaa.gov/text/daily-solar-indices.txt"]
DOCS = ["https://data.ngdc.noaa.gov/platforms/solar-space-observing-satellites/goes/goes16/l2/docs/GOES-R_XRS_L2_Data_ReadMe.pdf",
        "https://www.ncei.noaa.gov/data/goes-space-environment-monitor/access/science/xrs/GOES_1-15_XRS_Science-Quality_Data_Readme.pdf"]
S = requests.Session()


def get(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return "skip"
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    try:
        r = S.get(url, timeout=120, stream=True); r.raise_for_status()
        with open(dest + ".part", "wb") as f:
            for c in r.iter_content(1 << 20): f.write(c)
        os.replace(dest + ".part", dest)
        return "ok"
    except Exception as e:
        return f"FAIL {url} ({e})"


def links(url, pattern):
    try:
        r = S.get(url, timeout=60); r.raise_for_status()
    except Exception as e:
        print("  cannot list", url, e); return []
    return sorted(set(m.rsplit("/", 1)[-1] for m in re.findall(r'href="([^"?]+)"', r.text) if re.search(pattern, m.rsplit("/", 1)[-1])))


def run(jobs, workers=8):
    with ThreadPoolExecutor(workers) as ex:
        res = list(ex.map(lambda j: get(*j), jobs))
    bad = [r for r in res if r.startswith("FAIL")]
    print(f"  {len(res)-len(bad)}/{len(res)} ok"); [print("  ", b) for b in bad[:10]]


def goesr(sats, y0, y1, out):
    jobs = []
    for s in sats:
        base = f"{NGDC}/goes{s}/l2/data/xrsf-l2-avg1m_science/"
        for fn in links(base, r"^sci_xrsf-l2-avg1m_g\d\d_y\d{4}_v[\d-]+\.nc$"):
            y = int(re.search(r"_y(\d{4})_", fn).group(1))
            if y0 <= y <= y1: jobs.append((base + fn, f"{out}/goes/{fn}"))
    print("GOES-R yearly files:", len(jobs)); run(jobs, 4)


def legacy(sats, y0, y1, out):
    jobs = []
    for s in sats:
        for y in range(y0, y1 + 1):
            for m in range(1, 13):
                base = f"{NCEI_LEGACY}/goes{s}/xrsf-l2-avg1m_science/{y}/{m:02d}/"
                for fn in links(base, r"^sci_xrsf-l2-avg1m_g\d\d_d\d{8}_.*\.nc$"):
                    jobs.append((base + fn, f"{out}/goes/{fn}"))
    print("GOES legacy daily files:", len(jobs)); run(jobs, 8)


def srs(y0, y1, out):
    """Daily Solar Region Summaries over HTTPS (NGDC): .../solar_region_summaries/YYYY/MM/YYYYMMDDSRS.txt"""
    base = "https://www.ngdc.noaa.gov/stp/space-weather/swpc-products/daily_reports/solar_region_summaries"
    jobs = []
    for y in range(y0, y1 + 1):
        for m in range(1, 13):
            folder = f"{base}/{y}/{m:02d}/"
            for fn in links(folder, r"\d{8}SRS\.txt$"):
                jobs.append((folder + fn, f"{out}/srs/{fn}"))
    print("SRS files:", len(jobs)); run(jobs, 8)


def dsd(y0, y1, out):
    """Daily solar data (F10.7, sunspot number) over HTTPS from NGDC's annual summaries.
    The folder is listed first, so we only fetch files that really exist."""
    base = "https://www.ngdc.noaa.gov/stp/space-weather/swpc-products/annual_reports/daily_solar_indices_summaries/daily_solar_data/"
    jobs = []
    for fn in links(base, r"DSD"):
        m = re.search(r"(\d{4})", fn)
        if m and y0 <= int(m.group(1)) <= y1:
            jobs.append((base + fn, f"{out}/dsd/{fn}"))
    print("DSD files:", len(jobs)); run(jobs, 4)
    if not jobs:
        print("  No DSD files found. F10.7 columns will be empty - the dataset still builds without them.\n"
              "  Open this folder in a browser and tell me what the file names look like:\n  " + base)


def live(out):
    stamp = time.strftime("%Y%m%dT%H%MZ", time.gmtime())
    for u in LIVE:
        print(" ", get(u, f"{out}/live/{stamp}_{os.path.basename(u)}"), u)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/raw")
    ap.add_argument("--years", nargs=2, type=int, default=[2018, 2024], metavar=("START", "END"))
    ap.add_argument("--goesr", nargs="*", type=int, help="e.g. 16 17 18")
    ap.add_argument("--legacy", nargs="*", type=int, help="e.g. 13 14 15 (daily files, many!)")
    ap.add_argument("--srs", action="store_true"); ap.add_argument("--dsd", action="store_true")
    ap.add_argument("--live", action="store_true"); ap.add_argument("--docs", action="store_true")
    a = ap.parse_args(); y0, y1 = a.years
    if a.docs: [print(get(u, f"{a.out}/docs/{os.path.basename(u)}"), u) for u in DOCS]
    if a.goesr: goesr(a.goesr, y0, y1, a.out)
    if a.legacy: legacy(a.legacy, y0, y1, a.out)
    if a.srs: srs(y0, y1, a.out)
    if a.dsd: dsd(y0, y1, a.out)
    if a.live: live(a.out)
