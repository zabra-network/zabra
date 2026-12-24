# Zabra L1 — Formal Verification & 3-Tier Rust Program Assurance

> **Private. Programmable. Post-Quantum.**  
> Smart contracts on Zabra are **Zabra Programs** written in **Rust**, compiled to deterministic WebAssembly (`wasmvm v3`), and authorized natively with **ML-DSA-65**.

---

## 1. Why Tiered Verification (Instead of Blocking Deployments)

Memory safety in Rust eliminates buffer overflows and use-after-free bugs — it does **not** eliminate economic exploits, broken access control, stuck funds, or logic errors.

At the same time, forcing every developer to write Lean 4 proofs before deploying kills adoption (complex trait objects, `unsafe`, and heavy SDK glue cannot always be extracted directly).

Zabra solves both problems with a **Pure-Core + Thin-Adapter architecture** and a **3-Tier Assurance Ladder**:

| Tier | Tooling | Mathematical Guarantee | Where It Runs | Target Programs |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 0 — Standard** | Rust + `#![forbid(unsafe_code)]` + `overflow-checks = true` + WasmVM | Memory safety, determinism, bounded gas | Compiler / WasmVM | Prototypes, apps, fast iteration |
| **Tier 1 — Bounded Check** | **Kani** (`cargo kani`) | Automated SMT/CBMC proof of **no panics, no overflows, no assertion failures** within bounds | CI (minutes, zero proof writing) | Production dApps & integrations |
| **Tier 2 — Zabra Verified (Lean 4)** | **Charon + Aeneas → Lean 4** | **Kernel-checked mathematical proofs** of business invariants (value conservation, authz, liveness) | Off-chain prover + CI | Vaults, escrows, agent rails, settlement primitives |

---

## 2. The Pure-Core + Thin-Adapter Pattern

Every Zabra Program targeting Tier 1 or Tier 2 separates business logic from CosmWasm/chain I/O:

```text
programs/<program-name>/
├── core/                  # Pure, zero-dependency, Aeneas-friendly Rust state machine
│   ├── Cargo.toml         # #![forbid(unsafe_code)], overflow-checks = true
│   └── src/lib.rs         # transition(state, ctx, msg) -> Result<(new_state, effects), Error>
├── contract/              # Thin CosmWasm I/O adapter
│   ├── Cargo.toml
│   └── src/lib.rs         # Loads storage -> calls core::transition -> saves & emits BankMsg
└── verification/          # Lean 4 spec, extracted model & machine-checked theorems
    └── *Spec.lean         # Zero `sorry` proofs checked by the Lean 4 kernel
```

### Rules for Aeneas/Lean-4-Friendly Rust (`core/`)
- `#![forbid(unsafe_code)]`
- Zero external crate dependencies (no CosmWasm, serde, or async I/O inside `core/`)
- Fixed-size arrays (`[Option<Effect>; N]`) instead of dynamic allocations where practical
- Explicit checked arithmetic (`checked_mul`, `checked_add`, `checked_sub`, `checked_div`)
- Pure, deterministic functions with explicit `TxContext` inputs (no hidden clocks or global state)

---

## 3. Off-Chain Proofs, Zero Validator Overhead

Proof checking **never** slows down Zabra consensus validators:
1. Reproducible build produces the deterministic `.wasm` artifact and its `SHA-256` `code_hash`.
2. **Charon** lowers `core/` Rust MIR into borrow-checked LLBC.
3. **Aeneas** translates LLBC into pure functional **Lean 4** code.
4. Lean 4 checks the theorem file (`EscrowSpec.lean`, etc.) with its tiny trusted kernel — **zero `sorry` allowed**.
5. A Verification Attestation links `(code_hash, lean_proof_hash, theorem_manifest, lean_version, rustc_version)` so wallets, SDKs, AI agents, and auditors can instantly verify whether a deployed Zabra Program carries a machine-checked Tier 2 proof before depositing funds.

---

## 4. Ecosystem Verification Stack (Built for the Vibe-Coding Era)

An AI can hallucinate bugs in Rust and even hallucinate a convincing English audit report — **but an AI cannot trick the Lean 4 kernel.** Zabra packages verification as a 4-part ecosystem resource:

1. **Zabra Verified Blueprints (`programs/`):**
   - [`programs/zabra-escrow/`](../programs/zabra-escrow/README.md) — Milestone/SLA escrow with exact fee conservation & authz proofs (`EscrowSpec.lean`, **Lean 4.37.1 verified, 0 `sorry`**).
   - [`programs/zabra-vault/`](../programs/zabra-vault/README.md) — Rate-limited circuit-breaker vault with guardian pause, owner-only unpause, rolling outflow cap & solvency proofs (`VaultSpec.lean`, **Lean 4.37.1 verified, 0 `sorry`**).
2. **One-Command Runner ([`scripts/zabra_verify.sh`](../scripts/zabra_verify.sh)):**
   ```bash
   ./scripts/zabra_verify.sh programs/zabra-escrow
   ./scripts/zabra_verify.sh programs/zabra-vault
   ```
   Runs: Static Safety Gate (`#![forbid(unsafe_code)]` + `overflow-checks = true`) → Tier 0 (`cargo test`) → Tier 1 (`cargo kani` if installed) → Tier 2 (`lean` kernel check + zero-`sorry` gate) → prints exact `code_hash`, `lean_proof_hash`, and ready-to-broadcast `zabrad tx verifier register-attestation ...`.
3. **On-Chain Program Verification Registry (`chain/x/verifier`):**
   - Stores immutable attestations linking `wasm_code_hash` → `VerificationTier` (`standard` / `kani` / `lean4`), `ProgramCategory` (`custom` / `escrow` / `vault` / `token`), `lean_proof_hash`, proven invariant names, reproducible build URI, `co_signers`, `quorum_reached`, and revocation metadata.
   - **Mandatory Per-Category Invariant Suites:** Rejects any Tier 2 Lean 4 attestation missing required protocol theorems (`escrow`, `vault`, or `token`).
   - **Multi-Verifier Quorum:** Configurable `quorum_threshold` + `authorized_verifiers` allowlist via `x/gov`; independent verifiers co-sign matching `lean_proof_hash` digests via `zabrad tx verifier co-sign` before `quorum_reached` flips to `true`.
   - Pairs directly with `x/kya` (`--require-verified-programs`) and `@zabra/sdk` (`isProgramSafeForAgent`, which rejects unverified, revoked, or below-quorum attestations).
4. **Hardened Adapter & Runtime Defense-in-Depth:**
   - Pure cores use full **256-bit `AccountId([u8; 32])`** (zero 64-bit collision risk), and `zabra-escrow/contract` hashes canonicalized addresses with **SHA-256** and enforces strict single-denom `info.funds` validation.
   - `scripts/zabra_verify.sh` automatically rejects weak 64-bit address hashes in `contract/` and auto-discovers verified `theorem` declarations from Lean 4.
   - Blueprints like `zabra-vault` bake in rolling outflow rate caps and emergency guardian pause switches to limit blast radius.
