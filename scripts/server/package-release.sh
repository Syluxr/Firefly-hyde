#!/bin/bash
set -euo pipefail

if [[ $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: bash scripts/server/package-release.sh <commit SHA> <archive path>' >&2
  exit 64
fi
for item in dist/index.html dist/admin/index.html admin/package.json admin/server.mjs admin/functions/_shared/vendor/isomorphic-git.bundle.js; do
  [[ -f $item ]] || { echo "Missing build entry: $item" >&2; exit 65; }
done
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/admin"
cp -a dist "$work/dist"
cp -a admin/package.json admin/server.mjs admin/functions "$work/admin/"
printf '%s\n' "$1" > "$work/VERSION"
cp "$work/VERSION" "$work/dist/release-version.txt"
tar --create --gzip --file="$2" --directory="$work" VERSION dist admin
