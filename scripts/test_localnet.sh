#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BINARY="${ROOT_DIR}/build/zabrad"
LOCALNET_DIR="${ROOT_DIR}/.localnet"
NODE0_HOME="${LOCALNET_DIR}/node0"
CHAIN_ID="zabra-local-1"
RPC0="http://127.0.0.1:26657"
RPC3="http://127.0.0.1:26687"

cleanup() {
  "${ROOT_DIR}/scripts/stop_localnet.sh" || true
}
trap cleanup EXIT

tx_broadcast() {
  "${BINARY}" tx "$@" \
    --chain-id "${CHAIN_ID}" \
    --keyring-backend test \
    --home "${NODE0_HOME}" \
    --node "${RPC0}" \
    --gas 400000 \
    --fees 0uzbr \
    --broadcast-mode sync \
    --yes \
    -o json
}

wait_for_tx() {
  local txhash="$1"
  for _ in $(seq 1 30); do
    local out
    if out="$("${BINARY}" query tx "${txhash}" --node "${RPC0}" -o json 2>/dev/null)"; then
      echo "${out}"
      return 0
    fi
    sleep 1
  done
  echo "ERROR: timed out waiting for tx ${txhash}" >&2
  return 1
}

assert_tx_ok() {
  local label="$1"
  local raw="$2"
  local txhash code
  txhash="$(echo "${raw}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")"
  local res
  res="$(wait_for_tx "${txhash}")"
  code="$(echo "${res}" | python3 -c "import sys,json; print(json.load(sys.stdin).get('code', 0))")"
  if [[ "${code}" != "0" ]]; then
    echo "FAIL [${label}]: tx ${txhash} failed with code=${code}" >&2
    echo "${res}" >&2
    exit 1
  fi
  echo "PASS [${label}] (txhash=${txhash})"
}

assert_tx_fail() {
  local label="$1"
  local raw="$2"
  local check_code txhash
  check_code="$(echo "${raw}" | python3 -c "import sys,json; print(json.load(sys.stdin).get('code', 0))")"
  if [[ "${check_code}" != "0" ]]; then
    echo "PASS [${label}] (rejected in CheckTx code=${check_code})"
    return 0
  fi
  txhash="$(echo "${raw}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")"
  local res code
  res="$(wait_for_tx "${txhash}")"
  code="$(echo "${res}" | python3 -c "import sys,json; print(json.load(sys.stdin).get('code', 0))")"
  if [[ "${code}" == "0" ]]; then
    echo "FAIL [${label}]: expected failure, got code=0!" >&2
    exit 1
  fi
  echo "PASS [${label}] (rejected on-chain code=${code})"
}

# Start 4-node cluster
"${ROOT_DIR}/scripts/localnet.sh"

echo "==> [1/14] Waiting for all 4 validators to reach height >= 5..."
for attempt in $(seq 1 40); do
  h0="$(curl -sf "${RPC0}/status" | python3 -c "import sys,json; print(int(json.load(sys.stdin)['result']['sync_info']['latest_block_height']))" 2>/dev/null || echo 0)"
  h3="$(curl -sf "${RPC3}/status" | python3 -c "import sys,json; print(int(json.load(sys.stdin)['result']['sync_info']['latest_block_height']))" 2>/dev/null || echo 0)"
  if [[ "${h0}" -ge 5 && "${h3}" -ge 5 ]]; then
    break
  fi
  sleep 1
done
if [[ "${h0}" -lt 5 || "${h3}" -lt 5 ]]; then
  echo "FAIL: nodes did not reach height >= 5 (h0=${h0}, h3=${h3})" >&2
  tail -n 30 "${LOCALNET_DIR}/node0.log" >&2 || true
  exit 1
fi
hash0="$(curl -sf "${RPC0}/block?height=4" | python3 -c "import sys,json; print(json.load(sys.stdin)['result']['block_id']['hash'])")"
hash3="$(curl -sf "${RPC3}/block?height=4" | python3 -c "import sys,json; print(json.load(sys.stdin)['result']['block_id']['hash'])")"
test "${hash0}" == "${hash3}"
echo "PASS [1/14 Consensus]: node0(h=${h0}) and node3(h=${h3}) agree on height 4 hash ${hash0}"

echo "==> [2/14] Verifying strict ML-DSA-65 post-quantum consensus & validator keys..."
PUBTYPES="$(python3 -c "import json; print(','.join(json.load(open('${NODE0_HOME}/config/genesis.json'))['consensus']['params']['validator']['pub_key_types']))")"
test "${PUBTYPES}" == "ml_dsa_65"
VALS_JSON="$("${BINARY}" query staking validators --node "${RPC0}" -o json)"
python3 - "${VALS_JSON}" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
vals = data.get("validators", [])
assert len(vals) == 4, f"expected 4 validators, got {len(vals)}"
for v in vals:
    t = v["consensus_pubkey"].get("@type") or v["consensus_pubkey"].get("type", "")
    assert "mldsa65" in t.lower(), f"non-PQ validator key: {t}"
print(f"PASS [2/14 Post-Quantum]: all {len(vals)} validators use ML-DSA-65 ({t})")
PY

ALICE="$("${BINARY}" keys show alice -a --keyring-backend test --home "${NODE0_HOME}")"
AGENT="$("${BINARY}" keys show agent -a --keyring-backend test --home "${NODE0_HOME}")"
MERCHANT="$("${BINARY}" keys show merchant -a --keyring-backend test --home "${NODE0_HOME}")"
AUDITOR="$("${BINARY}" keys show auditor -a --keyring-backend test --home "${NODE0_HOME}")"
BOB="$("${BINARY}" keys show bob -a --keyring-backend test --home "${NODE0_HOME}")"

echo "==> [3/14] Verifying ML-DSA-65 bank transfer across node0 and node3..."
TX_SEND="$(tx_broadcast bank send "${ALICE}" "${BOB}" 1000000uzbr --from alice)"
assert_tx_ok "3/14 Bank send (ML-DSA-65)" "${TX_SEND}"
BAL0="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['balance']['amount'])")"
BAL3="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC3}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['balance']['amount'])")"
test "${BAL0}" == "${BAL3}"
test "${BAL0}" == "100001000000"
echo "PASS [3/14 State Sync]: node0 == node3 balance for bob (${BAL0} uzbr)"

echo "==> [4/14] Registering x/kya principal @alice (ML-KEM-768) & bounded AI agent..."
KEM_HEX="$(python3 -c "print('ab'*1184)")"
TX_PRIN="$(tx_broadcast kya register-principal alice "sha256:0123456789abcdef0123456789abcdef" "${KEM_HEX}" --from alice)"
assert_tx_ok "4a/14 Register principal @alice" "${TX_PRIN}"
TX_AGENT="$(tx_broadcast kya register-agent "${AGENT}" "inference-buyer-v1" 5000000 10000000 --from alice)"
assert_tx_ok "4b/14 Register AI agent (5 ZBR/tx, 10 ZBR/day)" "${TX_AGENT}"
assert_tx_fail "4c/14 Reject registering funded account as agent" "$(tx_broadcast kya register-agent "${BOB}" "hijack-attempt" 5000000 10000000 --from alice)"
assert_tx_ok "4d/14 Fund fresh AI agent from alice (20 ZBR)" "$(tx_broadcast bank send "${ALICE}" "${AGENT}" 20000000uzbr --from alice)"

echo "==> [5/14] Committing encrypted envelope & granting voluntary disclosure to auditor..."
TX_COMMIT="$(tx_broadcast disclosure commit-envelope "${MERCHANT}" "deadbeef01234567deadbeef01234567" "ipfs://zabra-envelopes/inv-1.bin" --from alice)"
assert_tx_ok "5a/14 Commit encrypted envelope" "${TX_COMMIT}"
WRAPPED_HEX="$(python3 -c "print('cd'*1148)")"
TX_GRANT="$(tx_broadcast disclosure grant 1 "${AUDITOR}" "${WRAPPED_HEX}" "tax-2026" --from alice)"
assert_tx_ok "5b/14 Grant voluntary auditor disclosure" "${TX_GRANT}"
GRANTS_JSON="$("${BINARY}" query disclosure grants-by-grantee "${AUDITOR}" --node "${RPC0}" -o json)"
python3 - "${GRANTS_JSON}" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
assert len(data.get("grants", [])) == 1, f"expected 1 grant, got {data}"
print("PASS [5c/14 Disclosure Query]: auditor sees 1 active voluntary disclosure grant")
PY

