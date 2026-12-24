#!/usr/bin/env bash
set -euo pipefail

docker_bin="${DOCKER_BIN:-docker}"
compose=("${docker_bin}" compose)
repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
test_dir=$(mktemp -d)
smoke_project=""

cleanup() {
  if [[ -n "${smoke_project}" ]]; then
    COMPOSE_PROFILES=easy \
      MACHAIRA_ENV_FILE="${test_dir}/app.env" \
      MACHAIRA_PORT="${smoke_port}" \
      MACHAIRA_SMOKE_IMAGE="${MACHAIRA_SMOKE_IMAGE:-machaira:compose-smoke}" \
      "${compose[@]}" --project-directory "${repo_dir}" \
        -p "${smoke_project}" \
        -f "${repo_dir}/compose.yaml" \
        -f "${repo_dir}/deploy/compose/smoke.yaml" \
        down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "${test_dir}"
}
trap cleanup EXIT

secret=$(openssl rand -base64 32)
printf 'MACHAIRA_SECRET_KEY=%s\n' "${secret}" > "${test_dir}/app.env"

dc() {
  local profile=$1
  shift
  COMPOSE_PROFILES="${profile}" \
    MACHAIRA_ENV_FILE="${test_dir}/app.env" \
    "${compose[@]}" --project-directory "${repo_dir}" -f "${repo_dir}/compose.yaml" "$@"
}

render() {
  local name=$1
  local profile=$2
  shift 2
  dc "${profile}" "$@" config > "${test_dir}/${name}.yaml"
}

render app ""
render embeddings embeddings
render stt stt
render tts tts
render voice voice
render easy easy
render gpu easy -f "${repo_dir}/deploy/compose/gpu.yaml"

test "$(dc "" config --services)" = "machaira"
test "$(dc embeddings config --services | sort | tr '\n' ' ')" = "embeddings embeddings-model machaira "
test "$(dc voice config --services | sort | tr '\n' ' ')" = "machaira stt stt-model tts "
test "$(dc easy config --services | sort | tr '\n' ' ')" = "embeddings embeddings-model machaira stt stt-model tts "

grep -q 'host_ip: 127.0.0.1' "${test_dir}/app.yaml"
grep -q 'published: "5274"' "${test_dir}/app.yaml"
if grep -Eq 'published: "(11434|8000|8880)"' "${test_dir}/easy.yaml"; then
  echo 'Inference ports must not be published' >&2
  exit 1
fi

grep -q 'ollama/ollama:0.32.15' "${test_dir}/embeddings.yaml"
grep -q 'all-minilm:22m' "${test_dir}/embeddings.yaml"
grep -q 'ghcr.io/speaches-ai/speaches:0.8.3-cpu' "${test_dir}/stt.yaml"
grep -q 'Systran/faster-whisper-small' "${test_dir}/stt.yaml"
grep -q 'ghcr.io/remsky/kokoro-fastapi-cpu:v0.8.0' "${test_dir}/tts.yaml"
grep -q '/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777' "${test_dir}/tts.yaml"
grep -q 'http://embeddings:11434/v1' "${test_dir}/easy.yaml"
grep -q 'http://stt:8000/v1' "${test_dir}/easy.yaml"
grep -q 'http://tts:8880/v1' "${test_dir}/easy.yaml"
test "$(grep -c 'driver: nvidia' "${test_dir}/gpu.yaml")" -eq 3
grep -q 'ghcr.io/speaches-ai/speaches:0.8.3-cuda' "${test_dir}/gpu.yaml"
grep -q 'ghcr.io/remsky/kokoro-fastapi-gpu:v0.8.0' "${test_dir}/gpu.yaml"

printf '%s\n' \
  "MACHAIRA_SECRET_KEY=${secret}" \
  'MACHAIRA_DEPLOYMENT_PROVIDERS_JSON={"embeddings":{"source":"external","engine":"openai-compatible","baseUrl":"http://host.docker.internal:11434/v1","model":"external-model","batchSize":16}}' \
  > "${test_dir}/external.env"
COMPOSE_PROFILES="" \
  MACHAIRA_ENV_FILE="${test_dir}/external.env" \
  "${compose[@]}" --project-directory "${repo_dir}" -f "${repo_dir}/compose.yaml" \
  config > "${test_dir}/external.yaml"
grep -q 'host.docker.internal:11434/v1' "${test_dir}/external.yaml"
if grep -q 'source.*bundled' "${test_dir}/external.yaml"; then
  echo 'App-only external configuration must not register bundled providers' >&2
  exit 1
