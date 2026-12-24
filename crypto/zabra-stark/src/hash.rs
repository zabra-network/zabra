//! Standard **Poseidon2-Goldilocks** algebraic permutation (`t = 8, d = 7, R_F = 8, R_P = 22`).
//!
//! Parameters, `MDSMat4`, `MATRIX_DIAG_8_GOLDILOCKS`, and Grain-LFSR round constants match
//! IACR ePrint 2023/323 and upstream **Plonky3** (`p3-goldilocks/src/poseidon2.rs`) **bit-for-bit**,
//! verified by unit test `matches_plonky3_goldilocks_poseidon2_width_8_kat`.

use sha2::{Digest, Sha256};
use winterfell::math::{fields::f64::BaseElement, FieldElement};

pub const STATE_WIDTH: usize = 8;
pub const HALF_FULL_ROUNDS: usize = 4; // R_F = 8 (4 initial + 4 terminal)
pub const PARTIAL_ROUNDS: usize = 22;  // R_P = 22
pub const TOTAL_ROUNDS: usize = HALF_FULL_ROUNDS * 2 + PARTIAL_ROUNDS; // 30
pub const MERKLE_DEPTH: usize = 16;
pub const GOLDILOCKS_MODULUS: u64 = 0xffff_ffff_0000_0001;
/// Strict upper bound for confidential amounts (2^56 base units ~ 72B tokens).
pub const MAX_AMOUNT_BITS: usize = 56;
pub const MAX_AMOUNT: u64 = (1u64 << MAX_AMOUNT_BITS) - 1;
/// Strict 52-bit upper bound for canonical asset IDs so `(asset_id << 8) | DOMAIN_NOTE < p`
/// and fits losslessly inside JavaScript IEEE-754 numbers.
pub const MAX_ASSET_ID: u64 = (1u64 << 52) - 1;

pub const DOMAIN_PK: u64 = 1;
pub const DOMAIN_NOTE: u64 = 2;
pub const DOMAIN_NULLIFIER: u64 = 3;
pub const DOMAIN_MERKLE: u64 = 4;

/// Canonical cross-language asset ID derivation shared by Rust, Go, and TypeScript:
/// `uint64_le(SHA-256("zabra/confidential/asset/v1:" || denom)[0..8]) & ((1 << 52) - 1)`.
pub fn derive_asset_id(denom: &str) -> u64 {
    let mut h = Sha256::new();
    h.update(b"zabra/confidential/asset/v1:");
    h.update(denom.as_bytes());
    let d = h.finalize();
    u64::from_le_bytes(d[0..8].try_into().unwrap()) & MAX_ASSET_ID
}

/// Computes the domain-separated lane-0 tag for a confidential note commitment:
/// `(asset_id << 8) | DOMAIN_NOTE`. Always `< 2^60 < GOLDILOCKS_MODULUS`, and low byte
/// is strictly `0x02` so it can never collide with PK (1), nullifier (3), or Merkle (4).
pub fn note_domain_elem(asset_id: u64) -> Result<BaseElement, &'static str> {
    if asset_id > MAX_ASSET_ID {
        return Err("asset_id exceeds 52-bit limit");
    }
    Ok(BaseElement::new((asset_id << 8) | DOMAIN_NOTE))
}

/// Verbatim Plonky3 `MATRIX_DIAG_8_GOLDILOCKS` (IACR ePrint 2023/323, p = 2^64 - 2^32 + 1).
pub const MATRIX_DIAG_8_GOLDILOCKS: [u64; STATE_WIDTH] = [
    0xfffffffeffffffff, // -2
    0x0000000000000001, // 1
    0x0000000000000002, // 2
    0x7fffffff80000001, // 1/2
    0x0000000000000003, // 3
    0x7fffffff80000000, // -1/2
    0xfffffffefffffffe, // -3
    0xfffffffefffffffd, // -4
];

