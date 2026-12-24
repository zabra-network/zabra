# Zabra L1 — Protective Governance Architecture

Zabra uses a **4-Layer Protective Governance** model designed to keep the protocol open to community improvement while making hostile takeovers, instant parameter rugs, and un-timelocked upgrades mathematically impossible.

---

## Layer 1: Constitutional Code Bounds (Un-Ruggable Floors)

Before a governance proposal can even enter the voting queue, Zabra's `GovernanceGuardDecorator` (`chain/app/gov_guard.go`) inspects every `gov/v1/MsgSubmitProposal` — including proposals nested inside `authz.MsgExec` (up to depth 4) — and rejects transactions that violate constitutional bounds:

| Protected Parameter / Action | Constitutional Bound | Purpose |
| :--- | :--- | :--- |
| `gov.quorum` | `25% ≤ quorum ≤ 67%` | Prevents low-turnout capture and permanent deadlock |
| `gov.threshold` | `≥ 50%` | No minority pass thresholds |
| `gov.expedited_threshold` | `≥ 66.7%` | Expedited votes always require supermajority |
| `gov.veto_threshold` | `20% ≤ veto ≤ 33.4%` | Guarantees a 1/3 honest minority can always veto attacks |
| `gov.voting_period` | `≥ 60s` (mainnet: `7d`) | Blocks flash-loan/surprise vote hijacking |
| `gov.min_deposit` | `≥ 1 ZBR` (mainnet: `10,000 ZBR`) | Blocks zero-deposit spam proposals |
| `mint.mint_denom` | Must equal `"uzbr"` | Prevents switching inflation to an external/fake denom |
| `mint.inflation_max` | `≤ 10%` | Hard anti-hyperinflation ceiling |
| `mint.inflation_rate_change` | `≤ 13%` | Caps annual emission velocity swings |
| `upgrade.plan.height` | `≥ currentHeight + 10` (mainnet: target ~72h notice) | Blocks instant surprise binary swaps |
| `issuer.RegisterAsset` / `Mint` | Rejects `denom == "uzbr"` | Native `ZBR` can never be seized, paused, frozen, or issuer-minted |

In addition, native module invariants enforce permanent caps:
- **`x/settlement`**: `settlement_fee_bps ≤ 500` (5% hard cap), `base_fee_burn_bps ≤ 8000` (80% hard cap), share splits sum to exactly `10,000` bps. Non-`uzbr` stablecoin fee slices are **never burned** (routed to `zbr_buyback_pool`).
- **`x/confidential`**: Zero `Minter`/`Burner` module permissions — the shielded pool physically cannot create or destroy supply. `EndBlocker` audits Turnstiles and global conservation every block.

---

## Layer 2: Guardian / Security Council Emergency Brake

Zabra separates **fast defense** from **slow recovery**:
- **Fast Pause (Guardians):** Authorized Guardian addresses in `x/confidential.params.guardians` can immediately call `MsgPausePool` (per-denom or all pools) if a Watchtower detects anomalous STARK/Turnstile activity.
- **Slow Unpause (Full Governance):** Only the `x/gov` authority (`gov` module account) can execute `MsgUnpausePool`. Guardians **cannot** unpause, modify balances, steal funds, censor normal `x/bank` transfers, or alter `x/settlement` fee rates.
- **Asset-Level Pause (`x/issuer`):** Licensed stablecoin issuers may pause/freeze *only their own issued denom* (e.g., `uusdc`), never `uzbr` or unrelated assets.

---

## Layer 3: On-Chain Governance Parameters

| Parameter | Devnet (`zabra-devnet-1`) | Public Testnet (`zabra-testnet-1`) | Mainnet Target (`zabra-1`) |
| :--- | :--- | :--- | :--- |
| `min_deposit` | `1 ZBR` (`1,000,000 uzbr`) | `100 ZBR` | `10,000 ZBR` |
| `expedited_min_deposit` | `5 ZBR` | `500 ZBR` | `50,000 ZBR` |
| `voting_period` | `10 min` (`600s`) | `24 hours` | `7 days` |
| `expedited_voting_period` | `3 min` (`180s`) | `6 hours` | `24 hours` |
| `quorum` | `33.4%` | `33.4%` | `33.4%` |
| `threshold` | `50%` (constitutional floor) | `66.7%` | `66.7%` (supermajority) |
| `expedited_threshold` | `66.7%` | `66.7%` | `66.7%` |
| `veto_threshold` | `33.4%` | `33.4%` | `33.4%` (burns deposit on veto) |
| `MinUpgradeDelayBlocks` | `10` blocks | `10` blocks (policy: ~6h) | Constitutional floor + policy ~72h |
| `x/issuer.registrars` | Testnet/Devnet relayer | Testnet relayer + Labs | `[]` (governance-only onboarding) |

---

## Layer 4: Progressive Decentralization Roadmap

1. **Devnet (`zabra-devnet-1`):** Fast 10-minute votes, Labs-operated 4 validators + relayer for rapid bug fixing.
2. **Public Testnet (`zabra-testnet-1`):** External validators join via `deploy/testnet/join_testnet.sh`, 24-hour voting, multi-operator Guardian drills (simulated pause → audit → gov unpause).
3. **Mainnet Launch (`zabra-1`):** 21+ independent validators, `x/issuer.registrars = []`, 5-of-9 Security Council (independent researchers, validators, and Labs) holding pause-only Guardian authority with a public disclosure mandate.
4. **Mature Mainnet (Year 2+):** 50–100 validators, annual community-elected Security Council renewal, and optional governance vote to raise constitutional delays or sunset specific emergency powers.

---

## Comparison vs. Other Major L1s

| Dimension | **Zabra L1** | **Solana** | **Ethereum** | **Standard Cosmos `x/gov`** |
| :--- | :--- | :--- | :--- | :--- |
| Proposal mechanism | Token-weighted `x/gov` + ante-level constitutional guard | SIMD + validator stake-weighted voting (off-chain/feature gates) | Rough social consensus (AllCoreDevs) | Token-weighted `x/gov` |
| Protection against governance takeover | Hard-coded `GovernanceGuardDecorator` blocks self-weakening & `authz` bypass | Validator social veto + upgrade halt | Client team & community fork choice | Often relies solely on social veto / high deposit |
| Hyperinflation / asset seizure guard | `inflation_max ≤ 10%`, `uzbr` hard-blocked in `x/issuer` | Fixed disinflation schedule | EIP-1559 + social consensus | Governance can technically change mint params freely |
| Emergency circuit breaker | Pause-only Guardians; `x/gov` required to unpause | Validator restart coordination | No L1 pause (rollup councils only) | Not built in |
| Post-quantum voting keys | ML-DSA-65 (FIPS 204) from Block 0 | Ed25519 | ECDSA / BLS | Secp256k1 |
