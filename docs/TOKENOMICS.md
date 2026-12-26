# Zabra L1 — Tokenomics & Adaptive Equilibrium Model

> **Native Token:** `ZBR` (base unit: `uzbr`, 6 decimals: `1 ZBR = 1,000,000 uzbr`)  
> **Genesis Supply:** `1,000,000,000 ZBR` (`1,000,000,000,000,000 uzbr`)  
> **Design Philosophy:** A productive monetary asset — zero early-stage friction, permanent PoS security floor, dual usage-driven burn engines, and **100% governance tunability** before later eras activate.

---

## 1. Genesis Allocation & Vesting Schedule

Designed so no insider bloc can capture consensus or dump early supply on validators and builders:

| Allocation Bucket | Share | Amount (ZBR) | Lock / Vesting Schedule | Consensus / Governance Notes |
| :--- | :---: | ---: | :--- | :--- |
| **Verified Activity Builder Pool** | 25% | 250,000,000 | 60-month (5-year) multi-year epoch release window; unused epoch budget rolls forward; redemption subject to review ceiling & vesting | Rewards builders driving real fee-generating settlement, AMM, and verified program volume (`builder_id` attribution) |
| **Direct Ecosystem, Audits & Security Grants** | 10% | 100,000,000 | 5% unlocked at genesis; 95% released over 60 months via milestone grants | Funds Lean 4 verification audits, SDKs, wallet/relayer infra & anchor integrations |
| **Foundation / Protocol Treasury** | 20% | 200,000,000 | Multi-sig / `x/gov` controlled; 48-month programmatic release | Covers audits, Lean 4 verifications, core maintenance & initial validator delegation |
| **Community & Early Network Incentives** | 15% | 150,000,000 | Distributed across testnets, early builders, and verified network usage | Encourages broad wallet and staking participation |
| **Core Contributors** | 15% | 150,000,000 | **12-month cliff**, then 36-month linear vesting | Long-term alignment through Phase 2 PQ-STARK launch |
| **Strategic Seed, Validators & Liquidity** | 15% | 150,000,000 | 6-month cliff, then 30-month linear vesting | Seeds initial independent validator bonds and market liquidity |
| **Total Genesis Supply** | **100%** | **1,000,000,000** | — | — |

**Anti-Capture Safeguard:** Core Contributors + Strategic combined = 30% total (and mostly locked/vested), ensuring no single stakeholder group approaches a CometBFT halting (>33.3%) or takeover (>66.7%) threshold.

### 1.1 Future Public / Community Token Sale (Pre-Mainnet Planning)

A planned public/community token sale ahead of or at Mainnet TGE will be sourced **exclusively from the existing `Community & Early Network Incentives` (15%) and/or `Strategic Seed, Validators & Liquidity` (15%) genesis allocations** — **zero hidden minting or expansion beyond the 1,000,000,000 ZBR genesis supply**.

- **Hard Anti-Capture Rule:** Combined Insider (Core Contributors) + Strategic + Public Sale allocations remain structured so no single bloc holds blocking or takeover voting power.
- **Deferred Pre-Mainnet Details:** Exact tranche size, distribution mechanism (e.g. fixed-price community sale or Dutch/batch auction), vesting/lockup schedule, jurisdictional eligibility, and proceeds allocation (audits, `ZBR / USDC` protocol-owned liquidity, Foundation runway) will be finalized alongside the pre-mainnet legal structure and published prior to TGE.

### 1.2 Verified Activity Builder Rewards & Redemption Review Process

Inspired by institutional burn-and-mint networks (e.g. Canton Featured App rewards) and developer fee-sharing models (Sonic FeeM, Hyperliquid Builder Codes), Zabra ties builder incentives directly to **revenue-bearing network activity** rather than upfront pitch-deck grants — using a two-layer structure that stays inside the 1,000,000,000 `ZBR` genesis supply cap:

