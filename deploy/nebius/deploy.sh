#!/bin/sh
# From the Mac: copy the committed tree and the private key file to the VM, then bootstrap it.
#   VM_IP=1.2.3.4 deploy/nebius/deploy.sh ~/.config/traceback/providers.env
set -eu
KEYS=${1:?private provider env file}
: "${VM_IP:?}"
SSH="ssh -i ${SSH_KEY:-$HOME/.ssh/traceback_demo} -o StrictHostKeyChecking=accept-new traceback@$VM_IP"
HOST=$(echo "$VM_IP" | tr . -).sslip.io
git archive --format=tar.gz -o /tmp/traceback-src.tar.gz HEAD
scp -i "${SSH_KEY:-$HOME/.ssh/traceback_demo}" /tmp/traceback-src.tar.gz "traceback@$VM_IP:~/"
scp -i "${SSH_KEY:-$HOME/.ssh/traceback_demo}" "$KEYS" "traceback@$VM_IP:~/providers.env"
rm -f /tmp/traceback-src.tar.gz
$SSH "chmod 600 ~/providers.env && rm -rf ~/traceback && mkdir ~/traceback && tar -xzf ~/traceback-src.tar.gz -C ~/traceback \
  && cd ~/traceback && PUBLIC_HOST=$HOST DAILY_LIMIT=${DAILY_LIMIT:-300} sh deploy/nebius/bootstrap-vm.sh ~/providers.env"
