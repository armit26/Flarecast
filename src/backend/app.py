"""FastAPI live backend for FlareCast: /health, /history, /predict, /metrics, and Storm Replays."""
from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field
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
    from datetime import datetime, timedelta

    current_flux = _extract_replay_flux(storm)
    pred = dict(storm["prediction"])
    timeline = storm.get("timeline", [])
    snap_ts = storm["snapshot_timestamp_utc"]

    # Derive real 24h persistence & optional short-band hardness from the replay timeline
    persistence_24h = None
    current_xrsa = None
    hardness_ratio = None
    hardness_change_6h = None
    try:
        snap_dt = datetime.fromisoformat(snap_ts.replace("Z", "+00:00"))
        win_24h_start = snap_dt - timedelta(hours=24)
        win_6h_target = snap_dt - timedelta(hours=6)
        fluxes_24h = []
        ratio_6h = None
        for pt in timeline:
            ts = pt.get("timestamp_utc")
            if not ts:
                continue
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            b_val = pt.get("xrsb_flux")
            a_val = pt.get("xrsa_flux")
            if win_24h_start <= dt <= snap_dt and b_val is not None:
                fluxes_24h.append(float(b_val))
            if ts == snap_ts and a_val is not None and b_val:
                current_xrsa = float(a_val)
                hardness_ratio = round(current_xrsa / float(b_val), 4)
            if a_val is not None and b_val and abs((dt - win_6h_target).total_seconds()) <= 3600:
                ratio_6h = float(a_val) / float(b_val)
        if fluxes_24h:
            persistence_24h = max(fluxes_24h) >= 1e-5
        if hardness_ratio is not None and ratio_6h and ratio_6h > 0:
            hardness_change_6h = round(((hardness_ratio - ratio_6h) / ratio_6h) * 100.0, 1)
    except Exception:
        pass

    benchmarks = dict(pred.get("benchmarks") or {})
    if benchmarks.get("persistence_m_last_24h") is None and persistence_24h is not None:
        benchmarks["persistence_m_last_24h"] = persistence_24h
    pred["benchmarks"] = benchmarks

    return {
        "timestamp_utc": snap_ts,
        "current_flux_xrsb": current_flux,
        "current_flux_xrsa": current_xrsa,
        "current_hardness_ratio": hardness_ratio,
        "hardness_change_6h_pct": hardness_change_6h,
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
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "service": "FlareCast Live API",
        "status": "ok",
        "endpoints": ["/health", "/predict", "/simulate", "/history", "/metrics", "/replays", "/docs"],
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


class SimulateRequest(BaseModel):
    logb_last: float = Field(default=-6.0, ge=-8.5, le=-3.0)
    logb_max_12h: float = Field(default=-5.6, ge=-8.5, le=-3.0)
    region_area_total: float = Field(default=350.0, ge=0.0, le=5000.0)
    n_c_72h: float = Field(default=4.0, ge=0.0, le=100.0)
    n_m_24h: float = Field(default=0.0, ge=0.0, le=30.0)
    hardness_ratio: float | None = Field(default=None, ge=0.005, le=1.5)
    use_live_base: bool = Field(default=True)


@app.get("/simulate/defaults")
def get_simulate_defaults() -> dict[str, float]:
    """Return live GOES/SRS feature defaults to initialize the What-If Solar Physics Lab."""
    return inference_engine.get_simulation_defaults()


@app.post("/simulate")
def post_simulate(req: SimulateRequest) -> dict[str, Any]:
    """Run real-time calibrated LightGBM + TreeSHAP inference on custom solar physics inputs."""
    return inference_engine.simulate_scenario(
        logb_last=req.logb_last,
        logb_max_12h=req.logb_max_12h,
        region_area_total=req.region_area_total,
        n_c_72h=req.n_c_72h,
        n_m_24h=req.n_m_24h,
        hardness_ratio=req.hardness_ratio,
        use_live_base=req.use_live_base,
    )
