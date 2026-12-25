#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
BINARY="${ROOT_DIR}/build/zabrad"
CHAIN_ID="zabra-devnet-1"
DEVNET_DIR="${ROOT_DIR}/.devnet"
NUM_VALS=4

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) DEVNET_DIR="$2"; shift 2 ;;
    --chain-id) CHAIN_ID="$2"; shift 2 ;;
    --init-only) shift ;; # supported for explicitness; script always initializes config only
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -x "${BINARY}" ]]; then
  echo "ERROR: ${BINARY} not found. Run 'make build' first." >&2
  exit 1
fi

rm -rf "${DEVNET_DIR}"
mkdir -p "${DEVNET_DIR}"

echo "==> Initializing Zabra Devnet (${CHAIN_ID}): ${NUM_VALS} ML-DSA-65 validators + 1 RPC sentry + dual-asset faucet..."

# Generate dedicated ML-DSA-65 faucet seed & address
FAUCET_SEED_HEX="$(python3 -c "import secrets; print(secrets.token_hex(32))")"
FAUCET_ADDR="$(ZABRA_FAUCET_SEED_HEX="${FAUCET_SEED_HEX}" node --experimental-strip-types "${ROOT_DIR}/scripts/zabra_faucet.ts" --print-address)"
cat > "${DEVNET_DIR}/faucet.env" <<EOF
ZABRA_CHAIN_ID=${CHAIN_ID}
ZABRA_FAUCET_SEED_HEX=${FAUCET_SEED_HEX}
ZABRA_FAUCET_ADDRESS=${FAUCET_ADDR}
DRIP_UZBR=100000000
DRIP_UUSDC=1000000000
COOLDOWN_SEC=300
EOF
chmod 600 "${DEVNET_DIR}/faucet.env"

# Generate dedicated ML-DSA-65 confidential relayer seed & address
RELAYER_SEED_HEX="$(python3 -c "import secrets; print(secrets.token_hex(32))")"
RELAYER_ADDR="$(ZABRA_RELAYER_SEED_HEX="${RELAYER_SEED_HEX}" node --experimental-strip-types "${ROOT_DIR}/scripts/zabra_relayer.ts" --print-address)"
cat > "${DEVNET_DIR}/relayer.env" <<EOF
ZABRA_CHAIN_ID=${CHAIN_ID}
ZABRA_RELAYER_SEED_HEX=${RELAYER_SEED_HEX}
ZABRA_RELAYER_ADDRESS=${RELAYER_ADDR}
EOF
chmod 600 "${DEVNET_DIR}/relayer.env"

# Initialize validators val0..val3 + dedicated rpc-sentry
for i in $(seq 0 $((NUM_VALS - 1))); do
  HOME_DIR="${DEVNET_DIR}/val${i}"
  "${BINARY}" init "zabra-devnet-val-${i}" \
    --chain-id "${CHAIN_ID}" \
    --consensus-key-algo ml_dsa_65 \
    --home "${HOME_DIR}" >/dev/null 2>&1
  "${BINARY}" keys add "val${i}" \
    --key-type ml_dsa_65 \
    --keyring-backend test \
    --home "${HOME_DIR}" >/dev/null 2>&1
done

"${BINARY}" init "zabra-devnet-rpc-sentry" \
  --chain-id "${CHAIN_ID}" \
  --consensus-key-algo ml_dsa_65 \
  --home "${DEVNET_DIR}/rpc-sentry" >/dev/null 2>&1

# Patch genesis.json on val0
GENESIS0="${DEVNET_DIR}/val0/config/genesis.json"
python3 - "${GENESIS0}" <<'PY'
import json, sys
path = sys.argv[1]
with open(path, "r") as f:
    g = json.load(f)

g["consensus"]["params"]["validator"]["pub_key_types"] = ["ml_dsa_65"]
g["consensus"]["params"]["block"]["max_bytes"] = "8388608"
g["consensus"]["params"]["block"]["max_gas"] = "100000000"

