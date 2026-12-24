//! Thin CosmWasm adapter delegating 100% of business logic, authorization,
//! and fee accounting to the Lean-4-verifiable `zabra-escrow-core` crate.

use cosmwasm_std::{
    entry_point, to_json_binary, Api, BankMsg, Binary, Coin, Deps, DepsMut, Env, MessageInfo,
    Response, StdError, StdResult, Uint128,
};
use cw_storage_plus::Item;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zabra_escrow_core::{
    transition, AccountId, Effect, EscrowMsg, EscrowState, EscrowStatus, FeeParams, TxContext,
};

const DENOM: &str = "uzbr";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct StoredEscrow {
    pub payer: String,
    pub recipient: String,
    pub arbiter: Option<String>,
    pub staker_pool: String,
    pub treasury: String,
    pub amount_uzbr: Uint128,
    pub status: String,
}

const ESCROW: Item<StoredEscrow> = Item::new("escrow");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub recipient: String,
    pub arbiter: Option<String>,
    pub staker_pool: String,
    pub treasury: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    Release {},
    Refund {},
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    Escrow {},
}

/// Maps a canonicalized chain address to a full 256-bit SHA-256 AccountId,
/// eliminating 64-bit hash-collision / vanity-address spoofing attacks.
fn canonical_account_id(api: &dyn Api, addr: &str) -> StdResult<AccountId> {
    let canonical = api.addr_canonicalize(addr)?;
    let digest = Sha256::digest(canonical.as_slice());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(AccountId(out))
}

fn parse_status(s: &str) -> EscrowStatus {
    match s {
        "released" => EscrowStatus::Released,
        "refunded" => EscrowStatus::Refunded,
        _ => EscrowStatus::Open,
    }
}

fn format_status(s: EscrowStatus) -> String {
    match s {
        EscrowStatus::Open => "open".to_string(),
        EscrowStatus::Released => "released".to_string(),
        EscrowStatus::Refunded => "refunded".to_string(),
    }
}

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> StdResult<Response> {
    // Strict single-denom validation: prevents unexpected or foreign coins from getting trapped.
    if info.funds.len() != 1 || info.funds[0].denom != DENOM || info.funds[0].amount.is_zero() {
        return Err(StdError::generic_err("must fund escrow with exactly one positive uzbr coin"));
    }
    let amount = info.funds[0].amount;

    deps.api.addr_validate(&msg.recipient)?;
    if info.sender.as_str() == msg.recipient.as_str() {
        return Err(StdError::generic_err("payer and recipient cannot be the same address"));
    }
    deps.api.addr_validate(&msg.staker_pool)?;
    deps.api.addr_validate(&msg.treasury)?;
    if let Some(ref a) = msg.arbiter {
        deps.api.addr_validate(a)?;
    }

    let stored = StoredEscrow {
        payer: info.sender.to_string(),
        recipient: msg.recipient,
        arbiter: msg.arbiter,
        staker_pool: msg.staker_pool,
        treasury: msg.treasury,
        amount_uzbr: amount,
        status: "open".to_string(),
    };
    ESCROW.save(deps.storage, &stored)?;
    Ok(Response::new().add_attribute("action", "instantiate_zabra_escrow"))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> StdResult<Response> {
    let mut stored = ESCROW.load(deps.storage)?;
    let arbiter_id = match stored.arbiter.as_deref() {
        Some(a) => Some(canonical_account_id(deps.api, a)?),
        None => None,
    };
    let core_state = EscrowState {
        payer: canonical_account_id(deps.api, &stored.payer)?,
        recipient: canonical_account_id(deps.api, &stored.recipient)?,
        arbiter: arbiter_id,
        amount_uzbr: stored.amount_uzbr.u128(),
        status: parse_status(&stored.status),
        fee_params: FeeParams::default_zabra(),
    };
    let core_msg = match msg {
        ExecuteMsg::Release {} => EscrowMsg::Release,
        ExecuteMsg::Refund {} => EscrowMsg::Refund,
    };

    let sender_id = canonical_account_id(deps.api, info.sender.as_str())?;
    let (new_state, effects) = transition(core_state, TxContext { sender: sender_id }, core_msg)
        .map_err(|e| StdError::generic_err(format!("escrow transition error: {e:?}")))?;

    stored.status = format_status(new_state.status);
    ESCROW.save(deps.storage, &stored)?;

    let mut resp = Response::new().add_attribute("status", &stored.status);
    for eff in effects.into_iter().flatten() {
        match eff {
            Effect::PayRecipient(amt) if amt > 0 => {
                resp = resp.add_message(BankMsg::Send {
                    to_address: stored.recipient.clone(),
                    amount: vec![Coin::new(Uint128::from(amt), DENOM)],
                });
            }
            Effect::PayStakers(amt) if amt > 0 => {
                resp = resp.add_message(BankMsg::Send {
                    to_address: stored.staker_pool.clone(),
                    amount: vec![Coin::new(Uint128::from(amt), DENOM)],
                });
            }
            Effect::PayTreasury(amt) if amt > 0 => {
                resp = resp.add_message(BankMsg::Send {
                    to_address: stored.treasury.clone(),
                    amount: vec![Coin::new(Uint128::from(amt), DENOM)],
                });
            }
            Effect::Burn(amt) if amt > 0 => {
                resp = resp.add_message(BankMsg::Burn {
                    amount: vec![Coin::new(Uint128::from(amt), DENOM)],
                });
            }
            Effect::RefundPayer(amt) if amt > 0 => {
                resp = resp.add_message(BankMsg::Send {
                    to_address: stored.payer.clone(),
                    amount: vec![Coin::new(Uint128::from(amt), DENOM)],
                });
            }
            _ => {}
        }
    }
    Ok(resp)
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Escrow {} => to_json_binary(&ESCROW.load(deps.storage)?),
    }
}
