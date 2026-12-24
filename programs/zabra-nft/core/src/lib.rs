//! Pure, zero-dependency, Lean-4-verifiable NFT / digital object core (`zabra-nft`).
//!
//! Enforces:
//! - Creator-only minting bounded by `max_supply` (0 = uncapped) and disabled once locked
//! - Strict uniqueness (no duplicate token IDs)
//! - Owner-only transfers preserving total supply
//! - Owner-only burns decrementing total supply safely

#![forbid(unsafe_code)]

/// Full 256-bit canonical account identifier.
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
pub struct CollectionState {
    pub minter: AccountId,
    pub total_minted: u64,
    pub active_supply: u64,
    pub max_supply: u64, // 0 = uncapped
    pub minting_locked: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NftError {
    Unauthorized,
    MintingLocked,
    MaxSupplyExceeded,
    TokenAlreadyExists,
    TokenNotFound,
    SelfTransfer,
    ArithmeticOverflow,
}

pub fn mint_nft(
    mut state: CollectionState,
    sender: AccountId,
    exists: bool,
) -> Result<CollectionState, NftError> {
    if sender != state.minter {
        return Err(NftError::Unauthorized);
    }
    if state.minting_locked {
        return Err(NftError::MintingLocked);
    }
    if exists {
        return Err(NftError::TokenAlreadyExists);
    }
    let next_minted = state
        .total_minted
        .checked_add(1)
        .ok_or(NftError::ArithmeticOverflow)?;
    let next_active = state
        .active_supply
        .checked_add(1)
        .ok_or(NftError::ArithmeticOverflow)?;
    if state.max_supply > 0 && next_minted > state.max_supply {
        return Err(NftError::MaxSupplyExceeded);
    }
    state.total_minted = next_minted;
    state.active_supply = next_active;
    Ok(state)
}

pub fn transfer_nft(
    sender: AccountId,
    owner: AccountId,
    recipient: AccountId,
) -> Result<AccountId, NftError> {
    if sender != owner {
        return Err(NftError::Unauthorized);
    }
    if owner == recipient {
        return Err(NftError::SelfTransfer);
    }
    Ok(recipient)
}

pub fn burn_nft(
    mut state: CollectionState,
    sender: AccountId,
    owner: AccountId,
) -> Result<CollectionState, NftError> {
    if sender != owner {
        return Err(NftError::Unauthorized);
    }
    let next_active = state
        .active_supply
        .checked_sub(1)
        .ok_or(NftError::TokenNotFound)?;
    state.active_supply = next_active;
    Ok(state)
}

pub fn lock_minting(
    mut state: CollectionState,
    sender: AccountId,
) -> Result<CollectionState, NftError> {
    if sender != state.minter {
        return Err(NftError::Unauthorized);
    }
    state.minting_locked = true;
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mint_transfer_burn_lock_flow() {
        let minter = AccountId::from_u8(1);
        let alice = AccountId::from_u8(2);
        let bob = AccountId::from_u8(3);
        let s0 = CollectionState {
            minter,
            total_minted: 0,
            active_supply: 0,
            max_supply: 2,
            minting_locked: false,
        };

        assert_eq!(mint_nft(s0, alice, false), Err(NftError::Unauthorized));
        assert_eq!(mint_nft(s0, minter, true), Err(NftError::TokenAlreadyExists));

        let s1 = mint_nft(s0, minter, false).unwrap();
        assert_eq!(s1.total_minted, 1);
        assert_eq!(s1.active_supply, 1);

        assert_eq!(transfer_nft(bob, alice, bob), Err(NftError::Unauthorized));
        assert_eq!(transfer_nft(alice, alice, alice), Err(NftError::SelfTransfer));
        assert_eq!(transfer_nft(alice, alice, bob).unwrap(), bob);

        assert_eq!(burn_nft(s1, alice, bob), Err(NftError::Unauthorized));
        let s2 = burn_nft(s1, bob, bob).unwrap();
        assert_eq!(s2.active_supply, 0);
        assert_eq!(s2.total_minted, 1);

        let s3 = lock_minting(s2, minter).unwrap();
        assert_eq!(mint_nft(s3, minter, false), Err(NftError::MintingLocked));
    }

    #[test]
    fn enforces_max_supply() {
        let minter = AccountId::from_u8(1);
        let s = CollectionState {
            minter,
            total_minted: 1,
            active_supply: 1,
            max_supply: 1,
            minting_locked: false,
        };
        assert_eq!(mint_nft(s, minter, false), Err(NftError::MaxSupplyExceeded));
    }
}
