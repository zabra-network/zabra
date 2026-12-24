# Contributing to Zabra L1

Thank you for helping build Zabra — a private, programmable, post-quantum Layer-1.

> **Security vulnerabilities:** Do **not** open a public issue or PR. Follow [`SECURITY.md`](SECURITY.md) and email `security@zabra.com`.

---

## Prerequisites

- **Go:** `1.26+` (tested with `1.27.5`) + C compiler (`clang`/`gcc`) for `libwasmvm` CGO
- **Rust:** `stable` with `wasm32-unknown-unknown` target
- **Binaryen:** `wasm-opt` (e.g. `brew install binaryen`)
- **Node.js:** `20+` (for `@zabra/sdk`, examples, RPC gateway, Watchtower)
- **Lean 4 (optional for local proof checking):** `v4.37.1` via `elan` (also enforced in CI)

---

## Repository Map

| Path | What Lives Here |
| :--- | :--- |
| `chain/` | Zabra L1 Go chain (`zabrad`), 7 native modules (`kya`, `disclosure`, `settlement`, `verifier`, `confidential`, `issuer`, `tokenfactory`), `GovernanceGuardDecorator` |
| `crypto/` | `zabra-stark` (Winterfell + Plonky3 Poseidon2 FRI STARKs) & `zabra-stark-wasm` (604 KB browser/Node prover) |
| `programs/` | Pure-core + thin-adapter CosmWasm blueprints with Lean 4 proofs (`escrow`, `vault`, `token`, `nft`, `amm`, `confidential`) |
| `sdk/` | `@zabra/sdk` TypeScript SDK (ML-DSA-65, ML-KEM-768, WASM STARK, Passkey & isolated wallet) |
| `snap/` | `@zabra/snap` MetaMask Snap scaffold |
| `web/` | Landing page, Playground, Explorer, Studio, Swap & isolated `wallet.html` |
| `examples/` | Runnable `@zabra/sdk` starter scripts |
| `zips/` | Zabra Improvement Proposals (standards & protocol changes) |

---

## Local Verification Checklist

Run the checks relevant to your change before opening a PR:

```bash
# Rust STARK engine + Go chain tests + zabrad binary
make build
cd chain && CGO_ENABLED=1 go test ./...

# Pure-core Rust program tests + Wasm builds + Lean 4 proofs
make program-test
make build-programs
make verify-programs

# SDK typecheck, build, and tests
make sdk-check

# Full 4-node live ML-DSA-65 E2E suite (18 checks)
make localnet-test
```

---

## Pull Request Guidelines

1. **Keep PRs focused:** One logical change per PR. Include tests covering new behavior or bug fixes.
2. **Formal-verification invariants:**
   - Pure-core Rust crates (`programs/*/core/`) must keep `#![forbid(unsafe_code)]`.
   - Lean 4 proofs (`programs/*/verification/*.lean`) must compile with **zero errors, zero warnings, and zero `sorry`**.
3. **Protocol safety bounds:** Do not weaken `GovernanceGuardDecorator` (`chain/app/gov_guard.go`), remove `uzbr` protection in `x/issuer` / `x/tokenfactory`, or grant `Minter`/`Burner` permissions to `x/confidential`.
4. **Docs stay in sync:** Update the relevant file in `docs/` or `README.md` if you change CLI flags, REST routes, proto schemas, or module behavior.
5. **Licensing:** By submitting a contribution, you agree that it is licensed under the project's **Apache-2.0** [`LICENSE`](LICENSE).
