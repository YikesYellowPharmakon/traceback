#!/bin/sh
# Serve the public demo from this Mac: hosted multi-visitor agent inside the OpenShell sandbox,
# published over HTTPS with Tailscale Funnel. Keeps the Mac awake until stopped with Ctrl-C.
#   deploy/mac/serve-demo.sh [rootfs.tar]
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
ROOTFS=${1:-$HOME/.local/share/traceback/openshell/traceback-rootfs.tar}
TS=${TAILSCALE:-/Applications/Tailscale.app/Contents/MacOS/Tailscale}
command -v tailscale >/dev/null && TS=tailscale
HOST=$($TS status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
echo "Public host: https://$HOST"
cd "$ROOT"
PUBLIC_HOSTS="$HOST" DAILY_LIMIT="${DAILY_LIMIT:-300}" deploy/openshell/run-agent.sh "$ROOTFS" hosted
$TS funnel --bg 8000
cleanup() {
  $TS funnel --https=443 off >/dev/null 2>&1 || true
  openshell forward stop 8000 traceback-agent >/dev/null 2>&1 || true
  openshell sandbox delete traceback-agent >/dev/null 2>&1 || true
  echo "Demo stopped."
}
trap cleanup INT TERM
echo "Serving https://$HOST  (Ctrl-C to stop; the Mac stays awake meanwhile)"
caffeinate -dims -w $$ &
while :; do sleep 60; curl -s -m 10 -o /dev/null -w "%{http_code} $(date '+%H:%M')\n" "https://$HOST/api/health" || true; done
