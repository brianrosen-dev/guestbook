#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PULUMI_HOME_DIR="$ROOT_DIR/.local/pulumi"
PULUMI_BACKEND_URL="file://$PULUMI_HOME_DIR"
RUNTIME_DIR="$ROOT_DIR/.local/runtime"
STACK_NAME="${PULUMI_STACK:-dev}"
PULUMI_CONFIG_PASSPHRASE="${PULUMI_CONFIG_PASSPHRASE:-guestbook}"
FRONTEND_PID_FILE="$RUNTIME_DIR/frontend-port-forward.pid"
GRAFANA_PID_FILE="$RUNTIME_DIR/grafana-port-forward.pid"

export PULUMI_CONFIG_PASSPHRASE

require_command() {
    if ! command -v "$1" >/dev/null 2>&1; then
        echo "Missing required command: $1" >&2
        exit 1
    fi
}

stop_forward() {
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

require_command pulumi
require_command kubectl

cd "$ROOT_DIR"
mkdir -p "$PULUMI_HOME_DIR"

pulumi login "$PULUMI_BACKEND_URL"

stop_forward "$FRONTEND_PID_FILE"
stop_forward "$GRAFANA_PID_FILE"

if pulumi stack select "$STACK_NAME" >/dev/null 2>&1; then
    pulumi destroy --yes
    pulumi stack rm "$STACK_NAME" --yes
fi

kubectl delete namespace monitoring --ignore-not-found >/dev/null 2>&1 || true
kubectl delete deployment,service -n default frontend redis-leader redis-replica --ignore-not-found >/dev/null 2>&1 || true

rm -f "$RUNTIME_DIR/frontend-port-forward.log" "$RUNTIME_DIR/grafana-port-forward.log"

echo "Destroyed local stack and cleaned runtime files."
