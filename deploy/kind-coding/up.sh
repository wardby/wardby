#!/usr/bin/env bash
# Brings up the local `kind`-based proof harness for JOB_LAUNCHER=kubernetes:
# a `kind` cluster named `wardby` (context `kind-wardby`), a local registry
# at localhost:5001, and the in-cluster coding proxy. Run from the repo
# root: `bash deploy/kind-coding/up.sh`.
#
# Reads .env.local at run time for DATABASE_URL, OPENAI_API_KEY,
# ANTHROPIC_API_KEY, and the optional GEMINI_API_KEY (only those four names —
# nothing else in the file is sourced or exported) and builds the proxy's Secret manifest itself. The
# values only ever exist as this script's own bash variables and on a
# pipe's stdin into `kubectl apply -f -`; they are never passed as a
# command-line argument to any subprocess (so they never appear in that
# process's argv, which `ps` can read for the process's whole lifetime),
# never echoed, and never written to a tracked file. See
# deploy/kind-coding/README.md.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

MANIFEST_DIR="deploy/kind-coding"
CLUSTER_NAME="wardby"
KUBE_CONTEXT="kind-${CLUSTER_NAME}"
REGISTRY_NAME="kind-registry"
REGISTRY_PORT="5001"
TOTAL_STEPS=10

# low-power mode selection
# WARDBY_LOW_POWER=1 applies the kind-low-power overlay (the power Role the control
# plane needs to scale the coding proxy and native gateway); unset or 0 applies the
# plain kind overlay and removes that Role. The control plane itself runs on the
# host, so it needs WARDBY_LOW_POWER=1 in its own environment too.
LOW_POWER="${WARDBY_LOW_POWER:-0}"
case "$LOW_POWER" in 0|1) ;; *) echo "up.sh: WARDBY_LOW_POWER must be 0 or 1" >&2; exit 1 ;; esac
OVERLAY_DIR_NAME=kind
LOW_POWER_LABEL=off
if [ "$LOW_POWER" = 1 ]; then
  OVERLAY_DIR_NAME=kind-low-power
  LOW_POWER_LABEL=on
fi
# WARDBY_DEPENDENCY_CACHE=true adds the run dependency cache: BLOB_STORE=local on the
# coding proxy, backed by an emptyDir (not durable -- snapshots vanish when the proxy
# pod restarts). Unset or false leaves the proxy with no blob store.
DEPENDENCY_CACHE="${WARDBY_DEPENDENCY_CACHE:-false}"
case "$DEPENDENCY_CACHE" in true|false) ;; *) echo "up.sh: WARDBY_DEPENDENCY_CACHE must be true or false (got \"$DEPENDENCY_CACHE\")." >&2; exit 1 ;; esac
if [ "$DEPENDENCY_CACHE" = true ]; then
  OVERLAY_DIR_NAME="${OVERLAY_DIR_NAME}-dependency-cache"
  echo "up.sh: dependency cache is on (local blob store, not durable)."
fi
OVERLAY="${MANIFEST_DIR}/manifests/overlays/${OVERLAY_DIR_NAME}"
# end low-power mode selection

for bin in kind kubectl docker; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "up.sh: '$bin' is required but not found on PATH." >&2
    exit 1
  fi
done

if [[ ! -f .env.local ]]; then
  echo "up.sh: .env.local not found at repo root; create it before running up.sh." >&2
  exit 1
fi

