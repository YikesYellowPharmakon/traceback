#!/bin/sh
# Run the Traceback agent inside an NVIDIA OpenShell MicroVM sandbox and forward its UI to 127.0.0.1:${PORT}.
# Prerequisites: OpenShell gateway with compute_driver = "vm"; providers traceback-nebius and traceback-tavily
# (scripts/openshell_providers.py); a rootfs tar exported from deploy/hosted/Dockerfile:
#   podman build -f deploy/hosted/Dockerfile -t traceback-demo . && podman create --name tbexp traceback-demo \
#     && podman export tbexp -o traceback-rootfs.tar && podman rm tbexp
set -eu
# FROM is a rootfs tar (macOS MicroVM driver) or a local image reference (Linux Podman driver).
ROOTFS=${1:?usage: run-agent.sh <rootfs.tar|image> [mode: local|hosted]}
MODE=${2:-local}
NAME=${NAME:-traceback-agent}
PORT=${PORT:-8000}
HERE=$(cd "$(dirname "$0")" && pwd)
if [ "$MODE" = hosted ]; then
  APP="app.hosted:create_hosted_app --factory"
else
  APP="app.main:app"
fi
openshell sandbox delete "$NAME" >/dev/null 2>&1 || true
openshell sandbox create --name "$NAME" --detach --from "$ROOTFS" --no-tty \
  --policy "$HERE/traceback-policy.yaml" --provider traceback-nebius --provider traceback-tavily \
  --env PYTHONPATH=/app/backend --env TRACEBACK_DB_PATH=/sandbox/traceback.sqlite --env TRACEBACK_STATIC_DIR=/app/static \
  --env TRACEBACK_HOSTED_ROOT=/sandbox/hosted --env TRACEBACK_HOSTED_STATIC=/app/static \
  --env TRACEBACK_AGENT_LOOP=1 --env TRACEBACK_CLOUD_ENABLED=1 --env NEBIUS_MODEL=nvidia/nemotron-3-super-120b-a12b \
  --env TRACEBACK_CA_BUNDLE=/run/openshell-supervisor-ca/material/ca-bundle.crt --env TRACEBACK_TRANSPORT=direct \
  --env TRACEBACK_GLOBAL_DAILY_LIMIT="${DAILY_LIMIT:-50}" --env TRACEBACK_PUBLIC_HOSTS="${PUBLIC_HOSTS:-}" \
  -- /bin/sh -c "cd /sandbox && exec /usr/local/bin/python -m uvicorn $APP --host 127.0.0.1 --port 8000 --no-access-log"
i=0
until [ "$(openshell sandbox list 2>/dev/null | awk -v n="$NAME" '$1==n {print $NF}')" = Ready ] || [ $i -ge 60 ]; do sleep 2; i=$((i+1)); done
if [ "${NO_FORWARD_DETACH:-0}" = 1 ]; then
  exec openshell forward start "127.0.0.1:$PORT" "$NAME"  # Foreground for systemd supervision.
fi
openshell forward start -d "127.0.0.1:$PORT" "$NAME"
echo "Traceback in OpenShell: http://127.0.0.1:$PORT  (stop: openshell forward stop $PORT $NAME; openshell sandbox delete $NAME)"