| Layer | Funding Source | How It Works | Anti-Gaming Property |
| :--- | :--- | :--- | :--- |
| **Layer 1: Perpetual Payment Residuals** *(live on-chain in `x/settlement`)* | Carved directly from the `0.50%` `x/settlement` fee (`builder_share_bps = 2000` = `20%` of the fee = `10 bps` of GMV) | Registered builders (`MsgRegisterBuilder`) bind a `payout_address` to their `builder_id`; attributed settlements and escrow releases automatically pay `20%` builder / `40%` stakers / `24%` treasury / `16%` buyback-burn in real `uusdc`/`ZBR` (unattributed keep `50% / 30% / 20%`) | **Mathematically un-farmable** (rebate is strictly `< 100%` of fees paid) |
| **Layer 2: Verified Activity `ZBR` Pool** *(5-year growth engine, non-convex)* | `25%` genesis allocation (`250,000,000 ZBR`) split from the original `35%` Ecosystem bucket | Monthly/quarterly epochs score builders **proportionally (non-convex)** on **real protocol fees generated** (`x/settlement` 0.5% fees, `zabra-amm` 0.05% protocol fees, and paid gas) weighted by **unique counterparty diversity** | Protected by zero weight on free transfers, epoch rollover caps, review ceilings, and multi-year vesting |

#### Anti-Wash Scoring Rules
1. **Fee-Bearing Activity Only:** Ordinary `x/bank` sends (`0%` fee) and free/spam transactions earn **zero** builder points.
2. **Counterparty Diversity Weighting:** Self-loops between a small cluster of addresses are heavily discounted; real volume across distinct senders, recipients, and KYA principals scores highest.
3. **Tier-2 Lean-4 Quality Multiplier:** Apps built on **Tier-2 Lean-4 verified Zabra Programs** (`x/verifier`) qualify for a governance-tunable multiplier (e.g., `1.25x–1.5x`).
4. **Epoch Rollover Cap (Protects Early Supply):** Early low-volume epochs enforce a strict `ZBR`-per-fee-dollar ceiling so a handful of early transactions cannot drain a full month's pool. Any unallocated `ZBR` rolls forward into future higher-volume epochs.

#### Potential Earnings vs. Reviewed Redemption Gate
- **Provisional Scoreboard:** Dashboards display **Potential `ZBR` Earnings** (`Pending Review / Provisional`) computed from deterministic on-chain `builder_id` fee events — never an instant liquid auto-claim balance.
- **Per-Epoch Redemption Ceiling & Manual Approval:**
  - Claims **below** the per-epoch redemption ceiling (e.g., `25,000 ZBR` / epoch per builder in Era 1, governance-tunable) proceed into vesting after automated anti-wash checks and a **7-day public challenge window**.
  - Claims **above** the ceiling trigger a **mandatory manual review** by Foundation / Governance (inspecting counterparty graph, KYA principal uniqueness, real product legitimacy, and absence of wash-loop self-dealing) before approval.
- **Multi-Year Release & Vesting:** Approved redemptions release over a **multi-year / 6–12+ month vesting or auto-staked schedule** (e.g., `20%–25%` unlocked upon approval, remainder streamed linearly). Confirmed wash-trading or spoofing forfeits provisional points back to the pool.

#### On-Chain Registry & Attribution (Live From Devnet)
- `x/settlement`: `MsgRegisterBuilder` / `MsgUpdateBuilder` bind ownership & `payout_address` to a `builder_id` (`[a-z0-9._-]{1,64}`) for perpetual on-chain payment residuals (`builder_share_bps = 2000`, hard cap `3000`). Optional `builder_id` on `MsgSettle` and `MsgCreateEscrow` is persisted on `Receipt` and `Escrow`, emitted on `settlement_settled` events (with `builder_fee` & `builder_payout`), and aggregated per `(builder_id, denom)` via `Query/Builder`, `Query/AllBuilders`, `Query/BuilderStats`, and `Query/AllBuilderStats`.
- `zabra-amm`: Optional `builder_id` on `ExecuteMsg::Swap`, emitted on swap events, and aggregated per `(builder_id, denom)` via `QueryMsg::BuilderStats` and `QueryMsg::AllBuilderStats`.

---

## 2. Three-Era Adaptive Equilibrium Curve (Net-Zero → Deflationary at Scale)

Hard-coding emissions to `0%` on a calendar date creates a security crisis during quiet market cycles. Zabra instead keeps a **small perpetual gross security floor (1.0%–1.5%/yr)** and lets **usage-driven burns automatically overtake issuance** as the network grows:

