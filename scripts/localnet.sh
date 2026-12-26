#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BINARY="${ROOT_DIR}/build/zabrad"
LOCALNET_DIR="${ROOT_DIR}/.localnet"
CHAIN_ID="zabra-local-1"
NUM_NODES=4
INIT_ONLY=false

if [[ "${1:-}" == "--init-only" ]]; then
  INIT_ONLY=true
fi

if [[ ! -x "${BINARY}" ]]; then
  echo "ERROR: ${BINARY} not found or not executable. Run 'make build' first." >&2
  exit 1
fi

"${ROOT_DIR}/scripts/stop_localnet.sh" >/dev/null 2>&1 || true
rm -rf "${LOCALNET_DIR}"
mkdir -p "${LOCALNET_DIR}"

echo "==> Initializing ${NUM_NODES} post-quantum ML-DSA-65 Zabra validators..."

# Initialize node0..node3 with strictly ML-DSA-65 consensus keys and test keyring ML-DSA-65 operator keys.
for i in $(seq 0 $((NUM_NODES - 1))); do
  HOME_DIR="${LOCALNET_DIR}/node${i}"
  "${BINARY}" init "zabra-node-${i}" \
    --chain-id "${CHAIN_ID}" \
    --consensus-key-algo ml_dsa_65 \
    --home "${HOME_DIR}" >/dev/null 2>&1

  "${BINARY}" keys add "val${i}" \
    --key-type ml_dsa_65 \
    --keyring-backend test \
    --home "${HOME_DIR}" >/dev/null 2>&1
done

# Create extra test user/agent/merchant/auditor ML-DSA-65 keys on node0
for name in alice agent usdagent merchant auditor bob; do
  "${BINARY}" keys add "${name}" \
    --key-type ml_dsa_65 \
    --keyring-backend test \
    --home "${LOCALNET_DIR}/node0" >/dev/null 2>&1
done

# Patch node0 genesis.json with Zabra denoms, strict ML-DSA-65 consensus, 8MB max_bytes, and settlement params
GENESIS0="${LOCALNET_DIR}/node0/config/genesis.json"
python3 - "${GENESIS0}" <<'PY'
import json, sys
path = sys.argv[1]
with open(path, "r") as f:
    g = json.load(f)

# Consensus parameters: strictly ML-DSA-65 + 8 MB blocks for PQ payloads
g["consensus"]["params"]["validator"]["pub_key_types"] = ["ml_dsa_65"]
g["consensus"]["params"]["block"]["max_bytes"] = "8388608"
g["consensus"]["params"]["block"]["max_gas"] = "100000000"

# Native denom uzbr across staking, mint, gov, crisis, settlement
app = g["app_state"]
app["staking"]["params"]["bond_denom"] = "uzbr"
app["staking"]["params"]["unbonding_time"] = "1209600s"
app["staking"]["params"]["min_commission_rate"] = "0.050000000000000000"
if "key_rotation_fee" in app["staking"]["params"]:
    app["staking"]["params"]["key_rotation_fee"]["denom"] = "uzbr"
app["mint"]["params"]["mint_denom"] = "uzbr"
app["gov"]["params"]["min_deposit"] = [{"denom": "uzbr", "amount": "1000000"}]
app["gov"]["params"]["expedited_min_deposit"] = [{"denom": "uzbr", "amount": "5000000"}]
app["gov"]["params"]["voting_period"] = "60s"
app["gov"]["params"]["expedited_voting_period"] = "30s"
app["kya"]["params"]["spend_window_blocks"] = "17280"
app["settlement"]["params"] = {
    "settlement_fee_bps": 50,
    "staker_share_bps": 5000,
    "treasury_share_bps": 3000,
    "burn_share_bps": 2000,
    "fee_denom": "uzbr",
    "base_fee_burn_bps": 5000,
    "allowed_denoms": ["uzbr", "uusdc"],
    "builder_share_bps": 2000,
}
app["verifier"]["params"]["quorum_threshold"] = 2

with open(path, "w") as f:
    json.dump(g, f, indent=2)
PY

# Add genesis balances for all validators (1,000,000 ZBR + 100,000 USDC each) and test accounts on node0
for i in $(seq 0 $((NUM_NODES - 1))); do
  ADDR="$("${BINARY}" keys show "val${i}" -a --keyring-backend test --home "${LOCALNET_DIR}/node${i}")"
  "${BINARY}" genesis add-genesis-account "${ADDR}" 1000000000000uzbr,100000000000uusdc --home "${LOCALNET_DIR}/node0"
done

for name in alice merchant auditor bob; do
  ADDR="$("${BINARY}" keys show "${name}" -a --keyring-backend test --home "${LOCALNET_DIR}/node0")"
  "${BINARY}" genesis add-genesis-account "${ADDR}" 100000000000uzbr,100000000000uusdc --home "${LOCALNET_DIR}/node0"
done

# Grant alice registrar role on localnet ONLY (mainnet defaults to governance-only: registrars = [])
ALICE_ADDR="$("${BINARY}" keys show alice -a --keyring-backend test --home "${LOCALNET_DIR}/node0")"
python3 - "${GENESIS0}" "${ALICE_ADDR}" <<'PY'
import json, sys
path, alice = sys.argv[1], sys.argv[2]
g = json.load(open(path))
g["app_state"]["issuer"]["params"] = {
    "permissionless_register": False,
    "registrars": [alice],
}
json.dump(g, open(path, "w"), indent=2)
PY

# Copy updated genesis to node1..node3 so each validator can sign its own gentx
for i in $(seq 1 $((NUM_NODES - 1))); do
  cp "${GENESIS0}" "${LOCALNET_DIR}/node${i}/config/genesis.json"
