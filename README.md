# FlareCast — 24-Hour Solar Flare Probability Forecaster

Built by *Team Flare Play* for *StarForge 2026* (24-Hour National Hackathon) at *BMS Institute of Technology and Management (BMSIT), Bengaluru* (December 12–13, 2026) — selected among the *Top 21 Software Track teams* out of 6,041 registrations and 1,861 registered teams (*Track SW-2: Solar Flare Probability Forecaster*).

## Problem Statement
Intense solar flares (M-class and X-class) can interfere with radio communications and GPS navigation, while posing serious risks to satellites and electrical power grids. Because flare X-rays reach Earth at light speed in just *8 minutes*, real-time detection leaves zero reaction time. Space-weather operators need dependable, calibrated 24-hour probability estimates to act ahead of eruptions.

*The Challenge:* Develop a predictive model that estimates the probability of an M-class or stronger solar flare within the next 24 hours using historical X-ray flux and solar activity data, and benchmark its performance against a simple persistence baseline that assumes tomorrow's activity will mirror today's.

*Key Objectives:*
- Construct a clean, chronologically ordered dataset that properly handles the rarity of strong solar flares without probability distortion.
- Evaluate model reliability and skill using *Brier Score, **Calibration (ECE), and **True Skill Statistic (TSS)*, clearly demonstrating improvement over the baseline.
- Surface the forecasts on a live dashboard displaying real-time X-ray flux, the 24-hour flare probability, explainable risk drivers, and an easy-to-read operational risk level.

## Architecture Flow

```mermaid
flowchart LR
    A["NOAA SWPC Live Feeds<br/>GOES XRS / SRS / DSD / SWPC Probs"] -->|"60s Poller + Payload Validation"| B[("SQLite WAL Cache<br/>data/live_cache.db")]
    B -->|"Per-Feed Fallback & Sub-1s Offline Boot"| C["Shared flarefeat Pipeline<br/>0.7x Scale Fix → build_features<br/>39 Causal Features"]
    C --> D["FlarePredictor<br/>Calibrated LightGBM v2.0<br/>+ Exact TreeSHAP Drivers"]
    D --> E["FastAPI Live Server<br/>src/backend/app.py"]
    F[("Historical Storm Replays<br/>models/storm_replays.json")] --> E
    E -->|"JSON REST API + /simulate"| G["Live Operator Dashboard<br/>React 19 / Tailwind v4<br/>Vite Static Bundle + SVG/Canvas"]
```

## Our Approach
- *Zero-Skew, Leakage-Free Time-Series Pipeline (flarefeat/):* Aligns dual-channel NOAA GOES X-ray flux (0.5–4 Å and 1–8 Å), active sunspot regions (SRS), and daily F10.7/SSN indices onto a strict UTC grid while removing legacy *0.7× GOES-R scaling offsets*. Computes 39 backward-only causal features with a 24-hour train/test embargo and verified no-future-leakage tests. Both training and live inference call the exact same module.
- *Calibrated Probabilistic ML (src/ml/):* Trains an unweighted gradient-boosted model (*LightGBM, flarecast-lgbm-v2.0)—avoiding SMOTE probability distortion—paired with **Platt (logit) calibration* (LogisticRegression), a pre-2024 warning threshold (0.5828), and exact *TreeSHAP* log-odds feature explanations inside a *306 KB* CPU-only bundle (<20 ms inference).
- *Offline-Resilient Live Backend (src/backend/):* Polls 4 live NOAA SWPC feeds every 60 seconds with mid-write JSON validation, per-feed *SQLite (WAL)* fallback (data/live_cache.db), <1s airplane-mode warm restarts (data_source: "cached"), spectral heating telemetry (xrsa / xrsb), *Historical Storm Replay* mode, and live *What-If simulation* endpoints.
- *Operator-First Live Dashboard (src/dashboard/):* Rebuilt in *React 19 + Tailwind CSS v4* (compiled via *Vite* into a static bundle requiring no Node runtime for demos) with SVG + Canvas visualizations, operator risk profiles (General, HF Radio, Polar Aviation, Satellites), 48h dual-band X-ray flux chart, plasma heating indicator, TreeSHAP log-odds breakdown, *2024 Storm Replay* switcher, *What-If Physics Lab, and an interactive **Cost-Loss Explorer*.

## Quickstart (1-Command Demo)
bash
pip install -r requirements.txt
./run_demo.sh                                 # Mac / Linux (boots FastAPI + opens live dashboard)

On Windows (PowerShell):
powershell
.\run_demo.ps1


Or run both servers manually in two terminals:
bash
uvicorn src.backend.app:app --host 127.0.0.1 --port 8000
python -m http.server 8080

Then open http://127.0.0.1:8080/src/dashboard/?api=http://127.0.0.1:8000.

Verify the entire pipeline offline (data leakage, ML calibration, live fixture inference, simulation endpoints, and offline cache fallback):
bash
pytest -v                                     # 33/33 offline tests passing


<details>
<summary><strong>Full Local Environment Setup (Mac, Linux & Windows)</strong></summary>