| Era | Network Lifecycle | Gross PoS Emission (`x/mint`) | Combined Burns (Gas + Settlement) | Net Supply Change | Labs / Foundation Revenue |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Era 1: Bootstrap** *(Years 1–3)* | Early builders & anchor apps | **7.0% → 4.0%** | ~0.1%–0.5% | **+4% to +6.5%** *(funds validators)* | Genesis allocation + 30% treasury fee share |
| **Era 2: Equilibrium** *(Years 4–6)* | High AI-agent & B2B volume | **3.0% → 1.5%** | ~1.5% | **~0% (Net-Zero)** | Real staking yield + reduced treasury share (e.g. 15%) |
| **Era 3: Mature Scale** *(Year 7+)* | Global settlement scale | **1.0%–1.5% floor** | **> 1.5%–3%+** | **Net Deflationary** | Purely **real non-inflationary staking yield** on held `ZBR` (treasury share drops toward 0%–5%, shifted to burn) |

**Credible Alignment for Labs / Foundation:** As the chain matures, governance shifts the `x/settlement` fee split from `50% stakers / 30% treasury / 20% burn` toward **`50% stakers / 5% treasury / 45% burn`**. Labs stops extracting ongoing treasury fees and wins alongside every other holder through real staking yield and supply compression.

**Nominal Staking APR from Emissions Alone** (at 67% bonded ratio):
- Year 1: $\approx 7.0\% / 0.67 \approx \mathbf{10.4\%}$ gross APR before validator commission.
- Year 8+: $\approx 1.5\% / 0.67 \approx \mathbf{2.2\%}$ gross base APR **plus real settlement & priority gas fees**.

---

## 3. Dual Burn Engines (Live From Genesis)

Zabra pairs two complementary, governance-tunable burn mechanisms so supply contraction tracks **both** compute demand and commercial volume:

### Engine 1 — Base Gas Fee Burn (EIP-1559 Style, Live in `chain/app/ante.go`)
- **`base_fee_burn_bps`:** Default **`5000` (50%)**, hard-capped at `8000` (80%) so validators always retain ≥ 20% of gas fees.
- Implemented directly in `BaseFeeBurnDecorator` right after `DeductFeeDecorator`: burns the configured fraction of base transaction gas fees paid in `uzbr` on every transaction (Zabra Programs, `x/kya`, `x/disclosure`, `x/settlement`, `x/bank`).
- Safely **no-ops** on `0uzbr` fees, `base_fee_burn_bps = 0`, and non-`uzbr` fee denoms (so future stablecoin gas denoms are never accidentally burned).
- Combined burns are recorded transparently in `x/settlement` `Stats.total_burned_uzbr`.

### Engine 2 — Protocol Settlement Fee Burn (`x/settlement`)
Traditional payment processors and app stores extract **2.9% + \$0.30** up to **30%**. Zabra charges **0% storefront/platform tax** and settles natively at **0.5% (50 bps)** by default (governance-tunable `[0, 500]` bps).

For a **100.00 ZBR** payment (`100,000,000 uzbr`):

| Recipient | Era 1 Share | Amount (`uzbr`) | Effective % of Gross | On-Chain Mechanism |
| :--- | :---: | ---: | :---: | :--- |
| **Merchant / Agent Service** | — | `99,500,000` | **99.50%** | Direct `SendCoins` to recipient |
| **Validators & Delegators** | 50% of fee | `250,000` | **0.25%** | Sent to `FeeCollector` → `x/distribution` |
| **Protocol Treasury** | 30% of fee *(→ 5% in Era 3)* | `150,000` | **0.15%** | Sent to `protocol_treasury` (`x/gov` controlled) |
| **Permanent Token Burn** | 20% of fee *(→ 45% in Era 3)* | `100,000` | **0.10%** | Destroyed via `bankKeeper.BurnCoins` |

> **Exact Conservation:** Integer division truncates downward (`fee = amount * fee_bps / 10000`, `staker = fee * 5000 / 10000`, `treasury = fee * 3000 / 10000`), and `burn = fee - staker - treasury`. Every single base unit is strictly conserved.

### Multi-Denom Stablecoin Settlement & `zbr_buyback_pool`
Commercial B2B and AI-agent commerce settles in whitelisted stablecoins (`allowed_denoms`, e.g. `uzbr`, `uusdc`) with **zero price oracle required**:
- **50% Stakers (`FeeCollector`):** Distributed in the settled stablecoin directly to `ZBR` validators & delegators as real non-inflationary yield via Cosmos SDK `x/distribution`.
- **30% Treasury (`protocol_treasury`):** Builds real USD runway without selling `ZBR`.
- **20% Buyback & Burn (`zbr_buyback_pool`):** Native `uzbr` fees are burned directly (`BurnCoins`). Non-`uzbr` stablecoins are **never burned** — they route to `zbr_buyback_pool` for future `ZBR` buy-and-burn execution, keeping bridged/issued dollar accounting exact.

