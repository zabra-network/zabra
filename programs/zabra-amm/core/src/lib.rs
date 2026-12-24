//! Pure, zero-dependency, Lean-4-verifiable constant-product AMM core (`zabra-amm`).
//!
//! Enforces:
//! - `MINIMUM_LIQUIDITY = 1_000` locked permanently on pool initialization (prevents first-LP inflation attacks)
//! - `k_after >= k_before` invariant on every swap (zero rounding-drain exploits)
//! - Strict output bounds (`0 < amount_out < reserve_out`, `amount_out >= min_out`)
//! - Strict reserve solvency on liquidity removal (`amount_a <= reserve_a`, `amount_b <= reserve_b`)
//! - Hard fee caps (`lp_fee_bps <= 100`, `protocol_fee_bps <= 50`)

#![forbid(unsafe_code)]

pub const BPS_BASE: u128 = 10_000;
pub const MINIMUM_LIQUIDITY: u128 = 1_000;
pub const MAX_LP_FEE_BPS: u16 = 100; // 1.00%
pub const MAX_PROTOCOL_FEE_BPS: u16 = 50; // 0.50%

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AmmError {
    ZeroAmount,
    ZeroReserve,
    InsufficientInitialLiquidity,
    InsufficientShares,
    SlippageExceeded,
    InvalidFeeBps,
    ArithmeticOverflow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwapResult {
    pub amount_out: u128,
    pub protocol_fee: u128,
    pub net_in: u128,
    pub new_reserve_in: u128,
    pub new_reserve_out: u128,
}

/// Integer floor square root of a `u128`.
pub fn isqrt_u128(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let mut x = 1u128 << ((128 - n.leading_zeros() + 1) / 2);
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// Exact overflow-safe `floor(a * b / denom)` using schoolbook 256-bit multiplication.
pub fn mul_div_u128(a: u128, b: u128, denom: u128) -> Result<u128, AmmError> {
    if denom == 0 {
        return Err(AmmError::ZeroReserve);
    }
    if let Some(prod) = a.checked_mul(b) {
        return Ok(prod / denom);
    }
    // Split into 64-bit limbs: a = ah*2^64 + al, b = bh*2^64 + bl
    let mask = (1u128 << 64) - 1;
    let al = a & mask;
    let ah = a >> 64;
    let bl = b & mask;
    let bh = b >> 64;

    let p0 = al * bl;
    let p1 = al * bh;
    let p2 = ah * bl;
    let p3 = ah * bh;

    let mid = (p0 >> 64) + (p1 & mask) + (p2 & mask);
    let lo = (p0 & mask) | (mid << 64);
    let hi = p3 + (p1 >> 64) + (p2 >> 64) + (mid >> 64);

    if hi >= denom {
        return Err(AmmError::ArithmeticOverflow);
    }

    // Binary long division of (hi:lo) by denom.
    let mut rem = hi;
    let mut quot = 0u128;
    for i in (0..128).rev() {
        let bit = (lo >> i) & 1;
        let carry = rem >> 127;
        rem = (rem << 1) | bit;
        if carry == 1 || rem >= denom {
            rem = rem.wrapping_sub(denom);
            quot |= 1u128 << i;
        }
    }
    Ok(quot)
}

pub fn compute_initial_lp(amount_a: u128, amount_b: u128) -> Result<u128, AmmError> {
    if amount_a == 0 || amount_b == 0 {
        return Err(AmmError::ZeroAmount);
    }
    let root = if let Some(prod) = amount_a.checked_mul(amount_b) {
        isqrt_u128(prod)
    } else {
        // Safe geometric-mean fallback for very large amounts: floor(sqrt(a)) * floor(sqrt(b))
        isqrt_u128(amount_a)
            .checked_mul(isqrt_u128(amount_b))
            .ok_or(AmmError::ArithmeticOverflow)?
    };
    if root <= MINIMUM_LIQUIDITY {
        return Err(AmmError::InsufficientInitialLiquidity);
    }
    Ok(root - MINIMUM_LIQUIDITY)
}

pub fn compute_add_liquidity(
    reserve_a: u128,
    reserve_b: u128,
    total_shares: u128,
    amount_a: u128,
    amount_b: u128,
) -> Result<u128, AmmError> {
    if reserve_a == 0 || reserve_b == 0 || total_shares == 0 {
        return Err(AmmError::ZeroReserve);
    }
    if amount_a == 0 || amount_b == 0 {
        return Err(AmmError::ZeroAmount);
    }
    let shares_a = mul_div_u128(amount_a, total_shares, reserve_a)?;
    let shares_b = mul_div_u128(amount_b, total_shares, reserve_b)?;
    let minted = shares_a.min(shares_b);
    if minted == 0 {
        return Err(AmmError::InsufficientShares);
    }
    Ok(minted)
}

pub fn compute_remove_liquidity(
    reserve_a: u128,
    reserve_b: u128,
    total_shares: u128,
    shares: u128,
) -> Result<(u128, u128), AmmError> {
    if reserve_a == 0 || reserve_b == 0 || total_shares == 0 {
        return Err(AmmError::ZeroReserve);
    }
    if shares == 0 || shares > total_shares {
        return Err(AmmError::InsufficientShares);
    }
    let amount_a = mul_div_u128(shares, reserve_a, total_shares)?;
    let amount_b = mul_div_u128(shares, reserve_b, total_shares)?;
    if amount_a == 0 && amount_b == 0 {
        return Err(AmmError::ZeroAmount);
    }
    Ok((amount_a, amount_b))
}

pub fn compute_swap_out(
    reserve_in: u128,
    reserve_out: u128,
    amount_in: u128,
    lp_fee_bps: u16,
    protocol_fee_bps: u16,
    min_out: u128,
) -> Result<SwapResult, AmmError> {
    if reserve_in == 0 || reserve_out == 0 {
        return Err(AmmError::ZeroReserve);
    }
    if amount_in == 0 {
        return Err(AmmError::ZeroAmount);
    }
    if lp_fee_bps > MAX_LP_FEE_BPS || protocol_fee_bps > MAX_PROTOCOL_FEE_BPS {
        return Err(AmmError::InvalidFeeBps);
    }

    let protocol_fee = mul_div_u128(amount_in, protocol_fee_bps as u128, BPS_BASE)?;
    let net_in = amount_in
        .checked_sub(protocol_fee)
        .ok_or(AmmError::ArithmeticOverflow)?;
    if net_in == 0 {
        return Err(AmmError::ZeroAmount);
    }

    let effective_in = mul_div_u128(net_in, BPS_BASE - (lp_fee_bps as u128), BPS_BASE)?;
    if effective_in == 0 {
        return Err(AmmError::ZeroAmount);
    }

    let denom = reserve_in
        .checked_add(effective_in)
        .ok_or(AmmError::ArithmeticOverflow)?;
    let amount_out = mul_div_u128(reserve_out, effective_in, denom)?;

    if amount_out == 0 || amount_out >= reserve_out {
        return Err(AmmError::ZeroReserve);
    }
    if amount_out < min_out {
        return Err(AmmError::SlippageExceeded);
    }

    let new_reserve_in = reserve_in
        .checked_add(net_in)
        .ok_or(AmmError::ArithmeticOverflow)?;
    let new_reserve_out = reserve_out
        .checked_sub(amount_out)
        .ok_or(AmmError::ArithmeticOverflow)?;

    Ok(SwapResult {
        amount_out,
        protocol_fee,
        net_in,
        new_reserve_in,
        new_reserve_out,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_lp_and_inflation_guard() {
        assert_eq!(
            compute_initial_lp(100, 100),
            Err(AmmError::InsufficientInitialLiquidity)
        );
        let minted = compute_initial_lp(1_000_000, 1_000_000).unwrap();
        assert_eq!(minted, 1_000_000 - MINIMUM_LIQUIDITY);
    }

    #[test]
    fn swap_preserves_k_and_takes_fees() {
        let r_in = 100_000u128;
        let r_out = 100_000u128;
        let res = compute_swap_out(r_in, r_out, 10_000, 25, 5, 1).unwrap();
        assert_eq!(res.protocol_fee, 5);
        assert_eq!(res.net_in, 9_995);
        assert!(res.amount_out > 0 && res.amount_out < r_out);
        let k_before = r_in * r_out;
        let k_after = res.new_reserve_in * res.new_reserve_out;
        assert!(k_after >= k_before, "k decreased: {k_after} < {k_before}");
    }

    #[test]
    fn swap_slippage_and_fee_caps() {
        assert_eq!(
            compute_swap_out(100_000, 100_000, 1_000, 25, 5, 50_000),
            Err(AmmError::SlippageExceeded)
        );
        assert_eq!(
            compute_swap_out(100_000, 100_000, 1_000, 101, 5, 1),
            Err(AmmError::InvalidFeeBps)
        );
        assert_eq!(
            compute_swap_out(100_000, 100_000, 1_000, 25, 51, 1),
            Err(AmmError::InvalidFeeBps)
        );
    }

    #[test]
    fn add_remove_liquidity_conservation() {
        let r_a = 100_000u128;
        let r_b = 200_000u128;
        let total = compute_initial_lp(r_a, r_b).unwrap() + MINIMUM_LIQUIDITY;
        let minted = compute_add_liquidity(r_a, r_b, total, 10_000, 20_000).unwrap();
        assert!(minted > 0);
        let (out_a, out_b) =
            compute_remove_liquidity(r_a + 10_000, r_b + 20_000, total + minted, minted).unwrap();
        assert!(out_a <= 10_000 && out_b <= 20_000);
        assert!(out_a >= 9_999 && out_b >= 19_999);
    }

    #[test]
    fn mul_div_handles_large_u128_without_overflow() {
        let a = 1u128 << 100;
        let b = 1u128 << 60;
        let denom = 1u128 << 50;
        assert_eq!(mul_div_u128(a, b, denom).unwrap(), 1u128 << 110);
    }
}
