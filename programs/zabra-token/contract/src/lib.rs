//! Thin CosmWasm adapter delegating 100% of token supply, authorization,
//! and conservation logic to `zabra-token-core`.

use cosmwasm_std::{
    entry_point, to_json_binary, Api, Binary, Deps, DepsMut, Env, MessageInfo, Response, StdError,
    StdResult, Uint128,
};
use cw_storage_plus::{Item, Map};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zabra_token_core::{burn, mint, transfer, AccountId, TokenMeta, TransferInput};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct StoredTokenInfo {
    pub name: String,
    pub symbol: String,
    pub decimals: u8,
    pub minter: String,
    pub total_supply: Uint128,
    pub max_supply: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct BalanceResponse {
    pub balance: Uint128,
}

const INFO: Item<StoredTokenInfo> = Item::new("token_info");
const BALANCES: Map<&str, Uint128> = Map::new("balances");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub name: String,
    pub symbol: String,
    pub decimals: u8,
    pub max_supply: Uint128,
    pub initial_balance: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    Mint { recipient: String, amount: Uint128 },
    Transfer { recipient: String, amount: Uint128 },
    Burn { amount: Uint128 },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    TokenInfo {},
    Balance { address: String },
}

fn canonical_account_id(api: &dyn Api, addr: &str) -> StdResult<AccountId> {
    let canonical = api.addr_canonicalize(addr)?;
    let digest = Sha256::digest(canonical.as_slice());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(AccountId(out))
}

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> StdResult<Response> {
    if msg.initial_balance > msg.max_supply {
        return Err(StdError::generic_err("initial_balance exceeds max_supply"));
    }
    let stored = StoredTokenInfo {
        name: msg.name,
        symbol: msg.symbol,
        decimals: msg.decimals,
        minter: info.sender.to_string(),
        total_supply: msg.initial_balance,
        max_supply: msg.max_supply,
    };
    INFO.save(deps.storage, &stored)?;
    if !msg.initial_balance.is_zero() {
        BALANCES.save(deps.storage, info.sender.as_str(), &msg.initial_balance)?;
    }
    Ok(Response::new().add_attribute("action", "instantiate_zabra_token"))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> StdResult<Response> {
    let mut meta_stored = INFO.load(deps.storage)?;
    let meta = TokenMeta {
        minter: canonical_account_id(deps.api, &meta_stored.minter)?,
        total_supply: meta_stored.total_supply.u128(),
        max_supply: meta_stored.max_supply.u128(),
    };
    let sender_id = canonical_account_id(deps.api, info.sender.as_str())?;

    match msg {
        ExecuteMsg::Mint { recipient, amount } => {
            deps.api.addr_validate(&recipient)?;
            let cur = BALANCES
                .may_load(deps.storage, &recipient)?
                .unwrap_or_default();
            let (next_meta, next_bal) = mint(meta, sender_id, cur.u128(), amount.u128())
                .map_err(|e| StdError::generic_err(format!("mint error: {e:?}")))?;
            meta_stored.total_supply = Uint128::from(next_meta.total_supply);
            INFO.save(deps.storage, &meta_stored)?;
            BALANCES.save(deps.storage, &recipient, &Uint128::from(next_bal))?;
            Ok(Response::new().add_attribute("action", "mint"))
        }
        ExecuteMsg::Transfer { recipient, amount } => {
            deps.api.addr_validate(&recipient)?;
            let from_bal = BALANCES
                .may_load(deps.storage, info.sender.as_str())?
                .unwrap_or_default();
            let to_bal = BALANCES
                .may_load(deps.storage, &recipient)?
                .unwrap_or_default();
            let inp = TransferInput {
                from: sender_id,
                to: canonical_account_id(deps.api, &recipient)?,
                from_balance: from_bal.u128(),
                to_balance: to_bal.u128(),
                amount: amount.u128(),
            };
            let (nf, nt) = transfer(sender_id, inp)
                .map_err(|e| StdError::generic_err(format!("transfer error: {e:?}")))?;
            BALANCES.save(deps.storage, info.sender.as_str(), &Uint128::from(nf))?;
            BALANCES.save(deps.storage, &recipient, &Uint128::from(nt))?;
            Ok(Response::new().add_attribute("action", "transfer"))
        }
        ExecuteMsg::Burn { amount } => {
            let cur = BALANCES
                .may_load(deps.storage, info.sender.as_str())?
                .unwrap_or_default();
            let (next_meta, next_bal) =
                burn(meta, sender_id, sender_id, cur.u128(), amount.u128())
                    .map_err(|e| StdError::generic_err(format!("burn error: {e:?}")))?;
            meta_stored.total_supply = Uint128::from(next_meta.total_supply);
            INFO.save(deps.storage, &meta_stored)?;
            BALANCES.save(deps.storage, info.sender.as_str(), &Uint128::from(next_bal))?;
            Ok(Response::new().add_attribute("action", "burn"))
        }
    }
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::TokenInfo {} => to_json_binary(&INFO.load(deps.storage)?),
        QueryMsg::Balance { address } => {
            let balance = BALANCES
                .may_load(deps.storage, &address)?
                .unwrap_or_default();
            to_json_binary(&BalanceResponse { balance })
        }
    }
}