echo "==> [6/14] Executing AI-agent settlement (4 ZBR -> 99.5% merchant, 0.25% stakers, 0.15% treasury, 0.10% burn)..."
MERCH_BEFORE="$("${BINARY}" query bank balance "${MERCHANT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
TREASURY_ADDR="$("${BINARY}" query auth module-account protocol_treasury --node "${RPC0}" -o json | python3 -c "import sys,json; d=json.load(sys.stdin)['account']; print(d.get('value',d).get('address') or d.get('base_account',{}).get('address',''))")"
TREAS_BEFORE="$("${BINARY}" query bank balance "${TREASURY_ADDR}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"

TX_SETTLE="$(tx_broadcast settlement settle "${MERCHANT}" 4000000 --disclosure-record-id 1 --receipt-hash "sha256:inv1" --from agent)"
assert_tx_ok "6a/14 Agent settlement (4 ZBR)" "${TX_SETTLE}"

MERCH_AFTER="$("${BINARY}" query bank balance "${MERCHANT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
TREAS_AFTER="$("${BINARY}" query bank balance "${TREASURY_ADDR}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
STATS_JSON="$("${BINARY}" query settlement stats --node "${RPC0}" -o json)"
BURNED="$(echo "${STATS_JSON}" | python3 -c "import sys,json; print(int(json.load(sys.stdin)['stats']['total_burned_uzbr']))")"

MERCH_DELTA=$((MERCH_AFTER - MERCH_BEFORE))
TREAS_DELTA=$((TREAS_AFTER - TREAS_BEFORE))
test "${MERCH_DELTA}" -eq 3980000
test "${TREAS_DELTA}" -eq 6000
test "${BURNED}" -eq 4000
echo "PASS [6b/14 Fee Split Verified]: merchant=+${MERCH_DELTA}, treasury=+${TREAS_DELTA}, burned=${BURNED} (stakers=10000 via FeeCollector)"

# Over-limit agent spend (6 ZBR > 5 ZBR max_per_tx) MUST fail
TX_OVER="$(tx_broadcast settlement settle "${MERCHANT}" 6000000 --from agent)"
assert_tx_fail "6c/14 Over-limit agent spend rejected" "${TX_OVER}"

# Ordinary x/bank MsgSend MUST also enforce x/kya caps (zero bypass!)
assert_tx_fail "6d/14 Ordinary bank send over agent cap rejected" "$(tx_broadcast bank send "${AGENT}" "${MERCHANT}" 6000000uzbr --from agent)"
assert_tx_ok "6e/14 Ordinary bank send within agent cap (1 ZBR)" "$(tx_broadcast bank send "${AGENT}" "${MERCHANT}" 1000000uzbr --from agent)"

echo "==> [7/14] Testing x/kya kill switch (revoke-agent) & strict PQ-only account keys..."
TX_REV="$(tx_broadcast kya revoke-agent "${AGENT}" --from alice)"
assert_tx_ok "7a/14 Revoke AI agent" "${TX_REV}"
TX_AFTER_REV="$(tx_broadcast settlement settle "${MERCHANT}" 1000000 --from agent)"
assert_tx_fail "7b/14 Revoked agent settlement rejected" "${TX_AFTER_REV}"
assert_tx_fail "7c/14 Revoked agent ordinary bank send rejected" "$(tx_broadcast bank send "${AGENT}" "${MERCHANT}" 1000000uzbr --from agent)"
assert_tx_ok "7c2/14 Revoked agent returns 1 ZBR directly to owner" "$(tx_broadcast bank send "${AGENT}" "${ALICE}" 1000000uzbr --from agent)"
assert_tx_ok "7c3/14 Owner sweeps remaining balance from revoked agent" "$(tx_broadcast kya sweep-agent "${AGENT}" --from alice)"
AGENT_LEFT="$("${BINARY}" query bank balance "${AGENT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['balance']['amount'])")"
test "${AGENT_LEFT}" == "0"
echo "PASS [7c4/14 Agent Recovery]: revoked agent balance after sweep = ${AGENT_LEFT} uzbr"

# Verify classical secp256k1 account keys are rejected at AnteHandler CheckTx
"${BINARY}" keys delete legacy_secp --keyring-backend test --home "${NODE0_HOME}" -y >/dev/null 2>&1 || true
"${BINARY}" keys add legacy_secp --key-type secp256k1 --keyring-backend test --home "${NODE0_HOME}" >/dev/null 2>&1
LEGACY_ADDR="$("${BINARY}" keys show legacy_secp -a --keyring-backend test --home "${NODE0_HOME}")"
assert_tx_ok "7d/14 Fund legacy secp256k1 address" "$(tx_broadcast bank send "${ALICE}" "${LEGACY_ADDR}" 1000000uzbr --from alice)"
assert_tx_fail "7e/14 Classical secp256k1 account tx rejected" "$(tx_broadcast bank send "${LEGACY_ADDR}" "${MERCHANT}" 100000uzbr --from legacy_secp)"

echo "==> [8/14] Verifying Zabra Programs (CosmWasm) CLI query..."
APP_RES="$("${BINARY}" query program list-code --node "${RPC0}" -o json)"
echo "PASS [8/14 Zabra Programs]: ${APP_RES}"

echo "==> [9/14] Verifying EIP-1559-style base gas fee burn (50% of 10000uzbr fee -> +5000uzbr burned)..."
BURNED_BEFORE="$("${BINARY}" query settlement stats --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['stats']['total_burned_uzbr']))")"
TX_GASBURN="$("${BINARY}" tx bank send "${ALICE}" "${BOB}" 500000uzbr --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 400000 --fees 10000uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "9a/14 Paid tx (10000uzbr fee)" "${TX_GASBURN}"
BURNED_AFTER="$("${BINARY}" query settlement stats --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['stats']['total_burned_uzbr']))")"
BURN_DELTA=$((BURNED_AFTER - BURNED_BEFORE))
test "${BURN_DELTA}" -eq 5000
test "${BURNED_AFTER}" -eq 9000
echo "PASS [9b/14 Base Gas Burn]: +${BURN_DELTA} uzbr burned (total_burned_uzbr=${BURNED_AFTER}: 4000 settlement + 5000 gas)"

echo "==> [10/14] Testing mandatory invariant suite & 2-of-2 verifier quorum on x/verifier..."
ESCROW_PROOF_HASH="$(shasum -a 256 "${ROOT_DIR}/programs/zabra-escrow/verification/EscrowSpec.lean" | awk '{print $1}')"
ESCROW_WASM="${ROOT_DIR}/programs/zabra-escrow/contract/target/wasm32-unknown-unknown/release/zabra_escrow_contract.wasm"
if [[ ! -f "${ESCROW_WASM}" ]]; then
  echo "FAIL: missing compiled Wasm artifact at ${ESCROW_WASM}" >&2
  exit 1
