#!/usr/bin/env python
"""Raw NOAA files -> data/processed/flare_dataset.parquet (the data contract).

  python build_dataset.py                          # reads data/raw, writes data/processed/flare_dataset.parquet
  python build_dataset.py --synthetic              # smoke test, no downloads
Optional: --priority 16 18   --min-future-coverage 0  (literal "else 0" labels)   --extras (also dump 1-min flux + flares)
"""
import argparse, os
import pandas as pd
from flarefeat import io as fio
from flarefeat.pipeline import build_table, summarize, TIME_COL
from flarefeat.synthetic import make_synthetic_xrs, make_synthetic_regions, make_synthetic_f107


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="data/raw")
    ap.add_argument("--out", default="data/processed/flare_dataset.parquet")
    ap.add_argument("--synthetic", action="store_true")
    ap.add_argument("--priority", nargs="+", type=int, default=[16, 18])
    ap.add_argument("--min-future-coverage", type=float, default=0.7)
    ap.add_argument("--no-flag-mask", action="store_true")
    ap.add_argument("--extras", action="store_true")
    a = ap.parse_args()

    if a.synthetic:
        per_sat = {16: make_synthetic_xrs(days=90)}
        regions, f107 = make_synthetic_regions(days=90), make_synthetic_f107(days=200)
    else:
        per_sat = fio.load_all_xrs(os.path.join(a.raw, "goes"), mask_flags=not a.no_flag_mask)
        regions = fio.load_srs_dir(os.path.join(a.raw, "srs"))
        f107 = fio.load_dsd_dir(os.path.join(a.raw, "dsd"))
    assert per_sat, f"no XRS .nc files found in {a.raw}/goes - run download_data.py first"
    missing = [s for s in a.priority if s not in per_sat]
    if missing:
        print(f"WARNING: satellites {missing} not found; have {sorted(per_sat)}")
    print(f"regions rows: {len(regions)} | f107 rows: {len(f107)} (empty = those columns will be NaN)")

    table, xrs, flares = build_table(per_sat, regions, f107, tuple(a.priority), a.min_future_coverage)

    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    table.reset_index().to_parquet(a.out, engine="pyarrow", compression="zstd", index=False)
    if a.extras:
        d = os.path.dirname(a.out)
        xrs.reset_index().to_parquet(os.path.join(d, "xrs_1min.parquet"), index=False)
        flares.to_parquet(os.path.join(d, "flares.parquet"), index=False)

    back = pd.read_parquet(a.out)
    assert str(back[TIME_COL].dt.tz) == "UTC"
    print(f"\nwrote {a.out}\n")
    print(summarize(back))


if __name__ == "__main__":
    main()
