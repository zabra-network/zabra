#!/usr/bin/env bash
set -euo pipefail

# Zabra L1 Public Testnet Validator / Full-Node Join Kit
# Initializes a post-quantum ML-DSA-65 node, optionally fetches & verifies
# genesis.json, configures Block-STM & pruning, and prints join commands.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BINARY="${ZABRA_BINARY:-${ROOT_DIR}/build/zabrad}"

CHAIN_ID="zabra-testnet-1"
MONIKER=""
HOME_DIR="${HOME}/.zabra-testnet"
GENESIS_URL=""
GENESIS_SHA256=""
SEEDS=""
PEERS=""
MIN_GAS_PRICES="0.0025uzbr"
FULL_NODE=0
DRY_RUN=0

usage() {
  cat <<EOF
Usage: $(basename "$0") --moniker <name> [options]

Options:
  --moniker <name>         Node moniker (required)
  --chain-id <id>          Chain ID (default: zabra-testnet-1)
  --home <dir>             Node home directory (default: ~/.zabra-testnet)
  --binary <path>          Path to zabrad binary (default: ./build/zabrad)
  --genesis-url <url>      URL to download genesis.json
  --genesis-sha256 <hex>   Expected SHA-256 of genesis.json (recommended)
  --seeds <list>           CometBFT seed nodes (node_id@host:26656,...)
  --peers <list>           CometBFT persistent peers
  --min-gas-prices <val>   Minimum gas prices (default: 0.0025uzbr)
  --full-node              Configure as public RPC/full node (exposes REST/RPC on loopback)
  --dry-run                Print actions without modifying disk or running zabrad
  -h, --help               Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --moniker) MONIKER="$2"; shift 2 ;;
    --chain-id) CHAIN_ID="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    --genesis-url) GENESIS_URL="$2"; shift 2 ;;
    --genesis-sha256) GENESIS_SHA256="$2"; shift 2 ;;
    --seeds) SEEDS="$2"; shift 2 ;;
    --peers) PEERS="$2"; shift 2 ;;
    --min-gas-prices) MIN_GAS_PRICES="$2"; shift 2 ;;
    --full-node) FULL_NODE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ -z "${MONIKER}" ]]; then
  echo "ERROR: --moniker is required." >&2
  usage
  exit 2
fi

echo "==> Zabra L1 Testnet Node Join"
echo "    Chain ID:       ${CHAIN_ID}"
echo "    Moniker:        ${MONIKER}"
echo "    Home:           ${HOME_DIR}"
echo "    Binary:         ${BINARY}"
echo "    Min Gas Prices: ${MIN_GAS_PRICES}"
echo "    Mode:           $([[ ${FULL_NODE} -eq 1 ]] && echo 'full-node' || echo 'validator')"
echo "    Dry Run:        ${DRY_RUN}"

if [[ ${DRY_RUN} -eq 1 ]]; then
  echo ""
  echo "[dry-run] Would run:"
  echo "  ${BINARY} init '${MONIKER}' --chain-id '${CHAIN_ID}' --consensus-key-algo ml_dsa_65 --home '${HOME_DIR}'"
  if [[ -n "${GENESIS_URL}" ]]; then
    echo "  curl -fsSL '${GENESIS_URL}' -o '${HOME_DIR}/config/genesis.json'"
    [[ -n "${GENESIS_SHA256}" ]] && echo "  verify sha256 == ${GENESIS_SHA256}"
  fi
  echo "  configure config.toml (seeds, persistent_peers, timeout_commit=500ms)"
  echo "  configure app.toml (block-executor=block-stm, block-stm-workers=8, pruning=custom, minimum-gas-prices=${MIN_GAS_PRICES})"
  echo ""
  echo "[dry-run] OK."
  exit 0
fi

if [[ ! -x "${BINARY}" ]]; then
  echo "ERROR: zabrad binary not found or not executable at ${BINARY}. Run 'make build' or pass --binary." >&2
  exit 1
fi

"${BINARY}" init "${MONIKER}" \
  --chain-id "${CHAIN_ID}" \
  --consensus-key-algo ml_dsa_65 \
  --home "${HOME_DIR}"

if [[ -n "${GENESIS_URL}" ]]; then
  echo "==> Downloading genesis.json from ${GENESIS_URL}..."
  curl -fsSL "${GENESIS_URL}" -o "${HOME_DIR}/config/genesis.json"
  if [[ -n "${GENESIS_SHA256}" ]]; then
    ACTUAL_SHA="$(shasum -a 256 "${HOME_DIR}/config/genesis.json" | awk '{print $1}')"
    if [[ "${ACTUAL_SHA}" != "${GENESIS_SHA256}" ]]; then
      echo "ERROR: genesis.json SHA-256 mismatch! expected=${GENESIS_SHA256} actual=${ACTUAL_SHA}" >&2
      exit 1
    fi
    echo "    SHA-256 verified: ${ACTUAL_SHA}"
  fi
fi

python3 - "${HOME_DIR}/config/config.toml" "${HOME_DIR}/config/app.toml" "${SEEDS}" "${PEERS}" "${MIN_GAS_PRICES}" "${FULL_NODE}" <<'PY'
import re, sys
cfg_p, app_p, seeds, peers, min_gas, full_node = sys.argv[1:]

cfg = open(cfg_p).read()
if seeds:
    cfg = re.sub(r'seeds = ".*"', f'seeds = "{seeds}"', cfg)
if peers:
    cfg = re.sub(r'persistent_peers = ".*"', f'persistent_peers = "{peers}"', cfg)
cfg = re.sub(r'timeout_commit = ".*"', 'timeout_commit = "500ms"', cfg)
cfg = re.sub(r'prometheus = false', 'prometheus = true', cfg, count=1)
open(cfg_p, "w").write(cfg)

app = open(app_p).read()
app = re.sub(r'minimum-gas-prices = ".*"', f'minimum-gas-prices = "{min_gas}"', app)
app = re.sub(r'pruning = ".*"', 'pruning = "custom"', app, count=1)
app = re.sub(r'pruning-keep-recent = ".*"', 'pruning-keep-recent = "10000"', app, count=1)
app = re.sub(r'pruning-interval = ".*"', 'pruning-interval = "100"', app, count=1)
app = re.sub(r'block-executor = ".*"', 'block-executor = "block-stm"', app)
app = re.sub(r'block-stm-workers = \d+', 'block-stm-workers = 8', app)
app = re.sub(r'block-stm-pre-estimate = (true|false)', 'block-stm-pre-estimate = true', app)
if full_node == "1":
    app = re.sub(r'enable = false', 'enable = true', app, count=1)
open(app_p, "w").write(app)
PY

echo ""
echo "=================================================================="
echo " Node initialized at ${HOME_DIR}"
echo "=================================================================="
echo "1. Start the node:"
echo "   ${BINARY} start --home ${HOME_DIR}"
echo ""
if [[ ${FULL_NODE} -eq 0 ]]; then
  echo "2. Create an ML-DSA-65 operator key (store mnemonic offline):"
  echo "   ${BINARY} keys add operator --key-type ml_dsa_65 --home ${HOME_DIR}"
  echo ""
  echo "3. Fund the operator address via faucet/coordinator, wait until synced,"
  echo "   then submit create-validator:"
  echo "   ${BINARY} tx staking create-validator validator.json \\"
  echo "     --from operator --chain-id ${CHAIN_ID} --gas auto --gas-adjustment 1.5 \\"
  echo "     --fees 50000uzbr --home ${HOME_DIR}"
  echo ""
  echo "See deploy/testnet/README.md for validator.json format and monitoring."
fi