fi
ESCROW_CODE_HASH="$(shasum -a 256 "${ESCROW_WASM}" | awk '{print $1}')"
# 10a: Incomplete escrow invariant suite MUST be rejected on-chain
TX_BAD_ATT="$(tx_broadcast verifier register-attestation "${ESCROW_CODE_HASH}" 1 lean4 "${ESCROW_PROOF_HASH}" "fee_split_conserves_value" --category escrow --from auditor)"
assert_tx_fail "10a/14 Incomplete escrow invariant suite rejected" "${TX_BAD_ATT}"
# 10b: Full escrow suite by verifier 1 (auditor) -> 1-of-2 (quorum_reached=false)
TX_ATT="$(tx_broadcast verifier register-attestation "${ESCROW_CODE_HASH}" 1 lean4 "${ESCROW_PROOF_HASH}" "fee_split_conserves_value,release_requires_authorization,refund_requires_authorization,terminal_states_immutable" --category escrow --build-uri "https://github.com/zabra-network/zabra/programs/zabra-escrow" --from auditor)"
assert_tx_ok "10b/14 Register Lean 4 attestation (1-of-2)" "${TX_ATT}"
ATT1_JSON="$("${BINARY}" query verifier attestation "${ESCROW_CODE_HASH}" --node "${RPC0}" -o json)"
python3 - "${ATT1_JSON}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])["attestation"]
assert d.get("quorum_reached", False) is False, f"expected quorum_reached=false at 1-of-2: {d}"
assert len(d.get("co_signers", [])) == 1
print("PASS [10c/14 Quorum Pending]: 1-of-2 signed (quorum_reached=false)")
PY
# 10d: Second independent verifier (bob) co-signs -> 2-of-2 (quorum_reached=true)
TX_COSIGN="$(tx_broadcast verifier co-sign "${ESCROW_CODE_HASH}" "${ESCROW_PROOF_HASH}" --from bob)"
assert_tx_ok "10d/14 Co-sign attestation (2-of-2)" "${TX_COSIGN}"
ATT_JSON="$("${BINARY}" query verifier attestation "${ESCROW_CODE_HASH}" --node "${RPC0}" -o json)"
python3 - "${ATT_JSON}" "${ESCROW_PROOF_HASH}" <<'PY'
import json, sys
data = json.loads(sys.argv[1])["attestation"]
assert data["tier"] == "VERIFICATION_TIER_LEAN4", f"unexpected tier: {data}"
assert data["category"] == "PROGRAM_CATEGORY_ESCROW", f"unexpected category: {data}"
assert data["lean_proof_hash"] == sys.argv[2]
assert data.get("revoked", False) is False
assert data.get("quorum_reached", False) is True
assert len(data.get("co_signers", [])) == 2
assert len(data["invariants"]) == 4
print(f"PASS [10e/14 Verifier Quorum]: 2-of-2 Tier 2 Lean 4 attestation verified (code_hash={data['code_hash'][:16]}...)")
PY

echo "==> [11/14] Deploying & executing Lean-4-verified zabra_escrow_contract.wasm live on-chain..."
TX_STORE="$("${BINARY}" tx program store "${ESCROW_WASM}" \
  --from alice \
  --chain-id "${CHAIN_ID}" \
  --keyring-backend test \
  --home "${NODE0_HOME}" \
  --node "${RPC0}" \
  --gas 4000000 \
  --fees 0uzbr \
  --broadcast-mode sync \
  --yes \
  -o json)"
assert_tx_ok "11a/14 Store zabra_escrow_contract.wasm" "${TX_STORE}"

CODE_INFO_JSON="$("${BINARY}" query program code-info 1 --node "${RPC0}" -o json)"
python3 - "${CODE_INFO_JSON}" "${ESCROW_CODE_HASH}" <<'PY'
import base64, json, sys
data = json.loads(sys.argv[1])
info = data.get("code_info", data)
raw_hash = info.get("checksum") or info.get("data_hash") or data.get("checksum") or data.get("data_hash") or ""
# wasmd outputs data_hash as hex (or base64 depending on codec)
expected = sys.argv[2].lower()
candidate_hex = raw_hash.lower()
if candidate_hex != expected:
    try:
        candidate_hex = base64.b64decode(raw_hash).hex().lower()
    except Exception:
        pass
assert candidate_hex == expected, f"on-chain code_info hash {raw_hash!r} != attested Lean 4 hash {expected}"
print(f"PASS [11b/14 Hash Match]: on-chain code_id=1 data_hash matches 2-of-2 x/verifier attestation ({expected[:16]}...)")
PY

INIT_MSG="$(python3 -c "import json; print(json.dumps({'recipient':'${MERCHANT}','arbiter':'${AUDITOR}','staker_pool':'${BOB}','treasury':'${AGENT}'}))")"
TX_INST="$("${BINARY}" tx program instantiate 1 "${INIT_MSG}" \
  --amount 4000000uzbr \
  --label "zabra-escrow-v1" \
  --no-admin \
  --from alice \
  --chain-id "${CHAIN_ID}" \
  --keyring-backend test \
  --home "${NODE0_HOME}" \
  --node "${RPC0}" \
  --gas 600000 \
  --fees 0uzbr \
  --broadcast-mode sync \
  --yes \
  -o json)"
assert_tx_ok "11c/14 Instantiate zabra-escrow (4 ZBR)" "${TX_INST}"

CONTRACT_ADDR="$("${BINARY}" query program list-contract-by-code 1 --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][0])")"
STATE_OPEN="$("${BINARY}" query program contract-state smart "${CONTRACT_ADDR}" '{"escrow":{}}' --node "${RPC0}" -o json)"
python3 - "${STATE_OPEN}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])["data"]
assert d["status"] == "open", f"expected open, got {d}"
assert d["amount_uzbr"] == "4000000", f"expected 4000000, got {d}"
print("PASS [11d/14 Escrow State]: contract open with 4000000 uzbr")
PY

# Unauthorized release by recipient MUST fail (Theorem 2: release_requires_authorization)
TX_UNAUTH="$("${BINARY}" tx program execute "${CONTRACT_ADDR}" '{"release":{}}' \
  --from merchant --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "11e/14 Unauthorized release rejected" "${TX_UNAUTH}"

# Snapshot balances before arbiter release (merchant=recipient, bob=staker_pool, agent=treasury)
WASM_MERCH_BEFORE="$("${BINARY}" query bank balance "${MERCHANT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
WASM_BOB_BEFORE="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
WASM_TREAS_BEFORE="$("${BINARY}" query bank balance "${AGENT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"

TX_REL="$("${BINARY}" tx program execute "${CONTRACT_ADDR}" '{"release":{}}' \
  --from auditor --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "11f/14 Arbiter release executed" "${TX_REL}"
REL_HASH="$(echo "${TX_REL}" | python3 -c "import sys,json; print(json.load(sys.stdin)['txhash'])")"
REL_RES="$(wait_for_tx "${REL_HASH}")"

WASM_MERCH_AFTER="$("${BINARY}" query bank balance "${MERCHANT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
WASM_BOB_AFTER="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
WASM_TREAS_AFTER="$("${BINARY}" query bank balance "${AGENT}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"

WASM_MERCH_DELTA=$((WASM_MERCH_AFTER - WASM_MERCH_BEFORE))
WASM_BOB_DELTA=$((WASM_BOB_AFTER - WASM_BOB_BEFORE))
WASM_TREAS_DELTA=$((WASM_TREAS_AFTER - WASM_TREAS_BEFORE))
test "${WASM_MERCH_DELTA}" -eq 3980000
test "${WASM_BOB_DELTA}" -eq 10000
test "${WASM_TREAS_DELTA}" -eq 6000

python3 - "${REL_RES}" <<'PY'
import json, sys
tx = json.loads(sys.argv[1])
found_burn = False
for ev in tx.get("events", []):
    if ev.get("type") == "burn":
        attrs = {a.get("key"): a.get("value") for a in ev.get("attributes", [])}
        if attrs.get("amount") == "4000uzbr":
            found_burn = True
assert found_burn, f"expected burn event for 4000uzbr in {tx.get('events', [])}"
print("PASS [11g/14 Wasm Conservation & Burn]: merchant=+3980000, stakers=+10000, treasury=+6000, burn_event=4000uzbr")
PY

STATE_REL="$("${BINARY}" query program contract-state smart "${CONTRACT_ADDR}" '{"escrow":{}}' --node "${RPC0}" -o json)"
python3 - "${STATE_REL}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])["data"]
assert d["status"] == "released", f"expected released, got {d}"
PY

# Terminal states MUST be immutable (Theorem 4: terminal_states_immutable)
TX_REL2="$("${BINARY}" tx program execute "${CONTRACT_ADDR}" '{"release":{}}' \
  --from auditor --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "11h/14 Double-release rejected" "${TX_REL2}"
TX_REF2="$("${BINARY}" tx program execute "${CONTRACT_ADDR}" '{"refund":{}}' \
  --from auditor --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "11i/14 Refund after release rejected" "${TX_REF2}"

echo "==> [12/14] Testing day-one PQ STARK confidential transfers (Winterfell 0.13.1) + Turnstile & global supply audit..."
STARK_CLI="${ROOT_DIR}/build/zabra-stark-cli"
SK_ALICE="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
SK_BOB="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
B_IN="05050505050505050505050505050505"
B_OUT1="06060606060606060606060606060606"
B_OUT2="07070707070707070707070707070707"
PK_ALICE="$("${STARK_CLI}" derive-pk "${SK_ALICE}" | python3 -c "import sys,json; print(json.load(sys.stdin)['owner_pk_hash_hex'])")"
PK_BOB="$("${STARK_CLI}" derive-pk "${SK_BOB}" | python3 -c "import sys,json; print(json.load(sys.stdin)['owner_pk_hash_hex'])")"

# 12a: Shield 5 ZBR for Alice
TX_SHIELD="$("${BINARY}" tx confidential shield 5000000 "${B_IN}" "${PK_ALICE}" \
  --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "12a/14 Shield 5 ZBR" "${TX_SHIELD}"
AUDIT_SHIELD="$("${BINARY}" query confidential audit --node "${RPC0}" -o json)"
python3 - "${AUDIT_SHIELD}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
assert d["pool_state"]["total_shielded_uzbr"] == "5000000", d
assert d["live_pool_balance_uzbr"] == "5000000", d
assert d["supply_audit"]["turnstile_ok"] is True, d
assert d["supply_audit"]["conservation_ok"] is True, d
print("PASS [12a-audit/14]: Turnstile balanced at 5,000,000 uzbr shielded")
PY

# 12b: Build real Winterfell STARK proof for private 1-to-2 transfer (3 ZBR to Bob, 2 ZBR change to Alice)
MPATH0="$("${BINARY}" query confidential merkle-path 0 --node "${RPC0}" -o json)"
PROVE_INP0="$(python3 - "${MPATH0}" "${SK_ALICE}" "${B_IN}" "${B_OUT1}" "${PK_BOB}" "${B_OUT2}" "${PK_ALICE}" <<'PY'
import base64, json, sys
m = json.loads(sys.argv[1])
sibs = [base64.b64decode(s).hex() for s in m["siblings"]]
print(json.dumps({
    "sk_hex": sys.argv[2],
    "amount_in": 5000000,
    "blinding_in_hex": sys.argv[3],
    "merkle_path": sibs,
    "leaf_index": 0,
    "amount_out1": 3000000,
    "blinding_out1_hex": sys.argv[4],
    "recipient1_pk_hash_hex": sys.argv[5],
    "amount_out2": 2000000,
    "blinding_out2_hex": sys.argv[6],
    "recipient2_pk_hash_hex": sys.argv[7],
    "public_unshield": 0,
}))
PY
)"
PROVE_OUT0="$(echo "${PROVE_INP0}" | "${STARK_CLI}" prove)"
T_ROOT="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['merkle_root_hex'])")"
T_NF="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['nullifier_hex'])")"
T_OUT1="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out1_hex'])")"
T_OUT2="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out2_hex'])")"
T_PROOF="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['proof_hex'])")"
T_BYTES="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['proof_bytes'])")"
T_MS="$(echo "${PROVE_OUT0}" | python3 -c "import sys,json; print(json.load(sys.stdin)['prove_ms'])")"

