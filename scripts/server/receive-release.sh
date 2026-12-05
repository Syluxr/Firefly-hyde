#!/bin/bash
set -euo pipefail
umask 022
export PATH=/usr/bin:/bin
root=/opt/firefly

# This command is installed by root and enforced by authorized_keys for the CI key.
request=${SSH_ORIGINAL_COMMAND:-}
if [[ ! $request =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  echo 'Expected: deploy <40-character commit SHA>' >&2
  exit 64
fi
sha=${BASH_REMATCH[1]}
exec 9>"$root/.deploy.lock"
flock -x -w 180 9
work=$(mktemp -d "$root/releases/.incoming.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

# Read the full archive before touching current. A disconnect during upload fails here.
tar --extract --gzip --file=- --directory="$work" --no-same-owner --no-same-permissions
release="$root/releases/$sha"
for item in VERSION dist/index.html dist/admin/index.html admin/package.json admin/server.mjs admin/functions/_shared/vendor/isomorphic-git.bundle.js; do
  [[ -f "$work/$item" ]] || { echo "Missing artifact entry: $item" >&2; exit 65; }
done
[[ $(<"$work/VERSION") == "$sha" ]] || { echo 'Artifact commit mismatch' >&2; exit 65; }
if [[ ! -d $release ]]; then
  chmod 0755 "$work"
  mv -T -- "$work" "$release"
fi
/opt/firefly-node/bin/node /usr/local/lib/firefly-deploy/verify-and-activate.mjs "$sha"

# Keep current and the four newest other releases for manual rollback.
count=0
while IFS= read -r name; do
  [[ $name =~ ^[0-9a-f]{40}$ ]] || continue
  [[ $name != "$sha" ]] || continue
  count=$((count + 1))
  if (( count > 4 )); then rm -rf -- "$root/releases/$name"; fi
done < <(find "$root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -rn | cut -d ' ' -f 2)
