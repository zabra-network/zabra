//! Raw linear-memory WebAssembly exports for `ZabraStarkWasm` (Browser & Node.js).
//!
//! Zero `wasm-bindgen-cli` dependency: loads directly via `WebAssembly.instantiate`.

use serde::{Deserialize, Serialize};
use std::{alloc::{alloc, dealloc, Layout}, slice};
use zabra_stark::{
    air::{prove_transfer, verify_transfer_bytes, TransferWitness},
    hash::{derive_asset_id, derive_owner_pk_hash, digest_to_bytes, note_commitment, MERKLE_DEPTH},
};

#[derive(Deserialize)]
struct ProveInput {
    sk_hex: String,
    amount_in: u64,
    blinding_in_hex: String,
    merkle_path: Vec<String>,
    leaf_index: u64,
    amount_out1: u64,
    blinding_out1_hex: String,
    recipient1_pk_hash_hex: String,
    amount_out2: u64,
    blinding_out2_hex: String,
    recipient2_pk_hash_hex: String,
    public_unshield: u64,
    #[serde(default)]
    denom: Option<String>,
    #[serde(default)]
    asset_id: Option<u64>,
    #[serde(default)]
    blinding_seed_hex: Option<String>,
}

#[derive(Serialize)]
struct ProveOutput {
    merkle_root_hex: String,
    nullifier_hex: String,
    cm_out1_hex: String,
    cm_out2_hex: String,
    public_unshield: u64,
    asset_id: u64,
    pub_inputs_hex: String,
    proof_hex: String,
    proof_bytes: usize,
}

