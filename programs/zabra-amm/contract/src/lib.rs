//! Thin upgradeable CosmWasm adapter for `zabra-amm-core`.
//!
//! Hosts all native `x/bank` constant-product liquidity pools (`uzbr`, `uusdc`,
//! `factory/...`) behind one Lean-4-verified contract address with a `migrate`
//! entry point for governance-approved upgrades (StableSwap, CLOB, multi-hop).

use cosmwasm_std::{
    entry_point, to_json_binary, BankMsg, Binary, Coin, Deps, DepsMut, Env, MessageInfo, Order,
    Response, StdError, StdResult, Uint128,
};
use cw_storage_plus::{Item, Map};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use zabra_amm_core::{
    compute_add_liquidity, compute_initial_lp, compute_remove_liquidity, compute_swap_out,
    MAX_LP_FEE_BPS, MAX_PROTOCOL_FEE_BPS, MINIMUM_LIQUIDITY,
};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct Config {
    pub admin: String,
    pub fee_recipient: String,
    pub protocol_fee_bps: u16,
    pub default_lp_fee_bps: u16,
    pub next_pool_id: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct Pool {
    pub pool_id: u64,
    pub denom_a: String,
    pub denom_b: String,
    pub reserve_a: Uint128,
    pub reserve_b: Uint128,
    pub total_shares: Uint128,
    pub lp_fee_bps: u16,
    pub protocol_fee_bps: u16,
    pub total_volume_a: Uint128,
    pub total_volume_b: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct PoolsResponse {
    pub pools: Vec<Pool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct LpBalanceResponse {
    pub shares: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct SimulateSwapResponse {
    pub return_denom: String,
    pub amount_out: Uint128,
    pub protocol_fee: Uint128,
    pub new_reserve_in: Uint128,
    pub new_reserve_out: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct BuilderSwapStats {
    pub builder_id: String,
    pub denom: String,
    pub total_volume: Uint128,
    pub total_protocol_fees: Uint128,
    pub swap_count: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct BuilderStatsResponse {
    pub stats: Vec<BuilderSwapStats>,
}

const MAX_BUILDER_ID_LEN: usize = 64;
const CONFIG: Item<Config> = Item::new("config");
const POOLS: Map<u64, Pool> = Map::new("pools");
const PAIR_INDEX: Map<(&str, &str), u64> = Map::new("pair_index");
const LP_BALANCES: Map<(u64, &str), Uint128> = Map::new("lp_balances");
const BUILDER_STATS: Map<(&str, &str), BuilderSwapStats> = Map::new("builder_stats");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct InstantiateMsg {
    pub protocol_fee_bps: Option<u16>,
    pub fee_recipient: String,
    pub default_lp_fee_bps: Option<u16>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    CreatePool {
        lp_fee_bps: Option<u16>,
    },
    AddLiquidity {
        pool_id: u64,
        min_shares: Uint128,
    },
    RemoveLiquidity {
        pool_id: u64,
        shares: Uint128,
        min_a: Uint128,
        min_b: Uint128,
    },
    Swap {
        pool_id: u64,
        min_amount_out: Uint128,
        recipient: Option<String>,
        #[serde(default)]
        builder_id: Option<String>,
    },
    UpdateConfig {
        protocol_fee_bps: Option<u16>,
        fee_recipient: Option<String>,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct MigrateMsg {}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    Config {},
    Pool {
        pool_id: u64,
    },
    PoolByDenoms {
        denom_a: String,
        denom_b: String,
    },
    AllPools {},
    LpBalance {
        pool_id: u64,
        address: String,
    },
    SimulateSwap {
        pool_id: u64,
        offer_denom: String,
        offer_amount: Uint128,
    },
    BuilderStats {
        builder_id: String,
    },
    AllBuilderStats {},
}

fn validate_builder_id(id: &str) -> StdResult<()> {
    if id.is_empty() || id.len() > MAX_BUILDER_ID_LEN {
        return Err(StdError::generic_err(
            "builder_id must be 1..=64 bytes matching [a-z0-9._-]",
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(StdError::generic_err(
            "builder_id must contain only [a-z0-9._-]",
        ));
    }
    Ok(())
}

fn sort_pair(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> StdResult<Response> {
    let protocol_fee_bps = msg.protocol_fee_bps.unwrap_or(5);
    let default_lp_fee_bps = msg.default_lp_fee_bps.unwrap_or(25);
    if protocol_fee_bps > MAX_PROTOCOL_FEE_BPS {
        return Err(StdError::generic_err("protocol_fee_bps exceeds 50 bps cap"));
    }
    if default_lp_fee_bps > MAX_LP_FEE_BPS {
        return Err(StdError::generic_err(
            "default_lp_fee_bps exceeds 100 bps cap",
        ));
    }
    let fee_recipient = deps.api.addr_validate(&msg.fee_recipient)?.to_string();
    let cfg = Config {
        admin: info.sender.to_string(),
        fee_recipient,
        protocol_fee_bps,
        default_lp_fee_bps,
        next_pool_id: 1,
    };
    CONFIG.save(deps.storage, &cfg)?;
    Ok(Response::new().add_attribute("action", "instantiate_zabra_amm"))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> StdResult<Response> {
    match msg {
        ExecuteMsg::CreatePool { lp_fee_bps } => {
            if info.funds.len() != 2 {
                return Err(StdError::generic_err(
                    "CreatePool requires exactly 2 native coins in funds",
                ));
            }
            let mut c0 = info.funds[0].clone();
            let mut c1 = info.funds[1].clone();
            if c0.denom == c1.denom {
                return Err(StdError::generic_err("pool denoms must be distinct"));
            }
            if c0.denom > c1.denom {
                std::mem::swap(&mut c0, &mut c1);
            }
            if PAIR_INDEX.has(deps.storage, (c0.denom.as_str(), c1.denom.as_str())) {
                return Err(StdError::generic_err("pool already exists for this pair"));
            }
            let mut cfg = CONFIG.load(deps.storage)?;
            let fee = lp_fee_bps.unwrap_or(cfg.default_lp_fee_bps);
            if fee > MAX_LP_FEE_BPS {
                return Err(StdError::generic_err("lp_fee_bps exceeds 100 bps cap"));
            }
            let user_shares = compute_initial_lp(c0.amount.u128(), c1.amount.u128())
                .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            let total_shares = user_shares
                .checked_add(MINIMUM_LIQUIDITY)
                .ok_or_else(|| StdError::generic_err("shares overflow"))?;

            let pool_id = cfg.next_pool_id;
            cfg.next_pool_id = pool_id + 1;
            CONFIG.save(deps.storage, &cfg)?;

            let pool = Pool {
                pool_id,
                denom_a: c0.denom.clone(),
                denom_b: c1.denom.clone(),
                reserve_a: c0.amount,
                reserve_b: c1.amount,
                total_shares: Uint128::new(total_shares),
                lp_fee_bps: fee,
                protocol_fee_bps: cfg.protocol_fee_bps,
                total_volume_a: Uint128::zero(),
                total_volume_b: Uint128::zero(),
            };
            POOLS.save(deps.storage, pool_id, &pool)?;
            PAIR_INDEX.save(
                deps.storage,
                (c0.denom.as_str(), c1.denom.as_str()),
                &pool_id,
            )?;
            LP_BALANCES.save(
                deps.storage,
                (pool_id, info.sender.as_str()),
                &Uint128::new(user_shares),
            )?;
            Ok(Response::new()
                .add_attribute("action", "amm_create_pool")
                .add_attribute("pool_id", pool_id.to_string())
                .add_attribute("denom_a", pool.denom_a)
                .add_attribute("denom_b", pool.denom_b)
                .add_attribute("shares_minted", user_shares.to_string()))
        }
        ExecuteMsg::AddLiquidity {
            pool_id,
            min_shares,
        } => {
            if info.funds.len() != 2 {
                return Err(StdError::generic_err(
                    "AddLiquidity requires exactly 2 native coins in funds",
                ));
            }
            let mut pool = POOLS.load(deps.storage, pool_id)?;
            let amt_a = info
                .funds
                .iter()
                .find(|c| c.denom == pool.denom_a)
                .ok_or_else(|| StdError::generic_err("missing denom_a in funds"))?
                .amount;
            let amt_b = info
                .funds
                .iter()
                .find(|c| c.denom == pool.denom_b)
                .ok_or_else(|| StdError::generic_err("missing denom_b in funds"))?
                .amount;
            let minted = compute_add_liquidity(
                pool.reserve_a.u128(),
                pool.reserve_b.u128(),
                pool.total_shares.u128(),
                amt_a.u128(),
                amt_b.u128(),
            )
            .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            if Uint128::new(minted) < min_shares {
                return Err(StdError::generic_err("minted shares below min_shares"));
            }
            pool.reserve_a += amt_a;
            pool.reserve_b += amt_b;
            pool.total_shares += Uint128::new(minted);
            POOLS.save(deps.storage, pool_id, &pool)?;

            let cur = LP_BALANCES
                .may_load(deps.storage, (pool_id, info.sender.as_str()))?
                .unwrap_or_default();
            LP_BALANCES.save(
                deps.storage,
                (pool_id, info.sender.as_str()),
                &(cur + Uint128::new(minted)),
            )?;
            Ok(Response::new()
                .add_attribute("action", "amm_add_liquidity")
                .add_attribute("pool_id", pool_id.to_string())
                .add_attribute("shares_minted", minted.to_string()))
        }
        ExecuteMsg::RemoveLiquidity {
            pool_id,
            shares,
            min_a,
            min_b,
        } => {
            let mut pool = POOLS.load(deps.storage, pool_id)?;
            let cur = LP_BALANCES
                .may_load(deps.storage, (pool_id, info.sender.as_str()))?
                .unwrap_or_default();
            if shares.is_zero() || shares > cur {
                return Err(StdError::generic_err("insufficient LP shares"));
            }
            let (out_a, out_b) = compute_remove_liquidity(
                pool.reserve_a.u128(),
                pool.reserve_b.u128(),
                pool.total_shares.u128(),
                shares.u128(),
            )
            .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            let out_a_u = Uint128::new(out_a);
            let out_b_u = Uint128::new(out_b);
            if out_a_u < min_a || out_b_u < min_b {
                return Err(StdError::generic_err("withdrawal below min slippage bounds"));
            }
            pool.reserve_a -= out_a_u;
            pool.reserve_b -= out_b_u;
            pool.total_shares -= shares;
            POOLS.save(deps.storage, pool_id, &pool)?;
            LP_BALANCES.save(deps.storage, (pool_id, info.sender.as_str()), &(cur - shares))?;

            let mut send_coins = vec![];
            if !out_a_u.is_zero() {
                send_coins.push(Coin::new(out_a_u.u128(), pool.denom_a));
            }
            if !out_b_u.is_zero() {
                send_coins.push(Coin::new(out_b_u.u128(), pool.denom_b));
            }
            send_coins.sort_by(|x, y| x.denom.cmp(&y.denom));
            let msg = BankMsg::Send {
                to_address: info.sender.to_string(),
                amount: send_coins,
            };
            Ok(Response::new()
                .add_message(msg)
                .add_attribute("action", "amm_remove_liquidity")
                .add_attribute("pool_id", pool_id.to_string())
                .add_attribute("out_a", out_a_u.to_string())
                .add_attribute("out_b", out_b_u.to_string()))
        }
        ExecuteMsg::Swap {
            pool_id,
            min_amount_out,
            recipient,
            builder_id,
        } => {
            if info.funds.len() != 1 {
                return Err(StdError::generic_err(
                    "Swap requires exactly 1 native coin in funds",
                ));
            }
            if let Some(ref bid) = builder_id {
                validate_builder_id(bid)?;
            }
            let offer = &info.funds[0];
            let cfg = CONFIG.load(deps.storage)?;
            let mut pool = POOLS.load(deps.storage, pool_id)?;
            let is_a_to_b = if offer.denom == pool.denom_a {
                true
            } else if offer.denom == pool.denom_b {
                false
            } else {
                return Err(StdError::generic_err("offer denom not in pool"));
            };
            let (r_in, r_out, out_denom) = if is_a_to_b {
                (pool.reserve_a.u128(), pool.reserve_b.u128(), pool.denom_b.clone())
            } else {
                (pool.reserve_b.u128(), pool.reserve_a.u128(), pool.denom_a.clone())
            };
            let swap_res = compute_swap_out(
                r_in,
                r_out,
                offer.amount.u128(),
                pool.lp_fee_bps,
                pool.protocol_fee_bps,
                min_amount_out.u128(),
            )
            .map_err(|e| StdError::generic_err(format!("{e:?}")))?;

            if is_a_to_b {
                pool.reserve_a = Uint128::new(swap_res.new_reserve_in);
                pool.reserve_b = Uint128::new(swap_res.new_reserve_out);
                pool.total_volume_a += offer.amount;
            } else {
                pool.reserve_b = Uint128::new(swap_res.new_reserve_in);
                pool.reserve_a = Uint128::new(swap_res.new_reserve_out);
                pool.total_volume_b += offer.amount;
            }
            POOLS.save(deps.storage, pool_id, &pool)?;

            let to_addr = match recipient {
                Some(r) => deps.api.addr_validate(&r)?.to_string(),
                None => info.sender.to_string(),
            };
            let mut msgs: Vec<BankMsg> = vec![BankMsg::Send {
                to_address: to_addr.clone(),
                amount: vec![Coin::new(swap_res.amount_out, out_denom.clone())],
            }];
            if swap_res.protocol_fee > 0 {
                msgs.push(BankMsg::Send {
                    to_address: cfg.fee_recipient,
                    amount: vec![Coin::new(swap_res.protocol_fee, offer.denom.clone())],
                });
            }
            let mut resp = Response::new()
                .add_messages(msgs)
                .add_attribute("action", "amm_swap")
                .add_attribute("pool_id", pool_id.to_string())
                .add_attribute("offer_denom", offer.denom.clone())
                .add_attribute("offer_amount", offer.amount.to_string())
                .add_attribute("return_denom", out_denom)
                .add_attribute("amount_out", swap_res.amount_out.to_string())
                .add_attribute("protocol_fee", swap_res.protocol_fee.to_string());
            if let Some(ref bid) = builder_id {
                let key = (bid.as_str(), offer.denom.as_str());
                let mut bs = BUILDER_STATS.may_load(deps.storage, key)?.unwrap_or(
                    BuilderSwapStats {
                        builder_id: bid.clone(),
                        denom: offer.denom.clone(),
                        total_volume: Uint128::zero(),
                        total_protocol_fees: Uint128::zero(),
                        swap_count: 0,
                    },
                );
                bs.total_volume += offer.amount;
                bs.total_protocol_fees += Uint128::new(swap_res.protocol_fee);
                bs.swap_count += 1;
                BUILDER_STATS.save(deps.storage, key, &bs)?;
                resp = resp.add_attribute("builder_id", bid);
            }
            Ok(resp)
        }
        ExecuteMsg::UpdateConfig {
            protocol_fee_bps,
            fee_recipient,
        } => {
            let mut cfg = CONFIG.load(deps.storage)?;
            if info.sender.as_str() != cfg.admin {
                return Err(StdError::generic_err("unauthorized: admin only"));
            }
            if let Some(bps) = protocol_fee_bps {
                if bps > MAX_PROTOCOL_FEE_BPS {
                    return Err(StdError::generic_err("protocol_fee_bps exceeds 50 bps cap"));
                }
                cfg.protocol_fee_bps = bps;
            }
            if let Some(r) = fee_recipient {
                cfg.fee_recipient = deps.api.addr_validate(&r)?.to_string();
            }
            CONFIG.save(deps.storage, &cfg)?;
            Ok(Response::new().add_attribute("action", "amm_update_config"))
        }
    }
}

#[entry_point]
pub fn migrate(_deps: DepsMut, _env: Env, _msg: MigrateMsg) -> StdResult<Response> {
    Ok(Response::new().add_attribute("action", "migrate_zabra_amm"))
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Config {} => to_json_binary(&CONFIG.load(deps.storage)?),
        QueryMsg::Pool { pool_id } => to_json_binary(&POOLS.load(deps.storage, pool_id)?),
        QueryMsg::PoolByDenoms { denom_a, denom_b } => {
            let (a, b) = sort_pair(&denom_a, &denom_b);
            let pool_id = PAIR_INDEX.load(deps.storage, (a.as_str(), b.as_str()))?;
            to_json_binary(&POOLS.load(deps.storage, pool_id)?)
        }
        QueryMsg::AllPools {} => {
            let pools: Vec<Pool> = POOLS
                .range(deps.storage, None, None, Order::Ascending)
                .filter_map(|item| item.ok().map(|(_, p)| p))
                .collect();
            to_json_binary(&PoolsResponse { pools })
        }
        QueryMsg::LpBalance { pool_id, address } => {
            let shares = LP_BALANCES
                .may_load(deps.storage, (pool_id, address.as_str()))?
                .unwrap_or_default();
            to_json_binary(&LpBalanceResponse { shares })
        }
        QueryMsg::SimulateSwap {
            pool_id,
            offer_denom,
            offer_amount,
        } => {
            let pool = POOLS.load(deps.storage, pool_id)?;
            let (r_in, r_out, return_denom) = if offer_denom == pool.denom_a {
                (pool.reserve_a.u128(), pool.reserve_b.u128(), pool.denom_b)
            } else if offer_denom == pool.denom_b {
                (pool.reserve_b.u128(), pool.reserve_a.u128(), pool.denom_a)
            } else {
                return Err(StdError::generic_err("offer denom not in pool"));
            };
            let res = compute_swap_out(
                r_in,
                r_out,
                offer_amount.u128(),
                pool.lp_fee_bps,
                pool.protocol_fee_bps,
                0,
            )
            .map_err(|e| StdError::generic_err(format!("{e:?}")))?;
            to_json_binary(&SimulateSwapResponse {
                return_denom,
                amount_out: Uint128::new(res.amount_out),
                protocol_fee: Uint128::new(res.protocol_fee),
                new_reserve_in: Uint128::new(res.new_reserve_in),
                new_reserve_out: Uint128::new(res.new_reserve_out),
            })
        }
        QueryMsg::BuilderStats { builder_id } => {
            validate_builder_id(&builder_id)?;
            let stats: Vec<BuilderSwapStats> = BUILDER_STATS
                .prefix(builder_id.as_str())
                .range(deps.storage, None, None, Order::Ascending)
                .filter_map(|item| item.ok().map(|(_, s)| s))
                .collect();
            to_json_binary(&BuilderStatsResponse { stats })
        }
        QueryMsg::AllBuilderStats {} => {
            let stats: Vec<BuilderSwapStats> = BUILDER_STATS
                .range(deps.storage, None, None, Order::Ascending)
                .filter_map(|item| item.ok().map(|(_, s)| s))
                .collect();
            to_json_binary(&BuilderStatsResponse { stats })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cosmwasm_std::testing::{message_info, mock_dependencies, mock_env};
    use cosmwasm_std::from_json;

    fn setup_pool(deps: DepsMut) {
        let mock_api = cosmwasm_std::testing::MockApi::default();
        let admin = mock_api.addr_make("admin");
        let treasury = mock_api.addr_make("treasury");
        instantiate(
            deps,
            mock_env(),
            message_info(&admin, &[]),
            InstantiateMsg {
                protocol_fee_bps: Some(5),
                fee_recipient: treasury.to_string(),
                default_lp_fee_bps: Some(25),
            },
        )
        .unwrap();
    }

    #[test]
    fn swap_builder_attribution_and_validation() {
        let mut deps = mock_dependencies();
        let creator = deps.api.addr_make("creator");
        let trader = deps.api.addr_make("trader");
        setup_pool(deps.as_mut());

        execute(
            deps.as_mut(),
            mock_env(),
            message_info(
                &creator,
                &[
                    Coin::new(10_000_000u128, "uusdc"),
                    Coin::new(10_000_000u128, "uzbr"),
                ],
            ),
            ExecuteMsg::CreatePool { lp_fee_bps: None },
        )
        .unwrap();

        // 1. Unattributed swap works identically (backward-compatible JSON without builder_id).
        let raw_swap: ExecuteMsg =
            from_json(br#"{"swap":{"pool_id":1,"min_amount_out":"0","recipient":null}}"#).unwrap();
        let resp0 = execute(
            deps.as_mut(),
            mock_env(),
            message_info(&trader, &[Coin::new(100_000u128, "uusdc")]),
            raw_swap,
        )
        .unwrap();
        assert!(!resp0.attributes.iter().any(|a| a.key == "builder_id"));

        // 2. Attributed swap records volume, protocol fee, swap count, and attribute.
        let resp1 = execute(
            deps.as_mut(),
            mock_env(),
            message_info(&trader, &[Coin::new(1_000_000u128, "uusdc")]),
            ExecuteMsg::Swap {
                pool_id: 1,
                min_amount_out: Uint128::zero(),
                recipient: None,
                builder_id: Some("acme-dex".to_string()),
            },
        )
        .unwrap();
        assert!(resp1
            .attributes
            .iter()
            .any(|a| a.key == "builder_id" && a.value == "acme-dex"));

        let q_bin = query(
            deps.as_ref(),
            mock_env(),
            QueryMsg::BuilderStats {
                builder_id: "acme-dex".to_string(),
            },
        )
        .unwrap();
        let q: BuilderStatsResponse = from_json(q_bin).unwrap();
        assert_eq!(q.stats.len(), 1);
        assert_eq!(q.stats[0].builder_id, "acme-dex");
        assert_eq!(q.stats[0].denom, "uusdc");
        assert_eq!(q.stats[0].total_volume, Uint128::new(1_000_000));
        assert_eq!(q.stats[0].total_protocol_fees, Uint128::new(500));
        assert_eq!(q.stats[0].swap_count, 1);

        let all_bin = query(deps.as_ref(), mock_env(), QueryMsg::AllBuilderStats {}).unwrap();
        let all: BuilderStatsResponse = from_json(all_bin).unwrap();
        assert_eq!(all.stats.len(), 1);

        // 3. Invalid builder_ids rejected.
        for bad in ["", "BAD ID", &"x".repeat(65)] {
            let err = execute(
                deps.as_mut(),
                mock_env(),
                message_info(&trader, &[Coin::new(100_000u128, "uusdc")]),
                ExecuteMsg::Swap {
                    pool_id: 1,
                    min_amount_out: Uint128::zero(),
                    recipient: None,
                    builder_id: Some(bad.to_string()),
                },
            )
            .unwrap_err();
            assert!(err.to_string().contains("builder_id"));
        }
    }
}