1. Create environment: python -m venv .venv
2. Activate on Mac/Linux: source .venv/bin/activate
3. Activate on Windows (PowerShell): .\.venv\Scripts\Activate.ps1
4. Install packages: pip install -r requirements.txt
</details>

## Live API Endpoints
| Method & Route | Description |
| :--- | :--- |
| GET / | Service discovery and list of available API routes. |
| GET /health | Server heartbeat, last_updated_utc, data_source (live \| cached), model_status, model_version, per-feed status, and available storm replays. |
| GET /predict | Latest calibrated 24h M1.0+ probability, GOES flare class (current_class), spectral heating signal (current_hardness_ratio, hardness_change_6h_pct), risk tier & operator advisories, top 5 TreeSHAP drivers, and NOAA SWPC / persistence benchmarks. Supports ?replay_id=<storm_id>. |
| GET /history?hours=24 | Cleaned 1-minute dual-channel GOES X-ray flux history (xrsb_flux, xrsa_flux) up to 72h. Supports ?replay_id=<storm_id>. |
| GET /metrics | Held-out 2024 test evaluation (models/metrics.json): Brier score, BSS, ROC-AUC, PR-AUC, ECE, TSS, 95% block-bootstrap CIs, reliability bins, and global feature importance. |
| GET /replays | Catalog of Historical Storm Replay scenarios (including the Oct 3, 2024 X9.0 Solar Cycle 25 superflare) for live demos. |
| GET /replays/{storm_id} | Full replay snapshot prediction and hourly timeline for a specific historical storm. |
| GET /simulate/defaults | Baseline solar parameters and preset flare scenarios for the interactive What-If Physics Lab. |
| POST /simulate | Runs real-time <20 ms calibrated LightGBM inference and exact TreeSHAP breakdowns on custom user-adjusted solar conditions. |

## 2024 Held-Out Test Performance (flarecast-lgbm-v2.0)
Trained strictly on 2018–2023 data (*52,355* hourly rows, 39 features) with a 24-hour embargo and evaluated out-of-sample across all of 2024 (*8,737* hourly rows):

| Metric | FlareCast (Calibrated) | Persistence Baseline | Climatology |
| :--- | :---: | :---: | :---: |
| *Brier Score* (lower is better) | *0.1620* [0.144, 0.183] | 0.2067 [0.194, 0.220] | 0.2582 |
| *Brier Skill Score (vs. Climatology)* | *+0.3727* | +0.1994 | 0.0000 |
| *Brier Skill Score (vs. Persistence)* | *+0.2163* [+0.144, +0.284] | 0.0000 | — |
| *ROC-AUC / PR-AUC* | *0.7892 / 0.8887* | 0.6887 / 0.7936 | — |
| *ECE (Calibration Error)* | *0.0393* | 0.1569 | — |
| *TSS (at 0.5828 warning threshold)* | *0.4214* [0.320, 0.520] | 0.3774 [0.264, 0.478] | — |

## Repository Structure
- flarefeat/ — Shared NOAA ingestion (io.py), cleaning & 0.7× scaling harmonization (cleaning.py), flare detection (flares.py), 39 causal features (features.py), labeling (labels.py), and hourly contract pipeline (pipeline.py)
- src/ml/ — Chronological splits, Persistence baseline, calibrated LightGBM training (train_model.py), evaluation & report generation (generate_reports.py), and production FlarePredictor + TreeSHAP (predict.py)
- src/backend/ — 60-second NOAA SWPC poller & WAL SQLite cache (poller.py), live zero-skew inference (inference.py), What-If simulator, and FastAPI server (app.py)
- src/dashboard/ — Compiled static *React 19 + Tailwind CSS v4 (Vite)* + SVG/Canvas operator dashboard (live forecast, 2024 storm replays, What-If Physics Lab, and Cost-Loss Explorer)
- models/ — Serialized 306 KB model bundle (flarecast_bundle.joblib), held-out metrics (metrics.json), validation charts (calibration_curve.png, feature_importance.png, solar_cycle_surge.png), and Historical Storm Replays (storm_replays.json)
- tests/ — 33 offline pytest checks covering pipeline leakage (test_pipeline.py), model calibration (test_ml.py), backend live-fixture & offline-timeout resilience (test_backend.py), and What-If simulation endpoints
- data/ — Local raw/processed datasets and live_cache.db (gitignored)

## Open-Source & Data Credits
- *Space Weather Data:* [NOAA Space Weather Prediction Center (SWPC)](https://www.swpc.noaa.gov/) live GOES XRS, SRS, DSD, and Solar Probabilities feeds; [NOAA NCEI GOES XRS](https://www.ncei.noaa.gov/) science-quality historical archives.
- *Core Stack:* [FastAPI](https://fastapi.tiangolo.com/), [Uvicorn](https://www.uvicorn.org/), [HTTPX](https://www.python-httpx.org/), [LightGBM](https://lightgbm.readthedocs.io/), [scikit-learn](https://scikit-learn.org/), [SciPy](https://scipy.org/), [pandas](https://pandas.pydata.org/), [xarray](https://docs.xarray.dev/), [Matplotlib](https://matplotlib.org/), [React 19](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/), [Vite](https://vite.dev/), and [pytest](https://docs.pytest.org/).
