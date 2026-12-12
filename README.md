# FlareCast — 24-Hour Solar Flare Probability Forecaster

Built by **Team Flare Play** for **StarForge 2026 (24-Hour National Hackathon)** at **BMS Institute of Technology and Management (BMSIT), Bengaluru** (**December 12–13, 2026**) — selected among the **Top 21 Software Track teams** out of **6,041 registrations** and **1,861 registered teams** (Track **SW-2: Solar Flare Probability Forecaster**).

## Problem Statement
Intense solar flares (**M-class** and **X-class**) can interfere with radio communications and GPS navigation, while posing serious risks to satellites and electrical power grids. Space-weather forecasters need dependable, day-ahead probability estimates for whether a major flare is likely to occur.

**The Challenge:**
Develop a predictive model that estimates the probability of an **M-class or stronger solar flare within the next 24 hours** using historical X-ray flux and solar activity data, and benchmark its performance against a simple persistence baseline that assumes tomorrow's activity will mirror today's.

**Key Objectives:**
- Construct a clean, chronologically ordered dataset that properly handles the rarity of strong solar flares.
- Evaluate model reliability and skill using **Brier Score**, **Calibration**, and **True Skill Statistic (TSS)**, clearly demonstrating improvement over the baseline.
- Surface the forecasts on a live dashboard displaying real-time X-ray flux, the 24-hour flare probability, and an easy-to-read risk level.

## Our Approach
- **Leakage-Free Time-Series Pipeline:** Aligns multi-channel NOAA GOES X-ray flux (`0.5–4 Å` and `1–8 Å`) onto a strict UTC grid with backward-only rolling features and purged chronological train/validation/test splits.
- **Calibrated Probabilistic ML:** Trains a gradient-boosted model (**LightGBM**) with **Isotonic Calibration** and **SHAP** feature explanations to produce honest, interpretable 24-hour flare probabilities.
- **Live Forecasting System:** Polls live NOAA SWPC feeds every 60 seconds into a local **SQLite** cache, serves calibrated predictions via **FastAPI**, and visualizes live flux, 24-hour probability, and risk tiers on a **Streamlit** dashboard.

## Repository Structure
- `src/data/` — Historical NOAA ingestion, cleaning, target labeling (`y = 1` for M1.0+ in next 24h), and shared feature engineering
- `src/ml/` — Chronological splits, Persistence baseline, LightGBM training, probability calibration, evaluation metrics, and SHAP
- `src/backend/` — 60-second NOAA SWPC poller, UTC deduplication, SQLite outage cache, and FastAPI `/predict` service
- `src/dashboard/` — Live Streamlit dashboard with Plotly flux charts, risk gauge, and SHAP driver breakdown
- `models/` — Serialized model and calibrator artifacts (`.joblib`)
- `data/` — Local raw and processed datasets (gitignored)

## Local Setup (Mac & Windows)
1. Create environment: `python -m venv .venv`
2. Activate on Mac/Linux: `source .venv/bin/activate`
3. Activate on Windows: `.venv\Scripts\activate`
4. Install packages: `pip install -r requirements.txt`

### Run the dashboard

From the repository root, start the Streamlit dashboard:

```bash
streamlit run src/dashboard/app.py
```

The dashboard creates mock forecast data on first run. To use the live API instead, set `FLARECAST_API_URL` to the API base URL before starting Streamlit; the app requests `{FLARECAST_API_URL}/forecast`.