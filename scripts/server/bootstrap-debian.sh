#!/bin/bash
set -euo pipefail
root=/opt/firefly
[[ $EUID == 0 && $# == 1 ]] || { echo 'Run as root: bash scripts/server/bootstrap-debian.sh /path/to/ci-ed25519.pub' >&2; exit 64; }
key=$(<"$1")
[[ $key != *$'\n'* && $key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo 'Expected one Ed25519 public key' >&2; exit 64; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if command -v dnf >/dev/null 2>&1; then
  dnf install -y ca-certificates nginx sudo xz
elif command -v apt-get >/dev/null 2>&1; then
  apt-get update
  apt-get install -y ca-certificates curl nginx sudo xz-utils
else
  echo 'Expected dnf or apt-get' >&2
  exit 64
fi
command -v curl >/dev/null 2>&1 || dnf install -y curl

# Keep the official Node distribution outside the release tree and available to systemd.
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo 'Supported Linux architectures: x86_64, aarch64' >&2; exit 64 ;;
esac
if ! /opt/firefly-node/bin/node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major === 22 && minor >= 23 ? 0 : 1)' 2>/dev/null; then
  work=$(mktemp -d)
  trap 'rm -rf -- "$work"' EXIT
  base=https://nodejs.org/dist/latest-v22.x
  curl --fail --show-error --silent --location --output "$work/SHASUMS256.txt" "$base/SHASUMS256.txt"
  pattern="  node-v22\.[0-9]+\.[0-9]+-linux-${arch}\.tar\.xz$"
  grep -E "$pattern" "$work/SHASUMS256.txt" > "$work/checksum"
  read -r _ archive < "$work/checksum"
  curl --fail --show-error --silent --location --output "$work/$archive" "$base/$archive"
  (cd "$work" && sha256sum --check checksum)
  tar --extract --xz --file="$work/$archive" --directory="$work" --no-same-owner
  "$work/${archive%.tar.xz}/bin/node" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major === 22 && minor >= 23 ? 0 : 1)'
  install -d -m 0755 /opt/firefly-node/bin
  install -m 0755 "$work/${archive%.tar.xz}/bin/node" /opt/firefly-node/bin/node
fi

id firefly-deploy >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/firefly-deploy --user-group --shell /bin/bash firefly-deploy
id firefly-admin >/dev/null 2>&1 || useradd --system --no-create-home --user-group --shell /usr/sbin/nologin firefly-admin
install -d -m 0755 -o firefly-deploy -g firefly-deploy "$root" "$root/releases"
install -d -m 0750 -o firefly-admin -g firefly-admin /var/lib/firefly-admin
install -d -m 0755 /usr/local/lib/firefly-deploy
install -m 0755 "$script_dir/receive-release.sh" /usr/local/lib/firefly-deploy/
install -m 0644 "$script_dir/activate-release.mjs" "$script_dir/verify-and-activate.mjs" /usr/local/lib/firefly-deploy/
install -d -m 0700 -o firefly-deploy -g firefly-deploy /var/lib/firefly-deploy/.ssh
printf 'restrict,command="/usr/local/lib/firefly-deploy/receive-release.sh" %s\n' "$key" |
  install -m 0600 -o firefly-deploy -g firefly-deploy /dev/stdin /var/lib/firefly-deploy/.ssh/authorized_keys

sudo_rules='firefly-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart firefly-admin.service, /usr/bin/systemctl stop firefly-admin.service'
printf '%s\n' "$sudo_rules" | visudo -cf -
printf '%s\n' "$sudo_rules" | install -m 0440 /dev/stdin /etc/sudoers.d/firefly-deploy

if [[ ! -e /etc/firefly-admin.env ]]; then
  read -rsp 'New lzvior admin password: ' password
  printf '\n'
  [[ -n $password ]] || { echo 'Admin password is required' >&2; exit 64; }
  hash=$(printf '%s' "$password" | /opt/firefly-node/bin/node --input-type=module -e '
    import fs from "node:fs";
    import { pbkdf2Sync, randomBytes } from "node:crypto";
    const salt = randomBytes(16);
    const hash = pbkdf2Sync(fs.readFileSync(0), salt, 100000, 32, "sha256");
    console.log(`pbkdf2$100000$${salt.toString("base64")}$${hash.toString("base64")}`);
  ')
  unset password
  jwt=$(/opt/firefly-node/bin/node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(randomBytes(48).toString("hex"));')
  printf 'ADMIN_USERNAME=lzvior\nADMIN_PASSWORD_HASH=%s\nJWT_SECRET=%s\n' "$hash" "$jwt" |
    install -m 0600 /dev/stdin /etc/firefly-admin.env
fi
chown root:root /etc/firefly-admin.env
chmod 0600 /etc/firefly-admin.env

# Keep an existing swap setup. Create and persist a dedicated 2 GiB file on a fresh host.
if [[ -z $(swapon --noheadings --show=NAME) ]]; then
  swap=/swapfile-firefly
  if [[ ! -e $swap ]]; then
    (umask 077; fallocate -l 2G "$swap")
    mkswap "$swap"
  fi
  chmod 0600 "$swap"
  swapon "$swap"
  if ! grep -Eq '^/swapfile-firefly[[:space:]]' /etc/fstab; then
    printf '/swapfile-firefly none swap sw 0 0\n' >> /etc/fstab
  fi
fi

install -m 0644 "$script_dir/firefly-admin.service" /etc/systemd/system/firefly-admin.service
install -m 0644 "$script_dir/firefly.nginx.conf" /etc/nginx/conf.d/firefly.conf
systemctl daemon-reload
nginx -t
systemctl enable firefly-admin.service nginx.service
systemctl start nginx.service
systemctl reload nginx.service
printf 'Bootstrap ready. Send the first release through GitHub Actions.\n'
