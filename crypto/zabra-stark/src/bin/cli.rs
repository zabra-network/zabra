//! CLI prover/verifier tool (`zabra-stark-cli`) for wallets, SDKs, and E2E tests.

use serde::{Deserialize, Serialize};
use std::{
    env,
    io::{self, Read},
    time::Instant,
};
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
    prove_ms: u128,
}

fn decode_fixed<const N: usize>(label: &str, h: &str) -> [u8; N] {
    let s = h.strip_prefix("0x").unwrap_or(h);
    let bz = hex::decode(s).unwrap_or_else(|e| panic!("invalid hex for {label}: {e}"));
    bz.try_into()
        .unwrap_or_else(|_| panic!("{label} must be exactly {N} bytes"))
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: zabra-stark-cli <asset-id|derive-pk|commitment|prove|verify> ...");
        std::process::exit(2);
    }
    match args[1].as_str() {
        "asset-id" => {
            if args.len() != 3 {
                eprintln!("usage: zabra-stark-cli asset-id <denom>");
                std::process::exit(2);
            }
            let id = derive_asset_id(&args[2]);
            println!("{}", serde_json::json!({ "denom": args[2], "asset_id": id }));
        }
        "derive-pk" => {
            if args.len() != 3 {
                eprintln!("usage: zabra-stark-cli derive-pk <sk_hex_16b>");
                std::process::exit(2);
            }
            let sk = decode_fixed::<16>("sk_hex", &args[2]);
            let pk = derive_owner_pk_hash(&sk).expect("derive-pk failed");
            println!("{}", serde_json::json!({ "owner_pk_hash_hex": hex::encode(pk) }));
        }
        "commitment" => {
            if args.len() != 5 && args.len() != 6 {
                eprintln!("usage: zabra-stark-cli commitment <amount> <blinding_hex_16b> <owner_pk_hash_hex_32b> [denom]");
                std::process::exit(2);
            }
            let amount: u64 = args[2].parse().expect("invalid amount");
            let b = decode_fixed::<16>("blinding_hex", &args[3]);
            let pk = decode_fixed::<32>("owner_pk_hash_hex", &args[4]);
            let denom = args.get(5).map(|s| s.as_str()).unwrap_or("uzbr");
            let asset_id = derive_asset_id(denom);
            let cm = note_commitment(asset_id, amount, &b, &pk).expect("commitment failed");
            println!("{}", serde_json::json!({ "commitment_hex": hex::encode(cm), "asset_id": asset_id }));
        }
        "prove" => {
            let mut buf = String::new();
            io::stdin().read_to_string(&mut buf).expect("read stdin");
            let inp: ProveInput = serde_json::from_str(&buf).expect("invalid prove JSON");
            if inp.merkle_path.len() != MERKLE_DEPTH {
                panic!("merkle_path must have {MERKLE_DEPTH} siblings");
            }
            let mut path = [[0u8; 32]; MERKLE_DEPTH];
            for (i, s) in inp.merkle_path.iter().enumerate() {
                path[i] = decode_fixed::<32>("merkle_path", s);
            }
            let resolved_asset_id = inp
                .asset_id
                .unwrap_or_else(|| derive_asset_id(inp.denom.as_deref().unwrap_or("uzbr")));
            let w = TransferWitness {
                sk16: decode_fixed::<16>("sk_hex", &inp.sk_hex),
                amount_in: inp.amount_in,
                blinding_in16: decode_fixed::<16>("blinding_in_hex", &inp.blinding_in_hex),
                merkle_path: path,
                leaf_index: inp.leaf_index,
                amount_out1: inp.amount_out1,
                blinding_out1_16: decode_fixed::<16>("blinding_out1_hex", &inp.blinding_out1_hex),
                recipient1_pk_hash32: decode_fixed::<32>(
                    "recipient1_pk_hash_hex",
                    &inp.recipient1_pk_hash_hex,
                ),
                amount_out2: inp.amount_out2,
                blinding_out2_16: decode_fixed::<16>("blinding_out2_hex", &inp.blinding_out2_hex),
                recipient2_pk_hash32: decode_fixed::<32>(
                    "recipient2_pk_hash_hex",
                    &inp.recipient2_pk_hash_hex,
                ),
                public_unshield: inp.public_unshield,
                asset_id: resolved_asset_id,
                blinding_seed: inp
                    .blinding_seed_hex
                    .as_deref()
                    .map(|s| decode_fixed::<32>("blinding_seed_hex", s)),
            };
            let t0 = Instant::now();
            let (pub_inputs, proof_bytes) = prove_transfer(&w).expect("prove failed");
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
                prove_ms: t0.elapsed().as_millis(),
            };
            println!("{}", serde_json::to_string(&out).unwrap());
        }
        "verify" => {
            if args.len() != 4 {
                eprintln!("usage: zabra-stark-cli verify <pub_hex_144b> <proof_hex>");
                std::process::exit(2);
            }
            let pub_bz = hex::decode(args[2].strip_prefix("0x").unwrap_or(&args[2])).expect("bad pub hex");
            let proof_bz = hex::decode(args[3].strip_prefix("0x").unwrap_or(&args[3])).expect("bad proof hex");
            match verify_transfer_bytes(&pub_bz, &proof_bz) {
                Ok(()) => println!("{}", serde_json::json!({ "valid": true })),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }
        other => {
            eprintln!("unknown subcommand: {other}");
            std::process::exit(2);
        }
    }
}
