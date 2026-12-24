# Zabra L1 — Technical Architecture Specification

> **Private. Programmable. Post-Quantum.**  
> High-Performance, Day-One Post-Quantum, Compliant-Privacy Layer-1 for Verifiable Rust Programs, AI Agent Commerce, Selective-Disclosure Identity, and Confidential Global Settlement.

---

## 1. Thesis & Product Positioning

Decentralized finance (DeFi) is largely solved. The next decade of non-speculative blockchain demand is the **machine and digital-services economy**: autonomous AI agents buying APIs, compute, data, and software at high frequency; humans proving identity without leaking personal data; and businesses/creators settling payments globally without exposing vendor graphs or payroll on a public ledger.

Three forces make a purpose-built Layer-1 necessary:

1. **Web2 rails break at machine speed.** Credit cards and ACH assume human intent, high per-tx minimums (\$0.30 + 2.9%), slow settlement, and chargebacks. Autonomous agents making thousands of sub-cent API calls per hour cannot use them.
2. **Transparent public ledgers break real commerce.** If a company runs AI agents, pays contractors, or purchases SaaS/data feeds on Solana or Ethereum, every competitor can scrape its entire vendor graph, pricing, and operating cadence in real time.
3. **Classical privacy chains expire under "Harvest Now, Decrypt Later."** Groth16/Plonk SNARKs and elliptic-curve encryption (X25519, secp256k1, Ed25519) are vulnerable to Shor's algorithm. Adversaries can archive encrypted ledger payloads today and decrypt every private invoice, identity credential, and agent workflow once fault-tolerant quantum computers mature.

**Zabra** solves all three from Block 0 with **zero exotic R&D overhead**:

- **Consensus & Account Signatures:** NIST **ML-DSA-65 (FIPS 204)** enforced from genesis.
- **Confidential Payloads & Voluntary Disclosure:** NIST **ML-KEM-768 (FIPS 203) + AES-256-GCM** using Go's standard library (`crypto/mlkem`, `crypto/aes`, `crypto/cipher`).
- **Execution Throughput:** **Cosmos SDK v0.55.2 + CometBFT v0.40.1 + Block-STM parallel execution**.
- **Programmability:** **Zabra Programs** (CosmWasm / `wasmvm v3`, exposed under `zabrad tx program` / `zabrad query program`), authored in Rust using our **Pure-Core + Thin-Adapter** pattern for **Kani** and **Charon/Aeneas → Lean 4** formal verification (see [FORMAL_VERIFICATION.md](FORMAL_VERIFICATION.md)).

---

## 2. Four-Layer System Architecture

```mermaid
flowchart TB
    subgraph L4["Layer 4: Applications, AI Agents & Verifiers"]
        A1["Autonomous AI Agents (API / Compute / Data)"]
        A2["Enterprise & Creator Settlement Apps"]
        A3["Identity / Proof-of-Human Verifiers"]
        A4["Auditor & Regulatory Compliance Portals"]
    end

    subgraph L3["Layer 3: Developer & Wallet Experience (@zabra/sdk)"]
        SDK["TypeScript / WASM SDK + Embedded Passkey Wallet\n(window.zabra • ML-DSA-65 • ML-KEM-768 • WASM STARK • KYA • Settlement)"]
    end

    subgraph L2["Layer 2: Low-Ops Read & Edge Infrastructure"]
        RPC["Public RPC / gRPC / REST Nodes\n(Isolated from Validators)"]
        IDX["PostgreSQL Indexer & Encrypted Blob Cache"]
    end

    subgraph L1["Layer 1: Zabra Protocol (zabrad — Cosmos SDK v0.55.2 + CometBFT v0.40.1)"]
        direction LR
        CON["ML-DSA-65 Consensus\n+ Block-STM (16 Workers)"]
        KYA["x/kya\nPrincipal Identity & Agent Caps"]
        DISC["x/disclosure\nML-KEM-768 Commitments & View Keys"]
        SET["x/settlement\n0.5% Fee Router & Escrows"]
        APP["Zabra Programs\n(CosmWasm / WasmVM v3)"]
        STD["Core SDK Modules\nstaking • mint • distribution • gov • authz • feegrant"]
    end

    L4 --> SDK
    SDK --> RPC
    SDK --> IDX
    RPC --> L1
    IDX --> RPC
    CON --- KYA
    CON --- DISC
    CON --- SET
    CON --- APP
    CON --- STD
```

---

## 3. Post-Quantum & Compliant-Privacy Cryptography

### 3.1 Phase 1 (Live Day 1 — 100% NIST PQC, Stdlib-Only)