app = g["app_state"]
app["staking"]["params"]["bond_denom"] = "uzbr"
app["staking"]["params"]["unbonding_time"] = "1209600s"
app["staking"]["params"]["min_commission_rate"] = "0.050000000000000000"
if "key_rotation_fee" in app["staking"]["params"]:
    app["staking"]["params"]["key_rotation_fee"]["denom"] = "uzbr"
app["mint"]["params"]["mint_denom"] = "uzbr"
app["gov"]["params"]["min_deposit"] = [{"denom": "uzbr", "amount": "1000000"}]
app["gov"]["params"]["expedited_min_deposit"] = [{"denom": "uzbr", "amount": "5000000"}]
app["gov"]["params"]["voting_period"] = "600s"
app["gov"]["params"]["expedited_voting_period"] = "180s"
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

# Fund validators (1,000,000 ZBR + 100,000 USDC each) and Faucet (10,000,000 ZBR + 10,000,000 USDC)
for i in $(seq 0 $((NUM_VALS - 1))); do
  ADDR="$("${BINARY}" keys show "val${i}" -a --keyring-backend test --home "${DEVNET_DIR}/val${i}")"
  "${BINARY}" genesis add-genesis-account "${ADDR}" 1000000000000uzbr,100000000000uusdc --home "${DEVNET_DIR}/val0"
done
"${BINARY}" genesis add-genesis-account "${FAUCET_ADDR}" 10000000000000uzbr,10000000000000uusdc --home "${DEVNET_DIR}/val0"
"${BINARY}" genesis add-genesis-account "${RELAYER_ADDR}" 1000000000000uzbr --home "${DEVNET_DIR}/val0"

for i in $(seq 1 $((NUM_VALS - 1))); do
  cp "${GENESIS0}" "${DEVNET_DIR}/val${i}/config/genesis.json"
done

mkdir -p "${DEVNET_DIR}/val0/config/gentx"
for i in $(seq 0 $((NUM_VALS - 1))); do
  HOME_DIR="${DEVNET_DIR}/val${i}"
  "${BINARY}" genesis gentx "val${i}" 100000000000uzbr \
    --chain-id "${CHAIN_ID}" \
    --moniker "zabra-devnet-val-${i}" \
    --commission-rate "0.10" \
    --commission-max-rate "0.20" \
    --commission-max-change-rate "0.01" \
    --keyring-backend test \
    --home "${HOME_DIR}" >/dev/null 2>&1
  if [[ "${i}" -gt 0 ]]; then
    cp "${HOME_DIR}/config/gentx/"*.json "${DEVNET_DIR}/val0/config/gentx/"
  fi
done

"${BINARY}" genesis collect-gentxs --home "${DEVNET_DIR}/val0" >/dev/null 2>&1
"${BINARY}" genesis validate --home "${DEVNET_DIR}/val0"

for i in $(seq 1 $((NUM_VALS - 1))); do
  cp "${GENESIS0}" "${DEVNET_DIR}/val${i}/config/genesis.json"
done
cp "${GENESIS0}" "${DEVNET_DIR}/rpc-sentry/config/genesis.json"

# Wire Docker Compose service DNS names: val0..val3 talk privately; rpc-sentry bridges public access
SENTRY_ID="$("${BINARY}" comet show-node-id --home "${DEVNET_DIR}/rpc-sentry")"
VAL_PEERS=""
for i in $(seq 0 $((NUM_VALS - 1))); do
  ID="$("${BINARY}" comet show-node-id --home "${DEVNET_DIR}/val${i}")"
  ENTRY="${ID}@val${i}:26656"
  if [[ -z "${VAL_PEERS}" ]]; then VAL_PEERS="${ENTRY}"; else VAL_PEERS="${VAL_PEERS},${ENTRY}"; fi
done
SENTRY_ENTRY="${SENTRY_ID}@rpc-sentry:26656"

