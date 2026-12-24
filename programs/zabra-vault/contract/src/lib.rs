//! Thin CosmWasm adapter delegating 100% of vault authorization, pause,
//! solvency, and rolling-window rate limiting to `zabra-vault-core`.

use cosmwasm_std::{
    entry_point, to_json_binary, Api, BankMsg, Binary, Coin, Deps, DepsMut, Env, MessageInfo,
    Response, StdError, StdResult, Uint128,
};
use cw_storage_plus::Item;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zabra_vault_core::{transition, AccountId, TxContext, VaultEffect, VaultMsg, VaultState};

const DENOM: &str = "uzbr";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct StoredVault {
    pub owner: String,
    pub guardian: String,
    pub balance_uzbr: Uint128,
    pub max_outflow_per_window_uzbr: Uint128,
    pub window_blocks: u64,
    pub window_start_height: u64,
    pub withdrawn_in_window_uzbr: Uint128,
    pub paused: bool,
}

const VAULT: Item<StoredVault> = Item::new("vault");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub guardian: String,
    pub max_outflow_per_window_uzbr: Uint128,
    pub window_blocks: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    Deposit {},
    Withdraw { amount_uzbr: Uint128 },
    Pause {},
    Unpause {},
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    Vault {},
}

/// Maps a canonicalized chain address to a full 256-bit SHA-256 AccountId.
fn canonical_account_id(api: &dyn Api, addr: &str) -> StdResult<AccountId> {
    let canonical = api.addr_canonicalize(addr)?;
    let digest = Sha256::digest(canonical.as_slice());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(AccountId(out))
}

fn single_uzbr_amount(info: &MessageInfo, allow_empty: bool) -> StdResult<Uint128> {
    if info.funds.is_empty() {
        if allow_empty {
            return Ok(Uint128::zero());
        }
        return Err(StdError::generic_err("must attach positive uzbr coins"));
    }
    if info.funds.len() != 1 || info.funds[0].denom != DENOM || info.funds[0].amount.is_zero() {
        return Err(StdError::generic_err("must send exactly one positive uzbr coin"));
    }
    Ok(info.funds[0].amount)
}

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> StdResult<Response> {
    deps.api.addr_validate(&msg.guardian)?;
    if msg.window_blocks == 0 {
        return Err(StdError::generic_err("window_blocks must be > 0"));
    }
    let initial = single_uzbr_amount(&info, true)?;
    let stored = StoredVault {
        owner: info.sender.to_string(),
        guardian: msg.guardian,
        balance_uzbr: initial,
        max_outflow_per_window_uzbr: msg.max_outflow_per_window_uzbr,
        window_blocks: msg.window_blocks,
        window_start_height: env.block.height,
        withdrawn_in_window_uzbr: Uint128::zero(),
        paused: false,
    };
    VAULT.save(deps.storage, &stored)?;
    Ok(Response::new().add_attribute("action", "instantiate_zabra_vault"))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> StdResult<Response> {
    let mut stored = VAULT.load(deps.storage)?;
    let core_state = VaultState {
        owner: canonical_account_id(deps.api, &stored.owner)?,
        guardian: canonical_account_id(deps.api, &stored.guardian)?,
        balance_uzbr: stored.balance_uzbr.u128(),
        max_outflow_per_window_uzbr: stored.max_outflow_per_window_uzbr.u128(),
        window_blocks: stored.window_blocks,
        window_start_height: stored.window_start_height,
        withdrawn_in_window_uzbr: stored.withdrawn_in_window_uzbr.u128(),
        paused: stored.paused,
    };
    let core_msg = match msg {
        ExecuteMsg::Deposit {} => VaultMsg::Deposit(single_uzbr_amount(&info, false)?.u128()),
        ExecuteMsg::Withdraw { amount_uzbr } => VaultMsg::Withdraw(amount_uzbr.u128()),
        ExecuteMsg::Pause {} => VaultMsg::Pause,
        ExecuteMsg::Unpause {} => VaultMsg::Unpause,
    };

    let sender_id = canonical_account_id(deps.api, info.sender.as_str())?;
    let (next, eff) = transition(
        core_state,
        TxContext {
            sender: sender_id,
            block_height: env.block.height,
        },
        core_msg,
    )
    .map_err(|e| StdError::generic_err(format!("vault transition error: {e:?}")))?;

    stored.balance_uzbr = Uint128::from(next.balance_uzbr);
    stored.window_start_height = next.window_start_height;
    stored.withdrawn_in_window_uzbr = Uint128::from(next.withdrawn_in_window_uzbr);
    stored.paused = next.paused;
    VAULT.save(deps.storage, &stored)?;

    let mut resp = Response::new().add_attribute("paused", stored.paused.to_string());
    if let Some(VaultEffect::SendToOwner(amt)) = eff {
        resp = resp.add_message(BankMsg::Send {
            to_address: stored.owner,
            amount: vec![Coin::new(Uint128::from(amt), DENOM)],
        });
    }
    Ok(resp)
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Vault {} => to_json_binary(&VAULT.load(deps.storage)?),
    }
}