fi

echo 'Compose render matrix passed'

if [[ "${MACHAIRA_COMPOSE_SMOKE:-0}" != "1" ]]; then
  exit 0
fi

smoke_port=$((15274 + ($$ % 1000)))

smoke_dc() {
  COMPOSE_PROFILES=easy \
    MACHAIRA_ENV_FILE="${test_dir}/app.env" \
    MACHAIRA_PORT="${smoke_port}" \
    MACHAIRA_SMOKE_IMAGE="${MACHAIRA_SMOKE_IMAGE:-machaira:compose-smoke}" \
    "${compose[@]}" --project-directory "${repo_dir}" \
      -p "${smoke_project}" \
      -f "${repo_dir}/compose.yaml" \
      -f "${repo_dir}/deploy/compose/smoke.yaml" "$@"
}

wait_for_health() {
  local attempt
  for attempt in $(seq 1 90); do
    if curl --fail --silent "http://127.0.0.1:${smoke_port}/api/health" >/dev/null; then
      return 0
    fi
    sleep 1
  done
  smoke_dc ps >&2
  smoke_dc logs --no-color >&2
  return 1
}

# Bound Docker reads independently of the service health wait.
read_smoke_docker() {
  node -e '
    const { spawnSync } = require("node:child_process")
    const [, docker, ...args] = process.argv
    const result = spawnSync(docker, args, { stdio: "inherit", timeout: 60000, killSignal: "SIGKILL" })
    if (result.error) console.error("Machaira smoke inspection command failed:", result.error.code)
    process.exitCode = result.status ?? 1
  ' -- "${docker_bin}" "$@"
}

smoke_container() {
  local container
  container=$(smoke_dc ps --quiet machaira) || return 1
  if [[ ! "${container}" =~ ^[a-f0-9]{64}$ ]]; then
    echo 'Cannot identify the running Machaira smoke container' >&2
    return 1
  fi
  printf '%s\n' "${container}"
}

inspect_smoke_metadata() {
  local container=$1 metadata
  # Request only fields used for identity, start and mount custody.
  metadata=$(read_smoke_docker inspect --type container --format \
    '{"id":{{json .Id}},"image":{{json .Image}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"running":{{json .State.Running}},"status":{{json .State.Status}},"startedAt":{{json .State.StartedAt}},"readonly":{{json .HostConfig.ReadonlyRootfs}},"workdir":{{json .Config.WorkingDir}},"mounts":[{{range $i, $m := .Mounts}}{{if $i}},{{end}}{"type":{{json $m.Type}},"destination":{{json $m.Destination}},"name":{{json $m.Name}}}{{end}}],"tmpfs":{{json .HostConfig.Tmpfs}}}' \
    "${container}") || return 1
  node - "${metadata}" "${container}" "${smoke_project}" "${expected_image}" <<'METADATA'
try {
  const [, , raw, container, project, expectedImage] = process.argv
  let state
  try {
    state = JSON.parse(raw)
  } catch {
    throw new Error('unreadable inspection result')
  }
  if (state.id !== container || state.project !== project || state.service !== 'machaira' ||
      state.image !== expectedImage || state.running !== true || state.status !== 'running' ||
      state.readonly !== true || state.workdir !== '/app' || !Array.isArray(state.mounts))
    throw new Error('cannot identify the running, unshadowed Machaira smoke image')

  const start = typeof state.startedAt === 'string' &&
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(state.startedAt)
  if (!start || !Number.isFinite(Date.parse(state.startedAt)) ||
      new Date(state.startedAt).toISOString().slice(0, 19) !== start[1] ||
      start[1] <= '0001-01-01T00:00:00')
    throw new Error('missing or invalid container start time')
  const startedAt = start[1] + '.' + (start[2] ?? '').padEnd(9, '0') + 'Z'

  const mounts = new Map()
  const database = '/app/server/data'
  for (const mount of state.mounts) {
    if (mounts.has(mount.destination)) throw new Error('duplicate smoke mount')
    if (mount.destination === database && mount.type === 'volume' && mount.name === project + '_machaira-data')
      mounts.set(database, { type: 'volume', destination: database, name: mount.name })
    else if (mount.destination === '/tmp' && mount.type === 'tmpfs')
      mounts.set('/tmp', { type: 'tmpfs', destination: '/tmp' })
    else
      throw new Error('unexpected smoke mount')
  }
  const tmpfs = state.tmpfs ?? {}
  if (typeof tmpfs !== 'object' || Array.isArray(tmpfs) ||
      Object.keys(tmpfs).some(destination => destination !== '/tmp') ||
      (Object.hasOwn(tmpfs, '/tmp') && typeof tmpfs['/tmp'] !== 'string') ||
      !mounts.has(database) || (!mounts.has('/tmp') && !Object.hasOwn(tmpfs, '/tmp')))
    throw new Error('missing or unexpected smoke mount')
  console.log(startedAt + '\t' + JSON.stringify({
    container, project, startedAt, image: state.image, readonly: true, workdir: '/app',
    mounts: [mounts.get(database), { type: 'tmpfs', destination: '/tmp' }]
  }))
} catch (error) {
  console.error(`Machaira smoke metadata inspection failed: ${error.message}`)
  process.exitCode = 1
}
METADATA
}