/// Verbatim Plonky3 Grain-LFSR initial external round constants (4 rounds x 8 elements).
pub const RC_EXTERNAL_INITIAL: [[u64; STATE_WIDTH]; HALF_FULL_ROUNDS] = [
    [
        0xdd5743e7f2a5a5d9,
        0xcb3a864e58ada44b,
        0xffa2449ed32f8cdc,
        0x42025f65d6bd13ee,
        0x7889175e25506323,
        0x34b98bb03d24b737,
        0xbdcc535ecc4faa2a,
        0x5b20ad869fc0d033,
    ],
    [
        0xf1dda5b9259dfcb4,
        0x27515210be112d59,
        0x4227d1718c766c3f,
        0x26d333161a5bd794,
        0x49b938957bf4b026,
        0x4a56b5938b213669,
        0x1120426b48c8353d,
        0x6b323c3f10a56cad,
    ],
    [
        0xce57d6245ddca6b2,
        0xb1fc8d402bba1eb1,
        0xb5c5096ca959bd04,
        0x6db55cd306d31f7f,
        0xc49d293a81cb9641,
        0x1ce55a4fe979719f,
        0xa92e60a9d178a4d1,
        0x002cc64973bcfd8c,
    ],
    [
        0xcea721cce82fb11b,
        0xe5b55eb8098ece81,
        0x4e30525c6f1ddd66,
        0x43c6702827070987,
        0xaca68430a7b5762a,
        0x3674238634df9c93,
        0x88cee1c825e33433,
        0xde99ae8d74b57176,
    ],
];

/// Verbatim Plonky3 Grain-LFSR internal round constants (22 partial rounds, lane 0).
pub const RC_INTERNAL: [u64; PARTIAL_ROUNDS] = [
    0x488897d85ff51f56,
    0x1140737ccb162218,
    0xa7eeb9215866ed35,
    0x9bd2976fee49fcc9,
    0xc0c8f0de580a3fcc,
    0x4fb2dae6ee8fc793,
    0x343a89f35f37395b,
    0x223b525a77ca72c8,
    0x56ccb62574aaa918,
    0xc4d507d8027af9ed,
    0xa080673cf0b7e95c,
    0xf0184884eb70dcf8,
    0x044f10b0cb3d5c69,
    0xe9e3f7993938f186,
    0x1b761c80e772f459,
    0x606cec607a1b5fac,
    0x14a0c2e1d45f03cd,
    0x4eace8855398574f,
    0xf905ca7103eff3e6,
    0xf8c8f8d20862c059,
    0xb524fe8bdd678e5a,
    0xfbb7865901a1ec41,
];

/// Verbatim Plonky3 Grain-LFSR terminal external round constants (4 rounds x 8 elements).
pub const RC_EXTERNAL_FINAL: [[u64; STATE_WIDTH]; HALF_FULL_ROUNDS] = [
    [
        0x014ef1197d341346,
        0x9725e20825d07394,
        0xfdb25aef2c5bae3b,
        0xbe5402dc598c971e,
        0x93a5711f04cdca3d,
        0xc45a9a5b2f8fb97b,
        0xfe8946a924933545,
        0x2af997a27369091c,
    ],
    [
        0xaa62c88e0b294011,
        0x058eb9d810ce9f74,
        0xb3cb23eced349ae4,
        0xa3648177a77b4a84,
        0x43153d905992d95d,
        0xf4e2a97cda44aa4b,
        0x5baa2702b908682f,
        0x082923bdf4f750d1,
    ],
    [
        0x98ae09a325893803,
        0xf8a6475077968838,
        0xceb0735bf00b2c5f,
        0x0a1a5d953888e072,
        0x2fcb190489f94475,
        0xb5be06270dec69fc,
        0x739cb934b09acf8b,
        0x537750b75ec7f25b,
    ],
    [
        0xe9dd318bae1f3961,
        0xf7462137299efe1a,
        0xb1f6b8eee9adb940,
        0xbdebcc8a809dfe6b,
        0x40fc1f791b178113,
        0x3ac1c3362d014864,
        0x9a016184bdb8aeba,
        0x95f2394459fbc25e,
    ],
];