done

# Generate gentx for each validator and copy back to node0/config/gentx
mkdir -p "${LOCALNET_DIR}/node0/config/gentx"
for i in $(seq 0 $((NUM_NODES - 1))); do
  HOME_DIR="${LOCALNET_DIR}/node${i}"
  "${BINARY}" genesis gentx "val${i}" 100000000000uzbr \
    --chain-id "${CHAIN_ID}" \
    --moniker "zabra-node-${i}" \
    --commission-rate "0.10" \
    --commission-max-rate "0.20" \
    --commission-max-change-rate "0.01" \
    --keyring-backend test \
    --home "${HOME_DIR}" >/dev/null 2>&1

  if [[ "${i}" -gt 0 ]]; then
    cp "${HOME_DIR}/config/gentx/"*.json "${LOCALNET_DIR}/node0/config/gentx/"
  fi
done

"${BINARY}" genesis collect-gentxs --home "${LOCALNET_DIR}/node0" >/dev/null 2>&1
"${BINARY}" genesis validate --home "${LOCALNET_DIR}/node0"

# Distribute final genesis to node1..node3
for i in $(seq 1 $((NUM_NODES - 1))); do
  cp "${GENESIS0}" "${LOCALNET_DIR}/node${i}/config/genesis.json"
done

# Collect node IDs and configure persistent_peers + non-overlapping ports + Block-STM
PEERS=""
for i in $(seq 0 $((NUM_NODES - 1))); do
  NODE_ID="$("${BINARY}" comet show-node-id --home "${LOCALNET_DIR}/node${i}")"
  P2P_PORT=$((26656 + i * 10))
  ENTRY="${NODE_ID}@127.0.0.1:${P2P_PORT}"
  if [[ -z "${PEERS}" ]]; then
    PEERS="${ENTRY}"
  else
    PEERS="${PEERS},${ENTRY}"
  fi
done

for i in $(seq 0 $((NUM_NODES - 1))); do
  HOME_DIR="${LOCALNET_DIR}/node${i}"
  P2P_PORT=$((26656 + i * 10))
  RPC_PORT=$((26657 + i * 10))
  PPROF_PORT=$((6060 + i))
  GRPC_PORT=$((9090 + i))
  API_PORT=$((1317 + i))

  python3 - "${HOME_DIR}/config/config.toml" "${HOME_DIR}/config/app.toml" "${P2P_PORT}" "${RPC_PORT}" "${PPROF_PORT}" "${GRPC_PORT}" "${API_PORT}" "${PEERS}" <<'PY'
import re, sys

cfg_path, app_path, p2p, rpc, pprof, grpc, api, peers = sys.argv[1:]

with open(cfg_path, "r") as f:
    cfg = f.read()

cfg = re.sub(r'laddr = "tcp://127\.0\.0\.1:26657"', f'laddr = "tcp://127.0.0.1:{rpc}"', cfg)
cfg = re.sub(r'laddr = "tcp://0\.0\.0\.0:26656"', f'laddr = "tcp://0.0.0.0:{p2p}"', cfg)
cfg = re.sub(r'pprof_laddr = "localhost:6060"', f'pprof_laddr = "localhost:{pprof}"', cfg)
cfg = re.sub(r'persistent_peers = ".*"', f'persistent_peers = "{peers}"', cfg)
cfg = re.sub(r'addr_book_strict = true', 'addr_book_strict = false', cfg)
cfg = re.sub(r'allow_duplicate_ip = false', 'allow_duplicate_ip = true', cfg)
cfg = re.sub(r'timeout_commit = ".*"', 'timeout_commit = "500ms"', cfg)

with open(cfg_path, "w") as f:
    f.write(cfg)

with open(app_path, "r") as f:
    app = f.read()

app = re.sub(r'address = "tcp://localhost:1317"', f'address = "tcp://127.0.0.1:{api}"', app)
app = re.sub(r'address = "localhost:9090"', f'address = "127.0.0.1:{grpc}"', app)
app = re.sub(r'enable = false', 'enable = true', app, count=1) # REST API on
app = re.sub(r'minimum-gas-prices = ".*"', 'minimum-gas-prices = "0uzbr"', app)
app = re.sub(r'block-executor = ".*"', 'block-executor = "block-stm"', app)
app = re.sub(r'block-stm-workers = \d+', 'block-stm-workers = 4', app)
app = re.sub(r'block-stm-pre-estimate = (true|false)', 'block-stm-pre-estimate = true', app)

with open(app_path, "w") as f:
    f.write(app)
PY
done

if [[ "${INIT_ONLY}" == "true" ]]; then
  echo "==> Initialized 4-node localnet config at ${LOCALNET_DIR} (--init-only)."
  exit 0
fi

echo "==> Starting ${NUM_NODES} validators (Block-STM + ML-DSA-65)..."
for i in $(seq 0 $((NUM_NODES - 1))); do
  HOME_DIR="${LOCALNET_DIR}/node${i}"
  LOG_FILE="${LOCALNET_DIR}/node${i}.log"
  PID_FILE="${LOCALNET_DIR}/node${i}.pid"
  "${BINARY}" start \
    --home "${HOME_DIR}" \
    --minimum-gas-prices "0uzbr" \
    --block-executor block-stm \
    --block-stm-workers 4 \
    --block-stm-pre-estimate true \
    >"${LOG_FILE}" 2>&1 &
  echo $! > "${PID_FILE}"
  echo "    node${i}: pid=$(cat "${PID_FILE}") rpc=http://127.0.0.1:$((26657 + i * 10)) rest=http://127.0.0.1:$((1317 + i))"
done

echo "==> Localnet started. Logs: ${LOCALNET_DIR}/node*.log"
