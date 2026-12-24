//! Pure, zero-dependency, Lean-4-verifiable fungible token core (`zabra-token`).
//!
//! Enforces:
//! - Exact supply conservation on every transfer (`from' + to' == from + to`)
//! - Strict sender authorization on transfer & burn
//! - Minter-only minting bounded by `max_supply`
//! - Overflow/underflow-free checked arithmetic (`overflow-checks = true`)

#![forbid(unsafe_code)]

/// Full 256-bit canonical account identifier (zero collision risk).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountId(pub [u8; 32]);

impl AccountId {
    pub const fn from_u8(tag: u8) -> Self {
        let mut bytes = [0u8; 32];
        bytes[31] = tag;
        Self(bytes)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TokenMeta {
    pub minter: AccountId,
    pub total_supply: u128,
    pub max_supply: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TransferInput {
    pub from: AccountId,
    pub to: AccountId,
    pub from_balance: u128,
    pub to_balance: u128,
    pub amount: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenError {
    Unauthorized,
    InvalidAmount,
    SelfTransfer,
    InsufficientBalance,
    MaxSupplyExceeded,
    ArithmeticOverflow,
}

pub fn transfer(sender: AccountId, inp: TransferInput) -> Result<(u128, u128), TokenError> {
    if sender != inp.from {
        return Err(TokenError::Unauthorized);
    }
    if inp.amount == 0 {
        return Err(TokenError::InvalidAmount);
    }
    if inp.from == inp.to {
        return Err(TokenError::SelfTransfer);
    }
    if inp.from_balance < inp.amount {
        return Err(TokenError::InsufficientBalance);
    }
    let new_from = inp
        .from_balance
        .checked_sub(inp.amount)
        .ok_or(TokenError::InsufficientBalance)?;
    let new_to = inp
        .to_balance
        .checked_add(inp.amount)
        .ok_or(TokenError::ArithmeticOverflow)?;
    Ok((new_from, new_to))
}

pub fn mint(
    mut meta: TokenMeta,
    sender: AccountId,
    to_balance: u128,
    amount: u128,
) -> Result<(TokenMeta, u128), TokenError> {
    if sender != meta.minter {
        return Err(TokenError::Unauthorized);
    }
    if amount == 0 {
        return Err(TokenError::InvalidAmount);
    }
    let new_supply = meta
        .total_supply
        .checked_add(amount)
        .ok_or(TokenError::ArithmeticOverflow)?;
    if new_supply > meta.max_supply {
        return Err(TokenError::MaxSupplyExceeded);
    }
    let new_to = to_balance
        .checked_add(amount)
        .ok_or(TokenError::ArithmeticOverflow)?;
    meta.total_supply = new_supply;
    Ok((meta, new_to))
}

pub fn burn(
    mut meta: TokenMeta,
    sender: AccountId,
    owner: AccountId,
    owner_balance: u128,
    amount: u128,
) -> Result<(TokenMeta, u128), TokenError> {
    if sender != owner {
        return Err(TokenError::Unauthorized);
    }
    if amount == 0 {
        return Err(TokenError::InvalidAmount);
    }
    if owner_balance < amount || meta.total_supply < amount {
        return Err(TokenError::InsufficientBalance);
    }
    meta.total_supply = meta
        .total_supply
        .checked_sub(amount)
        .ok_or(TokenError::InsufficientBalance)?;
    let new_owner_bal = owner_balance
        .checked_sub(amount)
        .ok_or(TokenError::InsufficientBalance)?;
    Ok((meta, new_owner_bal))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_conserves_value_and_checks_auth() {
        let alice = AccountId::from_u8(1);
        let bob = AccountId::from_u8(2);
        let inp = TransferInput {
            from: alice,
            to: bob,
            from_balance: 100,
            to_balance: 25,
            amount: 40,
        };
        assert_eq!(transfer(bob, inp), Err(TokenError::Unauthorized));
        let (a, b) = transfer(alice, inp).unwrap();
        assert_eq!((a, b), (60, 65));
        assert_eq!(a + b, inp.from_balance + inp.to_balance);
    }

    #[test]
    fn mint_and_burn_respect_cap_and_auth() {
        let minter = AccountId::from_u8(1);
        let user = AccountId::from_u8(2);
        let meta = TokenMeta {
            minter,
            total_supply: 100,
            max_supply: 150,
        };
        assert_eq!(mint(meta, user, 0, 10), Err(TokenError::Unauthorized));
        assert_eq!(mint(meta, minter, 0, 60), Err(TokenError::MaxSupplyExceeded));
        let (m1, bal1) = mint(meta, minter, 10, 50).unwrap();
        assert_eq!((m1.total_supply, bal1), (150, 60));

        assert_eq!(burn(m1, minter, user, bal1, 10), Err(TokenError::Unauthorized));
        let (m2, bal2) = burn(m1, user, user, bal1, 20).unwrap();
        assert_eq!((m2.total_supply, bal2), (130, 40));
    }
}

#[cfg(kani)]
mod kani_proofs {
    use super::*;

    #[kani::proof]
    fn verify_transfer_conservation() {
        let from_bal: u64 = kani::any();
        let to_bal: u64 = kani::any();
        let amount: u64 = kani::any();
        let a = AccountId::from_u8(1);
        let b = AccountId::from_u8(2);
        if let Ok((nf, nt)) = transfer(
            a,
            TransferInput {
                from: a,
                to: b,
                from_balance: from_bal as u128,
                to_balance: to_bal as u128,
                amount: amount as u128,
            },
        ) {
            assert!(nf + nt == (from_bal as u128) + (to_bal as u128));
        }
    }
}
