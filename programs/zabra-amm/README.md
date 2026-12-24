# zabra-amm — Upgradeable Lean-4-Verified Multi-Pool DEX

Canonical constant-product (`x * y = k`) AMM for native Zabra `x/bank` denominations (`uzbr`, `uusdc`, `factory/<creator>/<subdenom>`).

- **Pure Core (`core/src/lib.rs`):** `#![forbid(unsafe_code)]`, overflow-safe 256-bit `mul_div_u128`, `MINIMUM_LIQUIDITY = 1_000` inflation guard, capped fees (`lp <= 100 bps`, `protocol <= 50 bps`).
- **Lean 4 Proofs (`verification/AmmSpec.lean`):** 4 zero-`sorry` theorems (`swap_preserves_k_invariant`, `swap_output_strictly_bounded`, `remove_liquidity_conserves_solvency`, `protocol_fee_never_exceeds_input`).
- **CosmWasm Adapter (`contract/src/lib.rs`):** Singleton multi-pool manager with `migrate` entry point for zero-downtime upgrades to StableSwap, concentrated liquidity, or CLOB + routing.
