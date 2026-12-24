#!/usr/bin/env bash
set -euo pipefail

# Zabra L1 Devnet Post-Genesis Auto-Bootstrap
#
# Uploads all 5 canonical Lean-4-verified Wasm programs, instantiates
# `zabra-amm` + sample `zabra-nft`, seeds the initial `ZBR / USDC` pool,
# and writes `web/devnet-addresses.json` so Studio/Swap/Playground work
# out of the box with zero copy-pasting.

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
BINARY="${ZABRA_BINARY:-${ROOT_DIR}/build/zabrad}"
CHAIN_ID="zabra-devnet-1"
NODE="http://127.0.0.1:26657"
HOME_DIR="${ROOT_DIR}/.devnet/val0"
FROM="val0"
OUT_FILE="${ROOT_DIR}/web/devnet-addresses.json"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --chain-id) CHAIN_ID="$2"; shift 2 ;;
    --node) NODE="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --from) FROM="$2"; shift 2 ;;
    --out) OUT_FILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

ESCROW_WASM="${ROOT_DIR}/programs/zabra-escrow/contract/target/wasm32-unknown-unknown/release/zabra_escrow_contract.wasm"
VAULT_WASM="${ROOT_DIR}/programs/zabra-vault/contract/target/wasm32-unknown-unknown/release/zabra_vault_contract.wasm"
TOKEN_WASM="${ROOT_DIR}/programs/zabra-token/contract/target/wasm32-unknown-unknown/release/zabra_token_contract.wasm"
NFT_WASM="${ROOT_DIR}/programs/zabra-nft/contract/target/wasm32-unknown-unknown/release/zabra_nft_contract.wasm"
AMM_WASM="${ROOT_DIR}/programs/zabra-amm/contract/target/wasm32-unknown-unknown/release/zabra_amm_contract.wasm"

echo "==> Zabra Devnet Bootstrap (${CHAIN_ID})"
echo "    Node:     ${NODE}"
echo "    Home:     ${HOME_DIR}"
echo "    From:     ${FROM}"
echo "    Output:   ${OUT_FILE}"
echo "    Dry Run:  ${DRY_RUN}"

if [[ ${DRY_RUN} -eq 1 ]]; then
  echo ""
  echo "[dry-run] Would store 5 canonical Wasm programs:"
  echo "  1. ${ESCROW_WASM}"
  echo "  2. ${VAULT_WASM}"
  echo "  3. ${TOKEN_WASM}"
  echo "  4. ${NFT_WASM}"
  echo "  5. ${AMM_WASM}"
  echo "[dry-run] Would instantiate zabra-amm (protocol_fee_bps=5, lp_fee_bps=25)"
  echo "[dry-run] Would seed Pool #1: 10,000 ZBR + 10,000 USDC (10000000000uusdc,10000000000uzbr)"
  echo "[dry-run] Would instantiate sample zabra-nft collection"
  echo "[dry-run] Would write manifest to ${OUT_FILE}"
  echo "[dry-run] OK."
  exit 0
fi

for f in "${ESCROW_WASM}" "${VAULT_WASM}" "${TOKEN_WASM}" "${NFT_WASM}" "${AMM_WASM}"; do
  if [[ ! -f "${f}" ]]; then
    echo "ERROR: Missing Wasm artifact: ${f}. Run 'make build-programs' first." >&2
    exit 1
  fi
done

wait_tx() {
  local hash="$1"
  for _ in $(seq 1 30); do
    local res
    if res="$("${BINARY}" query tx "${hash}" --node "${NODE}" -o json 2>/dev/null)"; then
      local code
      code="$(echo "${res}" | python3 -c "import sys,json; print(json.load(sys.stdin).get('code', 0))")"
      if [[ "${code}" != "0" ]]; then
        echo "ERROR: tx ${hash} failed with code=${code}" >&2
        echo "${res}" >&2
        exit 1
      fi
      echo "${res}"
      return 0
    fi
    sleep 1
  done
  echo "ERROR: timed out waiting for tx ${hash}" >&2
  exit 1
}

store_wasm() {
  local wasm="$1"
  local raw hash res code_id
  raw="$("${BINARY}" tx program store "${wasm}" --from "${FROM}" --chain-id "${CHAIN_ID}" --keyring-backend test --home "${HOME_DIR}" --node "${NODE}" --gas 4000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
  hash="$(echo "${raw}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")"
  res="$(wait_tx "${hash}")"
  code_id="$(echo "${res}" | python3 -c "
import sys, json
d = json.load(sys.stdin)
for ev in d.get('events', []):
    if ev.get('type') == 'store_code':
        for a in ev.get('attributes', []):
            if a.get('key') == 'code_id':
                print(a['value']); sys.exit(0)
raise SystemExit('code_id not found')
")"
  echo "${code_id}"
}

