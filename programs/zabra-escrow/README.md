# `zabra-escrow` — Reference Lean-4-Verifiable Zabra Program

Demonstrates Zabra's **Pure-Core + Thin-Adapter** architecture across all three assurance tiers described in [`docs/FORMAL_VERIFICATION.md`](../../docs/FORMAL_VERIFICATION.md):

```text
programs/zabra-escrow/
├── core/                         # Zero-dep, `#![forbid(unsafe_code)]`, Aeneas-friendly Rust state machine
├── contract/                     # Thin CosmWasm adapter delegating 100% of logic to `core/`
└── verification/EscrowSpec.lean  # Complete Lean 4 specification & proofs (zero `sorry`)
```

## Tier 0 — Standard Tests (Works Out of the Box)
```bash
rustup run stable cargo test --manifest-path programs/zabra-escrow/core/Cargo.toml
```

## Tier 1 — Kani Bounded Model Checking
```bash
cargo install --locked kani-verifier && cargo kani setup
cd programs/zabra-escrow/core && cargo kani
```
Checks:
- `verify_fee_split_conserves_value`
- `verify_no_unauthorized_release`
- `verify_terminal_state_immutable`

## Tier 2 — Charon + Aeneas → Lean 4 Kernel Verification
```bash
# Install Lean 4 (via elan) + Charon + Aeneas, then:
charon cargo --manifest-path programs/zabra-escrow/core/Cargo.toml
aeneas -backend lean zabra_escrow_core.llbc
lean programs/zabra-escrow/verification/EscrowSpec.lean
```
Proven theorems (zero `sorry`):
1. `fee_split_conserves_value` — `netRecipient + staker + treasury + burn = amount`
2. `release_requires_authorization` — only `payer` or `arbiter` can release
3. `refund_requires_authorization` — only `recipient` or `arbiter` can refund
4. `terminal_states_immutable` — double-release and double-refund are mathematically impossible
