"""60-second NOAA SWPC background poller + WAL SQLite cache with per-feed fallback."""
from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from src.backend.inference import InferenceEngine, REPO_ROOT

logger = logging.getLogger(__name__)

DEFAULT_DB_PATH = REPO_ROOT / "data" / "live_cache.db"
POLL_INTERVAL_SECONDS = 60

NOAA_FEEDS: dict[str, str] = {
    "xrays": "https://services.swpc.noaa.gov/json/goes/primary/xrays-7-day.json",
    "srs": "https://services.swpc.noaa.gov/text/srs.txt",
    "dsd": "https://services.swpc.noaa.gov/text/daily-solar-indices.txt",
    "swpc_probs": "https://services.swpc.noaa.gov/json/solar_probabilities.json",
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class LiveCacheStore:
    """SQLite cache (WAL mode) for raw feeds, 72h X-ray history, and latest/logged forecasts."""

    def __init__(self, db_path: Path = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_schema(self) -> None:
        with closing(self._connect()) as conn:
            with conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS raw_feeds (
                        feed_name TEXT PRIMARY KEY,
                        payload TEXT NOT NULL,
                        fetched_at_utc TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS xray_history (
                        timestamp_utc TEXT PRIMARY KEY,
                        xrsb_flux REAL NOT NULL,
                        xrsa_flux REAL
                    );

                    CREATE TABLE IF NOT EXISTS latest_prediction (
                        id INTEGER PRIMARY KEY CHECK (id = 1),
                        payload_json TEXT NOT NULL,
                        updated_at_utc TEXT NOT NULL,
                        data_source TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS forecast_log (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        timestamp_utc TEXT NOT NULL,
                        probability_24h REAL NOT NULL,
                        risk_level TEXT NOT NULL,
                        model_status TEXT NOT NULL,
                        data_source TEXT NOT NULL,
                        logged_at_utc TEXT NOT NULL
                    );
                    """
                )
                # Ensure backward compatibility if an older DB lacks xrsa_flux
                cols = {r["name"] for r in conn.execute("PRAGMA table_info(xray_history)").fetchall()}
                if "xrsa_flux" not in cols:
                    conn.execute("ALTER TABLE xray_history ADD COLUMN xrsa_flux REAL")

    def save_raw_feed(self, feed_name: str, payload: str, fetched_at_utc: str) -> None:
        with closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    """
                    INSERT INTO raw_feeds (feed_name, payload, fetched_at_utc)
                    VALUES (?, ?, ?)
                    ON CONFLICT(feed_name) DO UPDATE SET
                        payload = excluded.payload,
                        fetched_at_utc = excluded.fetched_at_utc
                    """,
                    (feed_name, payload, fetched_at_utc),
                )

    def get_raw_feed(self, feed_name: str) -> str | None:
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT payload FROM raw_feeds WHERE feed_name = ?",
                (feed_name,),
            ).fetchone()
            return str(row["payload"]) if row else None

    def upsert_xray_history(
        self,
        rows: list[tuple[str, float, float | None]],
        keep_hours: int = 72,
    ) -> None:
        if not rows:
            return
        latest_ts_str = max(r[0] for r in rows)
        latest_dt = datetime.strptime(latest_ts_str, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        cutoff_iso = (latest_dt - timedelta(hours=keep_hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

        with closing(self._connect()) as conn:
            with conn:
                conn.executemany(
                    """
                    INSERT INTO xray_history (timestamp_utc, xrsb_flux, xrsa_flux)
                    VALUES (?, ?, ?)
                    ON CONFLICT(timestamp_utc) DO UPDATE SET
                        xrsb_flux = excluded.xrsb_flux,
                        xrsa_flux = excluded.xrsa_flux
                    """,
                    rows,
                )
                conn.execute("DELETE FROM xray_history WHERE timestamp_utc < ?", (cutoff_iso,))

    def get_xray_history(self, hours: int = 24) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            latest = conn.execute("SELECT MAX(timestamp_utc) AS max_ts FROM xray_history").fetchone()
            if not latest or not latest["max_ts"]:
                return []

            # Anchor window to latest cached timestamp so offline demos still show a full 24h chart
            anchor_dt = datetime.strptime(latest["max_ts"], "%Y-%m-%dT%H:%M:%SZ").replace(
                tzinfo=timezone.utc
            )
            cutoff_iso = (anchor_dt - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

            rows = conn.execute(
                """
                SELECT timestamp_utc, xrsb_flux, xrsa_flux
                FROM xray_history
                WHERE timestamp_utc >= ?
                ORDER BY timestamp_utc ASC
                """,
                (cutoff_iso,),
            ).fetchall()

        return [
            {
                "timestamp_utc": str(r["timestamp_utc"]),
                "xrsb_flux": float(r["xrsb_flux"]),
                "xrsa_flux": float(r["xrsa_flux"]) if r["xrsa_flux"] is not None else None,
            }
            for r in rows
        ]

    def save_prediction(self, prediction: dict[str, Any], updated_at_utc: str) -> None:
        payload_json = json.dumps(prediction)
        with closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    """
                    INSERT INTO latest_prediction (id, payload_json, updated_at_utc, data_source)
                    VALUES (1, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        payload_json = excluded.payload_json,
                        updated_at_utc = excluded.updated_at_utc,
                        data_source = excluded.data_source
                    """,
                    (payload_json, updated_at_utc, prediction["data_source"]),
                )
                conn.execute(
                    """
                    INSERT INTO forecast_log (
                        timestamp_utc, probability_24h, risk_level, model_status, data_source, logged_at_utc
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        prediction["timestamp_utc"],
                        prediction["probability_24h"],
                        prediction["risk_level"],
                        prediction["model_status"],
                        prediction["data_source"],
                        updated_at_utc,
                    ),
                )

    def get_latest_prediction(self) -> tuple[dict[str, Any] | None, str | None]:
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT payload_json, updated_at_utc FROM latest_prediction WHERE id = 1"
            ).fetchone()
            if not row:
                return None, None
            return json.loads(row["payload_json"]), str(row["updated_at_utc"])


class NoaaPoller:
    """Fetches live NOAA SWPC feeds every 60s with per-feed SQLite fallback."""

    def __init__(
        self,
        store: LiveCacheStore,
        inference: InferenceEngine,
        interval_seconds: int = POLL_INTERVAL_SECONDS,
    ) -> None:
        self.store = store
        self.inference = inference
        self.interval_seconds = interval_seconds
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._poll_lock = asyncio.Lock()

        self.last_updated_utc: str | None = None
        self.data_source: str = "cached"
        self.feed_status: dict[str, str] = {k: "unknown" for k in NOAA_FEEDS}

        cached_pred, cached_updated = self.store.get_latest_prediction()
        if cached_pred is not None:
            self.last_updated_utc = cached_updated
            self.data_source = "cached"

    @staticmethod
    def _validate_feed_payload(feed_name: str, text: str) -> None:
        """Reject empty or mid-write truncated NOAA payloads before caching."""
        if not text or not text.strip():
            raise ValueError(f"Empty response from feed '{feed_name}'")
        if feed_name in ("xrays", "swpc_probs"):
            parsed = json.loads(text)
            if not isinstance(parsed, list) or len(parsed) == 0:
                raise ValueError(f"Feed '{feed_name}' returned non-list or empty JSON")
        elif feed_name == "srs":
            if ":Issued:" not in text:
                raise ValueError("Incomplete SRS payload (missing :Issued: header)")
        elif feed_name == "dsd":
            has_data = any(
                line.strip() and line.lstrip()[0] not in ":#" for line in text.splitlines()
            )
            if not has_data:
                raise ValueError("Incomplete DSD payload (no data rows found)")

    async def _fetch_text_with_retries(
        self,
        client: httpx.AsyncClient,
        feed_name: str,
        url: str,
        retries: int = 2,
    ) -> str:
        last_exc: Exception | None = None
        for attempt in range(retries + 1):
            try:
                resp = await client.get(url)
                resp.raise_for_status()
                self._validate_feed_payload(feed_name, resp.text)
                return resp.text
            except Exception as exc:
                last_exc = exc
                if attempt < retries:
                    await asyncio.sleep(1.5 * (attempt + 1))
        assert last_exc is not None
        raise last_exc

    async def poll_once(self) -> dict[str, Any] | None:
        """Fetch all NOAA feeds concurrently, fall back per-feed to SQLite, and run inference."""
        async with self._poll_lock:
            now_iso = utc_now_iso()
            payloads: dict[str, str | None] = {}
            live_flags: dict[str, bool] = {}

            timeout = httpx.Timeout(connect=10.0, read=15.0, write=10.0, pool=10.0)
            headers = {"User-Agent": "FlareCast-LiveBackend/2.0"}

            async with httpx.AsyncClient(
                timeout=timeout, headers=headers, follow_redirects=True
            ) as client:
                tasks = {
                    name: asyncio.create_task(self._fetch_text_with_retries(client, name, url))
                    for name, url in NOAA_FEEDS.items()
                }
                results = await asyncio.gather(*tasks.values(), return_exceptions=True)

            for name, result in zip(tasks.keys(), results):
                if isinstance(result, Exception):
                    logger.warning("Feed '%s' failed (%s); using SQLite fallback.", name, result)
                    cached_text = self.store.get_raw_feed(name)
                    payloads[name] = cached_text
                    live_flags[name] = False
                    self.feed_status[name] = "cached" if cached_text else "unavailable"
                else:
                    payloads[name] = result
                    live_flags[name] = True
                    self.feed_status[name] = "live"
                    self.store.save_raw_feed(name, result, now_iso)

            effective_source = "live" if live_flags.get("xrays", False) else "cached"

            # Fast path when completely offline (Wi-Fi/NOAA down) and a cached prediction exists
            if not any(live_flags.values()):
                cached_pred, cached_updated = self.store.get_latest_prediction()
                if cached_pred is not None:
                    self.data_source = "cached"
                    self.last_updated_utc = cached_updated
                    cached_pred["data_source"] = "cached"
                    return cached_pred

            if not payloads.get("xrays"):
                cached_pred, cached_updated = self.store.get_latest_prediction()
                self.data_source = "cached"
                self.last_updated_utc = cached_updated
                if cached_pred is not None:
                    cached_pred["data_source"] = "cached"
                    return cached_pred
                logger.error("NOAA unreachable and no cached X-ray payload exists in SQLite.")
                return None

            try:
                prediction, history_rows = await asyncio.to_thread(
                    self.inference.run_live_inference,
                    payloads["xrays"],
                    payloads.get("srs"),
                    payloads.get("dsd"),
                    payloads.get("swpc_probs"),
                    effective_source,
                )
            except Exception:
                logger.exception("Live inference failed; serving last cached prediction.")
                cached_pred, cached_updated = self.store.get_latest_prediction()
                self.data_source = "cached"
                self.last_updated_utc = cached_updated
                if cached_pred is not None:
                    cached_pred["data_source"] = "cached"
                    return cached_pred
                return None

            self.store.upsert_xray_history(history_rows)
            self.store.save_prediction(prediction, now_iso)
            self.last_updated_utc = now_iso
            self.data_source = effective_source

            logger.info(
                "Poll complete | source=%s | model=%s | class=%s | prob=%.4f | risk=%s",
                effective_source,
                prediction["model_status"],
                prediction["current_class"],
                prediction["probability_24h"],
                prediction["risk_level"],
            )
            return prediction

    async def _run_loop(self, poll_immediately: bool = False) -> None:
        if poll_immediately and not self._stop_event.is_set():
            try:
                await self.poll_once()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Unexpected error during initial background poll.")

        while not self._stop_event.is_set():
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=self.interval_seconds)
            except asyncio.TimeoutError:
                try:
                    await self.poll_once()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Unexpected error during scheduled 60s poll.")

    async def start(self) -> None:
        """Boot in <1s from SQLite cache if populated; poll immediately in background."""
        self._stop_event.clear()
        cached_pred, cached_updated = self.store.get_latest_prediction()
        if cached_pred is not None:
            self.last_updated_utc = cached_updated
            self.data_source = "cached"
            for name in NOAA_FEEDS:
                self.feed_status[name] = (
                    "cached" if self.store.get_raw_feed(name) is not None else "unavailable"
                )
            logger.info(
                "Warm boot from SQLite cache (last_updated_utc=%s); polling NOAA in background.",
                cached_updated,
            )
            self._task = asyncio.create_task(
                self._run_loop(poll_immediately=True),
                name="noaa-swpc-poller",
            )
        else:
            await self.poll_once()
            self._task = asyncio.create_task(
                self._run_loop(poll_immediately=False),
                name="noaa-swpc-poller",
            )

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None