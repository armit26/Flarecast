"""Automated verification tests for FlareCast ML artifacts and live inference."""
import json
from pathlib import Path

import numpy as np
import pandas as pd

from src.ml.predict import FlarePredictor


def test_artifacts_exist():
    for p in [
        "models/flarecast_bundle.joblib",
        "models/metrics.json",
        "models/storm_replays.json",
        "models/calibration_curve.png",
    ]:
        assert Path(p).exists(), f"Missing artifact: {p}"


def test_predictor_handles_partial_and_missing_features():
    predictor = FlarePredictor("models/flarecast_bundle.joblib")
    # Simulate live NOAA outage where sunspot SRS fields are missing (NaN)
    sample = {
        "logb_last": -4.6,
        "logb_max_1h": -4.5,
        "logb_max_24h": -4.2,
        "n_m_24h": 2,
        "n_regions": np.nan,
        "region_area_total": np.nan,
    }
    res = predictor.predict_row(sample, top_k=5)
    assert 0.0 <= res["probability_24h"] <= 1.0
    assert res["risk_level"] in {"LOW", "MODERATE", "HIGH", "SEVERE"}
    assert len(res["top_drivers"]) == 5
    assert set(res["advisories"].keys()) == {"hf_radio_aviation", "leo_satellites", "power_grids_gnss"}


def test_model_beats_baselines_and_is_well_calibrated():
    metrics = json.loads(Path("models/metrics.json").read_text())
    ev = metrics["test_2024_evaluation"]
    cal = ev["flarecast_calibrated"]
    pers = ev["persistence_probabilistic"]

    assert cal["brier_score"] < pers["brier_score"]
    assert cal["brier_score"] < ev["climatology_2023_brier"]
    assert cal["roc_auc"] > pers["roc_auc"]
    assert cal["ece"] < 0.06
    assert cal["at_warning_threshold"]["tss"] > ev["persistence_binary_tss"]["tss"]


def test_storm_replays_valid():
    payload = json.loads(Path("models/storm_replays.json").read_text())
    replays = payload["replays"]
    assert len(replays) == 3
    by_id = {r["id"]: r for r in replays}
    # X9.0 storm probability should clearly exceed quiet-Sun probability
    assert (
        by_id["oct_2024_x9_superflare"]["prediction"]["probability_24h"]
        > by_id["quiet_2024_baseline"]["prediction"]["probability_24h"]
    )


def test_slide_charts_and_bootstrap_cis_valid():
    assert Path("models/solar_cycle_surge.png").exists()
    assert Path("models/feature_importance.png").exists()
    metrics = json.loads(Path("models/metrics.json").read_text())
    ev = metrics["test_2024_evaluation"]
    ci = ev["confidence_intervals_95"]["flarecast_calibrated"]
    cal = ev["flarecast_calibrated"]

    assert ci["brier_score_ci"][0] <= cal["brier_score"] <= ci["brier_score_ci"][1]
    assert ci["brier_skill_vs_persistence_ci"][0] > 0.0
    for b in cal["reliability_bins"]:
        assert 0.0 <= b["ci_low"] <= b["observed_frequency"] <= b["ci_high"] <= 1.0
