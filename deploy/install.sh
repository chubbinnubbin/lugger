#!/usr/bin/env bash
# Installs or upgrades Lugger from a release image on the Docker host. Run it next to compose.yaml and .env.
#   ./install.sh v0.2.0 ./lugger-v0.2.0-image.tar.gz   # an image file you copied here (SHA256SUMS next to it)
#   LUGGER_RELEASE_URL=https://host/owner/lugger/releases/download ./install.sh v0.2.0
#       (add LUGGER_RELEASE_TOKEN=... if the release needs a token)
# Checks SHA256SUMS, loads the image, restarts, waits for the health check.
# Rollback: set LUGGER_VERSION in .env back to the old version and `docker compose up -d`.
set -euo pipefail
tag="${1:?usage: install.sh vX.Y.Z [image.tar.gz]}"
ver="${tag#v}"
cd "$(dirname "$0")"
[ -f .env ] || { echo "Create .env first (see .env.example)" >&2; exit 1; }
mkdir -p data && chown 65532:65532 data && chmod 700 data
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
image="lugger-${tag}-image.tar.gz"
if [ -n "${2:-}" ]; then
  cp "$2" "$tmp/$image"
  cp "$(dirname "$2")/SHA256SUMS" "$tmp/SHA256SUMS"
elif [ -n "${LUGGER_RELEASE_URL:-}" ]; then
  auth=(); [ -n "${LUGGER_RELEASE_TOKEN:-}" ] && auth=(-H "Authorization: token ${LUGGER_RELEASE_TOKEN}")
  curl -fsSL "${auth[@]}" -o "$tmp/$image" "${LUGGER_RELEASE_URL}/${tag}/${image}"
  curl -fsSL "${auth[@]}" -o "$tmp/SHA256SUMS" "${LUGGER_RELEASE_URL}/${tag}/SHA256SUMS"
else
  echo "Give an image file, set LUGGER_RELEASE_URL, or build one with: make image" >&2; exit 1
fi
(cd "$tmp" && sha256sum -c --ignore-missing SHA256SUMS)
gunzip -c "$tmp/$image" | docker load
sed -i "s/^LUGGER_VERSION=.*/LUGGER_VERSION=${ver}/" .env
docker compose up -d
for i in $(seq 1 30); do
  if docker exec lugger /usr/local/bin/lugger healthcheck; then
    echo "Lugger ${ver} is up."; exit 0
  fi
  sleep 2
done
echo "Lugger did not come up; check: docker logs lugger" >&2; exit 1