# Run the same file inspection on the CI host build and in each selected container.
asset_inspector="${test_dir}/inspect-assets.cjs"
cat > "${asset_inspector}" <<'NODE'
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const [, , mode, expectedRoot, container, startedAt] = process.argv
const appRoot = fs.realpathSync.native('.')
const data = 'server/data'
const covered = new Set()
const links = []
const forbidden = [
  'scripts/522-profile-audit.cjs',
  '522-profile-audit.cjs',
  'MACHAIRA_522_PROFILE_AUDIT',
  'body-text-negative.html',
  'typography-negative.html',
  'data-a11y-fixture="body-text-transform"',
  'This text directly belongs to the body.',
  'Readable at both minimums.'
].map(value => Buffer.from(value))
const overlap = Math.max(...forbidden.map(value => value.length)) - 1
const buffer = Buffer.alloc(65536 + overlap)
const shipped = new Set([
  'package.json', 'package-lock.json', 'client/package.json', 'client/dist/index.html',
  'server/package.json', 'server/dist/index.js', 'shared/package.json', 'shared/dist/index.js'
])
const directories = new Set(['node_modules', 'server/node_modules', 'server/resources', 'client/dist/assets'])
let entries = 0
let bytes = 0

function readAsset(file, limit) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const source = fs.lstatSync(file)
  if (!source.isFile() || fs.realpathSync.native(file) !== path.join(appRoot, file))
    throw new Error(`noncanonical or nonregular entry file ${file}`)
  const fd = fs.openSync(file, flags)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.dev !== source.dev || stat.ino !== source.ino ||
        stat.size < 1 || stat.size > limit)
      throw new Error(`invalid entry file size or type ${file}`)
    const content = Buffer.alloc(stat.size)
    for (let offset = 0; offset < content.length;) {
      const count = fs.readSync(fd, content, offset, content.length - offset, null)
      if (!count) throw new Error(`incomplete entry file ${file}`)
      offset += count
    }
    const after = fs.fstatSync(fd)
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
      throw new Error(`entry file changed during inspection ${file}`)
    return content
  } finally {
    fs.closeSync(fd)
  }
}

function requireClientAssets() {
  for (const dir of ['client', 'client/dist', 'client/dist/assets']) {
    if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== path.join(appRoot, dir))
      throw new Error(`noncanonical or missing entry directory ${dir}`)
  }

  const index = 'client/dist/index.html'
  const indexBytes = readAsset(index, 64 * 1024)
  const page = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(indexBytes)
  // Accept the stock Vite document shape. Extra markup or attributes can change
  // which resources are active, including policies elsewhere in the document.
  const head = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    '  <title>Sword</title>',
    '  <link rel="icon" type="image/svg+xml" href="/favicon.svg">',
    '  <link rel="preload" as="font" type="font/woff2" href="/fonts/newsreader-v26-latin-normal.woff2" crossorigin>'
  ]
  const tail = ['</head>', '<body>', '  <div id="app"></div>', '</body>', '</html>', '']
  const lines = page.split('\n')
  const script = /^  <script type="module" crossorigin src="(\/assets\/index-[\w-]{8}\.js)"><\/script>$/
    .exec(lines[head.length])
  const stylesheet = /^  <link rel="stylesheet" crossorigin href="(\/assets\/index-[\w-]{8}\.css)">$/
    .exec(lines[head.length + 1])
  if (!script || !stylesheet || page !== [...head, script[0], stylesheet[0], ...tail].join('\n'))
    throw new Error('entry document differs from the approved Vite markup')

  const entry = [[index, indexBytes]]
  for (const url of [script[1], stylesheet[1]]) {
    const file = 'client/dist' + url
    shipped.add(file)
    entry.push([file, readAsset(file, 64 * 1024 * 1024)])
  }
  return entry.map(([file, content]) => ({
    path: file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex')
  }))
}