| Layer | Standard | Primitive / Implementation | Purpose |
| :--- | :--- | :--- | :--- |
| Validator Consensus | **NIST FIPS 204** | `ML-DSA-65` (`--consensus-key-algo ml_dsa_65`) | Quantum-safe block proposals, prevotes, and precommits |
| Account & Agent Signatures | **NIST FIPS 204** | `ML-DSA-65` (`--key-type ml_dsa_65`) | Quantum-safe transaction authorization for humans & agents |
| Encrypted Envelopes | **NIST FIPS 203** | `ML-KEM-768` (`crypto/mlkem`) + `AES-256-GCM` | Encrypt invoices, receipts, credentials & metadata off-chain/in-envelope |
| Payload Integrity | **NIST FIPS 180-4** | `SHA-256` | Public on-chain commitments (zero PII stored on-chain) |

**How Voluntary Selective Disclosure Works (`pkg/pqprivacy` + `x/disclosure`):**
1. The sender generates a random 32-byte Data Encryption Key (`DEK`) and encrypts the sensitive payload (invoice, receipt, KYC credential, API SLA record) with **AES-256-GCM**.
2. The `DEK` is encapsulated using **ML-KEM-768** for the owner's public key and counterparty's public key.
3. Only the **SHA-256 commitment hash** and ciphertext URI are committed on-chain via `x/disclosure` (`MsgCommitEnvelope`).
4. When compliance, tax audit, or counterparty verification is required, the owner calls `MsgGrantDisclosure` with a freshly wrapped `DEK` for the auditor's ML-KEM-768 public key — **without re-encrypting historical data or exposing anything to the public**.
5. Access grants support scoping strings, block-height expiry, and on-chain revocation (`MsgRevokeDisclosure`). **Important boundary:** revocation records an immutable end-of-access marker so apps and gateways stop serving the grant; cryptographically it cannot erase a plaintext copy someone already decrypted, so disclose the smallest scoped record needed.

### 3.2 Day-One Confidential Transfers & Whole-Network Auditability (`x/confidential` + `crypto/zabra-stark`)

Zabra ships **post-quantum confidential transfers from day one** using a **Shielded Note Pool** (UTXO-style commitments + depth-16 Merkle tree + nullifiers + ML-KEM-768 viewing memos) backed by **transparent hash-based STARK proofs** (`winterfell 0.13.1`, **standard Plonky3 Poseidon2-Goldilocks** $t=8, d=7, R_F=8, R_P=22$, BLAKE3 FRI, **128 CSPRNG ZK blinding rows**, **zero trusted setup, zero elliptic curves**). See [CRYPTO_SPEC.md](CRYPTO_SPEC.md) for the full audit-ready specification.

- **Why Shielded Note Pool over Account-Based Balances:** Dropping classical ElGamal removes additive homomorphism; a note pool avoids receive-while-proving race conditions, hides both **amounts and sender/recipient transfer graphs**, and isolates privacy behind a single auditable Turnstile.
- **Preventing Zcash/Monero-Class Hidden Inflation (4 Hard Rules):**
  1. **Least-Privilege Minting:** `x/confidential` has **zero `Minter` and zero `Burner`** permissions in `maccPerms` — it physically cannot create or destroy `uzbr`.
  2. **Hard Turnstile Cap:** Tracks exact `total_shielded_uzbr` and `total_unshielded_uzbr` on-chain and enforces `total_unshielded_uzbr <= total_shielded_uzbr` and `bank_balance(confidential) == total_shielded_uzbr - total_unshielded_uzbr` on every unshield and every block `EndBlocker`.
  3. **Rolling-Window Outflow Circuit Breaker:** Automatically rejects unshields exceeding `max_outflow_per_window_uzbr` per `outflow_window_blocks`, with guardian/authority emergency pause (`MsgPausePool`) and authority-only unpause (`MsgUnpausePool`).
  4. **Per-Block Global Supply Conservation & Mint Cap (`EndBlocker`):** Audits `genesis + cumulative_minted - cumulative_burned == live_supply` and `block_mint_delta <= max_per_block_mint_uzbr` at the end of **every** block. Any anomaly flips `conservation_ok` / `turnstile_ok` to `false`, pauses the pool, and emits `confidential_audit_alert`.
