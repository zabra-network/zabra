# Zabra L1

**Private. Programmable. Post-Quantum.**

A high-performance, day-one post-quantum, compliant-privacy Layer-1 blockchain for verifiable Rust Programs, AI Agent Commerce (KYA), Selective-Disclosure Identity, and Confidential Global Settlement.

Built on **Cosmos SDK v0.55.2 + CometBFT v0.40.1 + CosmWasm (`wasmvm v3`)** for ultra-low maintenance, Block-STM parallel execution, and **100% NIST Post-Quantum Cryptography from Block 0**:
- **ML-DSA-65 (FIPS 204)** for validator consensus and all user/agent accounts.
- **ML-KEM-768 (FIPS 203) + AES-256-GCM** (Go stdlib `crypto/mlkem`) for encrypted receipts, credentials, and **voluntary disclosure viewing keys**.
- **Zabra Programs** (CosmWasm smart contracts written in Rust, exposed under `zabrad tx program` / `zabrad query program`, backed by our **3-Tier Rust / Kani / Lean 4 Verification Architecture**).
- **Day-One Confidential Transfers (`x/confidential` + `crypto/zabra-stark`)** — Post-quantum Shielded Note Pool using **Winterfell 0.13.1** Goldilocks + BLAKE3 FRI STARKs (zero trusted setup), **Hard Turnstile**, **Rolling-Window Outflow Circuit Breaker**, **Per-Block Supply Conservation Audit**, and **ML-KEM-768 viewing keys**.

---

## Documentation

- [**Architecture Specification**](docs/ARCHITECTURE.md) — Thesis, 4-layer stack, PQ + compliant privacy design, byte-budget analysis, native modules vs. Zabra Programs, 50-year longevity.
- [**Tokenomics & Fee Model**](docs/TOKENOMICS.md) — `ZBR` supply, vesting, disinflationary emission curve, **0.5% settlement fee split** (50% stakers / 30% treasury / 20% burn), and worked GMV scenarios.
- [**Validators & Decentralization**](docs/VALIDATORS_AND_DECENTRALIZATION.md) — DPoS consensus, Nakamoto coefficient roadmap (21 → 50 → 100), slashing rules, hardware specs (\$60–\$250/mo), and earnings math.
- [**Formal Verification (Rust → Kani → Lean 4)**](docs/FORMAL_VERIFICATION.md) — Pure-Core + Thin-Adapter pattern, 3-tier assurance ladder, and zero-overhead on-chain Verification Attestations.
- [**Cryptographic Specification**](docs/CRYPTO_SPEC.md) — Audit-ready spec for ML-DSA-65, ML-KEM-768, Plonky3 Poseidon2-Goldilocks, multi-denom `asset_id` domain separation, and 128-row ZK-blinded Winterfell STARKs.
- [**Devnet Builder Quickstart**](docs/DEVNET_QUICKSTART.md) — 10-minute guide: Browser Playground, Dual-Asset Faucet, `@zabra/sdk`, and Lean-4-verified Rust program deployment.
- [**Post-Quantum Wallet Strategy**](docs/WALLET_STRATEGY.md) — 3-layer wallet distribution (Isolated-Origin `wallet.zabra.com` → `@zabra/snap` MetaMask Snap → Native Wallet & Privy/Turnkey adapters).
- [**Native Stablecoin Issuer (`x/issuer`)**](docs/STABLECOIN_ISSUER.md) — Licensed USD issuer & testnet relayer architecture (`uzbr`-protected, supply-capped, non-confiscatory burn, scoped `SendRestrictionFn`).
- [**Protective Governance (`GovernanceGuardDecorator`)**](docs/GOVERNANCE.md) — 4-layer constitutional bounds, pause-only Guardians, `authz` anti-bypass guard, and decentralization roadmap.
- [**First-Party Infrastructure Strategy**](docs/INFRASTRUCTURE_PRODUCTS.md) — Non-monopolistic commercial suite (`rpc.zabra.com`, `explorer.zabra.com`, `wallet.zabra.com` Paymaster, `verify.zabra.com`, `studio.zabra.com`, `swap.zabra.com`).
- [**Asset & DEX Architecture**](docs/ASSET_AND_DEX_ARCHITECTURE.md) — Native `x/tokenfactory`, Lean-4-verified `zabra-nft` & upgradeable `zabra-amm` DEX, liquidity sources, and v1 → v3 roadmap.
- [**Stress-Testing & Benchmarks**](docs/BENCHMARKING.md) — `zabra_bench.ts` harness, byte-budget ceilings, and real 4-node baseline measurements.
- [**Devnet Deployment Kit**](deploy/devnet/README.md) — 4 isolated validators + public RPC sentry + RPC Cloud Gateway + Caddy TLS/CORS + Faucet + Playground + Explorer + Watchtower.
- [**Public Testnet Join Kit**](deploy/testnet/README.md) — 1-command ML-DSA-65 validator/full-node onboarding script (`join_testnet.sh`).
- [**Security Policy & Disclosure**](SECURITY.md) — Responsible disclosure (`security@zabra.com`), response SLAs, bounty tiers, and Turnstile emergency playbook.
- [**Contributing Guide**](CONTRIBUTING.md) · [**Code of Conduct**](CODE_OF_CONDUCT.md) · [**Apache-2.0 License**](LICENSE) · [**ZIPs**](zips/README.md) · [**Starter Examples**](examples/README.md)
- [**Starter Verifiable Program (`zabra-escrow`)**](programs/zabra-escrow/README.md) — Aeneas-friendly pure Rust core + CosmWasm adapter + `sorry`-free Lean 4 theorems.
- [**Validator Operator Kit**](deploy/validator/README.md) — Docker Compose, systemd unit, pruning, sentry separation, and consensus key rotation.