function check(value, location) {
  if (forbidden.some(marker => value.includes(marker)))
    throw new Error(`test adapter or fixture in ${location}`)
}

function scan(dir, depth) {
  if (depth > 64) throw new Error('image scan depth exceeded')
  const listing = fs.opendirSync(dir, { encoding: 'buffer' })
  try {
    for (let entry; (entry = listing.readSync());) {
      if (++entries > 100000) throw new Error('image scan entry limit exceeded')
      check(entry.name, dir)
      const name = entry.name.toString()
      if (!Buffer.from(name).equals(entry.name)) throw new Error('undecodable image path')
      const file = path.join(dir, name)
      if (name === 'body-text-transform.html') throw new Error(`test adapter or fixture in ${file}`)
      if (file === data) continue // The only verified mount is runtime data.
      if (entry.isDirectory()) {
        directories.delete(file)
        scan(file, depth + 1)
        covered.add(file)
      } else if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(file, { encoding: 'buffer' })
        check(target, file)
        const decoded = target.toString()
        if (!Buffer.from(decoded).equals(target)) throw new Error(`uninspectable link ${file}`)
        links.push(file)
      } else if (entry.isFile()) {
        const fd = fs.openSync(file, 'r')
        let carry = 0
        let total = 0
        try {
          for (let count; (count = fs.readSync(fd, buffer, carry, 65536, null));) {
            total += count
            bytes += count
            if (bytes > 1024 ** 3) throw new Error('image scan byte limit exceeded')
            const chunk = buffer.subarray(0, carry + count)
            check(chunk, file)
            carry = Math.min(overlap, chunk.length)
            chunk.copy(buffer, 0, chunk.length - carry)
          }
        } finally {
          fs.closeSync(fd)
        }
        covered.add(file)
        if (total > 0) shipped.delete(file)
      } else {
        throw new Error(`uninspectable image entry ${file}`)
      }
    }
  } finally {
    listing.closeSync()
  }
}

try {
  if (appRoot !== expectedRoot) throw new Error('unexpected entry inspection working directory')
  if (mode === 'host') {
    console.log(JSON.stringify(requireClientAssets()))
  } else {
    if (mode !== 'image') throw new Error('unexpected entry inspection mode')
    const assets = requireClientAssets()
    scan('.', 0)
    for (const link of links) {
      const resolved = path.relative(appRoot, fs.realpathSync.native(link))
      if (!covered.has(resolved) || resolved === data || resolved.startsWith(data + '/'))
        throw new Error(`uninspectable link ${link}`)
    }
    if (shipped.size || directories.size)
      throw new Error(`missing shipped output: ${[...shipped, ...directories].join(', ')}`)
    console.log(JSON.stringify({ container, startedAt, assets }))
  }
} catch (error) {
  console.error(`Machaira smoke ${mode} entry inspection failed: ${error.message}`)
  process.exitCode = 1
}
NODE

# CI generates client/dist before it builds the image. Freeze that separate
# reference before creating the smoke project.
host_assets=$(cd "${repo_dir}" && node "${asset_inspector}" host "${repo_dir}")

confirm_smoke_start() {
  local container=$1 metadata=$2 current observed
  current=$(smoke_container) && observed=$(inspect_smoke_metadata "${container}") || return 1
  if [[ "${current}" != "${container}" || "${observed}" != "${metadata}" ]]; then
    echo 'Machaira smoke container identity or start changed during inspection' >&2
    return 1
  fi
}

inspect_smoke_output() {
  local container=$1 metadata=$2 app_root=/app started_at inspected expected
  started_at=${metadata%%$'\t'*}
  expected=$(printf '{"container":"%s","startedAt":"%s","assets":%s}' "${container}" "${started_at}" "${host_assets}")
  inspected=$(read_smoke_docker exec -i --workdir "${app_root}" "${container}" \
    node - image "${app_root}" "${container}" "${started_at}" < "${asset_inspector}") || return 1
  if [[ "${inspected}" != "${expected}" ]]; then
    echo 'Machaira smoke entry evidence is incomplete, misbound, or differs from the host build' >&2
    return 1
  fi
  confirm_smoke_start "${container}" "${metadata}"
}

require_first_retired() {
  local state
  state=$(read_smoke_docker container ls --all --no-trunc --filter "id=$1" --format '{{.ID}} {{.State}}') || return 1
  case "${state}" in
    ''|"$1 exited"|"$1 dead") ;;
    *)
      echo 'First Machaira smoke container retirement could not be verified' >&2
      return 1
      ;;
  esac
  if [[ -z "${state}" ]]; then
    state="$1 absent"
  fi
  printf '%s\n' "${state}"
}