for i in $(seq 0 $((NUM_VALS - 1))); do
  python3 - "${DEVNET_DIR}/val${i}/config/config.toml" "${DEVNET_DIR}/val${i}/config/app.toml" "${VAL_PEERS},${SENTRY_ENTRY}" <<'PY'
import re, sys
cfg_p, app_p, peers = sys.argv[1:]
cfg = open(cfg_p).read()
cfg = re.sub(r'persistent_peers = ".*"', f'persistent_peers = "{peers}"', cfg)
cfg = re.sub(r'pex = true', 'pex = false', cfg)
cfg = re.sub(r'addr_book_strict = true', 'addr_book_strict = false', cfg)
cfg = re.sub(r'allow_duplicate_ip = false', 'allow_duplicate_ip = true', cfg)
cfg = re.sub(r'timeout_commit = ".*"', 'timeout_commit = "500ms"', cfg)
open(cfg_p, "w").write(cfg)

app = open(app_p).read()
app = re.sub(r'minimum-gas-prices = ".*"', 'minimum-gas-prices = "0uzbr"', app)
app = re.sub(r'block-executor = ".*"', 'block-executor = "block-stm"', app)
app = re.sub(r'block-stm-workers = \d+', 'block-stm-workers = 8', app)
app = re.sub(r'block-stm-pre-estimate = (true|false)', 'block-stm-pre-estimate = true', app)
open(app_p, "w").write(app)
PY
done

# Configure public rpc-sentry with CORS, REST, and gRPC exposed to Caddy/faucet/watchtower
python3 - "${DEVNET_DIR}/rpc-sentry/config/config.toml" "${DEVNET_DIR}/rpc-sentry/config/app.toml" "${VAL_PEERS}" <<'PY'
import re, sys
cfg_p, app_p, peers = sys.argv[1:]
cfg = open(cfg_p).read()
cfg = re.sub(r'laddr = "tcp://127\.0\.0\.1:26657"', 'laddr = "tcp://0.0.0.0:26657"', cfg)
cfg = re.sub(r'cors_allowed_origins = \[\]', 'cors_allowed_origins = ["*"]', cfg)
cfg = re.sub(r'persistent_peers = ".*"', f'persistent_peers = "{peers}"', cfg)
cfg = re.sub(r'addr_book_strict = true', 'addr_book_strict = false', cfg)
cfg = re.sub(r'allow_duplicate_ip = false', 'allow_duplicate_ip = true', cfg)
cfg = re.sub(r'timeout_commit = ".*"', 'timeout_commit = "500ms"', cfg)
open(cfg_p, "w").write(cfg)

app = open(app_p).read()
app = re.sub(r'address = "tcp://localhost:1317"', 'address = "tcp://0.0.0.0:1317"', app)
app = re.sub(r'address = "localhost:9090"', 'address = "0.0.0.0:9090"', app)
app = re.sub(r'enable = false', 'enable = true', app, count=1)
app = re.sub(r'enabled-unsafe-cors = false', 'enabled-unsafe-cors = true', app)
app = re.sub(r'minimum-gas-prices = ".*"', 'minimum-gas-prices = "0uzbr"', app)
app = re.sub(r'block-executor = ".*"', 'block-executor = "block-stm"', app)
app = re.sub(r'block-stm-workers = \d+', 'block-stm-workers = 8', app)
app = re.sub(r'block-stm-pre-estimate = (true|false)', 'block-stm-pre-estimate = true', app)
open(app_p, "w").write(app)
PY

echo ""
echo "=================================================================="
echo " Zabra Devnet initialized at ${DEVNET_DIR}"
echo " Chain ID:       ${CHAIN_ID}"
echo " Faucet Address: ${FAUCET_ADDR} (10,000,000 ZBR + 10,000,000 USDC)"
echo " Faucet Env:     ${DEVNET_DIR}/faucet.env (keep private!)"
echo " Launch:         docker compose -f deploy/devnet/docker-compose.yml up -d"
echo "=================================================================="