TX_CTR="$("${BINARY}" tx confidential transfer "${T_ROOT}" "${T_NF}" "${T_OUT1}" "${T_OUT2}" "${T_PROOF}" \
  --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "12b/14 Private STARK transfer (${T_BYTES}B, proved in ${T_MS}ms)" "${TX_CTR}"

# 12c: Flip 1 byte in STARK proof -> MUST be rejected on-chain
BAD_PROOF="$(python3 - "${T_PROOF}" <<'PY'
import sys
bz = bytearray.fromhex(sys.argv[1])
bz[len(bz) // 2] ^= 0x01
print(bz.hex())
PY
)"
TX_BAD_STARK="$("${BINARY}" tx confidential transfer "${T_ROOT}" "${T_NF}" "${T_OUT1}" "${T_OUT2}" "${BAD_PROOF}" \
  --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "12c/14 Tampered STARK proof rejected" "${TX_BAD_STARK}"

# 12d: Replay valid STARK proof with spent nullifier -> MUST be rejected (double-spend)
TX_DBL_STARK="$("${BINARY}" tx confidential transfer "${T_ROOT}" "${T_NF}" "${T_OUT1}" "${T_OUT2}" "${T_PROOF}" \
  --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "12d/14 Double-spend nullifier rejected" "${TX_DBL_STARK}"

# 12e: Bob unshields 2 ZBR from his confidential 3 ZBR note (leaf_index 1)
BOB_PRE_UNSHIELD="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
MPATH1="$("${BINARY}" query confidential merkle-path 1 --node "${RPC0}" -o json)"
PROVE_INP1="$(python3 - "${MPATH1}" "${SK_BOB}" "${B_OUT1}" "${PK_BOB}" <<'PY'
import base64, json, sys
m = json.loads(sys.argv[1])
sibs = [base64.b64decode(s).hex() for s in m["siblings"]]
print(json.dumps({
    "sk_hex": sys.argv[2],
    "amount_in": 3000000,
    "blinding_in_hex": sys.argv[3],
    "merkle_path": sibs,
    "leaf_index": 1,
    "amount_out1": 1000000,
    "blinding_out1_hex": "08080808080808080808080808080808",
    "recipient1_pk_hash_hex": sys.argv[4],
    "amount_out2": 0,
    "blinding_out2_hex": "09090909090909090909090909090909",
    "recipient2_pk_hash_hex": sys.argv[4],
    "public_unshield": 2000000,
}))
PY
)"
PROVE_OUT1="$(echo "${PROVE_INP1}" | "${STARK_CLI}" prove)"
U_ROOT="$(echo "${PROVE_OUT1}" | python3 -c "import sys,json; print(json.load(sys.stdin)['merkle_root_hex'])")"
U_NF="$(echo "${PROVE_OUT1}" | python3 -c "import sys,json; print(json.load(sys.stdin)['nullifier_hex'])")"
U_OUT1="$(echo "${PROVE_OUT1}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out1_hex'])")"
U_OUT2="$(echo "${PROVE_OUT1}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out2_hex'])")"
U_PROOF="$(echo "${PROVE_OUT1}" | python3 -c "import sys,json; print(json.load(sys.stdin)['proof_hex'])")"

TX_UNSHIELD="$("${BINARY}" tx confidential unshield "${BOB}" 2000000 "${U_ROOT}" "${U_NF}" "${U_OUT1}" "${U_OUT2}" "${U_PROOF}" \
  --from bob --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "12e/14 Unshield 2 ZBR via STARK" "${TX_UNSHIELD}"
BOB_POST_UNSHIELD="$("${BINARY}" query bank balance "${BOB}" uzbr --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
test "$((BOB_POST_UNSHIELD - BOB_PRE_UNSHIELD))" -eq 2000000

# 12f: Whole-network supply conservation & Turnstile audit check
AUDIT_FINAL="$("${BINARY}" query confidential audit --node "${RPC0}" -o json)"
python3 - "${AUDIT_FINAL}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
ps = d["pool_state"]
sa = d["supply_audit"]
assert ps["total_shielded_uzbr"] == "5000000", d
assert ps["total_unshielded_uzbr"] == "2000000", d
assert d["live_pool_balance_uzbr"] == "3000000", d
assert ps["paused"] is False, d
assert sa["turnstile_ok"] is True, d
assert sa["conservation_ok"] is True, d
print(f"PASS [12f/14 Whole-Network Audit]: shielded=5M, unshielded=2M, pool=3M, turnstile_ok=true, conservation_ok=true (h={sa['last_audited_height']})")
PY

echo "==> [13/14] Testing pure-TS @zabra/sdk (ML-DSA-65 tx signing, WASM STARK prover, ML-KEM-768 memo, Watchtower)..."
SDK_ADDR="$(ZABRA_BOB_ADDR="${BOB}" node --experimental-strip-types "${ROOT_DIR}/scripts/test_sdk_live.ts" print-wallet)"
TX_FUND_SDK="$(tx_broadcast bank send "${ALICE}" "${SDK_ADDR}" 10000000uzbr,20000000uusdc --from alice)"
assert_tx_ok "13a/15 Fund pure-TS SDK ML-DSA-65 wallet (${SDK_ADDR})" "${TX_FUND_SDK}"
ZABRA_REST="http://127.0.0.1:1317" ZABRA_RPC="${RPC0}" ZABRA_CHAIN_ID="${CHAIN_ID}" ZABRA_BOB_ADDR="${BOB}" \
  node --experimental-strip-types "${ROOT_DIR}/scripts/test_sdk_live.ts"
