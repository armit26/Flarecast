#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ -f ".venv/bin/activate" ]; then
  source .venv/bin/activate
fi

export FLARECAST_API_URL="http://127.0.0.1:8000"

echo "[FlareCast] Starting FastAPI backend on $FLARECAST_API_URL ..."
python -m uvicorn src.backend.app:app --host 127.0.0.1 --port 8000 --log-level warning &
API_PID=$!

cleanup() {
  echo ""
  echo "[FlareCast] Stopping FastAPI backend (PID $API_PID)..."
  kill "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for i in $(seq 1 30); do
  if curl -sf "$FLARECAST_API_URL/health" >/dev/null 2>&1; then
    echo "[FlareCast] Backend ready in ${i}x0.5s!"
    break
  fi
  sleep 0.5
done

echo "[FlareCast] Launching Streamlit dashboard on http://127.0.0.1:8501 ..."
python -m streamlit run src/dashboard/app.py --server.port 8501 --server.headless false