# Reads exactly one variable's value out of .env.local without sourcing the
# file (so nothing else in it is ever exported into this process). Handles
# an optional leading `export `, and a value that's unquoted, single-quoted,
# or double-quoted.
env_value() {
  local name="$1" line raw len
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}=" .env.local | tail -n 1)" || true
  if [[ -z "$line" ]]; then
    echo "up.sh: ${name} must be set in .env.local." >&2
    exit 1
  fi
  raw="${line#*=}"
  len=${#raw}
  # bash 3.2 (macOS's default /bin/bash) has no negative-length substring
  # form, hence the explicit `len-2` rather than `${raw:1:-1}`.
  if [[ "$raw" == \"*\" && "$raw" == *\" ]]; then
    raw="${raw:1:len-2}"
  elif [[ "$raw" == \'*\' && "$raw" == *\' ]]; then
    raw="${raw:1:len-2}"
  fi
  printf '%s' "$raw"
}

# Like env_value, but an unset or empty variable gives an empty value rather
# than stopping the script (for optional keys).
optional_env_value() {
  if grep -qE "^[[:space:]]*(export[[:space:]]+)?${1}=" .env.local; then
    env_value "$1"
  fi
}

# base64-encodes one value with no external command ever seeing it in its
# own argv: `printf` here is bash's builtin, not `/usr/bin/printf`, so it
# never becomes a separate process with its own ps-visible command line.
# `base64 | tr -d '\n'` (rather than a `-w0`/`-b0` flag) works identically
# on both GNU (Linux) and BSD (macOS) base64.
b64() {
  printf '%s' "$1" | base64 | tr -d '\n'
}

echo "==> 1/${TOTAL_STEPS} local registry"
if [[ "$(docker inspect -f '{{.State.Running}}' "$REGISTRY_NAME" 2>/dev/null || true)" == "true" ]]; then
  echo "    $REGISTRY_NAME already running"
elif docker inspect "$REGISTRY_NAME" >/dev/null 2>&1; then
  echo "    $REGISTRY_NAME exists but is stopped; starting it"
  docker start "$REGISTRY_NAME" >/dev/null
else
  docker run -d --restart=always -p "127.0.0.1:${REGISTRY_PORT}:5000" --network bridge --name "$REGISTRY_NAME" registry:2
fi

echo "==> 2/${TOTAL_STEPS} kind cluster"
if ! kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"; then
  kind create cluster --config "${MANIFEST_DIR}/kind-config.yaml"
else
  echo "    cluster '$CLUSTER_NAME' already exists"
fi

echo "==> 3/${TOTAL_STEPS} wire the registry into containerd on every node"
while IFS= read -r node; do
  docker exec "$node" mkdir -p "/etc/containerd/certs.d/localhost:${REGISTRY_PORT}"
  cat <<EOF | docker exec -i "$node" cp /dev/stdin "/etc/containerd/certs.d/localhost:${REGISTRY_PORT}/hosts.toml"
[host."http://${REGISTRY_NAME}:5000"]
EOF
done < <(kind get nodes --name "$CLUSTER_NAME")

if ! docker network inspect kind >/dev/null 2>&1; then
  echo "up.sh: expected a docker network named 'kind' to exist after 'kind create cluster'." >&2
  exit 1
fi
# Only "already connected" is a benign, idempotent no-op; any other failure
# (e.g. the registry container not existing, a daemon error) must not be
# swallowed.
if ! connect_output="$(docker network connect kind "$REGISTRY_NAME" 2>&1)"; then
  if [[ "$connect_output" != *"already exists"* && "$connect_output" != *"already attached"* ]]; then
    echo "up.sh: docker network connect kind ${REGISTRY_NAME} failed: ${connect_output}" >&2
    exit 1
  fi
fi

echo "==> 4/${TOTAL_STEPS} document the local registry (KEP-1755)"
# kind's documented local-registry recipe: https://kind.sigs.k8s.io/docs/user/local-registry/
cat <<EOF | kubectl --context "$KUBE_CONTEXT" apply -f -
apiVersion: v1
kind: ConfigMap
metadata:
  name: local-registry-hosting
  namespace: kube-public
data:
  localRegistryHosting.v1: |
    host: "localhost:${REGISTRY_PORT}"
    help: "https://kind.sigs.k8s.io/docs/user/local-registry/"
EOF

echo "==> 5/${TOTAL_STEPS} build and push the worker, node-python worker, runtime, Claude and Gemini CLI images"
docker build -f src/coding-worker/Dockerfile -t "localhost:${REGISTRY_PORT}/wardby-coding-worker:dev" .
docker build -f src/coding-worker/Dockerfile.node-python --build-arg PYTHON_DEFAULT_VERSION=3.12 -t "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python:dev" .
# `python` in a node-python image is the version it is built for, so each toolchainVersion has its own image.
docker build -f src/coding-worker/Dockerfile.node-python --build-arg PYTHON_DEFAULT_VERSION=3.13 -t "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-13:dev" .
docker build -f src/coding-worker/Dockerfile.node-python --build-arg PYTHON_DEFAULT_VERSION=3.14 -t "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-14:dev" .
docker build -f deploy/Dockerfile --target runtime -t "localhost:${REGISTRY_PORT}/wardby-runtime:dev" .
docker build -f src/claude-coding-worker/Dockerfile -t "localhost:${REGISTRY_PORT}/wardby-claude-coding-worker:dev" .
docker build -f src/claude-tool-runner/Dockerfile -t "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner:dev" .
docker build -f src/claude-tool-runner/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.12 -t "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python:dev" .
docker build -f src/claude-tool-runner/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.13 -t "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-13:dev" .
docker build -f src/claude-tool-runner/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.14 -t "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-14:dev" .
docker build -f src/gemini-coding-worker/Dockerfile -t "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker:dev" .
docker build -f src/gemini-coding-worker/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.12 -t "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python:dev" .
docker build -f src/gemini-coding-worker/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.13 -t "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-13:dev" .
docker build -f src/gemini-coding-worker/Dockerfile --target node-python --build-arg PYTHON_DEFAULT_VERSION=3.14 -t "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-14:dev" .
docker build -f src/native-worker/Dockerfile -t "localhost:${REGISTRY_PORT}/wardby-native-worker:dev" .
docker push "localhost:${REGISTRY_PORT}/wardby-coding-worker:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-13:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-14:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-runtime:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-claude-coding-worker:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-13:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-14:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-13:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-14:dev"
docker push "localhost:${REGISTRY_PORT}/wardby-native-worker:dev"
# The digest in this registry: an image also tagged for another registry has a
# digest for each, in no promised order.
registry_digest() {
  local repo="${1%:*}" digest
  digest="$(docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1" | awk -v want="${repo}@" 'index($0, want) == 1 { print; exit }')"
  if [ -z "$digest" ]; then
    echo "up.sh: $1 has no digest in its registry after the push." >&2
    return 1
  fi
  printf '%s\n' "$digest"
}
WORKER_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-coding-worker:dev")"
WORKER_NODE_PYTHON_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python:dev")"
WORKER_NODE_PYTHON_313_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-13:dev")"
WORKER_NODE_PYTHON_314_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-coding-worker-node-python-3-14:dev")"
RUNTIME_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-runtime:dev")"
NATIVE_WORKER_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-native-worker:dev")"
CLAUDE_WORKER_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-claude-coding-worker:dev")"
CLAUDE_TOOL_RUNNER_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner:dev")"
CLAUDE_TOOL_RUNNER_NODE_PYTHON_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python:dev")"
CLAUDE_TOOL_RUNNER_NODE_PYTHON_313_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-13:dev")"
CLAUDE_TOOL_RUNNER_NODE_PYTHON_314_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-claude-tool-runner-node-python-3-14:dev")"
GEMINI_WORKER_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker:dev")"
GEMINI_WORKER_NODE_PYTHON_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python:dev")"
GEMINI_WORKER_NODE_PYTHON_313_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-13:dev")"
GEMINI_WORKER_NODE_PYTHON_314_DIGEST="$(registry_digest "localhost:${REGISTRY_PORT}/wardby-gemini-coding-worker-node-python-3-14:dev")"

echo "==> 6/${TOTAL_STEPS} verify the worker images have tar, head, and test"
# Both worker images (plain node, and the node-python toolchain agents on CODING_WORKER_IMAGE_NODE_PYTHON_3_12
# use) need this: the run pod's keeper seeds and collects the workspace through them. The Claude and
# Gemini CLI worker images' keepers need the same.
for image_digest in "$WORKER_DIGEST" "$WORKER_NODE_PYTHON_DIGEST" "$WORKER_NODE_PYTHON_313_DIGEST" "$WORKER_NODE_PYTHON_314_DIGEST" "$CLAUDE_WORKER_DIGEST" "$GEMINI_WORKER_DIGEST" "$GEMINI_WORKER_NODE_PYTHON_DIGEST" "$GEMINI_WORKER_NODE_PYTHON_313_DIGEST" "$GEMINI_WORKER_NODE_PYTHON_314_DIGEST"; do
  if ! docker run --rm --entrypoint sh "$image_digest" -c 'command -v tar && command -v head && command -v test' >/dev/null; then
    echo "up.sh: worker image $image_digest is missing tar, head, or test; Task 5's seeding and collection depend on them." >&2
    exit 1
  fi
done
# Claude's tool runners answer the pod's startup probe with `test -S`.
for image_digest in "$CLAUDE_TOOL_RUNNER_DIGEST" "$CLAUDE_TOOL_RUNNER_NODE_PYTHON_DIGEST" "$CLAUDE_TOOL_RUNNER_NODE_PYTHON_313_DIGEST" "$CLAUDE_TOOL_RUNNER_NODE_PYTHON_314_DIGEST"; do
  if ! docker run --rm --entrypoint sh "$image_digest" -c 'command -v test' >/dev/null; then
    echo "up.sh: the Claude tool runner image $image_digest is missing test." >&2
    exit 1
  fi
done

echo "==> 7/${TOTAL_STEPS} apply the namespace and the proxy's env Secret"
kubectl --context "$KUBE_CONTEXT" apply -f "${MANIFEST_DIR}/manifests/base/namespace.yaml"

DATABASE_URL="$(env_value DATABASE_URL)"
OPENAI_API_KEY="$(env_value OPENAI_API_KEY)"
ANTHROPIC_API_KEY="$(env_value ANTHROPIC_API_KEY)"
# Optional: Gemini on native agents and Gemini CLI coding agents (AI Studio). Empty is fine.
GEMINI_API_KEY="$(optional_env_value GEMINI_API_KEY)"
# The proxy runs inside the kind node; the Docker-published local Postgres
# is reachable at host.docker.internal, not localhost/127.0.0.1.
PROXY_DATABASE_URL="${DATABASE_URL/@localhost:/@host.docker.internal:}"
PROXY_DATABASE_URL="${PROXY_DATABASE_URL/@127.0.0.1:/@host.docker.internal:}"

# The Secret manifest is assembled entirely with bash builtins (printf) and
# piped straight into `kubectl apply -f -`; no secret value is ever passed
# as a command-line argument (contrast the previous `--from-literal=...`,
# which put every value in kubectl's argv for the life of the process).
#
# Each b64 call is computed into its own variable first, rather than inlined
# as `$(b64 ...)` inside the printf argument list below: `set -e` does not
# abort the script on a failing command substitution nested inside another
# command's arguments, so an inlined, silently-failing `b64` would print an
# empty Secret value instead of stopping the script. Assigning to a plain
# variable makes the substitution its own command, which `set -e` does
# abort on.
DATABASE_URL_B64="$(b64 "$PROXY_DATABASE_URL")"
OPENAI_API_KEY_B64="$(b64 "$OPENAI_API_KEY")"
ANTHROPIC_API_KEY_B64="$(b64 "$ANTHROPIC_API_KEY")"
GEMINI_API_KEY_B64="$(b64 "$GEMINI_API_KEY")"
GEMINI_API_KEY_LINE=""
if [[ -n "$GEMINI_API_KEY" ]]; then
  GEMINI_API_KEY_LINE="$(printf '  GEMINI_API_KEY: %s' "$GEMINI_API_KEY_B64")"
fi
{
  printf 'apiVersion: v1\n'
  printf 'kind: Secret\n'
  printf 'type: Opaque\n'
  printf 'metadata:\n'
  printf '  name: wardby-coding-proxy-env\n'
  printf '  namespace: wardby-coding\n'
  printf 'data:\n'
  printf '  DATABASE_URL: %s\n' "$DATABASE_URL_B64"
  printf '  OPENAI_API_KEY: %s\n' "$OPENAI_API_KEY_B64"
  printf '  ANTHROPIC_API_KEY: %s\n' "$ANTHROPIC_API_KEY_B64"
  if [[ -n "$GEMINI_API_KEY_LINE" ]]; then printf '%s\n' "$GEMINI_API_KEY_LINE"; fi
} | kubectl --context "$KUBE_CONTEXT" apply -f -
# The native sandbox gateway's env: the proxy's values, SECRET_APP_KEY (required: the gateway decrypts
# the agent secrets a sandboxed tool reads, and refuses to start without it), and the GitHub App's
# id and key when .env.local has them (a sandboxed run's repository built-ins; without them those
# tools are simply not offered).
# Each value is its own assignment so `set -e` stops on a missing one (see above).
SECRET_APP_KEY_VALUE="$(env_value SECRET_APP_KEY)"
SECRET_APP_KEY_B64="$(b64 "$SECRET_APP_KEY_VALUE")"
# The App's private key spans lines, which env_value (one line) cannot read: dotenv-flow's parser
# (the server's own) prints it base64-encoded, or nothing when it is unset.
dotenv_b64() {
  node -e 'const v = require("dotenv-flow").parse([".env.local"])[process.argv[1]]; process.stdout.write(v ? Buffer.from(v).toString("base64") : "")' "$1"
}
GITHUB_APP_ID_B64="$(dotenv_b64 GITHUB_APP_ID)"
GITHUB_APP_PRIVATE_KEY_B64="$(dotenv_b64 GITHUB_APP_PRIVATE_KEY)"
GITHUB_APP_LINES=""
if [[ -n "$GITHUB_APP_ID_B64" && -n "$GITHUB_APP_PRIVATE_KEY_B64" ]]; then
  GITHUB_APP_LINES="$(printf '  GITHUB_APP_ID: %s\n  GITHUB_APP_PRIVATE_KEY: %s' "$GITHUB_APP_ID_B64" "$GITHUB_APP_PRIVATE_KEY_B64")"
fi
{
  printf 'apiVersion: v1\n'
  printf 'kind: Secret\n'
  printf 'type: Opaque\n'
  printf 'metadata:\n'
  printf '  name: wardby-native-gateway-env\n'
  printf '  namespace: wardby-coding\n'
  printf 'data:\n'
  printf '  DATABASE_URL: %s\n' "$DATABASE_URL_B64"
  printf '  OPENAI_API_KEY: %s\n' "$OPENAI_API_KEY_B64"
  printf '  ANTHROPIC_API_KEY: %s\n' "$ANTHROPIC_API_KEY_B64"
  if [[ -n "$GEMINI_API_KEY_LINE" ]]; then printf '%s\n' "$GEMINI_API_KEY_LINE"; fi
  printf '  SECRET_APP_KEY: %s\n' "$SECRET_APP_KEY_B64"
  if [[ -n "$GITHUB_APP_LINES" ]]; then printf '%s\n' "$GITHUB_APP_LINES"; fi
} | kubectl --context "$KUBE_CONTEXT" apply -f -
unset DATABASE_URL OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY PROXY_DATABASE_URL \
  DATABASE_URL_B64 OPENAI_API_KEY_B64 ANTHROPIC_API_KEY_B64 GEMINI_API_KEY_B64 GEMINI_API_KEY_LINE SECRET_APP_KEY_VALUE SECRET_APP_KEY_B64 \
  GITHUB_APP_LINES GITHUB_APP_ID_B64 GITHUB_APP_PRIVATE_KEY_B64

echo "==> 8/${TOTAL_STEPS} render and apply the manifests (low-power mode: ${LOW_POWER_LABEL})"
# low-power pre-apply
# The apply and the restarts below bring a sleeping proxy and gateway back to 1+
# replicas while a control plane may already be running -- possibly in low-power
# mode even when this run turns the mode off. Stamp both as just woken first, in
# either mode, so it does not scale them straight back to 0 mid-deploy. With the
# mode off the stamp is never read again. A Deployment not created yet is skipped.
LOW_POWER_WOKE_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
for low_power_target in wardby-coding-proxy wardby-native-gateway; do
  low_power_found="$(kubectl --context "$KUBE_CONTEXT" -n wardby-coding get deploy "$low_power_target" --ignore-not-found -o name)"
  if [ -n "$low_power_found" ]; then
    kubectl --context "$KUBE_CONTEXT" -n wardby-coding annotate "deploy/$low_power_target" "wardby.io/power-woke-at=$LOW_POWER_WOKE_AT" --overwrite >/dev/null
  fi
done
# end low-power pre-apply
kubectl kustomize "$OVERLAY" \
  | sed "s|image: wardby-runtime|image: ${RUNTIME_DIGEST}|" \
  | kubectl --context "$KUBE_CONTEXT" apply -f -
# low-power undo
if [ "$LOW_POWER" = 0 ]; then
  # Leaving low-power mode: remove the power Role and RoleBinding only it applies.
  # The plain overlay has already restored the proxy and gateway replicas.
  kubectl --context "$KUBE_CONTEXT" -n wardby-coding delete role/wardby-power rolebinding/wardby-power --ignore-not-found
fi
# end low-power undo

echo "==> 9/${TOTAL_STEPS} restart the proxy so it picks up the current Secret, then wait for the rollout"
kubectl --context "$KUBE_CONTEXT" -n wardby-coding rollout restart deploy/wardby-coding-proxy
kubectl --context "$KUBE_CONTEXT" -n wardby-coding rollout status deploy/wardby-coding-proxy --timeout=120s
kubectl --context "$KUBE_CONTEXT" -n wardby-coding rollout restart deploy/wardby-native-gateway
kubectl --context "$KUBE_CONTEXT" -n wardby-coding rollout status deploy/wardby-native-gateway --timeout=120s

echo "==> 10/${TOTAL_STEPS} done"
cat <<EOF

Add these to .env.local (keep the previous docker-launcher values commented,
not deleted):

JOB_LAUNCHER=kubernetes
KUBERNETES_CONTEXT=${KUBE_CONTEXT}
CODING_WORKER_IMAGE=${WORKER_DIGEST}
# Native sandbox (docs/native-sandbox.md): sandbox-mode native agents run as pods here.
NATIVE_SANDBOX_LAUNCHER=kubernetes
NATIVE_SANDBOX_WORKER_IMAGE=${NATIVE_WORKER_DIGEST}
CODING_WORKER_IMAGE_NODE_PYTHON_3_12=${WORKER_NODE_PYTHON_DIGEST}
CODING_WORKER_IMAGE_NODE_PYTHON_3_13=${WORKER_NODE_PYTHON_313_DIGEST}
CODING_WORKER_IMAGE_NODE_PYTHON_3_14=${WORKER_NODE_PYTHON_314_DIGEST}
CODING_CLAUDE_WORKER_IMAGE=${CLAUDE_WORKER_DIGEST}
CODING_CLAUDE_TOOL_RUNNER_IMAGE=${CLAUDE_TOOL_RUNNER_DIGEST}
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12=${CLAUDE_TOOL_RUNNER_NODE_PYTHON_DIGEST}
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_13=${CLAUDE_TOOL_RUNNER_NODE_PYTHON_313_DIGEST}
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_14=${CLAUDE_TOOL_RUNNER_NODE_PYTHON_314_DIGEST}
CODING_GEMINI_WORKER_IMAGE=${GEMINI_WORKER_DIGEST}
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12=${GEMINI_WORKER_NODE_PYTHON_DIGEST}
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_13=${GEMINI_WORKER_NODE_PYTHON_313_DIGEST}
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_14=${GEMINI_WORKER_NODE_PYTHON_314_DIGEST}

# The keeper's NetworkPolicy-enforcement probe routinely takes longer than the
# launcher's 10 s per-probe default under kind's default node resources (250m CPU / 128Mi); 60 s
# was enough in a live run. GKE Autopilot has more headroom and does not need this.
KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS=60000

Then run:

  npm run cli -- coding preflight
EOF
if [ "$LOW_POWER" = 1 ]; then
  echo
  echo "Low-power mode: set WARDBY_LOW_POWER=1 (and optionally LOW_POWER_IDLE_MINUTES, default 30) in the environment of the locally run wardby serve too."
fi
