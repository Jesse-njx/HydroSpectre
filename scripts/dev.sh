#!/usr/bin/env bash
# One command to run HydroSpectre locally without Docker:
#   creates the Python venv + installs deps if needed, migrates + seeds (idempotent),
#   starts the API on 127.0.0.1:8101 and the web app on http://localhost:5173 (proxying /api).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API="$ROOT/services/api"
WEB="$ROOT/apps/web"
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  for c in python3.11 python3.12 python3; do command -v "$c" >/dev/null && PY="$c" && break; done
fi
[ -f "$ROOT/.env" ] || { cp "$ROOT/.env.example" "$ROOT/.env"; echo "Created .env from .env.example (AI_MODE=disabled)."; }
if [ ! -x "$API/.venv/bin/python" ]; then
  echo "Creating Python venv with $PY"
  "$PY" -m venv "$API/.venv"
  "$API/.venv/bin/pip" install -q --upgrade pip
  "$API/.venv/bin/pip" install -q -r "$API/requirements.txt" -r "$API/requirements-dev.txt"
fi
[ -d "$WEB/node_modules" ] || (cd "$WEB" && pnpm install --frozen-lockfile 2>/dev/null || npm install)
mkdir -p "$ROOT/var"
cd "$API"
.venv/bin/python -m app.cli migrate
.venv/bin/python -m app.cli seed
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8101 --log-level warning &
API_PID=$!
trap 'kill $API_PID 2>/dev/null; exit' INT TERM EXIT
for i in $(seq 1 50); do curl -sf http://127.0.0.1:8101/healthz >/dev/null && break; sleep 0.2; done
echo "API ready on http://127.0.0.1:8101  (docs: http://localhost:5173/api/docs)"
echo "Open http://localhost:5173"
cd "$WEB" && npx vite --port 5173 --strictPort --host 127.0.0.1
