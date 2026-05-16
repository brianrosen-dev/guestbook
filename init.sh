#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PULUMI_HOME_DIR="$ROOT_DIR/.local/pulumi"
PULUMI_BACKEND_URL="file://$PULUMI_HOME_DIR"
RUNTIME_DIR="$ROOT_DIR/.local/runtime"
STACK_NAME="${PULUMI_STACK:-dev}"
PULUMI_CONFIG_PASSPHRASE="${PULUMI_CONFIG_PASSPHRASE:-guestbook}"
FRONTEND_PORT="${FRONTEND_PORT:-8080}"
GRAFANA_PORT="${GRAFANA_PORT:-3000}"
FRONTEND_PID_FILE="$RUNTIME_DIR/frontend-port-forward.pid"
GRAFANA_PID_FILE="$RUNTIME_DIR/grafana-port-forward.pid"

export PULUMI_CONFIG_PASSPHRASE

mkdir -p "$RUNTIME_DIR"
mkdir -p "$PULUMI_HOME_DIR"

require_command() {
    if ! command -v "$1" >/dev/null 2>&1; then
        echo "Missing required command: $1" >&2
        exit 1
    fi
}

wait_for_url() {
    local name="$1"
    local url="$2"
    local attempt

    for attempt in $(seq 1 30); do
        if curl -fsS "$url" >/dev/null 2>&1; then
            return 0
        fi

        sleep 1
    done

    echo "$name did not become reachable at $url" >&2
    return 1
}

wait_for_rollout() {
    local description="$1"
    shift

    echo "Waiting for ${description}..."
    kubectl "$@"
}

stop_existing_forward() {
    local pid_file="$1"

    if [ ! -f "$pid_file" ]; then
        return 0
    fi

    local pid
    pid="$(cat "$pid_file")"

    if kill -0 "$pid" >/dev/null 2>&1; then
        kill "$pid" >/dev/null 2>&1 || true
        wait "$pid" >/dev/null 2>&1 || true
    fi

    rm -f "$pid_file"
}

cleanup() {
    if [ -n "${FRONTEND_FORWARD_PID:-}" ]; then
        kill "$FRONTEND_FORWARD_PID" >/dev/null 2>&1 || true
    fi

    if [ -n "${GRAFANA_FORWARD_PID:-}" ]; then
        kill "$GRAFANA_FORWARD_PID" >/dev/null 2>&1 || true
    fi
}

trap cleanup EXIT INT TERM

require_command npm
require_command pulumi
require_command kubectl
require_command curl

cd "$ROOT_DIR"

pulumi login "$PULUMI_BACKEND_URL"

if [ ! -d node_modules ]; then
    npm install
fi

if ! pulumi stack select "$STACK_NAME" >/dev/null 2>&1; then
    pulumi stack init "$STACK_NAME"
fi

pulumi config set isMinikube false
pulumi config set grafanaServiceType NodePort
pulumi config set grafanaNodePort 32000

pulumi up --yes

wait_for_rollout "frontend deployment" wait --for=condition=Available deployment/frontend --timeout=180s
wait_for_rollout "grafana deployment" -n monitoring wait --for=condition=Available deployment/grafana --timeout=180s

stop_existing_forward "$FRONTEND_PID_FILE"
stop_existing_forward "$GRAFANA_PID_FILE"

kubectl port-forward --address 127.0.0.1 svc/frontend "${FRONTEND_PORT}:80" >"$RUNTIME_DIR/frontend-port-forward.log" 2>&1 &
FRONTEND_FORWARD_PID=$!
echo "$FRONTEND_FORWARD_PID" >"$FRONTEND_PID_FILE"

kubectl port-forward --address 127.0.0.1 -n monitoring svc/grafana "${GRAFANA_PORT}:80" >"$RUNTIME_DIR/grafana-port-forward.log" 2>&1 &
GRAFANA_FORWARD_PID=$!
echo "$GRAFANA_FORWARD_PID" >"$GRAFANA_PID_FILE"

wait_for_url "Guestbook" "http://127.0.0.1:${FRONTEND_PORT}"
wait_for_url "Grafana" "http://127.0.0.1:${GRAFANA_PORT}/login"

GRAFANA_PASSWORD="$(pulumi stack output --show-secrets grafanaAdminPassword)"

cat <<EOF
Running:
Guestbook: http://localhost:${FRONTEND_PORT}
Grafana: http://localhost:${GRAFANA_PORT}
Grafana user: admin
Grafana password: ${GRAFANA_PASSWORD}
EOF

wait
