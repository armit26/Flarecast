"""FastAPI live backend for FlareCast: /health, /history, /predict, /metrics, and Storm Replays."""
from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from src.backend.inference import (
    DEFAULT_METRICS_PATH,
    DEFAULT_REPLAYS_PATH,
    InferenceEngine,
    flux_to_flare_class,
)
from src.backend.poller import LiveCacheStore, NoaaPoller

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

store = LiveCacheStore()
inference_engine = InferenceEngine()
poller = NoaaPoller(store=store, inference=inference_engine)


@lru_cache(maxsize=1)
def _load_metrics_json() -> dict[str, Any]:
    if not DEFAULT_METRICS_PATH.exists():
        raise FileNotFoundError(f"Metrics file not found: {DEFAULT_METRICS_PATH}")
    return json.loads(DEFAULT_METRICS_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def _load_storm_replays() -> dict[str, dict[str, Any]]:
    if not DEFAULT_REPLAYS_PATH.exists():
        return {}
    raw = json.loads(DEFAULT_REPLAYS_PATH.read_text(encoding="utf-8"))
    return {item["id"]: item for item in raw.get("replays", []) if "id" in item}


def _extract_replay_flux(storm: dict[str, Any]) -> float:
    """Resolve the X-ray flux at snapshot_timestamp_utc from the replay timeline or logb_last."""
    snap_ts = storm.get("snapshot_timestamp_utc")
    timeline = storm.get("timeline", [])
    for pt in timeline:
        if pt.get("timestamp_utc") == snap_ts and pt.get("xrsb_flux") is not None:
            return float(pt["xrsb_flux"])

    # Fallback: recover linear flux from logb_last driver if snapshot timestamp isn't exact
    for driver in storm.get("prediction", {}).get("top_drivers", []):
        if driver.get("feature") == "logb_last" and driver.get("value") is not None:
            return float(10.0 ** float(driver["value"]))

    if timeline and timeline[-1].get("xrsb_flux") is not None:
        return float(timeline[-1]["xrsb_flux"])
    return 1e-8


def _format_replay_prediction(storm: dict[str, Any]) -> dict[str, Any]:
    """Return a Historical Storm Replay in the exact same JSON schema as live GET /predict."""
    current_flux = _extract_replay_flux(storm)
    pred = dict(storm["prediction"])
    return {
        "timestamp_utc": storm["snapshot_timestamp_utc"],
        "current_flux_xrsb": current_flux,
        "current_flux_xrsa": None,
        "current_hardness_ratio": None,
        "hardness_change_6h_pct": None,
        "current_class": flux_to_flare_class(current_flux),
        "model_status": "loaded",
        "data_source": "replay",
        "replay_meta": {
            "id": storm["id"],
            "name": storm["name"],
            "description": storm.get("description", ""),
            "actual_m_flare_next_24h": storm.get("actual_m_flare_next_24h"),
        },
        **pred,
    }


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await poller.start()
    try:
        yield
    finally:
        await poller.stop()


app = FastAPI(
    title="FlareCast Live API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "service": "FlareCast Live API",
        "status": "ok",
        "endpoints": ["/health", "/predict", "/history", "/metrics", "/replays", "/docs"],
    }


@app.get("/health")
def get_health() -> dict[str, Any]:
    replays = _load_storm_replays()
    return {
        "status": "ok",
        "last_updated_utc": poller.last_updated_utc,
        "data_source": poller.data_source,
        "model_status": inference_engine.model_status,
        "model_version": inference_engine.model_version,
        "feed_status": poller.feed_status,
        "replays_available": len(replays),
    }


@app.get("/history")
def get_history(
    hours: int = Query(default=24, ge=1, le=72, description="Number of recent hours to return"),
    replay_id: str | None = Query(default=None, description="Optional historical storm replay ID"),
) -> list[dict[str, Any]]:
    if replay_id:
        replays = _load_storm_replays()
        storm = replays.get(replay_id)
        if storm is None:
            raise HTTPException(status_code=404, detail=f"Unknown replay_id '{replay_id}'")
        return list(storm.get("timeline", []))

    return store.get_xray_history(hours=hours)


@app.get("/predict")
def get_predict(
    replay_id: str | None = Query(default=None, description="Optional historical storm replay ID"),
) -> dict[str, Any]:
    if replay_id:
        replays = _load_storm_replays()
        storm = replays.get(replay_id)
        if storm is None:
            raise HTTPException(status_code=404, detail=f"Unknown replay_id '{replay_id}'")
        return _format_replay_prediction(storm)

    prediction, _ = store.get_latest_prediction()
    if prediction is None:
        raise HTTPException(
            status_code=503,
            detail="No live or cached forecast available yet. Check NOAA connectivity.",
        )

    response = dict(prediction)
    response["data_source"] = poller.data_source
    response.setdefault("current_hardness_ratio", None)
    response.setdefault("hardness_change_6h_pct", None)
    return response


@app.get("/metrics")
def get_metrics() -> dict[str, Any]:
    try:
        return _load_metrics_json()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/replays")
def list_replays() -> dict[str, Any]:
    """List available Historical Storm Replay scenarios for the live demo dropdown."""
    replays = _load_storm_replays()
    catalog = [
        {
            "id": s["id"],
            "name": s["name"],
            "description": s.get("description", ""),
            "snapshot_timestamp_utc": s.get("snapshot_timestamp_utc"),
            "actual_m_flare_next_24h": s.get("actual_m_flare_next_24h"),
            "probability_24h": s.get("prediction", {}).get("probability_24h"),
            "risk_level": s.get("prediction", {}).get("risk_level"),
            "timeline_points": len(s.get("timeline", [])),
        }
        for s in replays.values()
    ]
    return {"replays": catalog}


@app.get("/replays/{storm_id}")
def get_replay_detail(storm_id: str) -> dict[str, Any]:
    """Return full Historical Storm Replay payload (prediction + timeline) for one storm."""
    replays = _load_storm_replays()
    storm = replays.get(storm_id)
    if storm is None:
        raise HTTPException(status_code=404, detail=f"Unknown storm_id '{storm_id}'")
    return {
        "id": storm["id"],
        "name": storm["name"],
        "description": storm.get("description", ""),
        "snapshot_timestamp_utc": storm["snapshot_timestamp_utc"],
        "actual_m_flare_next_24h": storm.get("actual_m_flare_next_24h"),
        "prediction": _format_replay_prediction(storm),
        "timeline": storm.get("timeline", []),
    }