# FlareCast — 24-Hour Solar Flare Probability Forecaster

Built by **Team Flare Play** for **StarForge 2026** (24-Hour National Hackathon) at **BMS Institute of Technology and Management (BMSIT), Bengaluru** (December 12–13, 2026) — selected among the **Top 21 Software Track teams** out of 6,041 registrations and 1,861 registered teams (**Track SW-2: Solar Flare Probability Forecaster**).

## Problem Statement
Intense solar flares (M-class and X-class) can interfere with radio communications and GPS navigation, while posing serious risks to satellites and electrical power grids. Space-weather forecasters need dependable, day-ahead probability estimates for whether a major flare is likely to occur.

**The Challenge:** Develop a predictive model that estimates the probability of an M-class or stronger solar flare within the next 24 hours using historical X-ray flux and solar activity data, and benchmark its performance against a simple persistence baseline that assumes tomorrow's activity will mirror today's.

**Key Objectives:**
- Construct a clean, chronologically ordered dataset that properly handles the rarity of strong solar flares.
- Evaluate model reliability and skill using **Brier Score**, **Calibration**, and **True Skill Statistic (TSS)**, clearly demonstrating improvement over the baseline.
- Surface the forecasts on a live dashboard displaying real-time X-ray flux, the 24-hour flare probability, and an easy-to-read risk level.

## Architecture Flow
```mermaid
flowchart LR
    A[NOAA SWPC Live Feeds\nGOES XRS / SRS / DSD / SWPC Probs] -->|60s Poller + Payload Validation| B[(SQLite WAL Cache\ndata/live_cache.db)]
    B -->|Per-Feed Fallback & <1s Offline Boot| C[Shared flarefeat Pipeline\nclean_satellite -> build_features\n39 Causal Features]
    C --> D[FlarePredictor\nCalibrated LightGBM v2.0\n+ Exact TreeSHAP Drivers]
    D --> E[FastAPI Live Server\nsrc/backend/app.py]
    F[(Historical Storm Replays\nmodels/storm_replays.json)] --> E
    E -->|JSON REST API| G[Live Operator Dashboard\nHTML5 / CSS3 / JS + SVG]
```

## Our Approach
- **Zero-Skew, Leakage-Free Time-Series Pipeline (`flarefeat/`):** Aligns dual-channel NOAA GOES X-ray flux (`0.5–4 Å` and `1–8 Å`), active sunspot regions (SRS), and daily F10.7/SSN indices onto a strict UTC grid with backward-only rolling features, a 24-hour boundary embargo, and verified no-future-leakage tests. Both training and live inference call the exact same feature pipeline.
- **Calibrated Probabilistic ML (`src/ml/`):** Trains a gradient-boosted model (**LightGBM**, `flarecast-lgbm-v2.0`) with **Platt (logit) probability calibration**, a pre-2024 calibrated warning threshold (`0.5828`), and exact **TreeSHAP** log-odds feature explanations.
- **Offline-Resilient Live Backend (`src/backend/`):** Polls 4 live NOAA SWPC feeds every 60 seconds with mid-write JSON validation, per-feed **SQLite (WAL)** fallback (`data/live_cache.db`), `<1s` airplane-mode warm restarts (`data_source: "cached"`), spectral heating telemetry (`xrsa / xrsb`), and **Historical Storm Replay** mode for live demos.
- **Operator-First Live Dashboard (`src/dashboard/`):** Zero-dependency HTML5/CSS3/JS + SVG dashboard with operator risk profiles (`General`, `HF Radio`, `Polar Aviation`, `Satellites`), 48h dual-band X-ray flux chart, plasma heating indicator, TreeSHAP log-odds breakdown, Historical Storm Replay switcher, and 2024 model reliability tab.

## Quickstart (1-Command Demo)
```bash
pip install -r requirements.txt
./run_demo.sh                                 # Mac / Linux (boots FastAPI + opens live dashboard)
```
On Windows (PowerShell):
```powershell
.\run_demo.ps1
```

Or run both servers manually in two terminals:
```bash
uvicorn src.backend.app:app --host 127.0.0.1 --port 8000
python -m http.server 8080
```
Then open `http://127.0.0.1:8080/src/dashboard/?api=http://127.0.0.1:8000`.

Verify the entire pipeline offline (data leakage, ML calibration, live fixture inference, and offline cache fallback):
```bash
pytest -v                                     # 27/27 offline tests passing
```

<details>
<summary><strong>Full Local Environment Setup (Mac, Linux & Windows)</strong></summary>

1. Create environment: `python -m venv .venv`
2. Activate on Mac/Linux: `source .venv/bin/activate`
3. Activate on Windows (PowerShell): `.\.venv\Scripts\Activate.ps1`
4. Install packages: `pip install -r requirements.txt`
</details>

