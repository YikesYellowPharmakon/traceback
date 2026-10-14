#!/bin/sh
# Runs ON the VM as user `traceback`, from the unpacked repository. Idempotent.
#   PUBLIC_HOST=<ip-with-dashes>.sslip.io DAILY_LIMIT=300 sh deploy/nebius/bootstrap-vm.sh ~/providers.env
set -eu
KEYS=${1:?path to provider env file (0600)}
: "${PUBLIC_HOST:?}"
REPO=$(pwd)
# 1. Rootless Podman socket for the OpenShell podman driver.
systemctl --user enable --now podman.socket
# 2. OpenShell (Debian package via the official installer).
command -v openshell >/dev/null || curl -LsSf https://raw.githubusercontent.com/NVIDIA/OpenShell/main/install.sh | sh
mkdir -p ~/.config/openshell
printf '[openshell]\nversion = 2\n\n[openshell.gateway]\ncompute_driver = "podman"\n' > ~/.config/openshell/gateway.toml
systemctl --user restart openshell-gateway
sleep 5
openshell status
# 3. Image built locally; the podman driver uses local images.
podman build -f deploy/hosted/Dockerfile -t localhost/traceback-demo:latest .
# 4. Provider profiles and credentials. Keys go through the child environment only.
for f in deploy/openshell/nebius-token-factory.yaml deploy/openshell/tavily.yaml; do openshell profile import -f "$f" || true; done
python3 - "$KEYS" <<'PY'
import os, subprocess, sys
values = dict(line.split('=', 1) for line in open(sys.argv[1]).read().split() if '=' in line)
for name, kind, env in (('traceback-nebius', 'nebius-token-factory', 'NEBIUS_API_KEY'),
                        ('traceback-tavily', 'tavily-search', 'TAVILY_API_KEY')):
    subprocess.run(['openshell', 'provider', 'delete', name], capture_output=True)
    ok = subprocess.run(['openshell', 'provider', 'create', '--name', name, '--type', kind, '--credential', env],
                        env={**os.environ, env: values[env].strip('"\'')}, capture_output=True).returncode == 0
    print(name, 'created' if ok else 'FAILED')
PY
# 5. Agent sandbox (hosted multi-visitor mode) and a persistent forward, both restarted by systemd.
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/traceback-agent.service <<UNIT
[Unit]
Description=Traceback agent in an OpenShell sandbox, forwarded to 127.0.0.1:8000
After=openshell-gateway.service podman.socket
[Service]
Environment=PUBLIC_HOSTS=$PUBLIC_HOST DAILY_LIMIT=${DAILY_LIMIT:-300} NO_FORWARD_DETACH=1
WorkingDirectory=$REPO
ExecStart=/bin/sh deploy/openshell/run-agent.sh localhost/traceback-demo:latest hosted
Restart=always
RestartSec=10
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now traceback-agent.service
# 6. HTTPS in front (Caddy obtains a certificate for the sslip.io name automatically).
printf '%s {\n  encode gzip\n  reverse_proxy 127.0.0.1:8000\n}\n' "$PUBLIC_HOST" | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl restart caddy
echo "Demo: https://$PUBLIC_HOST"