node --experimental-strip-types "${ROOT_DIR}/scripts/zabra_watchtower.ts" --rest "http://127.0.0.1:1317" --rpc "${RPC0}" --chain-id "${CHAIN_ID}" --once
echo "PASS [13d/14 Standalone Watchtower]: independent whole-network supply & Turnstile audit ok=true"

echo "==> [14/14] Deploying & executing Lean-4-verified zabra-vault and zabra-token blueprints live on-chain..."
# 14a: zabra-vault (rate-limited circuit-breaker vault)
VAULT_WASM="${ROOT_DIR}/programs/zabra-vault/contract/target/wasm32-unknown-unknown/release/zabra_vault_contract.wasm"
VAULT_CODE_HASH="$(shasum -a 256 "${VAULT_WASM}" | awk '{print $1}')"
VAULT_PROOF_HASH="$(shasum -a 256 "${ROOT_DIR}/programs/zabra-vault/verification/VaultSpec.lean" | awk '{print $1}')"
assert_tx_ok "14a-1/14 Register vault Lean 4 attestation (1-of-2)" "$(tx_broadcast verifier register-attestation "${VAULT_CODE_HASH}" 2 lean4 "${VAULT_PROOF_HASH}" "paused_blocks_all_withdrawals,only_owner_can_withdraw,withdraw_respects_rate_limit,withdraw_preserves_solvency" --category vault --from auditor)"
assert_tx_ok "14a-2/14 Co-sign vault attestation (2-of-2)" "$(tx_broadcast verifier co-sign "${VAULT_CODE_HASH}" "${VAULT_PROOF_HASH}" --from bob)"
assert_tx_ok "14a-3/14 Store zabra_vault_contract.wasm" "$("${BINARY}" tx program store "${VAULT_WASM}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 4000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
V_HASH_JSON="$("${BINARY}" query program code-info 2 --node "${RPC0}" -o json)"
python3 - "${V_HASH_JSON}" "${VAULT_CODE_HASH}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
info = d.get("code_info", d)
got = (info.get("checksum") or info.get("data_hash") or d.get("checksum") or "").lower()
assert got == sys.argv[2].lower(), f"vault checksum {got} != {sys.argv[2]}"
print(f"PASS [14a-4/14 Vault Hash Match]: code_id=2 matches 2-of-2 Lean 4 attestation ({got[:16]}...)")
PY
VAULT_INIT="$(python3 -c "import json; print(json.dumps({'guardian':'${AUDITOR}','max_outflow_per_window_uzbr':'3000000','window_blocks':50}))")"
assert_tx_ok "14a-5/14 Instantiate zabra-vault (10 ZBR, 3 ZBR/50blk cap)" "$("${BINARY}" tx program instantiate 2 "${VAULT_INIT}" --amount 10000000uzbr --label "zabra-vault-v1" --no-admin --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
VAULT_ADDR="$("${BINARY}" query program list-contract-by-code 2 --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][0])")"
assert_tx_ok "14a-6/14 Withdraw 2 ZBR within rate limit" "$("${BINARY}" tx program execute "${VAULT_ADDR}" '{"withdraw":{"amount_uzbr":"2000000"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "14a-7/14 Over-cap withdraw rejected" "$("${BINARY}" tx program execute "${VAULT_ADDR}" '{"withdraw":{"amount_uzbr":"2000000"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "14a-8/14 Guardian emergency pause" "$("${BINARY}" tx program execute "${VAULT_ADDR}" '{"pause":{}}' --from auditor --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "14a-9/14 Withdraw blocked while paused" "$("${BINARY}" tx program execute "${VAULT_ADDR}" '{"withdraw":{"amount_uzbr":"100000"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "14a-10/14 Owner unpause" "$("${BINARY}" tx program execute "${VAULT_ADDR}" '{"unpause":{}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

# 14b: zabra-token (verified fungible token)
TOKEN_WASM="${ROOT_DIR}/programs/zabra-token/contract/target/wasm32-unknown-unknown/release/zabra_token_contract.wasm"
TOKEN_CODE_HASH="$(shasum -a 256 "${TOKEN_WASM}" | awk '{print $1}')"
TOKEN_PROOF_HASH="$(shasum -a 256 "${ROOT_DIR}/programs/zabra-token/verification/TokenSpec.lean" | awk '{print $1}')"
assert_tx_ok "14b-1/14 Register token Lean 4 attestation (1-of-2)" "$(tx_broadcast verifier register-attestation "${TOKEN_CODE_HASH}" 3 lean4 "${TOKEN_PROOF_HASH}" "supply_conservation,transfer_requires_authorization,mint_requires_minter_and_respects_cap,burn_decreases_supply_safely" --category token --from auditor)"
assert_tx_ok "14b-2/14 Co-sign token attestation (2-of-2)" "$(tx_broadcast verifier co-sign "${TOKEN_CODE_HASH}" "${TOKEN_PROOF_HASH}" --from bob)"
assert_tx_ok "14b-3/14 Store zabra_token_contract.wasm" "$("${BINARY}" tx program store "${TOKEN_WASM}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 4000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
T_HASH_JSON="$("${BINARY}" query program code-info 3 --node "${RPC0}" -o json)"
python3 - "${T_HASH_JSON}" "${TOKEN_CODE_HASH}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
info = d.get("code_info", d)
got = (info.get("checksum") or info.get("data_hash") or d.get("checksum") or "").lower()
assert got == sys.argv[2].lower(), f"token checksum {got} != {sys.argv[2]}"
print(f"PASS [14b-4/14 Token Hash Match]: code_id=3 matches 2-of-2 Lean 4 attestation ({got[:16]}...)")
PY
TOKEN_INIT="$(python3 -c "import json; print(json.dumps({'name':'ZabraUSD','symbol':'zUSD','decimals':6,'max_supply':'1000000','initial_balance':'0'}))")"
assert_tx_ok "14b-5/14 Instantiate zabra-token" "$("${BINARY}" tx program instantiate 3 "${TOKEN_INIT}" --label "zabra-token-v1" --no-admin --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
TOKEN_ADDR="$("${BINARY}" query program list-contract-by-code 3 --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][0])")"
assert_tx_ok "14b-6/14 Minter mints 100,000 zUSD to alice" "$("${BINARY}" tx program execute "${TOKEN_ADDR}" '{"mint":{"recipient":"'"${ALICE}"'","amount":"100000"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "14b-7/14 Alice transfers 40,000 zUSD to bob" "$("${BINARY}" tx program execute "${TOKEN_ADDR}" '{"transfer":{"recipient":"'"${BOB}"'","amount":"40000"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_fail "14b-8/14 Unauthorized mint by bob rejected" "$("${BINARY}" tx program execute "${TOKEN_ADDR}" '{"mint":{"recipient":"'"${BOB}"'","amount":"1"}}' --from bob --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
T_INFO="$("${BINARY}" query program contract-state smart "${TOKEN_ADDR}" '{"token_info":{}}' --node "${RPC0}" -o json)"
T_ALICE="$("${BINARY}" query program contract-state smart "${TOKEN_ADDR}" '{"balance":{"address":"'"${ALICE}"'"}}' --node "${RPC0}" -o json)"
T_BOB="$("${BINARY}" query program contract-state smart "${TOKEN_ADDR}" '{"balance":{"address":"'"${BOB}"'"}}' --node "${RPC0}" -o json)"
python3 - "${T_INFO}" "${T_ALICE}" "${T_BOB}" <<'PY'
import json, sys
info = json.loads(sys.argv[1])["data"]
alice = json.loads(sys.argv[2])["data"]["balance"]
bob = json.loads(sys.argv[3])["data"]["balance"]
assert info["total_supply"] == "100000", info
assert alice == "60000", alice
assert bob == "40000", bob
print("PASS [14b-9/14 Token Conservation]: supply=100,000, alice=60,000, bob=40,000")
PY

echo "==> [15/15] Testing multi-denom stablecoin settlement (uusdc + buyback pool + USD KYA caps) & private shielded USD..."
USDAGENT="$("${BINARY}" keys show usdagent -a --keyring-backend test --home "${NODE0_HOME}")"
BUYBACK_ADDR="$("${BINARY}" query auth module-account zbr_buyback_pool --node "${RPC0}" -o json | python3 -c "import sys,json; d=json.load(sys.stdin)['account']; print(d.get('value',d).get('address') or d.get('base_account',{}).get('address',''))")"

# 15a: Register active USD AI agent without uusdc cap -> MUST reject uusdc spend
assert_tx_ok "15a/15 Register usdagent" "$(tx_broadcast kya register-agent "${USDAGENT}" "usd-compute-buyer" 5000000 10000000 --from alice)"
assert_tx_ok "15a2/15 Fund fresh usdagent from alice" "$(tx_broadcast bank send "${ALICE}" "${USDAGENT}" 50000000uzbr,100000000uusdc --from alice)"
assert_tx_fail "15b/15 Unconfigured uusdc spend rejected" "$(tx_broadcast settlement settle "${MERCHANT}" 1000000 --denom uusdc --from usdagent)"

# 15c: Configure $50/tx, $100/day uusdc cap
assert_tx_ok "15c/15 Set \$50/tx \$100/day uusdc cap" "$(tx_broadcast kya set-denom-limit "${USDAGENT}" uusdc 50000000 100000000 --from alice)"

# 15d: Unwhitelisted denom (ufoo) MUST be rejected
assert_tx_fail "15d/15 Unwhitelisted denom ufoo rejected" "$(tx_broadcast settlement settle "${MERCHANT}" 1000000 --denom ufoo --from usdagent)"

# 15e: Settle $40 (40,000,000 uusdc) -> merchant +39.8M, treasury +60k, buyback +40k, stakers +100k, ZERO burned
USDC_SUPPLY_BEFORE="$(curl -sf "http://127.0.0.1:1317/cosmos/bank/v1beta1/supply/by_denom?denom=uusdc" | python3 -c "import sys,json; print(json.load(sys.stdin)['amount']['amount'])")"
U_MERCH_BEFORE="$("${BINARY}" query bank balance "${MERCHANT}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
U_TREAS_BEFORE="$("${BINARY}" query bank balance "${TREASURY_ADDR}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
U_BUYBACK_BEFORE="$("${BINARY}" query bank balance "${BUYBACK_ADDR}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"

assert_tx_ok "15e/15 Settle \$40 uusdc" "$(tx_broadcast settlement settle "${MERCHANT}" 40000000 --denom uusdc --receipt-hash "sha256:inv-usdc-1" --from usdagent)"

U_MERCH_AFTER="$("${BINARY}" query bank balance "${MERCHANT}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
U_TREAS_AFTER="$("${BINARY}" query bank balance "${TREASURY_ADDR}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
U_BUYBACK_AFTER="$("${BINARY}" query bank balance "${BUYBACK_ADDR}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
USDC_SUPPLY_AFTER="$(curl -sf "http://127.0.0.1:1317/cosmos/bank/v1beta1/supply/by_denom?denom=uusdc" | python3 -c "import sys,json; print(json.load(sys.stdin)['amount']['amount'])")"

test "$((U_MERCH_AFTER - U_MERCH_BEFORE))" -eq 39800000
test "$((U_TREAS_AFTER - U_TREAS_BEFORE))" -eq 60000
test "$((U_BUYBACK_AFTER - U_BUYBACK_BEFORE))" -eq 40000
test "${USDC_SUPPLY_AFTER}" == "${USDC_SUPPLY_BEFORE}"
echo "PASS [15f/15 Stablecoin Fee Split]: merchant=+39.8M, treasury=+60k, buyback_pool=+40k, stakers=+100k, uusdc_burned=0 (supply preserved=${USDC_SUPPLY_AFTER})"

# Over-cap $60 spend MUST fail
assert_tx_fail "15g/15 Over-cap \$60 uusdc rejected" "$(tx_broadcast settlement settle "${MERCHANT}" 60000000 --denom uusdc --from usdagent)"

# Verify denom-stats uusdc query
DSTATS_JSON="$("${BINARY}" query settlement denom-stats uusdc --node "${RPC0}" -o json)"
python3 - "${DSTATS_JSON}" <<'PY'
import json, sys
s = json.loads(sys.argv[1])["stats"]
assert s["denom"] == "uusdc", s
assert s["total_volume"] == "40000000", s
assert s["total_burned"] == "0", s
assert s["total_buyback_routed"] == "40000", s
assert s["total_staker_fees"] == "100000", s
print("PASS [15h/15 Settlement DenomStats]: uusdc volume=40M, stakers=100k, buyback=40k, burned=0")
PY

# 15h2: Register builder acme-pay -> settle $10 uusdc -> verify automatic 20% payment residual ($0.01 = 10k uusdc)
assert_tx_ok "15h2a/15 Register builder acme-pay" "$(tx_broadcast settlement register-builder acme-pay --payout-address "${BOB}" --from alice)"
BOB_USDC_PRE="$("${BINARY}" query bank balance "${BOB}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
assert_tx_ok "15h2b/15 Settle \$10 uusdc with builder_id acme-pay" "$(tx_broadcast settlement settle "${MERCHANT}" 10000000 --denom uusdc --builder-id acme-pay --from usdagent)"
BOB_USDC_POST="$("${BINARY}" query bank balance "${BOB}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
test "$((BOB_USDC_POST - BOB_USDC_PRE))" -eq 10000
BUILDER_JSON="$("${BINARY}" query settlement builder acme-pay --node "${RPC0}" -o json)"
BSTATS_JSON="$("${BINARY}" query settlement builder-stats acme-pay --node "${RPC0}" -o json)"
python3 - "${BUILDER_JSON}" "${BSTATS_JSON}" <<'PY'
import json, sys
b = json.loads(sys.argv[1])["builder"]
assert b["builder_id"] == "acme-pay" and b["active"] is True, b
stats = json.loads(sys.argv[2])["stats"]
usdc = [s for s in stats if s["denom"] == "uusdc"][0]
assert usdc["total_builder_fees"] == "10000", usdc
print("PASS [15h2c/15 Payment Residuals]: builder acme-pay earned +10,000 uusdc (10 bps GMV)")
PY

# 15i: Private shielded USD (x/confidential --denom uusdc) + cross-asset replay rejection
USD_AUDIT_PRE="$("${BINARY}" query confidential audit --denom uusdc --node "${RPC0}" -o json)"
USD_LEAF="$(echo "${USD_AUDIT_PRE}" | python3 -c "import sys,json; print(json.load(sys.stdin)['pool_state']['next_leaf_index'])")"
USD_B_IN="c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"
USD_B_OUT1="c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"
USD_B_OUT2="c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3"

assert_tx_ok "15i/15 Shield \$25 uusdc" "$("${BINARY}" tx confidential shield 25000000 "${USD_B_IN}" "${PK_ALICE}" --denom uusdc --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

USD_MPATH="$("${BINARY}" query confidential merkle-path "${USD_LEAF}" --denom uusdc --node "${RPC0}" -o json)"
USD_PROVE_INP="$(python3 - "${USD_MPATH}" "${SK_ALICE}" "${USD_B_IN}" "${USD_B_OUT1}" "${PK_BOB}" "${USD_B_OUT2}" "${PK_ALICE}" "${USD_LEAF}" <<'PY'
import base64, json, sys
m = json.loads(sys.argv[1])
sibs = [base64.b64decode(s).hex() for s in m["siblings"]]
print(json.dumps({
    "sk_hex": sys.argv[2],
    "amount_in": 25000000,
    "blinding_in_hex": sys.argv[3],
    "merkle_path": sibs,
    "leaf_index": int(sys.argv[8]),
    "amount_out1": 15000000,
    "blinding_out1_hex": sys.argv[4],
    "recipient1_pk_hash_hex": sys.argv[5],
    "amount_out2": 10000000,
    "blinding_out2_hex": sys.argv[6],
    "recipient2_pk_hash_hex": sys.argv[7],
    "public_unshield": 0,
    "denom": "uusdc",
}))
PY
)"
USD_PROVE_OUT="$(echo "${USD_PROVE_INP}" | "${STARK_CLI}" prove)"
USD_ROOT="$(echo "${USD_PROVE_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['merkle_root_hex'])")"
USD_NF="$(echo "${USD_PROVE_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['nullifier_hex'])")"
USD_OUT1="$(echo "${USD_PROVE_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out1_hex'])")"
USD_OUT2="$(echo "${USD_PROVE_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out2_hex'])")"
USD_PROOF="$(echo "${USD_PROVE_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['proof_hex'])")"

# Cross-asset replay: uusdc proof submitted to uzbr pool MUST fail!
assert_tx_fail "15j/15 Cross-asset replay (uusdc -> uzbr) rejected" "$("${BINARY}" tx confidential transfer "${USD_ROOT}" "${USD_NF}" "${USD_OUT1}" "${USD_OUT2}" "${USD_PROOF}" --denom uzbr --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

# Valid private uusdc transfer ($15 to Bob, $10 change to Alice)
assert_tx_ok "15k/15 Private STARK transfer (\$15 uusdc to Bob)" "$("${BINARY}" tx confidential transfer "${USD_ROOT}" "${USD_NF}" "${USD_OUT1}" "${USD_OUT2}" "${USD_PROOF}" --denom uusdc --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

# Bob unshields $10 uusdc from leaf (USD_LEAF + 1)
BOB_USD_PRE="$("${BINARY}" query bank balance "${BOB}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
BOB_USD_LEAF=$((USD_LEAF + 1))
BOB_USD_MPATH="$("${BINARY}" query confidential merkle-path "${BOB_USD_LEAF}" --denom uusdc --node "${RPC0}" -o json)"
BOB_USD_INP="$(python3 - "${BOB_USD_MPATH}" "${SK_BOB}" "${USD_B_OUT1}" "${PK_BOB}" "${BOB_USD_LEAF}" <<'PY'
import base64, json, sys
m = json.loads(sys.argv[1])
sibs = [base64.b64decode(s).hex() for s in m["siblings"]]
print(json.dumps({
    "sk_hex": sys.argv[2],
    "amount_in": 15000000,
    "blinding_in_hex": sys.argv[3],
    "merkle_path": sibs,
    "leaf_index": int(sys.argv[5]),
    "amount_out1": 5000000,
    "blinding_out1_hex": "d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1",
    "recipient1_pk_hash_hex": sys.argv[4],
    "amount_out2": 0,
    "blinding_out2_hex": "d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2",
    "recipient2_pk_hash_hex": sys.argv[4],
    "public_unshield": 10000000,
    "denom": "uusdc",
}))
PY
)"
BOB_USD_OUT="$(echo "${BOB_USD_INP}" | "${STARK_CLI}" prove)"
BU_ROOT="$(echo "${BOB_USD_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['merkle_root_hex'])")"
BU_NF="$(echo "${BOB_USD_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['nullifier_hex'])")"
BU_OUT1="$(echo "${BOB_USD_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out1_hex'])")"
BU_OUT2="$(echo "${BOB_USD_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['cm_out2_hex'])")"
BU_PROOF="$(echo "${BOB_USD_OUT}" | python3 -c "import sys,json; print(json.load(sys.stdin)['proof_hex'])")"

assert_tx_ok "15l/15 Unshield \$10 uusdc via STARK" "$("${BINARY}" tx confidential unshield "${BOB}" 10000000 "${BU_ROOT}" "${BU_NF}" "${BU_OUT1}" "${BU_OUT2}" "${BU_PROOF}" --denom uusdc --from bob --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 2000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
BOB_USD_POST="$("${BINARY}" query bank balance "${BOB}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(int(json.load(sys.stdin)['balance']['amount']))")"
test "$((BOB_USD_POST - BOB_USD_PRE))" -eq 10000000

# Verify BOTH isolated pools healthy via `query confidential audits` + Watchtower
ALL_AUDITS="$("${BINARY}" query confidential audits --node "${RPC0}" -o json)"
python3 - "${ALL_AUDITS}" <<'PY'
import json, sys
audits = json.loads(sys.argv[1])["audits"]
by_denom = {a["pool_state"]["denom"]: a for a in audits}
assert "uzbr" in by_denom and "uusdc" in by_denom, by_denom.keys()
for d, a in by_denom.items():
    assert a["supply_audit"]["turnstile_ok"] is True, (d, a)
    assert a["supply_audit"]["conservation_ok"] is True, (d, a)
    assert a["pool_state"]["paused"] is False, (d, a)
print("PASS [15m/15 Multi-Asset Audits]: uzbr & uusdc Turnstiles + supply conservation ok=true")
PY
node --experimental-strip-types "${ROOT_DIR}/scripts/zabra_watchtower.ts" --rest "http://127.0.0.1:1317" --rpc "${RPC0}" --chain-id "${CHAIN_ID}" --once
echo "PASS [15n/16 Multi-Asset Watchtower]: independent audit ok=true across uzbr + uusdc"

echo "==> [16/16] Testing native regulated stablecoin issuer module (x/issuer) & scoped SendRestriction..."
# 16a: Native uzbr MUST be hard-rejected
assert_tx_fail "16a/16 Registering uzbr rejected" "$(tx_broadcast issuer register-asset uzbr "${AUDITOR}" 1000000 --from alice)"

# 16b: Register regulated USD stablecoin uzusd ($100 cap, freeze enabled)
assert_tx_ok "16b/16 Register regulated stablecoin uzusd" "$(tx_broadcast issuer register-asset uzusd "${AUDITOR}" 100000000 --pauser "${AUDITOR}" --freeze-enabled --metadata-uri "https://zabra.com/reserves/uzusd" --from alice)"

# 16c: Mint $50 uzusd to alice; over-cap $60 MUST fail
assert_tx_ok "16c/16 Issuer mints \$50 uzusd to alice" "$(tx_broadcast issuer mint uzusd "${ALICE}" 50000000 --from auditor)"
assert_tx_fail "16d/16 Over-cap \$60 mint rejected" "$(tx_broadcast issuer mint uzusd "${ALICE}" 60000000 --from auditor)"

# 16e: Freeze bob for uzusd -> uzusd transfer blocked, uzbr transfer MUST still succeed!
assert_tx_ok "16e/16 Freeze bob for uzusd" "$(tx_broadcast issuer freeze uzusd "${BOB}" "compliance-drill" --from auditor)"
assert_tx_fail "16f/16 Frozen bob cannot receive uzusd" "$(tx_broadcast bank send "${ALICE}" "${BOB}" 1000000uzusd --from alice)"
assert_tx_ok "16g/16 Frozen bob STILL receives native uzbr" "$(tx_broadcast bank send "${ALICE}" "${BOB}" 1000uzbr --from alice)"

# 16h: Unfreeze bob -> uzusd transfer succeeds
assert_tx_ok "16h/16 Unfreeze bob for uzusd" "$(tx_broadcast issuer unfreeze uzusd "${BOB}" --from auditor)"
assert_tx_ok "16i/16 Alice sends \$10 uzusd to bob" "$(tx_broadcast bank send "${ALICE}" "${BOB}" 10000000uzusd --from alice)"

# 16j: Pause uzusd -> uzusd transfer blocked, uzbr succeeds; unpause restores uzusd
assert_tx_ok "16j/16 Pause uzusd" "$(tx_broadcast issuer set-paused uzusd true --from auditor)"
assert_tx_fail "16k/16 Paused uzusd transfer rejected" "$(tx_broadcast bank send "${ALICE}" "${BOB}" 1000000uzusd --from alice)"
assert_tx_ok "16l/16 Paused uzusd does NOT affect uzbr" "$(tx_broadcast bank send "${ALICE}" "${BOB}" 1000uzbr --from alice)"
assert_tx_ok "16m/16 Unpause uzusd" "$(tx_broadcast issuer set-paused uzusd false --from auditor)"

# 16n: Non-confiscatory redemption burn (alice sends $5 to issuer, issuer burns $5)
assert_tx_ok "16n/16 Redeem \$5 uzusd to issuer" "$(tx_broadcast bank send "${ALICE}" "${AUDITOR}" 5000000uzusd --from alice)"
assert_tx_ok "16o/16 Issuer burns \$5 uzusd" "$(tx_broadcast issuer burn uzusd 5000000 --from auditor)"
UZUSD_JSON="$("${BINARY}" query issuer asset uzusd --node "${RPC0}" -o json)"
python3 - "${UZUSD_JSON}" <<'PY'
import json, sys
a = json.loads(sys.argv[1])["asset"]
assert a["denom"] == "uzusd", a
assert a["total_minted"] == "50000000", a
assert a["total_burned"] == "5000000", a
assert a["paused"] is False, a
print("PASS [16p/16 Issuer Accounting]: uzusd minted=50M, burned=5M, paused=false, uzbr untouched")
PY

echo "==> [17/18] Testing native permissionless tokenfactory (x/tokenfactory)..."
GOLD_DENOM="factory/${ALICE}/gold"
assert_tx_ok "17a/18 Create native factory gold denom" "$(tx_broadcast tokenfactory create-denom gold "Zabra Gold" GOLD 6 1000000 500000 --description "Test native token" --from alice)"
assert_tx_ok "17b/18 Mint 200k gold to bob" "$(tx_broadcast tokenfactory mint "${GOLD_DENOM}" "${BOB}" 200000 --from alice)"
assert_tx_fail "17c/18 Over-cap 400k mint rejected" "$(tx_broadcast tokenfactory mint "${GOLD_DENOM}" "${BOB}" 400000 --from alice)"
assert_tx_ok "17d/18 Bob burns 50k own gold" "$(tx_broadcast tokenfactory burn "${GOLD_DENOM}" 50000 --from bob)"
assert_tx_ok "17e/18 Alice permanently renounces admin" "$(tx_broadcast tokenfactory change-admin "${GOLD_DENOM}" "" --from alice)"
assert_tx_fail "17f/18 Post-renounce mint rejected" "$(tx_broadcast tokenfactory mint "${GOLD_DENOM}" "${ALICE}" 1 --from alice)"
TF_JSON="$("${BINARY}" query tokenfactory denom "${GOLD_DENOM}" --node "${RPC0}" -o json)"
python3 - "${TF_JSON}" "${GOLD_DENOM}" <<'PY'
import json, sys
d = json.loads(sys.argv[1])["token_denom"]
assert d["denom"] == sys.argv[2], d
assert d["total_minted"] == "700000", d
assert d["total_burned"] == "50000", d
assert d["admin"] == "", f"expected renounced admin, got {d['admin']}"
print("PASS [17g/18 TokenFactory Accounting]: minted=700k, burned=50k, admin=RENOUNCED")
PY

echo "==> [18/18] Testing Lean-4-verified zabra-nft & upgradeable zabra-amm DEX..."
NFT_WASM="${ROOT_DIR}/programs/zabra-nft/contract/target/wasm32-unknown-unknown/release/zabra_nft_contract.wasm"
AMM_WASM="${ROOT_DIR}/programs/zabra-amm/contract/target/wasm32-unknown-unknown/release/zabra_amm_contract.wasm"

assert_tx_ok "18a/18 Store zabra_nft_contract.wasm (code_id=4)" "$("${BINARY}" tx program store "${NFT_WASM}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 4000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "18b/18 Instantiate zabra-nft collection" "$("${BINARY}" tx program instantiate 4 '{"name":"Zabra Passes","symbol":"ZPASS","max_supply":100,"royalty_bps":250}' --label "zabra-nft-test" --admin "${ALICE}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
NFT_ADDR="$("${BINARY}" query program list-contract-by-code 4 --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][0])")"
NFT_MINT_MSG="$(python3 -c "import json; print(json.dumps({'mint':{'token_id':'1','owner':'${ALICE}','token_uri':'https://zabra.com/nft/1','encrypted_metadata_hex':'deadbeef','wrapped_key_hex':'cafe'}}))")"
assert_tx_ok "18c/18 Mint NFT #1 with encrypted metadata" "$("${BINARY}" tx program execute "${NFT_ADDR}" "${NFT_MINT_MSG}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
NFT_XFER_MSG="$(python3 -c "import json; print(json.dumps({'transfer':{'token_id':'1','recipient':'${BOB}'}}))")"
assert_tx_ok "18d/18 Transfer NFT #1 to bob" "$("${BINARY}" tx program execute "${NFT_ADDR}" "${NFT_XFER_MSG}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
NFT_Q="$("${BINARY}" query program contract-state smart "${NFT_ADDR}" '{"nft_info":{"token_id":"1"}}' --node "${RPC0}" -o json)"
python3 - "${NFT_Q}" "${BOB}" <<'PY'
import json, sys
rec = json.loads(sys.argv[1])["data"]
assert rec["owner"] == sys.argv[2], rec
assert rec["encrypted_metadata_hex"] == "deadbeef", rec
print("PASS [18e/18 NFT Ownership & Private Metadata]: owner=bob, encrypted_metadata intact")
PY

assert_tx_ok "18f/18 Store zabra_amm_contract.wasm (code_id=5)" "$("${BINARY}" tx program store "${AMM_WASM}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 4000000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
AMM_INIT_MSG="$(python3 -c "import json; print(json.dumps({'protocol_fee_bps':5,'fee_recipient':'${MERCHANT}','default_lp_fee_bps':25}))")"
assert_tx_ok "18g/18 Instantiate zabra-amm singleton DEX" "$("${BINARY}" tx program instantiate 5 "${AMM_INIT_MSG}" --label "zabra-amm-v1" --admin "${ALICE}" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
AMM_ADDR="$("${BINARY}" query program list-contract-by-code 5 --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['contracts'][0])")"
MERCH_USDC_BEFORE="$("${BINARY}" query bank balance "${MERCHANT}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['balance']['amount'])")"

# Create gold/uusdc pool (sorted lexicographically: factory/... < uusdc)
assert_tx_ok "18h/18 Create gold/uusdc AMM pool" "$("${BINARY}" tx program execute "${AMM_ADDR}" '{"create_pool":{"lp_fee_bps":25}}' --amount "100000${GOLD_DENOM},100000uusdc" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
# Bob simulates and executes swap of 10,000 uusdc -> gold
QUOTE_JSON="$("${BINARY}" query program contract-state smart "${AMM_ADDR}" '{"simulate_swap":{"pool_id":1,"offer_denom":"uusdc","offer_amount":"10000"}}' --node "${RPC0}" -o json)"
EXPECTED_OUT="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['data']['amount_out'])" "${QUOTE_JSON}")"
AMM_SWAP_MSG="$(python3 -c "import json; print(json.dumps({'swap':{'pool_id':1,'min_amount_out':'${EXPECTED_OUT}'}}))")"
assert_tx_ok "18i/18 Bob swaps 10k uusdc for gold" "$("${BINARY}" tx program execute "${AMM_ADDR}" "${AMM_SWAP_MSG}" --amount "10000uusdc" --from bob --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