#[inline]
pub fn sbox<E: FieldElement<BaseField = BaseElement>>(x: E) -> E {
    let x2 = x * x;
    let x4 = x2 * x2;
    x4 * x2 * x
}

/// Plonky3 `MDSMat4` applied to a 4-element chunk (generic over Base/Extension fields).
#[inline]
pub fn apply_mat4<E: FieldElement<BaseField = BaseElement>>(x: &mut [E; 4]) {
    let t01 = x[0] + x[1];
    let t23 = x[2] + x[3];
    let t0123 = t01 + t23;
    let t01123 = t0123 + x[1];
    let t01233 = t0123 + x[3];
    let two_x0 = x[0] + x[0];
    let two_x2 = x[2] + x[2];
    x[3] = t01233 + two_x0;
    x[1] = t01123 + two_x2;
    x[0] = t01123 + t01;
    x[2] = t01233 + t23;
}

/// External linear layer `M_E = [[2*M4, M4], [M4, 2*M4]]` for width `t = 8`.
#[inline]
pub fn apply_external_linear<E: FieldElement<BaseField = BaseElement>>(
    state: &[E; STATE_WIDTH],
) -> [E; STATE_WIDTH] {
    let mut c0 = [state[0], state[1], state[2], state[3]];
    let mut c1 = [state[4], state[5], state[6], state[7]];
    apply_mat4(&mut c0);
    apply_mat4(&mut c1);
    let mut out = [E::ZERO; STATE_WIDTH];
    for i in 0..4 {
        let sum = c0[i] + c1[i];
        out[i] = c0[i] + sum;
        out[4 + i] = c1[i] + sum;
    }
    out
}

/// Internal linear layer `M_I = J + diag(MATRIX_DIAG_8_GOLDILOCKS)` for width `t = 8`.
#[inline]
pub fn apply_internal_linear<E: FieldElement<BaseField = BaseElement>>(
    state: &[E; STATE_WIDTH],
) -> [E; STATE_WIDTH] {
    let mut sum = E::ZERO;
    for i in 0..STATE_WIDTH {
        sum += state[i];
    }
    let mut out = [E::ZERO; STATE_WIDTH];
    for i in 0..STATE_WIDTH {
        out[i] = sum + E::from(BaseElement::new(MATRIX_DIAG_8_GOLDILOCKS[i])) * state[i];
    }
    out
}

#[inline]
pub fn apply_external_round(
    state: &[BaseElement; STATE_WIDTH],
    rc: &[u64; STATE_WIDTH],
) -> [BaseElement; STATE_WIDTH] {
    let mut s = [BaseElement::ZERO; STATE_WIDTH];
    for i in 0..STATE_WIDTH {
        s[i] = sbox(state[i] + BaseElement::new(rc[i]));
    }
    apply_external_linear(&s)
}

#[inline]
pub fn apply_internal_round(
    state: &[BaseElement; STATE_WIDTH],
    rc: u64,
) -> [BaseElement; STATE_WIDTH] {
    let mut s = *state;
    s[0] = sbox(s[0] + BaseElement::new(rc));
    apply_internal_linear(&s)
}

/// Runs the full 30-round Plonky3 Poseidon2-Goldilocks permutation.
/// When `merkle_domain` is true, adds `DOMAIN_MERKLE` to lane 0 prior to the initial `M_E`.
pub fn poseidon2_permute(
    mut initial: [BaseElement; STATE_WIDTH],
    merkle_domain: bool,
) -> [BaseElement; STATE_WIDTH] {
    if merkle_domain {
        initial[0] += BaseElement::new(DOMAIN_MERKLE);
    }
    let mut state = apply_external_linear(&initial);
    for r in 0..HALF_FULL_ROUNDS {
        state = apply_external_round(&state, &RC_EXTERNAL_INITIAL[r]);
    }
    for r in 0..PARTIAL_ROUNDS {
        state = apply_internal_round(&state, RC_INTERNAL[r]);
    }
    for r in 0..HALF_FULL_ROUNDS {
        state = apply_external_round(&state, &RC_EXTERNAL_FINAL[r]);
    }
    state
}

