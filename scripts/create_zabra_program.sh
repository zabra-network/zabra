#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <program-name> [parent-dir]" >&2
  exit 1
fi

RAW_NAME="$1"
PARENT_DIR="${2:-$(pwd)/programs}"
PROG_DIR="${PARENT_DIR}/${RAW_NAME}"
CRATE_SNAKE="$(echo "${RAW_NAME}" | tr '-' '_')"
MOD_NAME="$(python3 - "${RAW_NAME}" <<'PY'
import sys
parts = sys.argv[1].replace("_", "-").split("-")
print("".join(p.capitalize() for p in parts if p))
PY
)"

if [[ -e "${PROG_DIR}" ]]; then
  echo "ERROR: destination already exists: ${PROG_DIR}" >&2
  exit 1
fi

mkdir -p "${PROG_DIR}/core/src" "${PROG_DIR}/contract/.cargo" "${PROG_DIR}/contract/src" "${PROG_DIR}/verification"

cat > "${PROG_DIR}/core/Cargo.toml" <<EOF
[package]
name = "${RAW_NAME}-core"
version = "0.1.0"
edition = "2021"
license = "Apache-2.0"

[lints.rust]
unexpected_cfgs = { level = "warn", check-cfg = ['cfg(kani)'] }

[profile.release]
overflow-checks = true

[profile.dev]
overflow-checks = true
EOF

cat > "${PROG_DIR}/core/src/lib.rs" <<'EOF'
//! Pure, zero-dependency, Lean-4-verifiable Zabra Program core.

#![forbid(unsafe_code)]

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountId(pub [u8; 32]);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgramState {
    pub owner: AccountId,
    pub value: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgramError {
    Unauthorized,
    ArithmeticOverflow,
}

pub fn increment(mut state: ProgramState, sender: AccountId, delta: u128) -> Result<ProgramState, ProgramError> {
    if sender != state.owner {
        return Err(ProgramError::Unauthorized);
    }
    state.value = state.value.checked_add(delta).ok_or(ProgramError::ArithmeticOverflow)?;
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_only_increment() {
        let owner = AccountId([1u8; 32]);
        let stranger = AccountId([2u8; 32]);
        let s = ProgramState { owner, value: 10 };
        assert_eq!(increment(s, stranger, 5), Err(ProgramError::Unauthorized));
        assert_eq!(increment(s, owner, 5).unwrap().value, 15);
    }
}
EOF

cat > "${PROG_DIR}/contract/.cargo/config.toml" <<'EOF'
[target.wasm32-unknown-unknown]
rustflags = [
  "-C", "link-arg=--allow-undefined",
  "-C", "target-feature=-reference-types,-bulk-memory,-sign-ext,-multivalue,-nontrapping-fptoint",
]
EOF

cat > "${PROG_DIR}/contract/Cargo.toml" <<EOF
[package]
name = "${RAW_NAME}-contract"
version = "0.1.0"
edition = "2021"
license = "Apache-2.0"

[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
cosmwasm-std = "2.2"
cw-storage-plus = "2.0"
serde = { version = "1.0", features = ["derive"] }
schemars = "0.8"
sha2 = { version = "0.10", default-features = false }
${RAW_NAME}-core = { path = "../core" }
EOF

cat > "${PROG_DIR}/contract/src/lib.rs" <<EOF
//! Thin CosmWasm adapter delegating state transitions to \`${CRATE_SNAKE}_core\`.

use cosmwasm_std::{
    entry_point, to_json_binary, Api, Binary, Deps, DepsMut, Env, MessageInfo, Response, StdError,
    StdResult, Uint128,
};
use cw_storage_plus::Item;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ${CRATE_SNAKE}_core::{increment, AccountId, ProgramState};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct StoredState {
    pub owner: String,
    pub value: Uint128,
}

const STATE: Item<StoredState> = Item::new("state");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub initial_value: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    Increment { delta: Uint128 },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    State {},
}

fn canonical_account_id(api: &dyn Api, addr: &str) -> StdResult<AccountId> {
    let canonical = api.addr_canonicalize(addr)?;
    let digest = Sha256::digest(canonical.as_slice());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(AccountId(out))
}

#[entry_point]
pub fn instantiate(deps: DepsMut, _env: Env, info: MessageInfo, msg: InstantiateMsg) -> StdResult<Response> {
    STATE.save(deps.storage, &StoredState { owner: info.sender.to_string(), value: msg.initial_value })?;
    Ok(Response::new().add_attribute("action", "instantiate"))
}

#[entry_point]
pub fn execute(deps: DepsMut, _env: Env, info: MessageInfo, msg: ExecuteMsg) -> StdResult<Response> {
    let mut stored = STATE.load(deps.storage)?;
    let owner = canonical_account_id(deps.api, &stored.owner)?;
    let sender = canonical_account_id(deps.api, info.sender.as_str())?;
    match msg {
        ExecuteMsg::Increment { delta } => {
            let next = increment(ProgramState { owner, value: stored.value.u128() }, sender, delta.u128())
                .map_err(|e| StdError::generic_err(format!("error: {e:?}")))?;
            stored.value = Uint128::from(next.value);
            STATE.save(deps.storage, &stored)?;
            Ok(Response::new().add_attribute("value", stored.value.to_string()))
        }
    }
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::State {} => to_json_binary(&STATE.load(deps.storage)?),
    }
}
EOF

cat > "${PROG_DIR}/verification/${MOD_NAME}Spec.lean" <<EOF
namespace Zabra.${MOD_NAME}

structure ProgramState where
  owner : Nat
  value : Nat
deriving Repr, DecidableEq

def increment (s : ProgramState) (sender delta : Nat) : Option ProgramState :=
  if sender ≠ s.owner then none
  else some { s with value := s.value + delta }

theorem only_owner_can_increment
    (s : ProgramState) (sender delta : Nat)
    (hunauth : sender ≠ s.owner) :
    increment s sender delta = none := by
  simp [increment, hunauth]

theorem increment_is_monotonic
    (s s' : ProgramState) (sender delta : Nat)
    (hres : increment s sender delta = some s') :
    s'.value ≥ s.value := by
  unfold increment at hres
  by_cases h : sender ≠ s.owner
  · simp [h] at hres
  · simp only [h, ite_false, Option.some.injEq] at hres
    subst hres
    dsimp only
    omega

end Zabra.${MOD_NAME}
EOF

cat > "${PROG_DIR}/README.md" <<EOF
# ${RAW_NAME}

Generated by \`scripts/create_zabra_program.sh\` with Zabra's Pure-Core + Thin-Adapter pattern:
- \`core/\` — \`#![forbid(unsafe_code)]\`, \`overflow-checks = true\`, 256-bit \`AccountId\`
- \`contract/\` — CosmWasm adapter with \`sha2::Sha256\` canonical address hashing & MVP Wasm flags
- \`verification/${MOD_NAME}Spec.lean\` — starter Lean 4 specification (0 \`sorry\`)

Verify locally:
\`\`\`bash
./scripts/zabra_verify.sh ${PROG_DIR}
\`\`\`
EOF

echo "Scaffolded Zabra Program at ${PROG_DIR}"
echo "Next: ./scripts/zabra_verify.sh ${PROG_DIR}"
