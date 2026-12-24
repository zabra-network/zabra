# Zabra L1 — Audit-Ready Cryptographic Specification

> **Status:** Prototype v0.2 — Ready for independent third-party cryptographic audit prior to mainnet launch.

This specification documents every cryptographic primitive, parameter set, domain-separation tag, circuit constraint, and security invariant used by **Zabra L1**.

---

## 1. Cryptographic Primitive Inventory

| Subsystem | Standard / Reference | Parameters | Implementation |
| :--- | :--- | :--- | :--- |
| Consensus & Account Signatures | **NIST FIPS 204 (ML-DSA-65)** | PK: 1,952 B, Sig: 3,309 B, empty context `[]` | CometBFT `v0.40.1` / `@noble/post-quantum 0.8.1` |
| Encrypted Memos & Viewing Keys | **NIST FIPS 203 (ML-KEM-768)** + **AES-256-GCM** | PK: 1,184 B, CT: 1,088 B, wrapped DEK: 1,148 B | Go stdlib `crypto/mlkem` / `@noble/post-quantum 0.8.1` |
| KEK Derivation | **NIST FIPS 180-4 (SHA-256)** | `SHA-256("zabra/pqprivacy/mlkem768/v1" \|\| sharedSecret)` | Go stdlib `crypto/sha256` / WebCrypto |
| Algebraic Hash (STARK) | **Poseidon2-Goldilocks** (IACR ePrint 2023/323) | $p = 2^{64} - 2^{32} + 1$, $t = 8$, $d = 7$, $R_F = 8$, $R_P = 22$ | [hash.rs](../crypto/zabra-stark/src/hash.rs) (Plonky3 KAT-verified) |
| Zero-Knowledge Proof System | **Winterfell `0.13.1` FRI STARK** | BLAKE3-256, quadratic extension, blowup 16, 28 queries, grinding 16 | [air.rs](../crypto/zabra-stark/src/air.rs) |
| Smart-Contract Address Hashing | **SHA-256** | Full 256-bit `AccountId([u8; 32])` over canonical addr bytes | All CosmWasm adapters (`zabra-escrow`, `zabra-vault`, `zabra-token`) |

No elliptic curves, no RSA, and no trusted-setup ceremonies exist anywhere in Zabra's protocol or privacy stack.

---

## 2. Poseidon2-Goldilocks ($t = 8, d = 7, R_F = 8, R_P = 22$)

- **Prime field:** $p = 2^{64} - 2^{32} + 1 = \texttt{0xffffffff00000001}$.
- **Canonical encoding:** Every 32-byte digest encodes 4 Goldilocks elements in little-endian `u64`; any limb $\ge p$ is rejected.
- **S-box:** $S(x) = x^7$ ($\gcd(7, p - 1) = 1$, bijection over $\mathbb{F}_p$).
- **External linear layer ($M_E$):** Block matrix $\begin{pmatrix} 2M_4 & M_4 \\ M_4 & 2M_4 \end{pmatrix}$ using Plonky3's 7-add/2-double `MDSMat4`.
- **Internal linear layer ($M_I$):** $J + \mathrm{diag}(\mu)$ with verbatim Plonky3 `MATRIX_DIAG_8_GOLDILOCKS`:
  `[-2, 1, 2, 1/2, 3, -1/2, -3, -4]`.
- **Round constants:** Verbatim Plonky3 Grain-LFSR constants (`field_type=1, alpha=7, n=64, t=8, R_F=8, R_P=22`), matching upstream `test_default_goldilocks_poseidon2_width_8` bit-for-bit.
- **Domain separation tags:**
  - `DOMAIN_PK = 1`: `H([1, sk0, sk1, 0, 0, 0, 0, 0])[0..4]`
  - `DOMAIN_NOTE = 2`: `H([(asset_id << 8) | 2, amount, b0, b1, pk0, pk1, pk2, pk3])[0..4]` where `asset_id = uint64_le(SHA-256("zabra/confidential/asset/v1:" || denom)[0..8]) & ((1 << 52) - 1)` — strictly isolating every asset pool (`uzbr`, `uusdc`, etc.) with zero extra trace columns or constraints.
  - `DOMAIN_NULLIFIER = 3`: `H([3, sk0, sk1, 0, cm0, cm1, cm2, cm3])[0..4]`
  - `DOMAIN_MERKLE = 4`: added to lane 0 prior to initial $M_E$ on `[l0..l3, r0..r3]`.