## Live API Endpoints
| Method & Route | Description |
| :--- | :--- |
| `GET /` | Service discovery and list of available API routes. |
| `GET /health` | Server heartbeat, `last_updated_utc`, `data_source` (`live` \| `cached`), `model_status`, `model_version`, per-feed status, and available storm replays. |
| `GET /predict` | Latest calibrated 24h M1.0+ probability, GOES flare class (`current_class`), spectral heating signal (`current_hardness_ratio`, `hardness_change_6h_pct`), risk tier & operator advisories, top 5 TreeSHAP drivers, and NOAA SWPC / persistence benchmarks. Supports `?replay_id=<storm_id>`. |
| `GET /history?hours=24` | Cleaned 1-minute dual-channel GOES X-ray flux history (`xrsb_flux`, `xrsa_flux`) up to 72h. Supports `?replay_id=<storm_id>`. |
| `GET /metrics` | Held-out 2024 test evaluation (`models/metrics.json`): Brier score, BSS, ROC-AUC, PR-AUC, ECE, TSS, 95% block-bootstrap CIs, reliability bins, and global feature importance. |
| `GET /replays` | Catalog of Historical Storm Replay scenarios (including the Oct 3, 2024 X9.0 Solar Cycle 25 superflare) for live demos. |
| `GET /replays/{storm_id}` | Full replay snapshot prediction and hourly timeline for a specific historical storm. |

## 2024 Held-Out Test Performance (`flarecast-lgbm-v2.0`)
Trained strictly on 2018–2023 data (**52,355** hourly rows, 39 features) with a 24-hour embargo and evaluated out-of-sample across all of 2024 (**8,737** hourly rows):

| Metric | FlareCast (Calibrated) | Persistence Baseline | Climatology |
| :--- | :---: | :---: | :---: |
| **Brier Score** *(lower is better)* | **0.1620** `[0.144, 0.183]` | 0.2067 `[0.194, 0.220]` | 0.2582 |
| **Brier Skill Score (vs. Climatology)** | **+0.3727** | +0.1994 | 0.0000 |
| **Brier Skill Score (vs. Persistence)** | **+0.2163** `[+0.144, +0.284]` | 0.0000 | — |
| **ROC-AUC / PR-AUC** | **0.7892 / 0.8887** | 0.6887 / 0.7936 | — |
| **ECE (Calibration Error)** | **0.0393** | 0.1569 | — |
| **TSS (at `0.5828` warning threshold)** | **0.4214** `[0.320, 0.520]` | 0.3774 `[0.264, 0.478]` | — |

## Repository Structure
- `flarefeat/` — Shared NOAA ingestion (`io.py`), cleaning (`cleaning.py`), flare detection (`flares.py`), 39 causal features (`features.py`), labeling (`labels.py`), and hourly contract pipeline (`pipeline.py`)
- `src/ml/` — Chronological splits, Persistence baseline, calibrated LightGBM training (`train_model.py`), evaluation & report generation (`generate_reports.py`), and production `FlarePredictor` + TreeSHAP (`predict.py`)
- `src/backend/` — 60-second NOAA SWPC poller & WAL SQLite cache (`poller.py`), live zero-skew inference (`inference.py`), and FastAPI server (`app.py`)
- `src/dashboard/` — Lightweight HTML5/CSS3/JS + SVG operator dashboard (`index.html`, `app.js`, `styles.css`, `sun-engine.js`)
- `models/` — Serialized model bundle (`flarecast_bundle.joblib`), held-out metrics (`metrics.json`), slide charts (`calibration_curve.png`, `feature_importance.png`, `solar_cycle_surge.png`), and Historical Storm Replays (`storm_replays.json`)
- `tests/` — 27 offline `pytest` checks covering pipeline leakage (`test_pipeline.py`), model calibration (`test_ml.py`), and backend live-fixture & offline-timeout resilience (`test_backend.py`)
- `data/` — Local raw/processed datasets and `live_cache.db` (gitignored)

## Open-Source & Data Credits
- **Space Weather Data:** [NOAA Space Weather Prediction Center (SWPC)](https://www.swpc.noaa.gov/) live GOES XRS, SRS, DSD, and Solar Probabilities feeds; [NOAA NCEI GOES XRS](https://www.ncei.noaa.gov/) science-quality historical archives.
- **Core Stack:** [FastAPI](https://fastapi.tiangolo.com/), [Uvicorn](https://www.uvicorn.org/), [HTTPX](https://www.python-httpx.org/), [LightGBM](https://lightgbm.readthedocs.io/), [scikit-learn](https://scikit-learn.org/), [SciPy](https://scipy.org/), [pandas](https://pandas.pydata.org/), [xarray](https://docs.xarray.dev/), [Matplotlib](https://matplotlib.org/), and [pytest](https://docs.pytest.org/).