- **Lean 4 Formal Verification:** All six Turnstile, nullifier, circuit-breaker, supply-conservation, and **multi-asset pool isolation** theorems are kernel-checked in [ConfidentialPoolSpec.lean](../programs/zabra-confidential/verification/ConfidentialPoolSpec.lean) (0 `sorry`).
- **Multi-Denom Stablecoin Isolation:** Every whitelisted confidential denom (`uzbr`, `uusdc`, ...) receives its own isolated Merkle tree, nullifier set, Hard Turnstile, outflow breaker, and canonical 52-bit `asset_id` domain tag inside the STARK circuit — preventing cross-asset replay attacks and ensuring a circuit-breaker trip on one asset never halts another.
- **Easy Auditor Compliance:** Every shielded note stores an **ML-KEM-768 encrypted memo**; owners can issue scoped 1,148-byte voluntary viewing keys (`grantNoteAuditKey`) to auditors without exposing other users.
- **Shielded-First Wallet UX & Confidential Relayer (`scripts/zabra_relayer.ts`):**
  - Users can share a portable `zpriv:<ownerPkHash>:<kemPubKey>` receive code (or register a `@handle` with `metadata_uri = "zabra-stark-pk:<ownerPkHash>"`) to receive note-to-note private payments directly inside `x/confidential` without crossing the public Turnstile.
  - Once a wallet holds a private balance, the **Send** screen defaults to **Private**.
  - When the Confidential Relayer (`relay.devnet.zabra.com`) is active, it pre-verifies each ZK-STARK proof locally via WASM (zero gas griefing) and submits the transaction using its **own** ML-DSA-65 key — hiding the user's gas-payer address on-chain while remaining cryptographically unable to alter recipient, amount, or change.

> **Transparency Note (Pre-Mainnet Cryptographic Audit):** `crypto/zabra-stark` uses standard, Plonky3-KAT-verified **Poseidon2-Goldilocks** (`t=8, d=7, R_F=8, R_P=22`) and **128 CSPRNG random ZK blinding rows** masking all 27 trace columns (1,024-row trace). Prior to mainnet launch, an independent third-party cryptography audit must verify full ZK simulation resistance across Winterfell's DEEP-ALI OOD and FRI query openings and the `ConfidentialTransferAir` constraint system (tracked in [CRYPTO_SPEC.md](CRYPTO_SPEC.md)).

### 3.3 ML-DSA-65 Byte Budget & Block-STM Throughput Tuning

ML-DSA-65 signatures and public keys are substantially larger than classical Ed25519/secp256k1:

| Cryptographic Object | Ed25519 (Classical) | ML-DSA-65 (Post-Quantum) | Ratio |
| :--- | :--- | :--- | :--- |
| Public Key | 32 bytes | 1,952 bytes | 61× |
| Signature | 64 bytes | 3,309 bytes | 52× |
| Combined (PubKey + Sig) | 96 bytes | 5,261 bytes (~5.2 KB) | 55× |

**Zabra's mitigation stack keeps throughput high and node hardware cheap:**
- **Block `max_bytes` = 8 MB (`8,388,608` bytes):** Accommodates ~1,300–1,500 full ML-DSA-65 transactions per block at 500–800 ms target finality (~1,600–3,000+ raw TPS with compact payloads).
- **Block-STM Parallel Execution (`app.toml`):**
  ```toml
  block-executor = "block-stm"
  block-stm-workers = 16
  block-stm-pre-estimate = true
  ```
  Optimistic concurrency executes non-conflicting ML-DSA-65 signature verifications and `x/settlement` transfers across all CPU cores while guaranteeing deterministic state roots identical to sequential execution.
- **Compact Active Validator Set (21 → 50 → 75–100):** Because BFT commit votes carry 3.3 KB ML-DSA-65 signatures, keeping the active set capped in the 21–100 range preserves sub-second finality without choking P2P bandwidth.
- **Low-Friction Sessions (`x/authz` + `x/feegrant`):** Principals keep their cold ML-DSA-65 root identity isolated, while scoped session keys and fee grants eliminate popup friction and enable gasless agent onboarding.

---

## 4. Native Protocol Modules vs. Zabra Programs

Zabra keeps core identity, privacy disclosure, and commerce settlement inside **native Go modules** (lowest overhead, deterministic security, minimal maintenance), while exposing **CosmWasm (`wasmvm v3`)** as **Zabra Programs** for custom programmable logic.

### 4.1 `chain/x/kya` — Know Your Agent & Principal Identity
- **Principals:** Binds an ML-DSA-65 account address to a unique lowercase `@handle`, a `SHA-256` attestation commitment (Proof-of-Human / KYC root hash — **never raw PII**), an **ML-KEM-768** encryption public key (1,184 bytes), and an optional metadata URI.
- **AI Agents:** A registered principal spawns one or more autonomous agent addresses with protocol-enforced guardrails:
  - `max_per_tx_uzbr`: Hard single-transaction ceiling.
  - `daily_spend_limit_uzbr`: Rolling 24-hour window ceiling (tracked deterministically by block height, default `17,280` blocks ≈ 24h at 5s or configurable by chain params; in localnet/high-speed configs enforced monotonically per window).
  - `expires_at_height`: Automatic authorization expiry.
  - `active`: Instant kill switch via `MsgRevokeAgent`.
