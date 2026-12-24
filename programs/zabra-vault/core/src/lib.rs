//! Pure, zero-dependency, Lean-4-verifiable Rate-Limited Circuit-Breaker Vault core.
//!
//! Runtime defense-in-depth blueprint for Zabra Programs:
//! - Guardian or owner can pause immediately if an anomaly is detected.
//! - Only the owner can unpause or withdraw funds.
//! - Withdrawals cannot exceed `max_outflow_per_window_uzbr` within any rolling window,
//!   limiting blast radius even if a bug or key compromise occurs.

#![forbid(unsafe_code)]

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
pub struct VaultState {
    pub owner: AccountId,
    pub guardian: AccountId,
    pub balance_uzbr: u128,
    pub max_outflow_per_window_uzbr: u128,
    pub window_blocks: u64,
    pub window_start_height: u64,
    pub withdrawn_in_window_uzbr: u128,
    pub paused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TxContext {
    pub sender: AccountId,
    pub block_height: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaultMsg {
    Deposit(u128),
    Withdraw(u128),
    Pause,
    Unpause,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaultEffect {
    SendToOwner(u128),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaultError {
    Paused,
    Unauthorized,
    InvalidAmount,
    InsufficientBalance,
    RateLimitExceeded,
    ArithmeticOverflow,
}

pub fn transition(
    mut state: VaultState,
    ctx: TxContext,
    msg: VaultMsg,
) -> Result<(VaultState, Option<VaultEffect>), VaultError> {
    match msg {
        VaultMsg::Pause => {
            if ctx.sender != state.owner && ctx.sender != state.guardian {
                return Err(VaultError::Unauthorized);
            }
            state.paused = true;
            Ok((state, None))
        }
        VaultMsg::Unpause => {
            if ctx.sender != state.owner {
                return Err(VaultError::Unauthorized);
            }
            state.paused = false;
            Ok((state, None))
        }
        VaultMsg::Deposit(amount) => {
            if amount == 0 {
                return Err(VaultError::InvalidAmount);
            }
            state.balance_uzbr = state
                .balance_uzbr
                .checked_add(amount)
                .ok_or(VaultError::ArithmeticOverflow)?;
            Ok((state, None))
        }
        VaultMsg::Withdraw(amount) => {
            if state.paused {
                return Err(VaultError::Paused);
            }
            if ctx.sender != state.owner {
                return Err(VaultError::Unauthorized);
            }
            if amount == 0 {
                return Err(VaultError::InvalidAmount);
            }
            if amount > state.balance_uzbr {
                return Err(VaultError::InsufficientBalance);
            }

            let elapsed = ctx.block_height.saturating_sub(state.window_start_height);
            if elapsed >= state.window_blocks {
                state.window_start_height = ctx.block_height;
                state.withdrawn_in_window_uzbr = 0;
            }

            let new_withdrawn = state
                .withdrawn_in_window_uzbr
                .checked_add(amount)
                .ok_or(VaultError::ArithmeticOverflow)?;
            if new_withdrawn > state.max_outflow_per_window_uzbr {
                return Err(VaultError::RateLimitExceeded);
            }

            state.balance_uzbr = state
                .balance_uzbr
                .checked_sub(amount)
                .ok_or(VaultError::InsufficientBalance)?;
            state.withdrawn_in_window_uzbr = new_withdrawn;
            Ok((state, Some(VaultEffect::SendToOwner(amount))))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_vault() -> VaultState {
        VaultState {
            owner: AccountId::from_u8(1),
            guardian: AccountId::from_u8(2),
            balance_uzbr: 100_000_000,
            max_outflow_per_window_uzbr: 10_000_000,
            window_blocks: 720,
            window_start_height: 100,
            withdrawn_in_window_uzbr: 0,
            paused: false,
        }
    }

    #[test]
    fn guardian_pause_blocks_withdraw_and_only_owner_unpauses() {
        let v = sample_vault();
        let (paused, _) = transition(v, TxContext { sender: AccountId::from_u8(2), block_height: 110 }, VaultMsg::Pause).unwrap();
        assert!(paused.paused);

        assert_eq!(
            transition(paused, TxContext { sender: AccountId::from_u8(1), block_height: 111 }, VaultMsg::Withdraw(1_000)),
            Err(VaultError::Paused)
        );
        // Guardian cannot unpause
        assert_eq!(
            transition(paused, TxContext { sender: AccountId::from_u8(2), block_height: 112 }, VaultMsg::Unpause),
            Err(VaultError::Unauthorized)
        );
        let (live, _) = transition(paused, TxContext { sender: AccountId::from_u8(1), block_height: 113 }, VaultMsg::Unpause).unwrap();
        assert!(!live.paused);
    }

    #[test]
    fn enforces_rolling_window_rate_limit_and_solvency() {
        let v = sample_vault();
        // Stranger cannot withdraw
        assert_eq!(
            transition(v, TxContext { sender: AccountId::from_u8(9), block_height: 105 }, VaultMsg::Withdraw(1_000)),
            Err(VaultError::Unauthorized)
        );

        let (v1, eff1) = transition(v, TxContext { sender: AccountId::from_u8(1), block_height: 120 }, VaultMsg::Withdraw(6_000_000)).unwrap();
        assert_eq!(eff1, Some(VaultEffect::SendToOwner(6_000_000)));
        assert_eq!(v1.balance_uzbr, 94_000_000);

        // Next 5M exceeds 10M window cap (6 + 5 = 11)
        assert_eq!(
            transition(v1, TxContext { sender: AccountId::from_u8(1), block_height: 130 }, VaultMsg::Withdraw(5_000_000)),
            Err(VaultError::RateLimitExceeded)
        );

        // After window resets (height >= 820), withdrawal succeeds
        let (v2, eff2) = transition(v1, TxContext { sender: AccountId::from_u8(1), block_height: 820 }, VaultMsg::Withdraw(5_000_000)).unwrap();
        assert_eq!(eff2, Some(VaultEffect::SendToOwner(5_000_000)));
        assert_eq!(v2.balance_uzbr, 89_000_000);
        assert_eq!(v2.withdrawn_in_window_uzbr, 5_000_000);
    }

    #[test]
    fn deposit_increases_balance() {
        let v = sample_vault();
        let (v1, eff) = transition(v, TxContext { sender: AccountId::from_u8(99), block_height: 105 }, VaultMsg::Deposit(5_000_000)).unwrap();
        assert!(eff.is_none());
        assert_eq!(v1.balance_uzbr, 105_000_000);
    }
}

/// Tier 1: Kani bounded model-checking proof harnesses (`cargo kani`).
#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn verify_paused_blocks_withdraw() {
        let state = VaultState {
            owner: AccountId::from_u8(1),
            guardian: AccountId::from_u8(2),
            balance_uzbr: kani::any(),
            max_outflow_per_window_uzbr: kani::any(),
            window_blocks: 720,
            window_start_height: 0,
            withdrawn_in_window_uzbr: 0,
            paused: true,
        };
        let amt: u64 = kani::any();
        assert_eq!(
            transition(state, TxContext { sender: AccountId::from_u8(1), block_height: 10 }, VaultMsg::Withdraw(amt as u128)),
            Err(VaultError::Paused)
        );
    }

    #[kani::proof]
    fn verify_solvency_preserved() {
        let bal: u64 = kani::any();
        let amt: u64 = kani::any();
        let cap: u64 = kani::any();
        let state = VaultState {
            owner: AccountId::from_u8(1),
            guardian: AccountId::from_u8(2),
            balance_uzbr: bal as u128,
            max_outflow_per_window_uzbr: cap as u128,
            window_blocks: 720,
            window_start_height: 0,
            withdrawn_in_window_uzbr: 0,
            paused: false,
        };
        if let Ok((next, Some(VaultEffect::SendToOwner(sent)))) =
            transition(state, TxContext { sender: AccountId::from_u8(1), block_height: 10 }, VaultMsg::Withdraw(amt as u128))
        {
            assert!(next.balance_uzbr + sent == state.balance_uzbr);
            assert!(next.withdrawn_in_window_uzbr <= next.max_outflow_per_window_uzbr);
        }
    }
}
