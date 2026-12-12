"""Backend unit and API tests (runs fully offline without hitting NOAA)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from src.backend import app as backend_app
from src.backend.inference import flux_to_flare_class
from src.backend.poller import LiveCacheStore, NoaaPoller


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
        assert "current_class" in body
        assert "top_drivers" in body

        replay_hist = client.get(f"/history?replay_id={storm_id}")
        assert replay_hist.status_code == 200
        assert len(replay_hist.json()) > 0