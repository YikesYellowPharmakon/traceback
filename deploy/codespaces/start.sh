#!/bin/sh
# Start Traceback in hosted demo mode inside a GitHub Codespace (also works on any Linux/macOS shell).
# Without NEBIUS_API_KEY the app runs with cloud calls disabled and says so in the UI.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
export TRACEBACK_HOSTED_ROOT=${TRACEBACK_HOSTED_ROOT:-/tmp/traceback-demo}
export TRACEBACK_HOSTED_STATIC=frontend/dist
export TRACEBACK_PUBLIC_HOSTS=${TRACEBACK_PUBLIC_HOSTS:-*.app.github.dev}
export NEBIUS_MODEL=${NEBIUS_MODEL:-nvidia/nemotron-3-super-120b-a12b}
export TRACEBACK_GLOBAL_DAILY_LIMIT=${TRACEBACK_GLOBAL_DAILY_LIMIT:-100}
if [ -n "${NEBIUS_API_KEY:-}" ]; then export TRACEBACK_CLOUD_ENABLED=1; else export TRACEBACK_CLOUD_ENABLED=0
  echo "NEBIUS_API_KEY not set: the agent will store mail but make no model calls."; fi
PY=$(command -v python3 || command -v python)
nohup "$PY" -m uvicorn app.hosted:create_hosted_app --factory --app-dir backend --host 127.0.0.1 --port 8000 \
  --no-access-log > /tmp/traceback.log 2>&1 &
echo "Traceback starting on port 8000 (log: /tmp/traceback.log)"
