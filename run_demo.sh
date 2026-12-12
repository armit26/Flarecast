#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ -f ".venv/bin/activate" ]; then
  source .venv/bin/activate
fi

API_URL="http://127.0.0.1:8000"
DASH_URL="http://127.0.0.1:8080/src/dashboard/?api=${API_URL}"

echo "[FlareCast] Starting FastAPI backend on $API_URL ..."
python -m uvicorn src.backend.app:app --host 127.0.0.1 --port 8000 --log-level warning &
API_PID=$!

echo "[FlareCast] Starting dashboard server on http://127.0.0.1:8080 ..."
python -m http.server 8080 --bind 127.0.0.1 >/dev/null 2>&1 &
WEB_PID=$!

cleanup() {
  echo ""
  echo "[FlareCast] Shutting down backend ($API_PID) and web server ($WEB_PID)..."
  kill "$API_PID" "$WEB_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for i in $(seq 1 30); do
  if curl -sf "$API_URL/health" >/dev/null 2>&1; then
    echo "[FlareCast] Backend ready! Opening $DASH_URL"
    break
  fi
  sleep 0.5
done

if command -v open >/dev/null 2>&1; then
  open "$DASH_URL"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$DASH_URL"
fi

echo "[FlareCast] Running live. Press Ctrl+C to stop."
wait "$API_PID"