/// Encodes 4 Goldilocks elements as 32 little-endian bytes.
pub fn digest_to_bytes(d: [BaseElement; 4]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..(i + 1) * 8].copy_from_slice(&d[i].as_int().to_le_bytes());
    }
    out
}

/// Decodes 32 little-endian bytes into 4 canonical Goldilocks elements (`< p`).
pub fn bytes_to_digest(bytes: &[u8; 32]) -> Result<[BaseElement; 4], &'static str> {
    let mut out = [BaseElement::ZERO; 4];
    for i in 0..4 {
        let v = u64::from_le_bytes(bytes[i * 8..(i + 1) * 8].try_into().unwrap());
        if v >= GOLDILOCKS_MODULUS {
            return Err("non-canonical Goldilocks field element in digest");
        }
        out[i] = BaseElement::new(v);
    }
    Ok(out)
}

/// Decodes 16 little-endian bytes into 2 canonical Goldilocks elements (`< p`).
pub fn bytes_to_pair(bytes: &[u8; 16]) -> Result<[BaseElement; 2], &'static str> {
    let a = u64::from_le_bytes(bytes[0..8].try_into().unwrap());
    let b = u64::from_le_bytes(bytes[8..16].try_into().unwrap());
    if a >= GOLDILOCKS_MODULUS || b >= GOLDILOCKS_MODULUS {
        return Err("non-canonical Goldilocks field element in 16-byte secret/blinding");
    }
    Ok([BaseElement::new(a), BaseElement::new(b)])
}

pub fn derive_owner_pk_hash_elems(sk: [BaseElement; 2]) -> [BaseElement; 4] {
    let out = poseidon2_permute(
        [
            BaseElement::new(DOMAIN_PK),
            sk[0],
            sk[1],
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
            BaseElement::ZERO,
        ],
        false,
    );
    [out[0], out[1], out[2], out[3]]
}

pub fn derive_owner_pk_hash(sk16: &[u8; 16]) -> Result<[u8; 32], &'static str> {
    let sk = bytes_to_pair(sk16)?;
    Ok(digest_to_bytes(derive_owner_pk_hash_elems(sk)))
}

pub fn note_commitment_elems(
    asset_id: u64,
    amount: u64,
    blinding: [BaseElement; 2],
    owner_pk_hash: [BaseElement; 4],
) -> Result<[BaseElement; 4], &'static str> {
    if amount > MAX_AMOUNT {
        return Err("amount exceeds 56-bit confidential limit");
    }
    let dom = note_domain_elem(asset_id)?;
    let out = poseidon2_permute(
        [
            dom,
            BaseElement::new(amount),
            blinding[0],
            blinding[1],
            owner_pk_hash[0],
            owner_pk_hash[1],
            owner_pk_hash[2],
            owner_pk_hash[3],
        ],
        false,
    );
    Ok([out[0], out[1], out[2], out[3]])
}

pub fn note_commitment(
    asset_id: u64,
    amount: u64,
    blinding16: &[u8; 16],
    owner_pk_hash32: &[u8; 32],
) -> Result<[u8; 32], &'static str> {
    let blinding = bytes_to_pair(blinding16)?;
    let pk = bytes_to_digest(owner_pk_hash32)?;
    let cm = note_commitment_elems(asset_id, amount, blinding, pk)?;
    Ok(digest_to_bytes(cm))
}

pub fn compute_nullifier_elems(sk: [BaseElement; 2], cm: [BaseElement; 4]) -> [BaseElement; 4] {
    let out = poseidon2_permute(
        [
            BaseElement::new(DOMAIN_NULLIFIER),
            sk[0],
            sk[1],
            BaseElement::ZERO,
            cm[0],
            cm[1],
            cm[2],
            cm[3],
        ],
        false,
    );
    [out[0], out[1], out[2], out[3]]
}