- **Atomic Enforcement:** `x/kya` registers a global `x/bank` `SendRestrictionFn` so an agent's active status (kill switch), expiry, per-tx cap, rolling daily limit, and denom allowlist are enforced across **all** outbound transfers (`MsgSend`, `MsgMultiSend`, `MsgShield`, Wasm funds, IBC) as well as `x/settlement` (with context deduplication so settled payments are never double-counted).

### 4.2 `chain/x/disclosure` — Compliant Privacy & Voluntary Disclosure
- **Records:** Stores immutable commitments `{id, owner, counterparty, payload_hash, ciphertext_uri, created_at}` pointing to encrypted envelopes (e.g., S3, IPFS, Arweave, or private enterprise object storage).
- **Grants:** Stores per-`(record_id, grantee)` records containing the **ML-KEM-768 wrapped DEK**, human-readable `scope` (e.g., `"tax-2026"`, `"aml-audit"`, `"dispute-resolution"`), optional `expires_at_height`, and `revoked` flag. Revoking logs the end of permission on-chain and tells compliant apps/gateways to stop serving the grant; it cannot retroactively erase copies already opened.
- **Queries:** Direct lookups by `record_id`, `(record_id, grantee)`, and indexed lookups for an auditor (`GrantsByGrantee`).

### 4.3 `chain/x/settlement` — Confidential-Receipt Settlement & Escrows
- **Governance-Tunable Parameters:**
  - `settlement_fee_bps`: Default `50` (**0.5%**), hard cap `500` (5.0%).
  - `staker_share_bps`: Default `5000` (50% → `authtypes.FeeCollectorName` for active validators & delegators).
  - `treasury_share_bps`: Default `3000` (30% → `protocol_treasury` module account).
  - `burn_share_bps`: Default `2000` (20% → permanently burned via `bankKeeper.BurnCoins`).
  - Invariant: `staker_share_bps + treasury_share_bps + burn_share_bps == 10000`.
- **Messages:**
  - `MsgSettle`: Direct payment (or agent-backed micropayment) with optional `receipt_hash` and `disclosure_record_id`. Transfers `99.5%` directly to the recipient, splits `0.5%` across stakers/treasury/burn.
  - `MsgCreateEscrow`, `MsgReleaseEscrow`, `MsgRefundEscrow`: Conditional SLA/service escrow supporting arbiter or payer release, applying the identical fee split on release and returning 100% on refund.
- **Cumulative Metrics:** On-chain `Stats` tracking `total_volume_uzbr`, `total_fees_uzbr`, and `total_burned_uzbr`.

### 4.4 Zabra Programs (`x/wasm` / `wasmvm v3`)
Smart contracts are first-class **Zabra Programs**, exposed via `zabrad tx program` / `zabrad query program` (aliases `prog`, `wasm`):
- Custom agent marketplaces, SLA verification logic, compute/data metering, DAO treasuries, or consumer/game economies.
- Compiled to deterministic WASM from Rust (or any WASM toolchain) and signed natively with ML-DSA-65 accounts.

---

## 5. 50-Year Longevity & Crypto-Agility

- **Native Consensus Key Rotation:** Powered by Cosmos SDK v0.55's `x/staking` validator key rotation so operators can rotate compromised or aging ML-DSA-65 consensus keys with zero downtime.
- **Governance-Extensible Key Types:** CometBFT `consensus.params.validator.pub_key_types` can add future NIST standards (e.g., **FN-DSA / Falcon** or **SLH-DSA / SPHINCS+**) via coordinated `x/upgrade` proposals without splitting history.
- **PQ-Aware Interoperability (IBC Note):** While `ibc-go v11` is compiled into Zabra for future readiness, **classical Tendermint IBC light clients cannot yet verify ML-DSA-65 consensus headers**. Zabra deliberately keeps consensus strictly `ml_dsa_65` from Block 0 rather than downgrading to Ed25519; cross-chain bridges will operate via PQ-aware relayers/verifiers or ZK-light-client bridges as counterparties adopt FIPS 204.

---

## 6. Low-Maintenance Operational Principles

1. **Stay Upstream-Aligned:** Built directly on `CosmWasm/wasmd v0.80.0`, `cosmos-sdk v0.55.2`, and `cometbft v0.40.1` with zero forked core internals.
2. **Stdlib Cryptography:** `pkg/pqprivacy` relies exclusively on Go standard library primitives (`crypto/mlkem`, `crypto/aes`, `crypto/cipher`, `crypto/sha256`).
3. **Aggressive State Pruning:** Default validator profile prunes historical state snapshots automatically (`keep-recent = 362880`, `interval = 100`) to keep disk footprints compact and monthly NVMe costs low.
4. **Strict Node Role Separation:** Consensus validators never serve public RPC/REST/gRPC traffic. Public game/agent/app reads hit horizontally scalable sentry RPC nodes and a Postgres indexer.