---

## Repository Layout

```text
.
├── docs/                       # Architecture, tokenomics, and validator specs
├── crypto/
│   ├── zabra-stark/            # Winterfell 0.13.1 Goldilocks + BLAKE3 FRI STARK prover/verifier (staticlib + CLI)
│   └── zabra-stark-wasm/       # Zero-dependency 604 KB WebAssembly STARK prover/verifier (Browser & Node.js)
├── chain/                      # Zabra L1 Go codebase (zabrad)
│   ├── app/                    # Cosmos SDK v0.55.2 + CometBFT v0.40.1 + wasmd v0.80.0 + Block-STM
│   ├── cmd/zabrad/             # CLI binary (PQ defaults + `program` command aliases)
│   ├── pkg/pqprivacy/          # ML-KEM-768 + AES-256-GCM envelope & voluntary disclosure library
│   ├── pkg/starkverifier/      # CGO bridge to libzabra_stark.a
│   └── x/
│       ├── kya/                # Know Your Agent: principal identity, KEM keys, spend caps & kill switch
│       ├── disclosure/         # Encrypted envelope commitments & auditor view-key grants/revocations
│       ├── settlement/         # Agent-aware private-receipt settlement, escrows & 0.5% fee router
│       ├── verifier/           # On-chain Program Verification Registry (code_hash -> Tier 0/1/2 + Lean hash)
│       └── confidential/       # Shielded Note Pool, Turnstile, outflow breaker & per-block supply audit
├── programs/
│   ├── zabra-escrow/           # Lean-4-verified escrow blueprint (core + Wasm contract + EscrowSpec.lean)
│   ├── zabra-vault/            # Lean-4-verified circuit-breaker vault blueprint (core + Wasm contract + VaultSpec.lean)
│   ├── zabra-token/            # Lean-4-verified fungible token blueprint (core + Wasm contract + TokenSpec.lean)
│   └── zabra-confidential/     # Lean-4-verified Turnstile & supply conservation spec (ConfidentialPoolSpec.lean)
├── sdk/                        # @zabra/sdk (+ ML-DSA-65 TxRaw wallet, ML-KEM-768 memos, WASM STARK prover & watchtower)
├── deploy/
│   ├── devnet/                 # Public Devnet Docker Compose, Caddyfile & init script
│   ├── testnet/                # Public Testnet validator join kit (`join_testnet.sh`)
│   └── validator/              # Production validator Docker Compose, systemd & runbook
├── web/                        # Landing page, Playground, Explorer, Studio (`studio.html`), Swap (`swap.html`) & isolated `wallet.html`
├── examples/                   # 3 runnable `@zabra/sdk` starter scripts (Private USD, AI Agent KYA, Token+AMM)
├── zips/                       # Zabra Improvement Proposals (Core, Standards, Verification)
├── snap/                       # @zabra/snap MetaMask Snap scaffold
├── scripts/                    # Localnet E2E, Faucet, RPC Gateway (`zabra_rpc_gateway.ts`), Watchtower & Bench
├── SECURITY.md                 # Disclosure policy, bounty tiers & incident playbook
├── Dockerfile                  # Multi-stage Linux validator build
├── docker-compose.yml          # 4-validator Docker localnet
└── Makefile                    # Unified build, test, SDK & localnet commands
```

---

## Quickstart

### Prerequisites
- Go **1.26+** (tested with Go 1.27.5 on macOS arm64) and C compiler (`clang`/`gcc`) for `libwasmvm` CGO.
- Node.js **20+** for `@zabra/sdk`.
- Rust (`wasm32-unknown-unknown` target) and **Binaryen** (`wasm-opt`, e.g., `brew install binaryen`) to compile and lower CosmWasm Zabra Programs (`make build-programs`) to Wasm MVP when using modern Rust.

### Build, Test & Run Live 4-Node Post-Quantum Localnet

```bash
# 1. Build zabrad binary (outputs ./build/zabrad)
make build

# 2. Run Go unit tests (pqprivacy, x/kya, x/disclosure, x/settlement)
make test

# 3. Run Rust pure-core verification unit tests (zabra-escrow)
make program-test

# 4. Typecheck, build, and test @zabra/sdk (incl. ML-DSA-65 & ML-KEM-768)
make sdk-check

# 5. Verify bidirectional Go <-> TypeScript ML-KEM-768 wire-format interop
make interop-test

# 6. Build the 604 KB Browser/Node WebAssembly STARK prover
make build-stark-wasm

# 7. Boot 4 live ML-DSA-65 + Block-STM validators and run 16 E2E assertions
#    (incl. zabra-escrow/vault/token Wasm, multi-denom uusdc settlement + buyback pool,
#     isolated private USD STARKs, x/issuer compliance, @zabra/sdk & Watchtower)
make localnet-test

# 8. Initialize Public Devnet config + Faucet + Browser Playground
make devnet-init
make faucet
make playground
```

### Manual Localnet Control

```bash
make localnet-start   # Launches 4 ML-DSA-65 validators in .localnet/
make localnet-stop    # Cleanly stops all 4 validators
```
