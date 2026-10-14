# Deploy the hosted demo on Nebius AI Cloud

The demo runs on a small CPU VM. The Traceback agent runs in hosted multi-visitor mode inside an NVIDIA OpenShell sandbox (Podman driver on Linux) and is forwarded to `127.0.0.1:8000`. Caddy terminates HTTPS for `<ip-with-dashes>.sslip.io`. Model and search keys live only in OpenShell's credential store.

1. **Create the VM.** This needs an AI Cloud tenant, a project and a subnet:
   ```sh
   PROJECT_ID=... SUBNET_ID=... deploy/nebius/create-vm.sh
   ```
   Allow inbound TCP 22, 80 and 443.
2. **Deploy from this checkout.** Only committed files are copied; the key file is copied with mode 0600:
   ```sh
   VM_IP=<public ip> DAILY_LIMIT=300 deploy/nebius/deploy.sh ~/.config/traceback/providers.env
   ```
3. **Verify.** Open `https://<ip-with-dashes>.sslip.io` in a fresh browser, start the simulated inbox, and watch the agent reach a draft. Check `GET /api/demo/budget` for usage, and `openshell logs traceback-agent` on the VM for allowed and denied egress.

**Budget.** The cap through 2026-12-15 is $50 for VM and model calls together. The default global limit is 300 model or search calls per day (about $0.20 per day of model cost); lower `DAILY_LIMIT` if the VM price leaves less room.