---

## 3. Confidential Transfer STARK Circuit (`ConfidentialTransferAir`)

- **Trace dimensions:** `TRACE_LEN = 1024`, `TRACE_WIDTH = 27`, `BLOCK_LEN = 32` (1 init $M_E$ + 4 external + 22 internal + 4 external + 1 handoff row).
- **Active computation (`0..671`):** 21 Poseidon2 blocks (`owner_pk`, `cm_in`, `nullifier`, `cm_out1`, `cm_out2`, and 16 Merkle tree levels).
- **Constraints (`90` transition + `27` boundary):**
  - Poseidon2 schedule (24 constraints, max degree 7, period-1024 masks).
  - Constant registers (10), block handoffs (33), 56-bit range checks on all 4 amounts (12), global value conservation `amount_in == amount_out1 + amount_out2 + public_unshield` (1).
  - Field wraparound is mathematically impossible since $4 \times (2^{56} - 1) < p$.
- **Zero-Knowledge Trace Blinding (`896..1023`):**
  - **128 rows × 27 columns = 3,456 canonical Goldilocks elements** filled from a fresh 32-byte CSPRNG seed (OS `/dev/urandom` on native, WebCrypto `getRandomValues` in WASM) expanded via `SHA-256("zabra/stark/zk-blind/v1" || seed || counter_le)`.
  - Every periodic constraint mask is `0` on rows `672..1023`, so random blinding rows mask the trace polynomial evaluations across all 28 verifier queries while preserving soundness.
- **Public inputs (`144` bytes):** `merkle_root(32) || nullifier(32) || cm_out1(32) || cm_out2(32) || public_unshield_u64_le(8) || asset_id_u64_le(8)`.
- **Verifier policy:** `AcceptableOptions::MinConjecturedSecurity(96)` (conjectured ~128-bit security with blowup 16, 28 queries, grinding 16, quadratic extension field).

---

## 4. Whole-Network Supply Auditability & Residual Audit Scope

- **Zero mint/burn capability:** `x/confidential` is registered with `nil` permissions in `maccPerms`.
- **Hard Turnstile (per isolated asset pool):** For every configured denom (`uzbr`, `uusdc`, ...), `total_unshielded <= total_shielded` and `bank_balance(confidential, denom) == total_shielded - total_unshielded` are checked on every unshield and every block `EndBlocker`. Any anomaly pauses only the affected asset pool.
- **Per-block global supply conservation:** Audits `genesis + cumulative_minted - cumulative_burned == live_supply` per denom (and `block_mint_delta <= max_per_block_mint` where `track_mint_cap = true`).
- **Lean 4 proofs (0 `sorry`, incl. Theorem 6 `asset_pool_isolation`):** [ConfidentialPoolSpec.lean](../programs/zabra-confidential/verification/ConfidentialPoolSpec.lean).
- **Pre-mainnet audit checklist:**
  1. Formal zero-knowledge simulator proof confirming that 128 blinding rows provide perfect zero-knowledge against Winterfell's DEEP-ALI OOD openings and 28 FRI query openings (adding random masks to the composition polynomial if required by the auditor).
  2. External review of `ConfidentialTransferAir` constraint completeness and `x/confidential` Go/CGO boundary.
  3. Reproducible deterministic builds for `libzabra_stark.a`, `zabra_stark_wasm.wasm`, and all verified CosmWasm blueprints.