report_smoke_start() {
  printf 'Machaira smoke start %s on-disk evidence %s entry=%s\n' "$1" "${2#*$'\t'}" "${host_assets}"
}

smoke_owner() {
  local route=$1 expected_status=$2 expected_owner_id=$3
  shift 3
  local response="${test_dir}/owner.json" status
  if ! status=$(curl --disable --fail --silent --max-time 15 --max-filesize 16384 \
    --output "${response}" --write-out '%{http_code}' "$@" \
    --header 'content-type: application/json' --data "${owner_credentials}" \
    "http://127.0.0.1:${smoke_port}/api/auth/${route}"); then
    printf 'Machaira smoke %s HTTP request failed\n' "${route}" >&2
    return 1
  fi
  if [[ "${status}" != "${expected_status}" ]]; then
    printf 'Machaira smoke %s returned an unexpected HTTP status\n' "${route}" >&2
    return 1
  fi

  # Both routes return { user }. Bootstrap creates an admin with a UUID.
  # Compare that same public identity after recreation and emit only its ID
  # to the caller, never the response or session headers.
  node - "${response}" "${owner_username}" "${expected_owner_id}" <<'OWNER'
const fs = require('node:fs')
try {
  const [, , file, username, expectedId] = process.argv
  if (fs.statSync(file).size > 16384) throw new Error()
  const { user } = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (user?.username !== username || user?.role !== 'admin' ||
      typeof user?.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(user.id) ||
      (expectedId && user.id !== expectedId))
    throw new Error()
  if (!expectedId) console.log(user.id)
} catch {
  console.error('Machaira smoke response did not identify the expected owner')
  process.exitCode = 1
}
OWNER
}

expected_image=$(read_smoke_docker image inspect --format '{{.Id}}' "${MACHAIRA_SMOKE_IMAGE:-machaira:compose-smoke}")
if [[ ! "${expected_image}" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo 'Cannot identify the intended Machaira smoke build' >&2
  exit 1
fi
smoke_project="machaira-compose-smoke-$$"
smoke_dc up --detach
first_container=$(smoke_container)
first_metadata=$(inspect_smoke_metadata "${first_container}")
inspect_smoke_output "${first_container}" "${first_metadata}"
wait_for_health

cookie_jar="${test_dir}/cookies.txt"
owner_username=ComposeOwner
printf -v owner_credentials '{"username":"%s","password":"correct horse battery staple"}' "${owner_username}"
owner_id=$(smoke_owner bootstrap 201 '' --cookie-jar "${cookie_jar}")

curl --fail --silent --cookie "${cookie_jar}" \
  "http://127.0.0.1:${smoke_port}/api/providers/deployment" |
  node -e '
    let raw = ""
    process.stdin.on("data", chunk => { raw += chunk })
    process.stdin.on("end", () => {
      const providers = JSON.parse(raw).providers
      for (const capability of ["embeddings", "stt", "tts"]) {
        if (providers[capability]?.readiness?.state !== "ready") process.exit(1)
      }
    })
  '

# Recreate the stack without deleting volumes, then prove the owner account survived.
confirm_smoke_start "${first_container}" "${first_metadata}"
report_smoke_start 1 "${first_metadata}"
smoke_dc down --remove-orphans
first_retirement=$(require_first_retired "${first_container}")
printf 'Machaira smoke first container retired before second up: %s\n' "${first_retirement}"
smoke_dc up --detach
second_container=$(smoke_container)
if [[ "${second_container}" == "${first_container}" ]]; then
  echo 'Machaira smoke reused the first container identity' >&2
  exit 1
fi
second_metadata=$(inspect_smoke_metadata "${second_container}")
if [[ ! "${second_metadata%%$'\t'*}" > "${first_metadata%%$'\t'*}" ]]; then
  echo 'Machaira smoke second start time did not follow the first' >&2
  exit 1
fi
inspect_smoke_output "${second_container}" "${second_metadata}"
wait_for_health
smoke_owner login 200 "${owner_id}"

confirm_smoke_start "${second_container}" "${second_metadata}"
require_first_retired "${first_container}" >/dev/null
echo 'Machaira smoke login HTTP 200 verified the bootstrapped owner'
report_smoke_start 2 "${second_metadata}"

echo 'Compose startup, provider wiring, persistence, and on-disk host entry comparison passed'
