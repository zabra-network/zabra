//! Thin CosmWasm adapter delegating NFT mint, transfer, burn, and lock logic
//! to `zabra-nft-core`. Supports optional ML-KEM-768 encrypted private metadata
//! for licenses, tickets, deeds, and RWA credentials.

use cosmwasm_std::{
    entry_point, to_json_binary, Api, Binary, Deps, DepsMut, Env, MessageInfo, Order, Response,
    StdError, StdResult,
};
use cw_storage_plus::{Item, Map};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zabra_nft_core::{burn_nft, lock_minting, mint_nft, transfer_nft, AccountId, CollectionState};

const MAX_ROYALTY_BPS: u16 = 1_000; // 10% hard cap

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct CollectionInfo {
    pub name: String,
    pub symbol: String,
    pub minter: String,
    pub total_minted: u64,
    pub active_supply: u64,
    pub max_supply: u64,
    pub minting_locked: bool,
    pub royalty_bps: u16,
    pub royalty_recipient: Option<String>,
    pub kya_handle: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct NftRecord {
    pub token_id: String,
    pub owner: String,
    pub token_uri: String,
    pub encrypted_metadata_hex: Option<String>,
    pub wrapped_key_hex: Option<String>,
    pub created_at_height: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct TokensResponse {
    pub tokens: Vec<NftRecord>,
}

const COLLECTION: Item<CollectionInfo> = Item::new("collection");
const TOKENS: Map<&str, NftRecord> = Map::new("tokens");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub name: String,
    pub symbol: String,
    pub max_supply: u64,
    pub royalty_bps: Option<u16>,
    pub royalty_recipient: Option<String>,
    pub kya_handle: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    Mint {
        token_id: String,
        owner: String,
        token_uri: String,
        encrypted_metadata_hex: Option<String>,
        wrapped_key_hex: Option<String>,
    },
    Transfer {
        token_id: String,
        recipient: String,
    },
    Burn {
        token_id: String,
    },
    LockMinting {},
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct MigrateMsg {}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    CollectionInfo {},
    NftInfo { token_id: String },
    TokensByOwner { owner: String },
    AllTokens { limit: Option<u32> },
}

fn canonical_account_id(api: &dyn Api, addr: &str) -> StdResult<AccountId> {
    let canonical = api.addr_canonicalize(addr)?;
    let digest = Sha256::digest(canonical.as_slice());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(AccountId(out))
}

fn to_core_state(api: &dyn Api, info: &CollectionInfo) -> StdResult<CollectionState> {
    Ok(CollectionState {
        minter: canonical_account_id(api, &info.minter)?,
        total_minted: info.total_minted,
        active_supply: info.active_supply,
        max_supply: info.max_supply,
        minting_locked: info.minting_locked,
    })
}

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> StdResult<Response> {
    let royalty_bps = msg.royalty_bps.unwrap_or(0);
    if royalty_bps > MAX_ROYALTY_BPS {
        return Err(StdError::generic_err("royalty_bps exceeds 1000 (10%) cap"));
    }
    let royalty_recipient = match msg.royalty_recipient {
        Some(r) => Some(deps.api.addr_validate(&r)?.to_string()),
        None => None,
    };
    let col = CollectionInfo {
        name: msg.name,
        symbol: msg.symbol,
        minter: info.sender.to_string(),
        total_minted: 0,
        active_supply: 0,
        max_supply: msg.max_supply,
        minting_locked: false,
        royalty_bps,
        royalty_recipient,
        kya_handle: msg.kya_handle,
    };
    COLLECTION.save(deps.storage, &col)?;
    Ok(Response::new()
        .add_attribute("action", "instantiate_zabra_nft")
        .add_attribute("symbol", col.symbol))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> StdResult<Response> {
    let mut col = COLLECTION.load(deps.storage)?;
    let sender_id = canonical_account_id(deps.api, info.sender.as_str())?;

    match msg {
        ExecuteMsg::Mint {
            token_id,
            owner,
            token_uri,
            encrypted_metadata_hex,
            wrapped_key_hex,
        } => {
            if token_id.is_empty() || token_id.len() > 64 {
                return Err(StdError::generic_err("token_id length must be 1..=64"));
            }
            let owner_addr = deps.api.addr_validate(&owner)?.to_string();
            let exists = TOKENS.has(deps.storage, &token_id);
            let next = mint_nft(to_core_state(deps.api, &col)?, sender_id, exists)
                .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            col.total_minted = next.total_minted;
            col.active_supply = next.active_supply;
            COLLECTION.save(deps.storage, &col)?;

            let rec = NftRecord {
                token_id: token_id.clone(),
                owner: owner_addr.clone(),
                token_uri,
                encrypted_metadata_hex,
                wrapped_key_hex,
                created_at_height: env.block.height,
            };
            TOKENS.save(deps.storage, &token_id, &rec)?;
            Ok(Response::new()
                .add_attribute("action", "nft_mint")
                .add_attribute("token_id", token_id)
                .add_attribute("owner", owner_addr))
        }
        ExecuteMsg::Transfer {
            token_id,
            recipient,
        } => {
            let mut rec = TOKENS.load(deps.storage, &token_id)?;
            let recip_addr = deps.api.addr_validate(&recipient)?.to_string();
            let owner_id = canonical_account_id(deps.api, &rec.owner)?;
            let recip_id = canonical_account_id(deps.api, &recip_addr)?;
            transfer_nft(sender_id, owner_id, recip_id)
                .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            rec.owner = recip_addr.clone();
            TOKENS.save(deps.storage, &token_id, &rec)?;
            Ok(Response::new()
                .add_attribute("action", "nft_transfer")
                .add_attribute("token_id", token_id)
                .add_attribute("recipient", recip_addr))
        }
        ExecuteMsg::Burn { token_id } => {
            let rec = TOKENS.load(deps.storage, &token_id)?;
            let owner_id = canonical_account_id(deps.api, &rec.owner)?;
            let next = burn_nft(to_core_state(deps.api, &col)?, sender_id, owner_id)
                .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            col.active_supply = next.active_supply;
            COLLECTION.save(deps.storage, &col)?;
            TOKENS.remove(deps.storage, &token_id);
            Ok(Response::new()
                .add_attribute("action", "nft_burn")
                .add_attribute("token_id", token_id))
        }
        ExecuteMsg::LockMinting {} => {
            let next = lock_minting(to_core_state(deps.api, &col)?, sender_id)
                .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            col.minting_locked = next.minting_locked;
            COLLECTION.save(deps.storage, &col)?;
            Ok(Response::new().add_attribute("action", "nft_lock_minting"))
        }
    }
}

#[entry_point]
pub fn migrate(_deps: DepsMut, _env: Env, _msg: MigrateMsg) -> StdResult<Response> {
    Ok(Response::new().add_attribute("action", "migrate_zabra_nft"))
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::CollectionInfo {} => to_json_binary(&COLLECTION.load(deps.storage)?),
        QueryMsg::NftInfo { token_id } => to_json_binary(&TOKENS.load(deps.storage, &token_id)?),
        QueryMsg::TokensByOwner { owner } => {
            let tokens: Vec<NftRecord> = TOKENS
                .range(deps.storage, None, None, Order::Ascending)
                .filter_map(|item| {
                    let (_, rec) = item.ok()?;
                    if rec.owner == owner {
                        Some(rec)
                    } else {
                        None
                    }
                })
                .collect();
            to_json_binary(&TokensResponse { tokens })
        }
        QueryMsg::AllTokens { limit } => {
            let lim = limit.unwrap_or(50).min(100) as usize;
            let tokens: Vec<NftRecord> = TOKENS
                .range(deps.storage, None, None, Order::Ascending)
                .take(lim)
                .filter_map(|item| item.ok().map(|(_, r)| r))
                .collect();
            to_json_binary(&TokensResponse { tokens })
        }
    }
}