pub fn compute_nullifier(sk16: &[u8; 16], cm32: &[u8; 32]) -> Result<[u8; 32], &'static str> {
    let sk = bytes_to_pair(sk16)?;
    let cm = bytes_to_digest(cm32)?;
    Ok(digest_to_bytes(compute_nullifier_elems(sk, cm)))
}

pub fn merkle_hash_elems(left: [BaseElement; 4], right: [BaseElement; 4]) -> [BaseElement; 4] {
    let out = poseidon2_permute(
        [
            left[0], left[1], left[2], left[3], right[0], right[1], right[2], right[3],
        ],
        true,
    );
    [out[0], out[1], out[2], out[3]]
}

pub fn merkle_hash(left32: &[u8; 32], right32: &[u8; 32]) -> Result<[u8; 32], &'static str> {
    let l = bytes_to_digest(left32)?;
    let r = bytes_to_digest(right32)?;
    Ok(digest_to_bytes(merkle_hash_elems(l, r)))
}

/// Precomputed zero hashes for levels `0..=MERKLE_DEPTH`.
pub fn zero_hashes() -> &'static [[u8; 32]; MERKLE_DEPTH + 1] {
    use std::sync::OnceLock;
    static ZEROS: OnceLock<[[u8; 32]; MERKLE_DEPTH + 1]> = OnceLock::new();
    ZEROS.get_or_init(|| {
        let mut z = [[0u8; 32]; MERKLE_DEPTH + 1];
        for lvl in 0..MERKLE_DEPTH {
            z[lvl + 1] = merkle_hash(&z[lvl], &z[lvl]).expect("zero hash must succeed");
        }
        z
    })
}

pub fn zero_root() -> [u8; 32] {
    zero_hashes()[MERKLE_DEPTH]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies exact bit-for-bit parity with upstream Plonky3 `test_default_goldilocks_poseidon2_width_8`.
    #[test]
    fn matches_plonky3_goldilocks_poseidon2_width_8_kat() {
        let input: [BaseElement; 8] = [0, 1, 2, 3, 4, 5, 6, 7].map(BaseElement::new);
        let expected: [u64; 8] = [
            0x020cf04a1b214d14,
            0x84e14aaaeacaed25,
            0x1ae0f640e81c7457,
            0xa4d204cbaeb0d8a5,
            0x0cf637b627b3a7ff,
            0x788d304d948b486b,
            0x7327133ea1949af4,
            0xf415abb924da395b,
        ];
        let out = poseidon2_permute(input, false);
        let got: [u64; 8] = core::array::from_fn(|i| out[i].as_int());
        assert_eq!(got, expected, "Poseidon2-Goldilocks t=8 must match Plonky3 KAT bit-for-bit");
    }

    #[test]
    fn domain_separation_and_roundtrip() {
        let sk = [7u8; 16];
        let pk = derive_owner_pk_hash(&sk).unwrap();
        let id_uzbr = derive_asset_id("uzbr");
        let id_uusdc = derive_asset_id("uusdc");
        assert_ne!(id_uzbr, id_uusdc);
        assert!(id_uzbr <= MAX_ASSET_ID && id_uusdc <= MAX_ASSET_ID);
        let cm_zbr = note_commitment(id_uzbr, 5_000_000, &[9u8; 16], &pk).unwrap();
        let cm_usdc = note_commitment(id_uusdc, 5_000_000, &[9u8; 16], &pk).unwrap();
        assert_ne!(cm_zbr, cm_usdc, "commitments must differ across assets");
        let nf = compute_nullifier(&sk, &cm_zbr).unwrap();
        assert_ne!(pk, cm_zbr);
        assert_ne!(cm_zbr, nf);
        assert_ne!(merkle_hash(&cm_zbr, &nf).unwrap(), [0u8; 32]);
        assert!(bytes_to_digest(&[0xffu8; 32]).is_err());
        assert!(note_commitment(id_uzbr, MAX_AMOUNT + 1, &[1u8; 16], &pk).is_err());
        assert!(note_commitment(MAX_ASSET_ID + 1, 1, &[1u8; 16], &pk).is_err());
    }
}
