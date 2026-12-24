#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOCALNET_DIR="${ROOT_DIR}/.localnet"

if [[ -d "${LOCALNET_DIR}" ]]; then
  for pid_file in "${LOCALNET_DIR}"/node*.pid; do
    if [[ -f "${pid_file}" ]]; then
      PID="$(cat "${pid_file}")"
      if kill -0 "${PID}" >/dev/null 2>&1; then
        kill "${PID}" >/dev/null 2>&1 || true
      fi
      rm -f "${pid_file}"
    fi
  done
  sleep 1
  for pid_file in "${LOCALNET_DIR}"/node*.pid; do
    rm -f "${pid_file}"
  done
fi

echo "==> Localnet stopped."