POOL_AFTER="$("${BINARY}" query program contract-state smart "${AMM_ADDR}" '{"pool":{"pool_id":1}}' --node "${RPC0}" -o json)"
MERCH_USDC_AFTER="$("${BINARY}" query bank balance "${MERCHANT}" uusdc --node "${RPC0}" -o json | python3 -c "import sys,json; print(json.load(sys.stdin)['balance']['amount'])")"
python3 - "${POOL_AFTER}" "${MERCH_USDC_BEFORE}" "${MERCH_USDC_AFTER}" "${EXPECTED_OUT}" <<'PY'
import json, sys
p = json.loads(sys.argv[1])["data"]
mb, ma, exp = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
k_before = 100000 * 100000
k_after = int(p["reserve_a"]) * int(p["reserve_b"])
assert k_after >= k_before, f"k invariant violated: {k_after} < {k_before}"
assert ma - mb == 5, f"expected 5 uusdc protocol fee to merchant, got {ma - mb}"
print(f"PASS [18j/18 AMM Swap & k-Invariant]: out={exp}, k_before={k_before}, k_after={k_after}, proto_fee=5 uusdc")
PY

# Alice adds & removes liquidity cleanly
assert_tx_ok "18k/18 Alice adds liquidity to pool 1" "$("${BINARY}" tx program execute "${AMM_ADDR}" '{"add_liquidity":{"pool_id":1,"min_shares":"1"}}' --amount "10000${GOLD_DENOM},10000uusdc" --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"
assert_tx_ok "18l/18 Alice removes 5k LP shares" "$("${BINARY}" tx program execute "${AMM_ADDR}" '{"remove_liquidity":{"pool_id":1,"shares":"5000","min_a":"1","min_b":"1"}}' --from alice --chain-id "${CHAIN_ID}" --keyring-backend test --home "${NODE0_HOME}" --node "${RPC0}" --gas 600000 --fees 0uzbr --broadcast-mode sync --yes -o json)"

echo ""
echo "=============================================================="
echo " ALL 18 ZABRA L1 POST-QUANTUM 4-NODE E2E CHECKS PASSED!"
echo "=============================================================="