ADMIN="$("${BINARY}" keys show "${FROM}" -a --keyring-backend test --home "${HOME_DIR}")"

echo "==> Storing canonical Wasm programs..."
CODE_ESCROW="$(store_wasm "${ESCROW_WASM}")"
CODE_VAULT="$(store_wasm "${VAULT_WASM}")"
CODE_TOKEN="$(store_wasm "${TOKEN_WASM}")"
CODE_NFT="$(store_wasm "${NFT_WASM}")"
CODE_AMM="$(store_wasm "${AMM_WASM}")"
echo "    code_ids: escrow=${CODE_ESCROW} vault=${CODE_VAULT} token=${CODE_TOKEN} nft=${CODE_NFT} amm=${CODE_AMM}"

echo "==> Instantiating zabra-amm singleton..."
AMM_INIT="$(python3 -c "import json; print(json.dumps({'protocol_fee_bps':5,'fee_recipient':'${ADMIN}','default_lp_fee_bps':25}))")"
RAW="$("${BINARY}" tx program instantiate "${CODE_AMM}" "${AMM_INIT}" --label "zabra-amm-v1" --admin "${ADMIN}" --from "${FROM}" --chain-id "${CHAIN_ID}" --keyring-backend test --home "${HOME_DIR}" --node "${NODE}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
wait_tx "$(echo "${RAW}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")" >/dev/null
AMM_ADDR="$("${BINARY}" query program list-contract-by-code "${CODE_AMM}" --node "${NODE}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][-1])")"

echo "==> Seeding Pool #1: 10,000 USDC / 10,000 ZBR..."
RAW="$("${BINARY}" tx program execute "${AMM_ADDR}" '{"create_pool":{"lp_fee_bps":25}}' --amount "10000000000uusdc,10000000000uzbr" --from "${FROM}" --chain-id "${CHAIN_ID}" --keyring-backend test --home "${HOME_DIR}" --node "${NODE}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
wait_tx "$(echo "${RAW}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")" >/dev/null

echo "==> Instantiating sample zabra-nft collection..."
RAW="$("${BINARY}" tx program instantiate "${CODE_NFT}" '{"name":"Zabra Devnet Passes","symbol":"ZPASS","max_supply":10000,"royalty_bps":250}' --label "zabra-devnet-passes" --admin "${ADMIN}" --from "${FROM}" --chain-id "${CHAIN_ID}" --keyring-backend test --home "${HOME_DIR}" --node "${NODE}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
wait_tx "$(echo "${RAW}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")" >/dev/null
NFT_ADDR="$("${BINARY}" query program list-contract-by-code "${CODE_NFT}" --node "${NODE}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][-1])")"

python3 - "${OUT_FILE}" "${CHAIN_ID}" "${CODE_ESCROW}" "${CODE_VAULT}" "${CODE_TOKEN}" "${CODE_NFT}" "${CODE_AMM}" "${AMM_ADDR}" "${NFT_ADDR}" <<'PY'
import datetime, json, sys
out_path, chain_id, c_esc, c_vlt, c_tok, c_nft, c_amm, amm_addr, nft_addr = sys.argv[1:]
manifest = {
    "status": "live",
    "chainId": chain_id,
    "bootstrappedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "codes": {
        "escrow": int(c_esc),
        "vault": int(c_vlt),
        "token": int(c_tok),
        "nft": int(c_nft),
        "amm": int(c_amm),
    },
    "contracts": {
        "amm": amm_addr,
        "demoNft": nft_addr,
    },
    "pools": {
        "zbrUsdc": 1,
    },
}
with open(out_path, "w") as f:
    json.dump(manifest, f, indent=2)
# Also update web/network.json so the consumer app shell auto-discovers swap & NFT programs.
import pathlib
net_path = pathlib.Path(out_path).parent / "network.json"
net_path.write_text(json.dumps({
    "swapContract": amm_addr,
    "collectionCode": str(int(c_nft)),
    "chainId": chain_id,
}, indent=2) + "\n")
print(json.dumps(manifest, indent=2))
PY
echo "==> Wrote ${OUT_FILE} and updated web/network.json"
