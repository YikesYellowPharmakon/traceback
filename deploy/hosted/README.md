# Hosted demo deployment

A single container serves the UI and API. Each browser gets a private synthetic workspace, identified by an HttpOnly cookie and stored as its own SQLite file. Visitors cannot upload files; they use the labelled simulated inbox. Real calls go to NVIDIA Nemotron on Nebius Token Factory and to Tavily, under three limits:

- each workspace's standing grant, capped at `TRACEBACK_GRANT_MAX` (default 12) calls per day;
- a global ledger, `TRACEBACK_GLOBAL_DAILY_LIMIT` (default 300) calls per UTC day across all visitors;
- at most 5 goals per workspace and 300 live workspaces. Idle workspaces are deleted after 6 hours.

## Environment

Use an env file on the host. It is never committed or baked into the image.

```
NEBIUS_API_KEY=...
TAVILY_API_KEY=...
NEBIUS_MODEL=nvidia/nemotron-3-super-120b-a12b
TRACEBACK_CLOUD_ENABLED=1
TRACEBACK_PUBLIC_HOSTS=<public hostname>
TRACEBACK_GLOBAL_DAILY_LIMIT=300
```

## Run on a VM, for example a Nebius AI Cloud CPU instance

```sh
podman build -f deploy/hosted/Dockerfile -t traceback-demo .
podman run -d --name traceback-demo --restart=always --env-file /etc/traceback/demo.env \
  -v traceback-demo:/data -p 127.0.0.1:8000:8000 --read-only --tmpfs /tmp \
  --cap-drop=ALL --security-opt no-new-privileges traceback-demo
```

Put a TLS reverse proxy (for example Caddy) in front: `reverse_proxy 127.0.0.1:8000`. The workspace cookie is marked `Secure` whenever `TRACEBACK_PUBLIC_HOSTS` is set, so the demo must be served over HTTPS.

`GET /api/demo/budget` reports today's global usage.

## Cost guard

Measured on 2026-10-12, one full simulated-inbox run makes 6 calls and costs about $0.003. At the default global limit of 300 calls per day, the daily model cost stays below about $0.20, plus Tavily searches (one per workspace that reaches the contact step) and the VM.
