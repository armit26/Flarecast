"""Backend unit and API tests (runs fully offline without hitting NOAA)."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from src.backend import app as backend_app
from src.backend.inference import InferenceEngine, flux_to_flare_class
from src.backend.poller import LiveCacheStore, NoaaPoller

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "noaa_sample_live.json"


def test_flux_to_flare_class():
    assert flux_to_flare_class(5e-8) == "A5.0"
    assert flux_to_flare_class(3.2e-7) == "B3.2"
    assert flux_to_flare_class(1.4e-6) == "C1.4"
    assert flux_to_flare_class(2.3e-5) == "M2.3"
    assert flux_to_flare_class(9.0e-4) == "X9.0"
    assert flux_to_flare_class(0.0) == "A0.0"


def test_sqlite_cache_roundtrip(tmp_path):
    store = LiveCacheStore(db_path=tmp_path / "test_cache.db")
    store.save_raw_feed("srs", "sample srs payload", "2026-12-12T06:00:00Z")
    assert store.get_raw_feed("srs") == "sample srs payload"

    rows = [
        ("2026-12-12T05:00:00Z", 1.2e-6, 1.1e-7),
        ("2026-12-12T06:00:00Z", 2.4e-6, 2.5e-7),
    ]
    store.upsert_xray_history(rows)
    hist = store.get_xray_history(hours=24)
    assert len(hist) == 2
    assert hist[-1]["xrsb_flux"] == 2.4e-6

    pred = {
        "timestamp_utc": "2026-12-12T06:00:00Z",
        "current_flux_xrsb": 2.4e-6,
        "current_class": "C2.4",
        "probability_24h": 0.42,
        "risk_level": "MODERATE",
        "model_status": "loaded",
        "data_source": "cached",
        "top_drivers": [],
    }
    store.save_prediction(pred, "2026-12-12T06:01:00Z")
    loaded, updated = store.get_latest_prediction()
    assert loaded is not None
    assert loaded["probability_24h"] == 0.42
    assert updated == "2026-12-12T06:01:00Z"


def test_poller_rejects_truncated_json():
    with pytest.raises(ValueError):
        NoaaPoller._validate_feed_payload("xrays", '[{"time_tag": "2026-12-12T00:00:00Z"')

    NoaaPoller._validate_feed_payload(
        "xrays", '[{"time_tag": "2026-12-12T00:00:00Z", "flux": 1e-6}]'
    )


def test_run_live_inference_with_saved_fixture():
    """Offline end-to-end test of InferenceEngine.run_live_inference() using saved NOAA fixture."""
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    engine = InferenceEngine()

    pred, history_rows = engine.run_live_inference(
        xrays_raw_json=fixture["xrays_json"],
        srs_raw_text=fixture["srs_text"],
        dsd_raw_text=fixture["dsd_text"],
        swpc_probs_raw_json=fixture["swpc_probs_json"],
        data_source="live",
    )

    assert pred["model_status"] == "loaded"
    assert pred["data_source"] == "live"
    assert 0.0 <= pred["probability_24h"] <= 1.0
    assert pred["current_class"].startswith("C")
    assert pred["current_hardness_ratio"] is not None and pred["current_hardness_ratio"] > 0
    assert pred["hardness_change_6h_pct"] is not None and pred["hardness_change_6h_pct"] > 0
    assert pred["benchmarks"]["swpc_official"]["m_class_1_day_prob"] == 0.35
    assert len(pred["top_drivers"]) == 5
    assert len(history_rows) >= 400


def test_offline_timeout_fallback_serves_cached_200(tmp_path, monkeypatch):
    """Simulated NOAA timeout must serve cached prediction with data_source='cached' and HTTP 200."""
    test_store = LiveCacheStore(db_path=tmp_path / "offline_fallback.db")
    cached_pred = {
        "timestamp_utc": "2026-12-12T06:00:00Z",
        "current_flux_xrsb": 1.4e-6,
        "current_flux_xrsa": 5.0e-8,
        "current_hardness_ratio": 0.035714,
        "hardness_change_6h_pct": 12.5,
        "current_class": "C1.4",
        "probability_24h": 0.44,
        "risk_level": "MODERATE",
        "model_status": "loaded",
        "data_source": "live",
        "top_drivers": [{"feature": "logb_last", "label": "Current GOES X-ray flux", "value": -5.85}],
    }
    test_store.save_prediction(cached_pred, "2026-12-12T06:01:00Z")
    test_store.upsert_xray_history([("2026-12-12T06:00:00Z", 1.4e-6, 5.0e-8)])

    test_engine = InferenceEngine()
    test_poller = NoaaPoller(store=test_store, inference=test_engine, interval_seconds=3600)

    timeout_calls: list[str] = []

    async def _simulated_timeout(_client, feed_name, _url, retries=2):
        timeout_calls.append(feed_name)
        raise httpx.ReadTimeout(f"Simulated NOAA SWPC timeout for {feed_name}")

    monkeypatch.setattr(test_poller, "_fetch_text_with_retries", _simulated_timeout)

    # Confirm a direct poll under total NOAA timeout falls back cleanly to cached
    fallback = asyncio.run(test_poller.poll_once())
    assert len(timeout_calls) == 4
    assert fallback is not None
    assert fallback["data_source"] == "cached"
    assert test_poller.data_source == "cached"

    # Confirm API endpoints warm-boot and return HTTP 200 with data_source="cached"
    monkeypatch.setattr(backend_app, "store", test_store)
    monkeypatch.setattr(backend_app, "poller", test_poller)
    monkeypatch.setattr(backend_app, "inference_engine", test_engine)

    with TestClient(backend_app.app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["data_source"] == "cached"

        pred_resp = client.get("/predict")
        assert pred_resp.status_code == 200
        body = pred_resp.json()
        assert body["data_source"] == "cached"
        assert body["probability_24h"] == 0.44
        assert body["current_hardness_ratio"] == 0.035714
        assert body["hardness_change_6h_pct"] == 12.5

        hist_resp = client.get("/history?hours=24")
        assert hist_resp.status_code == 200
        assert len(hist_resp.json()) == 1


def test_metrics_and_replays_endpoints(monkeypatch):
    async def _noop():
        return None

    monkeypatch.setattr(backend_app.poller, "start", _noop)
    monkeypatch.setattr(backend_app.poller, "stop", _noop)

    with TestClient(backend_app.app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        metrics = client.get("/metrics")
        assert metrics.status_code == 200
        assert metrics.json()["model_version"] == "flarecast-lgbm-v2.0"

        replays = client.get("/replays")
        assert replays.status_code == 200
        items = replays.json()["replays"]
        assert len(items) >= 1

        storm_id = items[0]["id"]
        replay_pred = client.get(f"/predict?replay_id={storm_id}")
        assert replay_pred.status_code == 200
        body = replay_pred.json()
        assert body["data_source"] == "replay"
        assert "current_flux_xrsb" in body
        assert "current_hardness_ratio" in body
        assert "hardness_change_6h_pct" in body
        assert "current_class" in body
        assert "top_drivers" in body

        replay_hist = client.get(f"/history?replay_id={storm_id}")
        assert replay_hist.status_code == 200
        assert len(replay_hist.json()) > 0


def test_simulate_endpoint_quiet_vs_storm_monotonic():
    """POST /simulate runs real LightGBM + TreeSHAP and scores storm state higher than quiet sun."""
    from fastapi.testclient import TestClient
    from src.backend.app import app

    client = TestClient(app)
    quiet = client.post(
        "/simulate",
        json={
            "logb_last": -6.8,
            "logb_max_12h": -6.5,
            "region_area_total": 20.0,
            "n_c_72h": 0.0,
            "n_m_24h": 0.0,
            "use_live_base": False,
        },
    )
    storm = client.post(
        "/simulate",
        json={
            "logb_last": -4.4,
            "logb_max_12h": -3.8,
            "region_area_total": 1400.0,
            "n_c_72h": 20.0,
            "n_m_24h": 4.0,
            "use_live_base": False,
        },
    )
    assert quiet.status_code == 200
    assert storm.status_code == 200
    q_body, s_body = quiet.json(), storm.json()
    assert 0.0 <= q_body["probability_24h"] <= 1.0
    assert 0.0 <= s_body["probability_24h"] <= 1.0
    assert s_body["probability_24h"] > q_body["probability_24h"] + 0.25
    assert s_body["data_source"] == "simulation"
    assert s_body["inference_ms"] >= 0.0
    assert len(s_body["top_drivers"]) == 5


def test_simulate_endpoint_validates_bounds():
    """POST /simulate rejects physically impossible out-of-range inputs with HTTP 422."""
    from fastapi.testclient import TestClient
    from src.backend.app import app

    client = TestClient(app)
    bad = client.post("/simulate", json={"logb_last": 10.0, "region_area_total": -50.0})
    assert bad.status_code == 422


def test_simulate_defaults_endpoint():
    """GET /simulate/defaults returns valid numeric physics seed values."""
    from fastapi.testclient import TestClient
    from src.backend.app import app

    client = TestClient(app)
    resp = client.get("/simulate/defaults")
    assert resp.status_code == 200
    body = resp.json()
    for key in ("logb_last", "logb_max_12h", "region_area_total", "n_c_72h", "n_m_24h"):
        assert key in body


def test_replay_prediction_derives_persistence():
    """Replay /predict derives real 24h persistence from the historical storm timeline."""
    from fastapi.testclient import TestClient
    from src.backend.app import app

    client = TestClient(app)
    replays = client.get("/replays").json()["replays"]
    assert len(replays) >= 1
    first_id = replays[0]["id"]
    pred = client.get(f"/predict?replay_id={first_id}").json()
    assert pred["data_source"] == "replay"
    assert pred["benchmarks"]["persistence_m_last_24h"] in (True, False)


def test_root_lists_simulate_endpoint():
    """GET / service discovery advertises the /simulate endpoint."""
    from fastapi.testclient import TestClient
    from src.backend.app import app

    client = TestClient(app)
    resp = client.get("/")
    assert resp.status_code == 200
    assert "/simulate" in resp.json()["endpoints"]


def test_simulate_live_int64_presets_no_dtype_crash():
    """Pre-Storm and X-Class presets succeed even when _last_feature_row has int64 columns."""
    import pandas as pd
    from src.backend.inference import InferenceEngine

    eng = InferenceEngine()
    pred = eng._get_predictor()
    cols = list(pred.feature_names)
    # Force int64 dtypes on count columns just like live build_features output
    row = {c: (0 if c.startswith("n_") else -6.0) for c in cols}
    eng._last_feature_row = pd.DataFrame([row])

    prestorm = eng.simulate_scenario(
        logb_last=-5.1, logb_max_12h=-4.85, region_area_total=750.0, n_c_72h=12.0, n_m_24h=1.0, use_live_base=True
    )
    superflare = eng.simulate_scenario(
        logb_last=-4.4, logb_max_12h=-3.7, region_area_total=1450.0, n_c_72h=22.0, n_m_24h=4.0, use_live_base=True
    )
    assert 0.0 <= prestorm["probability_24h"] <= 1.0
    assert 0.0 <= superflare["probability_24h"] <= 1.0
    assert superflare["probability_24h"] >= prestorm["probability_24h"]
