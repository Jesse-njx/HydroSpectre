#!/usr/bin/env bash
# One command for the judged demo: venv + dependencies (first run), migrate + seed (idempotent),
# then API on 127.0.0.1:8101 and web on http://localhost:5173. Safe to run again.
# Then open http://localhost:5173 and click "Start live demo".
# AI_MODE / WEATHER_LIVE in .env decide whether the live model and live wind are used; both degrade to
# clearly labelled fallbacks (rule parser, "live wind unavailable") when off or unreachable.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
echo "HydroSpectre demo: http://localhost:5173  ->  click 'Start live demo'"
exec "$ROOT/scripts/dev.sh"
