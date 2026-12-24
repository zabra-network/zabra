//! Panic-safe C ABI for Go CGO verification in `chain/pkg/starkverifier`.

use crate::{
    air::verify_transfer_bytes,
    hash::{derive_asset_id, merkle_hash, note_commitment, zero_root},
};
use std::{panic::catch_unwind, slice, str};

#[no_mangle]
pub extern "C" fn zabra_stark_asset_id(denom: *const u8, denom_len: usize) -> u64 {
    catch_unwind(|| {
        if denom.is_null() || denom_len == 0 {
            return derive_asset_id("uzbr");
        }
        let bz = unsafe { slice::from_raw_parts(denom, denom_len) };
        match str::from_utf8(bz) {
            Ok(s) => derive_asset_id(s),
            Err(_) => u64::MAX,
        }
    })
    .unwrap_or(u64::MAX)
}

#[no_mangle]
pub extern "C" fn zabra_stark_note_commitment(
    asset_id: u64,
    amount: u64,
    blinding16: *const u8,
    owner_pk_hash32: *const u8,
    out32: *mut u8,
) -> i32 {
    catch_unwind(|| {
        if blinding16.is_null() || owner_pk_hash32.is_null() || out32.is_null() {
            return -1;
        }
        let b: [u8; 16] = unsafe { slice::from_raw_parts(blinding16, 16) }
            .try_into()
            .unwrap();
        let pk: [u8; 32] = unsafe { slice::from_raw_parts(owner_pk_hash32, 32) }
            .try_into()
            .unwrap();
        match note_commitment(asset_id, amount, &b, &pk) {
            Ok(cm) => {
                unsafe { std::ptr::copy_nonoverlapping(cm.as_ptr(), out32, 32) };
                0
            }
            Err(_) => -2,
        }
    })
    .unwrap_or(-99)
}

#[no_mangle]
pub extern "C" fn zabra_stark_merkle_hash(
    left32: *const u8,
    right32: *const u8,
    out32: *mut u8,
) -> i32 {
    catch_unwind(|| {
        if left32.is_null() || right32.is_null() || out32.is_null() {
            return -1;
        }
        let l: [u8; 32] = unsafe { slice::from_raw_parts(left32, 32) }.try_into().unwrap();
        let r: [u8; 32] = unsafe { slice::from_raw_parts(right32, 32) }.try_into().unwrap();
        match merkle_hash(&l, &r) {
            Ok(h) => {
                unsafe { std::ptr::copy_nonoverlapping(h.as_ptr(), out32, 32) };
                0
            }
            Err(_) => -2,
        }
    })
    .unwrap_or(-99)
}

#[no_mangle]
pub extern "C" fn zabra_stark_zero_root(out32: *mut u8) -> i32 {
    catch_unwind(|| {
        if out32.is_null() {
            return -1;
        }
        let r = zero_root();
        unsafe { std::ptr::copy_nonoverlapping(r.as_ptr(), out32, 32) };
        0
    })
    .unwrap_or(-99)
}

#[no_mangle]
pub extern "C" fn zabra_stark_verify_transfer(
    pub144: *const u8,
    pub_len: usize,
    proof: *const u8,
    proof_len: usize,
) -> i32 {
    catch_unwind(|| {
        if pub144.is_null() || proof.is_null() {
            return -1;
        }
        let pub_slice = unsafe { slice::from_raw_parts(pub144, pub_len) };
        let proof_slice = unsafe { slice::from_raw_parts(proof, proof_len) };
        match verify_transfer_bytes(pub_slice, proof_slice) {
            Ok(()) => 0,
            Err(_) => -3,
        }
    })
    .unwrap_or(-99)
}
