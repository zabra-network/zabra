# zabra-nft — Canonical Lean-4-Verified NFT Program

Metaplex-Core-style minimal digital object standard for Zabra L1 (`zabra-nft`), with optional **ML-KEM-768 encrypted private metadata** (licenses, tickets, RWA deeds, memberships).

- **Pure Core (`core/src/lib.rs`):** `#![forbid(unsafe_code)]` Rust state transitions (`mint_nft`, `transfer_nft`, `burn_nft`, `lock_minting`).
- **Lean 4 Proofs (`verification/NftSpec.lean`):** 4 zero-`sorry` theorems (`mint_unique_and_bounded`, `transfer_preserves_supply_and_requires_owner`, `burn_decreases_supply_and_requires_owner`, `mint_then_burn_roundtrip`).
- **CosmWasm Adapter (`contract/src/lib.rs`):** Thin upgradeable adapter with `migrate` entry point.
