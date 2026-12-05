#!/bin/bash
set -euo pipefail

if [[ $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: bash scripts/server/send-release.sh <commit SHA> <archive path>' >&2
  exit 64
fi
: "${DEPLOY_HOST:?Set DEPLOY_HOST}"
: "${DEPLOY_SSH_KEY:?Set DEPLOY_SSH_KEY}"
: "${DEPLOY_KNOWN_HOSTS:?Set DEPLOY_KNOWN_HOSTS}"
port=${DEPLOY_PORT:-22}
if [[ ! $DEPLOY_HOST =~ ^[a-zA-Z0-9][a-zA-Z0-9.:-]*$ || ! $port =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  echo 'Use a valid deployment hostname or IP and SSH port' >&2
  exit 64
fi
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
printf '%s\n' "$DEPLOY_SSH_KEY" > "$work/key"
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$work/known_hosts"
ssh -T -p "$port" -i "$work/key" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$work/known_hosts" \
  -- "firefly-deploy@$DEPLOY_HOST" "deploy $1" < "$2"
