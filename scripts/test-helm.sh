#!/usr/bin/env bash
set -euo pipefail

helm_bin="${HELM_BIN:-helm}"
chart_dir="${1:-deploy/helm/machaira}"
chart_test_dir=$(mktemp -d)
trap 'rm -rf "${chart_test_dir}"' EXIT

render() {
  local name=$1
  shift
  "${helm_bin}" template machaira "${chart_dir}" "$@" > "${chart_test_dir}/${name}.yaml"
  assert_sidecar_probes "${chart_test_dir}/${name}.yaml"
}

# Inspect each container separately: Machaira must retain its own readiness probe.
# Run for every render, including GPU and deprecated sidecar aliases.
assert_sidecar_probes() {
  awk -v stt="${expected_stt:-6/10}" -v tts="${expected_tts:-6/10}" '
    function check() {
      if (!sidecar) return
      actual = failures "/" timeout
      if ((name == "stt" && actual != stt) || (name == "tts" && actual != tts)) {
        print "Unexpected liveness failureThreshold/timeoutSeconds: " name " " actual " in " FILENAME > "/dev/stderr"
        failed = 1
      }
      if (readiness || !startup || timeout < 10 || failures < 6) {
        print "Unsafe optional sidecar probes: " name " in " FILENAME > "/dev/stderr"
        failed = 1
      }
    }
    /^        - name: / {
      check()
      name = $3
      sidecar = name ~ /^(embeddings|stt|tts)$/
      readiness = startup = timeout = failures = 0
      probe = ""
    }
    /^      [[:alpha:]]/ { check(); sidecar = 0 }
    sidecar && /^          [[:alpha:]]/ { probe = $1 }
    sidecar && /^          readinessProbe:/ { readiness = 1 }
    sidecar && /^          startupProbe:/ { startup = 1 }
    sidecar && probe == "livenessProbe:" && /^            timeoutSeconds:/ { timeout = $2 }
    sidecar && probe == "livenessProbe:" && /^            failureThreshold:/ { failures = $2 }
    END { check(); exit failed }
  ' "$1"
}

"${helm_bin}" lint "${chart_dir}"

render default
if grep -q 'name: MACHAIRA_DEPLOYMENT_PROVIDERS_JSON' "${chart_test_dir}/default.yaml"; then
  echo 'Default render must not register deployment providers' >&2
  exit 1
fi
if grep -Eq '^        - name: (embeddings|stt|tts)$' "${chart_test_dir}/default.yaml"; then
  echo 'Default render must not deploy inference containers' >&2
  exit 1
fi

render embeddings --set inference.embeddings.mode=bundled
grep -q '^        - name: embeddings$' "${chart_test_dir}/embeddings.yaml"
grep -q 'subPath: embedding-model-cache' "${chart_test_dir}/embeddings.yaml"
grep -q 'all-minilm:22m' "${chart_test_dir}/embeddings.yaml"

render stt --set inference.stt.mode=bundled
grep -q '^        - name: stt$' "${chart_test_dir}/stt.yaml"
grep -q 'subPath: stt-model-cache' "${chart_test_dir}/stt.yaml"

render tts --set inference.tts.mode=bundled
grep -q '^        - name: tts$' "${chart_test_dir}/tts.yaml"
grep -q 'ghcr.io/remsky/kokoro-fastapi-cpu:v0.8.0' "${chart_test_dir}/tts.yaml"

render all \
  --set inference.embeddings.mode=bundled \
  --set inference.stt.mode=bundled \
  --set inference.tts.mode=bundled
test "$(grep -Ec '^        - name: (embeddings|stt|tts)$' "${chart_test_dir}/all.yaml")" -eq 3
if grep -Eq 'targetPort: (embeddings|stt|tts)' "${chart_test_dir}/all.yaml"; then
  echo 'Inference ports must not be exposed through the application Service' >&2
  exit 1
fi

expected_stt=7/12 expected_tts=8/15 render custom-probes \
  --set inference.stt.mode=bundled,inference.tts.mode=bundled \
  --set inference.stt.livenessProbe.failureThreshold=7,inference.stt.livenessProbe.timeoutSeconds=12 \
  --set inference.tts.livenessProbe.failureThreshold=8,inference.tts.livenessProbe.timeoutSeconds=15