---

## 4. Era-2 Structural Holding Sinks (Deferred Until Scale — Zero Early Friction)

To solve the **L1 Velocity Problem** without adding friction during Era 1 developer onboarding, three optional holding sinks are designed for governance activation in Era 2:

1. **Stake-for-Fee-Discount & Block-STM Priority Lanes:** Enterprises and high-volume AI agent fleets stake `ZBR` to unlock discounted settlement fees (e.g., 50 bps → 25 bps) and dedicated parallel execution priority — turning the heaviest users into permanent long-term holders.
2. **Slashable KYA & Tier-2 Lean-Verifier Attestation Bonds:** High-trust autonomous agents, compliance verifiers, and formal-verification auditors post `ZBR` bonds to back SLAs and on-chain Lean 4 verification attestations.
3. **Refundable State Storage Deposits:** Long-lived `x/disclosure` records and heavy deployed Zabra Programs lock a small refundable `ZBR` deposit (returned when pruned/deleted), aligning state-bloat maintenance with locked supply.

---

## 5. Worked Yield & Sustainability Scenarios (Year 3–5 Steady State)

Assumptions for illustration: **1.15B ZBR** supply, **67% bonded** (~770M ZBR staked), **50 bps** settlement fee, Era 1 split (`50/30/20`), hypothetical \$1.00 ZBR (ratios hold identically as % of market cap):

| Annual Settlement Volume (GMV) | Total Fees (0.5%) | Validators & Delegators (50%) | Protocol Treasury (30%) | Settlement Burn (20%) | Added Real Yield on Staked Supply |
| ---: | ---: | ---: | ---: | ---: | :---: |
| **\$50M** | \$250,000 | \$125,000 | \$75,000 | \$50,000 | +0.02% *(emissions carry early security)* |
| **\$500M** | \$2,500,000 | \$1,250,000 | \$750,000 | \$500,000 | +0.16% *(covers 21–50 node infra costs)* |
| **\$5B** | \$25,000,000 | \$12,500,000 | \$7,500,000 | \$5,000,000 | +1.62% *(matches full tail emission)* |
| **\$25B** | \$125,000,000 | \$62,500,000 | \$37,500,000 | \$25,000,000 | +8.12% *(net deflationary even before gas burn)* |

*(Adding Engine 1 Base Gas Fee Burn pulls the net-zero equilibrium point substantially closer during high-frequency Rust Program and AI-agent execution cycles.)*

---

## 6. Governance Changeability Matrix (100% Adjustable via `x/gov`)

Every economic lever can be tuned cleanly via on-chain `x/gov` proposals (`MsgUpdateParams`) **before** Era 2 or Era 3 kick in — while hard protocol caps protect builders from surprise platform extraction:

| Parameter | Module | Genesis Default | Hard Protocol Bounds | Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `settlement_fee_bps` | `x/settlement` | `50` (0.50%) | `[0, 500]` (max 5%) | Un-ruggable ceiling for merchants & agents |
| `staker_share_bps` | `x/settlement` | `5000` (50%) | Sum of 3 = `10000` | Rewards active validators & delegators |
| `treasury_share_bps` | `x/settlement` | `3000` (30%) | Sum of 3 = `10000` | Can taper toward `0`–`500` in Era 3 |
| `burn_share_bps` | `x/settlement` | `2000` (20%) | Sum of 3 = `10000` | Can step up toward `4500`+ in Era 3 |
| `builder_share_bps` | `x/settlement` | `2000` (20%) | `[0, 3000]` (max 30%) | Perpetual payment residual share (`10 bps` GMV default) for registered `builder_id`s |
| `base_fee_burn_bps` | `x/settlement` | `5000` (50%) | `[0, 8000]` (max 80%) | EIP-1559-style burn; `0` cleanly disables |
| `fee_denom` | `x/settlement` | `"uzbr"` | Non-empty string | Supports governance denom updates |
| Inflation min/max/rate | `x/mint` | 7% target | Standard SDK bounds | Controls Era 1 → Era 3 taper to 1.0%–1.5% floor |
| `minimum-gas-prices` | Local node | `0.0025uzbr` (prod) | Operator-tunable | Spam prevention paired with `x/feegrant` |

*Messaging note: Frame burns, staking discounts, and storage deposits strictly around network security equilibrium, spam prevention, and resource pricing — never as guaranteed financial returns.*