fn decode_fixed<const N: usize>(h: &str) -> Result<[u8; N], &'static str> {
    let s = h.strip_prefix("0x").or_else(|| h.strip_prefix("0X")).unwrap_or(h);
    let bz = hex::decode(s).map_err(|_| "invalid hex string")?;
    bz.try_into().map_err(|_| "unexpected hex byte length")
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(len, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        unsafe { dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn wasm_derive_pk(sk_ptr: *const u8, sk_len: usize, out32: *mut u8) -> i32 {
    if sk_ptr.is_null() || out32.is_null() || sk_len != 16 {
        return -1;
    }
    let sk: [u8; 16] = match unsafe { slice::from_raw_parts(sk_ptr, sk_len) }.try_into() {
        Ok(v) => v,
        Err(_) => return -1,
    };
    match derive_owner_pk_hash(&sk) {
        Ok(pk) => {
            unsafe { std::ptr::copy_nonoverlapping(pk.as_ptr(), out32, 32) };
            0
        }
        Err(_) => -2,
    }
}

#[no_mangle]
pub extern "C" fn wasm_asset_id(denom_ptr: *const u8, denom_len: usize) -> u64 {
    if denom_ptr.is_null() || denom_len == 0 {
        return derive_asset_id("uzbr");
    }
    let bz = unsafe { slice::from_raw_parts(denom_ptr, denom_len) };
    match std::str::from_utf8(bz) {
        Ok(s) => derive_asset_id(s),
        Err(_) => u64::MAX,
    }
}

#[no_mangle]
pub extern "C" fn wasm_note_commitment(
    asset_id: u64,
    amount: u64,
    blinding_ptr: *const u8,
    pk_ptr: *const u8,
    out32: *mut u8,
) -> i32 {
    if blinding_ptr.is_null() || pk_ptr.is_null() || out32.is_null() {
        return -1;
    }
    let b: [u8; 16] = unsafe { slice::from_raw_parts(blinding_ptr, 16) }.try_into().unwrap();
    let pk: [u8; 32] = unsafe { slice::from_raw_parts(pk_ptr, 32) }.try_into().unwrap();
    match note_commitment(asset_id, amount, &b, &pk) {
        Ok(cm) => {
            unsafe { std::ptr::copy_nonoverlapping(cm.as_ptr(), out32, 32) };
            0
        }
        Err(_) => -2,
    }
}

#[no_mangle]
pub extern "C" fn wasm_prove_transfer_json(
    req_ptr: *const u8,
    req_len: usize,
    out_ptr_slot: *mut u32,
    out_len_slot: *mut u32,
) -> i32 {
    if req_ptr.is_null() || out_ptr_slot.is_null() || out_len_slot.is_null() {
        return -1;
    }
    let req_bytes = unsafe { slice::from_raw_parts(req_ptr, req_len) };
    let inp: ProveInput = match serde_json::from_slice(req_bytes) {
        Ok(v) => v,
        Err(_) => return -2,
    };
    if inp.merkle_path.len() != MERKLE_DEPTH {
        return -3;
    }
    let mut path = [[0u8; 32]; MERKLE_DEPTH];
    for (i, s) in inp.merkle_path.iter().enumerate() {
        match decode_fixed::<32>(s) {
            Ok(d) => path[i] = d,
            Err(_) => return -3,
        }
    }
    let resolved_asset_id = inp
        .asset_id
        .unwrap_or_else(|| derive_asset_id(inp.denom.as_deref().unwrap_or("uzbr")));
    let witness = TransferWitness {
        sk16: match decode_fixed::<16>(&inp.sk_hex) { Ok(v) => v, Err(_) => return -4 },
        amount_in: inp.amount_in,
        blinding_in16: match decode_fixed::<16>(&inp.blinding_in_hex) { Ok(v) => v, Err(_) => return -4 },
        merkle_path: path,
        leaf_index: inp.leaf_index,
        amount_out1: inp.amount_out1,
        blinding_out1_16: match decode_fixed::<16>(&inp.blinding_out1_hex) { Ok(v) => v, Err(_) => return -4 },
        recipient1_pk_hash32: match decode_fixed::<32>(&inp.recipient1_pk_hash_hex) { Ok(v) => v, Err(_) => return -4 },
        amount_out2: inp.amount_out2,
        blinding_out2_16: match decode_fixed::<16>(&inp.blinding_out2_hex) { Ok(v) => v, Err(_) => return -4 },
        recipient2_pk_hash32: match decode_fixed::<32>(&inp.recipient2_pk_hash_hex) { Ok(v) => v, Err(_) => return -4 },
        public_unshield: inp.public_unshield,
        asset_id: resolved_asset_id,
        blinding_seed: match inp.blinding_seed_hex.as_deref() {
            Some(s) => match decode_fixed::<32>(s) { Ok(v) => Some(v), Err(_) => return -4 },
            None => None,
        },
    };
    let (pub_inputs, proof_bytes) = match prove_transfer(&witness) {
        Ok(v) => v,
        Err(_) => return -5,
    };
    let out = ProveOutput {
        merkle_root_hex: hex::encode(digest_to_bytes(pub_inputs.merkle_root)),
        nullifier_hex: hex::encode(digest_to_bytes(pub_inputs.nullifier)),
        cm_out1_hex: hex::encode(digest_to_bytes(pub_inputs.cm_out1)),
        cm_out2_hex: hex::encode(digest_to_bytes(pub_inputs.cm_out2)),
        public_unshield: pub_inputs.public_unshield.as_int(),
        asset_id: pub_inputs.asset_id.as_int(),
        pub_inputs_hex: hex::encode(pub_inputs.to_bytes()),
        proof_bytes: proof_bytes.len(),
        proof_hex: hex::encode(proof_bytes),
    };
    let json_bytes = match serde_json::to_vec(&out) {
        Ok(v) => v,
        Err(_) => return -6,
    };
    let buf_ptr = wasm_alloc(json_bytes.len());
    if buf_ptr.is_null() {
        return -7;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(json_bytes.as_ptr(), buf_ptr, json_bytes.len());
        *out_ptr_slot = buf_ptr as u32;
        *out_len_slot = json_bytes.len() as u32;
    }
    0
}

#[no_mangle]
pub extern "C" fn wasm_verify_transfer(
    pub_ptr: *const u8,
    pub_len: usize,
    proof_ptr: *const u8,
    proof_len: usize,
) -> i32 {
    if pub_ptr.is_null() || proof_ptr.is_null() {
        return -1;
    }
    let pub_slice = unsafe { slice::from_raw_parts(pub_ptr, pub_len) };
    let proof_slice = unsafe { slice::from_raw_parts(proof_ptr, proof_len) };
    match verify_transfer_bytes(pub_slice, proof_slice) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}
