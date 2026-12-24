//! Pure, zero-dependency, Aeneas/Lean-4-extractable escrow state machine core.
//!
//! Design rules for Tier 2 (Charon + Aeneas -> Lean 4) verification:
//! - `#![forbid(unsafe_code)]`
//! - No CosmWasm, serde, async, or external I/O imports
//! - Checked arithmetic everywhere (`checked_mul`, `checked_div`, `checked_sub`)
//! - Fixed-size effect array (`[Option<Effect>; 4]`) for predictable extraction

#![forbid(unsafe_code)]

pub const BPS_BASE: u128 = 10_000;
pub const MAX_FEE_BPS: u32 = 500;

/// Full 256-bit canonical account identifier (zero collision risk, zero heap
/// allocation for seamless Charon/Aeneas extraction to Lean 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountId(pub [u8; 32]);

impl AccountId {
    /// Deterministic constructor for tests/examples.
    pub const fn from_u8(tag: u8) -> Self {
        let mut bytes = [0u8; 32];
        bytes[31] = tag;
        Self(bytes)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeParams {
    pub settlement_fee_bps: u32,
    pub staker_share_bps: u32,
    pub treasury_share_bps: u32,
    pub burn_share_bps: u32,
}

impl FeeParams {
    pub const fn default_zabra() -> Self {
        Self {
            settlement_fee_bps: 50,   // 0.50%
            staker_share_bps: 5_000,  // 50% of fee -> validators & delegators
            treasury_share_bps: 3_000,// 30% of fee -> protocol treasury
            burn_share_bps: 2_000,    // 20% of fee -> permanent burn
        }
    }

    pub fn validate(self) -> Result<(), EscrowError> {
        if self.settlement_fee_bps > MAX_FEE_BPS {
            return Err(EscrowError::InvalidFeeParams);
        }
        let total = (self.staker_share_bps as u64)
            .checked_add(self.treasury_share_bps as u64)
            .and_then(|v| v.checked_add(self.burn_share_bps as u64));
        if total != Some(10_000) {
            return Err(EscrowError::InvalidFeeParams);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeSplit {
    pub net_recipient: u128,
    pub fee: u128,
    pub staker: u128,
    pub treasury: u128,
    pub burn: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowStatus {
    Open,
    Released,
    Refunded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EscrowState {
    pub payer: AccountId,
    pub recipient: AccountId,
    pub arbiter: Option<AccountId>,
    pub amount_uzbr: u128,
    pub status: EscrowStatus,
    pub fee_params: FeeParams,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TxContext {
    pub sender: AccountId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowMsg {
    Release,
    Refund,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    PayRecipient(u128),
    PayStakers(u128),
    PayTreasury(u128),
    Burn(u128),
    RefundPayer(u128),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowError {
    InvalidAmount,
    InvalidFeeParams,
    NotOpen,
    Unauthorized,
    ArithmeticOverflow,
}

/// Computes the exact integer fee split mirroring Zabra's native `x/settlement`
/// module. Guarantees: `net_recipient + staker + treasury + burn == amount`.
pub fn compute_fee_split(amount: u128, params: FeeParams) -> Result<FeeSplit, EscrowError> {
    params.validate()?;
    if amount == 0 {
        return Err(EscrowError::InvalidAmount);
    }

    let fee = amount
        .checked_mul(params.settlement_fee_bps as u128)
        .ok_or(EscrowError::ArithmeticOverflow)?
        / BPS_BASE;
    let net_recipient = amount.checked_sub(fee).ok_or(EscrowError::ArithmeticOverflow)?;
    let staker = fee
        .checked_mul(params.staker_share_bps as u128)
        .ok_or(EscrowError::ArithmeticOverflow)?
        / BPS_BASE;
    let treasury = fee
        .checked_mul(params.treasury_share_bps as u128)
        .ok_or(EscrowError::ArithmeticOverflow)?
        / BPS_BASE;
    let burn = fee
        .checked_sub(staker)
        .and_then(|v| v.checked_sub(treasury))
        .ok_or(EscrowError::ArithmeticOverflow)?;

    Ok(FeeSplit {
        net_recipient,
        fee,
        staker,
        treasury,
        burn,
    })
}

/// Pure deterministic state transition function.
pub fn transition(
    mut state: EscrowState,
    ctx: TxContext,
    msg: EscrowMsg,
) -> Result<(EscrowState, [Option<Effect>; 4]), EscrowError> {
    if state.status != EscrowStatus::Open {
        return Err(EscrowError::NotOpen);
    }

    match msg {
        EscrowMsg::Release => {
            let is_arbiter = match state.arbiter {
                Some(a) => ctx.sender == a,
                None => false,
            };
            if ctx.sender != state.payer && !is_arbiter {
                return Err(EscrowError::Unauthorized);
            }
            let split = compute_fee_split(state.amount_uzbr, state.fee_params)?;
            state.status = EscrowStatus::Released;
            Ok((
                state,
                [
                    Some(Effect::PayRecipient(split.net_recipient)),
                    Some(Effect::PayStakers(split.staker)),
                    Some(Effect::PayTreasury(split.treasury)),
                    Some(Effect::Burn(split.burn)),
                ],
            ))
        }
        EscrowMsg::Refund => {
            let is_arbiter = match state.arbiter {
                Some(a) => ctx.sender == a,
                None => false,
            };
            if ctx.sender != state.recipient && !is_arbiter {
                return Err(EscrowError::Unauthorized);
            }
            state.status = EscrowStatus::Refunded;
            Ok((state, [Some(Effect::RefundPayer(state.amount_uzbr)), None, None, None]))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_state(amount_uzbr: u128) -> EscrowState {
        EscrowState {
            payer: AccountId::from_u8(1),
            recipient: AccountId::from_u8(2),
            arbiter: Some(AccountId::from_u8(3)),
            amount_uzbr,
            status: EscrowStatus::Open,
            fee_params: FeeParams::default_zabra(),
        }
    }

    #[test]
    fn exact_default_split_4_zbr() {
        let split = compute_fee_split(4_000_000, FeeParams::default_zabra()).unwrap();
        assert_eq!(split.net_recipient, 3_980_000);
        assert_eq!(split.fee, 20_000);
        assert_eq!(split.staker, 10_000);
        assert_eq!(split.treasury, 6_000);
        assert_eq!(split.burn, 4_000);
        assert_eq!(split.net_recipient + split.staker + split.treasury + split.burn, 4_000_000);
    }

    #[test]
    fn conserves_value_across_odd_amounts() {
        let params = FeeParams::default_zabra();
        for amt in [1u128, 7, 199, 200, 201, 9_999, 10_001, 1_000_003, 987_654_321] {
            let s = compute_fee_split(amt, params).unwrap();
            assert_eq!(s.net_recipient + s.staker + s.treasury + s.burn, amt);
            assert_eq!(s.staker + s.treasury + s.burn, s.fee);
        }
    }

    #[test]
    fn rejects_invalid_fee_params() {
        let bad_cap = FeeParams { settlement_fee_bps: 501, ..FeeParams::default_zabra() };
        assert_eq!(compute_fee_split(1000, bad_cap), Err(EscrowError::InvalidFeeParams));

        let bad_sum = FeeParams { burn_share_bps: 1999, ..FeeParams::default_zabra() };
        assert_eq!(compute_fee_split(1000, bad_sum), Err(EscrowError::InvalidFeeParams));
    }

    #[test]
    fn enforces_authorization_and_prevents_double_release() {
        let state = sample_state(2_000_000);
        // Recipient or stranger cannot release
        assert_eq!(transition(state, TxContext { sender: AccountId::from_u8(2) }, EscrowMsg::Release), Err(EscrowError::Unauthorized));
        assert_eq!(transition(state, TxContext { sender: AccountId::from_u8(99) }, EscrowMsg::Release), Err(EscrowError::Unauthorized));

        // Arbiter can release
        let (released, effects) = transition(state, TxContext { sender: AccountId::from_u8(3) }, EscrowMsg::Release).unwrap();
        assert_eq!(released.status, EscrowStatus::Released);
        assert_eq!(effects[0], Some(Effect::PayRecipient(1_990_000)));
        assert_eq!(effects[3], Some(Effect::Burn(2_000)));

        // Double release or refund after release fails
        assert_eq!(transition(released, TxContext { sender: AccountId::from_u8(1) }, EscrowMsg::Release), Err(EscrowError::NotOpen));
        assert_eq!(transition(released, TxContext { sender: AccountId::from_u8(3) }, EscrowMsg::Refund), Err(EscrowError::NotOpen));
    }

    #[test]
    fn enforces_refund_authorization() {
        let state = sample_state(3_000_000);
        assert_eq!(transition(state, TxContext { sender: AccountId::from_u8(1) }, EscrowMsg::Refund), Err(EscrowError::Unauthorized));
        let (refunded, effects) = transition(state, TxContext { sender: AccountId::from_u8(2) }, EscrowMsg::Refund).unwrap();
        assert_eq!(refunded.status, EscrowStatus::Refunded);
        assert_eq!(effects[0], Some(Effect::RefundPayer(3_000_000)));
        assert_eq!(transition(refunded, TxContext { sender: AccountId::from_u8(3) }, EscrowMsg::Refund), Err(EscrowError::NotOpen));
    }
}

/// Tier 1: Kani bounded model-checking proof harnesses (`cargo kani`).
#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn verify_fee_split_conserves_value() {
        let amount: u64 = kani::any();
        kani::assume(amount > 0);
        let params = FeeParams::default_zabra();
        let split = compute_fee_split(amount as u128, params).unwrap();
        assert!(split.staker + split.treasury + split.burn == split.fee);
        assert!(split.net_recipient + split.fee == amount as u128);
    }

    #[kani::proof]
    fn verify_no_unauthorized_release() {
        let sender: [u8; 32] = kani::any();
        let payer: [u8; 32] = kani::any();
        let arbiter: [u8; 32] = kani::any();
        kani::assume(sender != payer && sender != arbiter);
        let state = EscrowState {
            payer: AccountId(payer),
            recipient: AccountId(kani::any()),
            arbiter: Some(AccountId(arbiter)),
            amount_uzbr: 1_000_000,
            status: EscrowStatus::Open,
            fee_params: FeeParams::default_zabra(),
        };
        assert_eq!(
            transition(state, TxContext { sender: AccountId(sender) }, EscrowMsg::Release),
            Err(EscrowError::Unauthorized)
        );
    }

    #[kani::proof]
    fn verify_terminal_state_immutable() {
        let is_released: bool = kani::any();
        let is_release_msg: bool = kani::any();
        let state = EscrowState {
            payer: AccountId(kani::any()),
            recipient: AccountId(kani::any()),
            arbiter: Some(AccountId(kani::any())),
            amount_uzbr: 1_000_000,
            status: if is_released { EscrowStatus::Released } else { EscrowStatus::Refunded },
            fee_params: FeeParams::default_zabra(),
        };
        let msg = if is_release_msg { EscrowMsg::Release } else { EscrowMsg::Refund };
        assert_eq!(
            transition(state, TxContext { sender: AccountId(kani::any()) }, msg),
            Err(EscrowError::NotOpen)
        );
    }
}