test "$(grep -Ec '^        - name: (stt|tts)$' "${chart_test_dir}/custom-probes.yaml")" -eq 2

render live -f "${chart_dir}/../values-live.yaml" --set inference.stt.mode=bundled,inference.tts.mode=bundled
grep -Fxq '          image: "ghcr.io/gobha-me/machaira:0.23.0@sha256:6d66583afc7b35329af55a9893b2cdd4490db77ff05652c5808e29679ad2df4d"' "${chart_test_dir}/live.yaml"

# Reusing 0.19.4 values can leave both new probe maps absent. Helm treats
# null overrides as deletions when coalescing the chart defaults.
render reused-values -f "${chart_dir}/../values-live.yaml" \
  --set inference.stt.mode=bundled,inference.tts.mode=bundled \
  --set inference.stt.livenessProbe=null,inference.tts.livenessProbe=null
diff -u "${chart_test_dir}/live.yaml" "${chart_test_dir}/reused-values.yaml"

render plain-tag --set-string image.tag=1.2.3
grep -Fxq '          image: "ghcr.io/gobha-me/machaira:1.2.3"' "${chart_test_dir}/plain-tag.yaml"

render external \
  --set inference.stt.mode=external \
  --set inference.stt.external.baseUrl=http://speech.internal/v1
grep -q 'MACHAIRA_DEPLOYMENT_PROVIDERS_JSON' "${chart_test_dir}/external.yaml"
grep -q 'speech.internal' "${chart_test_dir}/external.yaml"
if grep -q '^        - name: stt$' "${chart_test_dir}/external.yaml"; then
  echo 'External mode must not deploy a sidecar' >&2
  exit 1
fi

render ephemeral \
  --set persistence.enabled=false \
  --set inference.embeddings.mode=bundled \
  --set inference.embeddings.persistence.enabled=false
grep -q 'name: embedding-cache' "${chart_test_dir}/ephemeral.yaml"
if grep -q 'subPath: embedding-model-cache' "${chart_test_dir}/ephemeral.yaml"; then
  echo 'Ephemeral inference cache must not use a PVC subPath' >&2
  exit 1
fi

render gpu \
  --set inference.embeddings.mode=bundled \
  --set inference.embeddings.gpu.enabled=true \
  --set inference.stt.mode=bundled \
  --set inference.stt.gpu.enabled=true \
  --set inference.tts.mode=bundled \
  --set inference.tts.gpu.enabled=true
test "$(grep -c 'nvidia.com/gpu: 1' "${chart_test_dir}/gpu.yaml")" -eq 3
grep -q 'ghcr.io/speaches-ai/speaches:0.8.3-cuda' "${chart_test_dir}/gpu.yaml"
grep -q 'ghcr.io/remsky/kokoro-fastapi-gpu:v0.8.0' "${chart_test_dir}/gpu.yaml"

render legacy --set stt.sidecar.enabled=true --set tts.sidecar.enabled=true
grep -q '^        - name: stt$' "${chart_test_dir}/legacy.yaml"
grep -q '^        - name: tts$' "${chart_test_dir}/legacy.yaml"
grep -q 'MACHAIRA_DEPLOYMENT_PROVIDERS_JSON' "${chart_test_dir}/legacy.yaml"

if "${helm_bin}" template machaira "${chart_dir}" \
  --set inference.tts.mode=external > "${chart_test_dir}/invalid-external.yaml" 2>&1; then
  echo 'External mode without a base URL must fail validation' >&2
  exit 1
fi

if "${helm_bin}" template machaira "${chart_dir}" \
  --set tts.sidecar.enabled=true \
  --set inference.tts.mode=external \
  --set inference.tts.external.baseUrl=http://speech.internal/v1 \
  > "${chart_test_dir}/invalid-conflict.yaml" 2>&1; then
  echo 'Conflicting legacy and canonical modes must fail validation' >&2
  exit 1
fi

echo 'Helm inference render matrix passed'
