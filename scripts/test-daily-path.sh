#!/usr/bin/env bash
set -euo pipefail

docker_bin="${DOCKER_BIN:-docker}"
image="${MACHAIRA_SMOKE_IMAGE:-machaira:compose-ci}"
repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
container=""

cleanup() {
  local status=$?
  if [[ -n "${container}" ]]; then
    if [[ "${status}" != 0 ]]; then
      "${docker_bin}" logs "${container}" >&2 || true
    fi
    "${docker_bin}" rm -f -v "${container}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# A new container/anonymous data volume and a loopback-only HTTP port. The
# fixture-only repository cache prevents network catalogue warm-up from making
# this daily-use check depend on third-party repository availability.
container=$("${docker_bin}" run --detach --pull=never --publish 127.0.0.1::5274 \
  --env NODE_ENV=development \
  --env "MACHAIRA_SECRET_KEY=$(openssl rand -base64 32)" \
  --entrypoint sh "${image}" -ec '
    cache=/app/server/data/sword/.sword/InstallMgr
    mkdir -p "$cache"
    printf "[Sources]\nFTPSource=DailyPathFixture|127.0.0.1|/unused\n" > "$cache/InstallMgr.conf"
    exec node server/dist/index.js
  ')
address=$("${docker_bin}" port "${container}" 5274/tcp)
[[ "${address}" =~ ^127\.0\.0\.1:[0-9]+$ ]]
origin="http://${address}"

for attempt in $(seq 1 90); do
  if curl --fail --silent --max-time 2 "${origin}/api/health" >/dev/null; then
    cd "${repo_dir}"
    node --import tsx scripts/test-daily-path.mjs "${origin}"
    exit 0
  fi
  sleep 1
done
echo 'Daily-path container did not become healthy' >&2
exit 1
