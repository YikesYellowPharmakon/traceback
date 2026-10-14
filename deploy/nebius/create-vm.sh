#!/bin/sh
# Create the demo VM on Nebius AI Cloud. Requires: nebius CLI profile with an AI Cloud tenant.
#   PROJECT_ID=project-... SUBNET_ID=vpcsubnet-... PRESET=2vcpu-8gb PLATFORM=cpu-d3 deploy/nebius/create-vm.sh
set -eu
: "${PROJECT_ID:?}" "${SUBNET_ID:?}"
PLATFORM=${PLATFORM:-cpu-d3}
PRESET=${PRESET:-2vcpu-8gb}
KEY=${SSH_KEY:-$HOME/.ssh/traceback_demo}
[ -f "$KEY" ] || ssh-keygen -t ed25519 -N '' -C traceback-demo -f "$KEY" >/dev/null
HERE=$(cd "$(dirname "$0")" && pwd)
USERDATA=$(sed "s|__SSH_PUBLIC_KEY__|$(cat "$KEY.pub")|" "$HERE/cloud-init.yaml")
nebius compute instance create --parent-id "$PROJECT_ID" --name traceback-demo \
  --resources-platform "$PLATFORM" --resources-preset "$PRESET" \
  --boot-disk-attach-mode read_write \
  --boot-disk-managed-disk-name traceback-demo-boot --boot-disk-managed-disk-size-gibibytes 30 \
  --boot-disk-managed-disk-type network_ssd \
  --boot-disk-managed-disk-source-image-family-image-family ubuntu24.04-driverless \
  --network-interfaces "[{\"name\":\"eth0\",\"subnet_id\":\"$SUBNET_ID\",\"ip_address\":{},\"public_ip_address\":{}}]" \
  --cloud-init-user-data "$USERDATA"
