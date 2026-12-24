# Zabra L1 — Validators, Consensus & Decentralization Guide

> **Consensus:** Delegated Proof-of-Stake (DPoS) on **CometBFT v0.40.1** with **ML-DSA-65 (FIPS 204)** post-quantum validator signatures and native `x/staking` consensus key rotation.

---

## 1. Is Zabra Proof-of-Stake? (And Why Not PoW)

**Yes — Zabra is Delegated Proof-of-Stake (DPoS).**

For an AI agent commerce, identity, and confidential settlement network, Proof-of-Work (PoW) fails on every core requirement:
- **Finality:** PoW needs probabilistic confirmations (minutes to hours). Autonomous agents buying APIs or completing conditional escrows require **instant, deterministic sub-second finality** (~500–800 ms).
- **Operating Cost & Waste:** PoW requires industrial ASIC/energy arms races. DPoS runs on commodity cloud/bare-metal servers costing **\$60–\$250/month**.
- **Security Economics:** With CometBFT BFT slashing, malicious validators trying to double-sign or equivocate lose **5% of staked `ZBR` permanently and are tombstoned** — providing quantifiable economic finality.

Anyone holding `ZBR` can either:
1. **Run a Validator Node** (active set earns block emissions + gas fees + 50% of `x/settlement` protocol fees + commission on delegated stake), or
2. **Delegate to Validators** (earn passive pro-rata yield minus the validator's commission, with zero hardware or maintenance).

---

## 2. Phased Decentralization & Nakamoto Coefficient Roadmap

Because every validator commit vote carries a **3,309-byte ML-DSA-65 signature**, validator count is scaled deliberately to preserve sub-second finality and low server costs while steadily increasing censorship resistance:

| Phase | Timeline | Active Validator Cap | Target Nakamoto Coefficient* | Foundation Delegation Policy |
| :--- | :--- | :---: | :---: | :--- |
| **Phase 0 — Launch** | Months 0–3 | **21** | **≥ 7** | ≤ 25% of total stake; max 5% to any single validator |
| **Phase 1 — Growth** | Months 3–12 | **50** | **≥ 15** | Redelegated to diverse indie, AI-infra, and studio operators (< 25% per cloud/region) |
| **Phase 2 — Maturity** | Year 1+ | **75–100** | **≥ 25** | Foundation delegation < 10%; full community `x/gov` parameter control |

*\*Minimum number of independent validators required to halt consensus (>33.3% voting power).*

### Anti-Centralization & Liveness Guardrails
- **Minimum Commission Floor:** **5%** (`min_commission_rate = "0.05"`), preventing race-to-the-bottom fee wars that starve small independent operators.
- **Unbonding Period:** **14 days** — long enough to deter long-range attacks and flash-governance manipulation, shorter than legacy 21-day chains.
- **Double-Sign Slashing:** **5.0% stake burned + permanent tombstone** (cannot rejoin active set).
- **Downtime Jailing:** Missing >95% of blocks across a 10,000-block window triggers temporary jail + **0.01% slash**.
- **Native Key Rotation (`x/staking`):** Cosmos SDK v0.55 allows validators to rotate their ML-DSA-65 consensus key on-chain without unbonding or dropping delegators.
- **Operator Diversity Score (Delegation Program):** Foundation delegations favor bare-metal/non-AWS providers, geographic dispersion across ≥ 4 continents, and operators running active telemetry + snapshot backups.

---

## 3. Node Hardware Specs & Monthly Cost

Zabra is engineered to be one of the cheapest high-performance L1s to operate:

| Node Role | CPU | RAM | Storage (NVMe) | Network | Est. Monthly Cost* |
| :--- | :--- | :--- | :--- | :--- | ---: |
| **Starter Validator (Phase 0)** | 8 vCPU (AVX2 / ARM NEON) | 32 GB | 500 GB NVMe | 1 Gbps | **\$60–\$120/mo** |
| **Production Validator (Block-STM High TPS)** | 16 vCPU (modern Zen4 / Graviton / Apple) | 64 GB | 1–2 TB NVMe | 1–10 Gbps | **\$120–\$250/mo** |
| **Public RPC / Sentry Node** | 8–16 vCPU | 64 GB | 2 TB NVMe | 10 Gbps | **\$150–\$300/mo** |
| **Archive / Indexer Node** | 16 vCPU | 64 GB | 4+ TB NVMe | 10 Gbps | **\$250–\$450/mo** |

*\*Based on commodity bare-metal/VPS providers (Hetzner, OVH, Latitude, Cherry Servers, AWS Graviton).*

### Low-Maintenance Defaults
- **State Pruning (`app.toml`):** `pruning = "custom"`, `pruning-keep-recent = "362880"`, `pruning-interval = "100"` keeps disk usage stable over years.
- **Block-STM:** `block-executor = "block-stm"`, `block-stm-workers = 16`, `block-stm-pre-estimate = true` maximizes throughput without expensive multi-machine validator clusters.
- **Sentry Architecture (Recommended for Production):** Validators peer strictly with private sentry nodes (`pex = false`, closed public RPC ports). Public apps, AI agents, and indexers hit isolated RPC nodes so read spikes never affect block signing.

---

## 4. What Validators & Delegators Earn

### Revenue Sources
Every block produces three reward streams flowing automatically through `x/distribution`:
1. **PoS Block Emissions (`x/mint`):** 7% Year 1 tapering to 1.5% perpetual tail.
2. **Transaction Gas Fees:** Standard compute/storage gas fees paid by users or `x/feegrant` sponsors.
3. **Protocol Settlement Fees (`x/settlement`):** **50%** of the 0.5% settlement fee on every agent payment and escrow release across the entire network.

### Example Annual Earnings (Validator with 2% of Total Stake, 10% Commission)
Assuming **1,000,000,000 ZBR** supply, **67% bonded (670M ZBR staked)**, **7% Year 1 inflation**, **2% share = 13.4M ZBR delegated**, **100,000 ZBR self-bond**, and **\$1,000/yr server cost** (example values shown in `ZBR`):

| Component | Annual Calculation | Yield (ZBR) |
| :--- | :--- | ---: |
| **Validator's Own Self-Bond Yield** | `100,000 × (7% / 0.67)` | ~10,448 ZBR |
| **10% Commission on Delegated Stake** | `13,400,000 × (7% / 0.67) × 10%` | ~140,000 ZBR |
| **Share of Settlement Fees (at \$500M GMV)** | `2% × 50% × 0.5% × $500M` | ~\$25,000 equiv. |
| **Total Validator Revenue (before tax/infra)** | — | **~150,448 ZBR + \$25,000 fee share** |

*(At Year 1 base emissions alone, a delegator staking `10,000 ZBR` with a 10% commission validator earns `~940 ZBR/year` ≈ **9.4% net APR** plus their pro-rata share of settlement fees.)*

---

## 5. Quickstart: Running a Zabra Validator

Full ready-to-run operator configs live in [`deploy/validator/`](../deploy/validator/):

- **Docker Compose:** [`deploy/validator/docker-compose.yml`](../deploy/validator/docker-compose.yml)
- **Systemd Unit:** [`deploy/validator/zabrad.service`](../deploy/validator/zabrad.service)
- **Operations & Key Rotation Runbook:** [`deploy/validator/README.md`](../deploy/validator/README.md)

### One-Time Key Setup (100% Post-Quantum)
```bash
# Initialize node with ML-DSA-65 consensus key
zabrad init <moniker> --chain-id zabra-1 --consensus-key-algo ml_dsa_65

# Create ML-DSA-65 operator wallet key
zabrad keys add validator --key-type ml_dsa_65
```

### Rotating Your Consensus Key (Zero Downtime)
```bash
# Cosmos SDK v0.55 native rotation (replace with newly generated ML-DSA-65 pubkey JSON)
zabrad tx staking rotate-cons-pubkey '<new_ml_dsa_65_pubkey_json>' \
  --from validator --chain-id zabra-1 --gas auto --gas-adjustment 1.5
```

---

## 6. Testnet-to-Mainnet Validator Delegation Program (Incentives & Communications)

External operators who help harden Public Testnet (`zabra-testnet-1`) earn priority eligibility for **Foundation stake delegations** at Mainnet launch — turning early operational excellence into long-term decentralization.

### Objective Scoring Rubric (100 Points Total)

| Criterion | Weight | Requirement |
| :--- | :---: | :--- |
| **Uptime & Block Signing** | 30 pts | `≥ 98%` signed blocks across the scored Testnet window |
| **Upgrade Velocity** | 20 pts | Coordinated upgrades completed within `< 2 hours` of target height |
| **Watchtower & Telemetry** | 15 pts | Running `scripts/zabra_watchtower.ts` + Prometheus health reporting |
| **Infrastructure & Geo Diversity** | 20 pts | Bare-metal / non-dominant cloud provider (`< 25%` per region/cloud) |
| **Tooling, Docs & Bug Reports** | 15 pts | Actionable bug/security reports, snapshots, guides, or PRs |

### Delegation Tiers & Rebalancing
- **Tier 1 — Core Cohort:** Highest-scoring diverse operators receive larger baseline Foundation delegations (never exceeding `5%` of total stake to any single operator).
- **Tier 2 — Standard Cohort:** Solid operators meeting uptime & upgrade baselines receive starter delegations to help stay comfortably inside the active set.
- **Quarterly Rebalancing:** A public scorecard is published every quarter; operators dropping below uptime/upgrade thresholds receive a 14-day cure window before Foundation stake is redelegated.

### Canonical Communications & Incident SLA
- **Single Source of Truth:** One official validator announcement channel (pinned release tags + SHA-256 checksums + target block height).
- **Standard Upgrades:** Minimum **72-hour advance notice** (aligned with `docs/GOVERNANCE.md`).
- **Critical Security Patches:** Target **24-hour emergency patch SLA** with coordinated rollout and a **public post-mortem** published after every incident or pause drill.
