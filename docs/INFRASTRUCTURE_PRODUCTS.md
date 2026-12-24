# Zabra L1 — First-Party Commercial Infrastructure Strategy

Zabra Labs operates a suite of **non-monopolistic, first-party infrastructure products** under **`zabra.com`**. The goal is simple: be the **first, fastest, and most reliable** provider for builders and institutions on Zabra — generating sustainable, recurring off-chain revenue alongside `ZBR` holdings and protocol treasury share, **without ever locking out third-party competitors**.

---

## Core Principle: Credible Neutrality & Zero Monopoly

Every core infrastructure component is **open-source, self-hostable, and replaceable**:
- Anyone can run a full node, sentry, RPC gateway (`scripts/zabra_rpc_gateway.ts`), explorer (`web/explorer.html`), faucet, or Watchtower from this repository.
- `@zabra/sdk` accepts arbitrary RPC/REST URLs and multi-provider failover lists.
- Protocol consensus gives **zero fee discounts, ordering priority, or special access** to Zabra Labs endpoints.
- Zabra Labs wins on **uptime SLA, post-quantum UX, low-latency global routing, and formal-verification expertise** — the same playbook Helius (Solana), Alchemy/Infura (Ethereum), and Etherscan proved at scale.

---

## The Four First-Party Products

### 1. Zabra RPC Cloud (`rpc.zabra.com` / `api.zabra.com`)
Managed, high-availability CometBFT RPC, Cosmos REST, gRPC, and WebSocket gateway built directly on `scripts/zabra_rpc_gateway.ts` (devnet) scaling to multi-region load-balanced sentries + ClickHouse/Postgres indexer (mainnet).

- **Why builders pay:** ML-DSA-65 transactions are larger (~5.5 KB standard, ~42 KB STARK proofs), so reliable ingress, smart retries, and dedicated archive indexing matter more than on legacy chains.
- **Tiers (illustrative target pricing):**

| Tier | Rate Limit | Burst | Price | Includes |
| :--- | :--- | :--- | :--- | :--- |
| **Free (Devnet / Hobby)** | 60 req/min | 20 | \$0/mo | Public shared endpoints, standard retention |
| **Builder** | 600 req/min | 120 | \$49/mo | API key auth, usage metrics, priority routing |
| **Scale** | 3,000 req/min | 500 | \$299/mo | Dedicated sentry pool, archive queries, webhooks |
| **Enterprise / Institutional** | 12,000+ req/min | 2,000+ | Custom (\$1,500+/mo) | Private VPC peering, 99.95% SLA, audit exports |

- **Billing integration:** `GET /admin/metrics` (protected by `X-Zabra-Admin-Token`) exposes per-key request counts, rate-limit hits, error counts, and `p50`/`p95` latencies, ready to feed directly into **Stripe** or **on-chain `uusdc` `x/settlement` invoices**.

### 2. Zabra Explorer & Audit Hub (`explorer.zabra.com`)
Public block, transaction, address, and KYA identity explorer paired with **live whole-network solvency auditing** and **Lean 4 verified program badges**.

- **Free public utility:** Search by block height, tx hash, or `zabra1...` address; live `x/confidential` Turnstile checks; `x/settlement` multi-denom volume & `zbr_buyback_pool` tracker; `x/issuer` regulated asset directory.
- **Monetization paths:**
  - Verified project metadata / trust badges & API indexing tier (Etherscan model).
  - Institutional compliance reporting packs (scheduled PDF/CSV exports of ML-KEM-768 disclosed receipts & Turnstile attestations).

### 3. Zabra Wallet, Confidential Relayer & Gas Paymaster (`wallet.zabra.com` / `relay.zabra.com`)
Isolated-origin Passkey-protected post-quantum signer (`web/wallet.html` + `sdk/src/walletConnect.ts`) paired with:
- **Confidential Relayer (`scripts/zabra_relayer.ts`):** Pre-verifies ZK-STARK proofs locally and broadcasts `MsgConfidentialTransfer` / `MsgUnshield` using the relayer's own gas-payer key so user submitter addresses stay off-chain.
- **Managed `x/feegrant` Gas Sponsorship API:** Apps pre-fund USDC/ZBR, Zabra sponsors user gas cleanly with abuse protection + optional licensed USD on/off-ramp widget referrals.

- **Why apps pay:** Consumer and AI-agent apps want zero-friction onboarding without forcing every user to buy `ZBR` before their first `uusdc` settlement.
- **How the Paymaster works:**
  1. App pre-funds a USDC/ZBR sponsorship balance with Zabra Labs.
  2. App submits a signed intent to the Paymaster API.
  3. Zabra Labs issues a scoped, rate-limited `x/feegrant` allowance on-chain so users transact seamlessly while Zabra collects a small managed-service margin (e.g., 5–10% markup or flat monthly seat fee).
  4. Long-term add-on: licensed fiat on/off-ramp widget referrals (e.g., Brale / Bridge / Stripe).

### 4. Zabra Verify (`verify.zabra.com`)
Formal Verification-as-a-Service leveraging Zabra's Lean 4 verification pipeline (`scripts/zabra_verify.sh` and `x/verifier`).

- **Why teams pay:** Tier 2 Lean 4 attestations require a **2-of-2 quorum** of independent verifiers. Protocols seeking institutional trust and wallet "Mathematically Verified" badges gladly pay for fast-track proof review, reproducible builds, and independent co-signing.
- **Pricing (illustrative):**
  - Automated CI proof-check API (Tier 0/1): Free / \$99/mo team plan.
  - Tier 2 Lean 4 audit & co-signature engagement: \$5k–\$25k fixed scope per program + optional annual re-verification on upgrade.

### 5. Zabra Studio (`studio.zabra.com`)
Canonical native token (`x/tokenfactory`) and Lean-4-verified NFT (`programs/zabra-nft`) deployer — built for serious digital assets, licenses, tickets, and RWAs rather than meme casinos.
- **Monetization:** Small flat protocol/UI creation fee (default `1 ZBR` in `x/tokenfactory`) + optional creator launch tooling.

### 6. Zabra Swap (`swap.zabra.com`)
First-party frontend & routing interface for the open, upgradeable, Lean-4-verified `programs/zabra-amm` DEX (`0.25%` LP fee + `0.05%` protocol fee capped at `0.50%`).
- See [`docs/ASSET_AND_DEX_ARCHITECTURE.md`](ASSET_AND_DEX_ARCHITECTURE.md) for liquidity sources and the v1 → v3 upgrade roadmap.

---

## Running the RPC Cloud Gateway Locally / in Devnet

```bash
# Start gateway in front of localnet or devnet sentry
ZABRA_ADMIN_TOKEN=dev-secret \
ZABRA_API_KEYS_JSON='[{"key":"zb_builder_demo","label":"Acme App","tier":"builder"}]' \
node --experimental-strip-types scripts/zabra_rpc_gateway.ts \
  --host 127.0.0.1 \
  --port 4700 \
  --rpc http://127.0.0.1:26657 \
  --rest http://127.0.0.1:1317

# Check health & metrics
curl -s http://127.0.0.1:4700/health | jq .
curl -s -H "X-Zabra-Admin-Token: dev-secret" http://127.0.0.1:4700/admin/metrics | jq .
```

In `deploy/devnet/docker-compose.yml`, the `rpc-gateway` service fronts `rpc-sentry`, and Caddy routes both `rpc.devnet.zabra.com` and `api.devnet.zabra.com` through it automatically.

---

## Illustrative Unit Economics (Annualized Infrastructure Revenue)

*These are planning scenarios — not forecasts — illustrating how lean first-party infra covers operating costs even before protocol fee scale.*

| Stage | Est. Infra Hosting Cost | Illustrative Customer Mix | Est. Monthly Infra Revenue | Net Infra Margin |
| :--- | :--- | :--- | :--- | :--- |
| **Public Devnet** | \$150–\$400/mo | Free builders + early partners | \$0 | -\$150 to -\$400/mo |
| **Early Mainnet (6–12 mo)** | \$2,500–\$5,000/mo | 25 Builder + 5 Scale + 1 Enterprise + 1 Verify audit/mo | ~\$10k–\$15k/mo | **+\$5k–\$10k/mo** (self-sustaining) |
| **Growth Mainnet** | \$15,000–\$25,000/mo | 150 Builder + 30 Scale + 5 Enterprise + Paymaster + Verify | ~\$35k–\$60k+/mo | **+\$20k–\$35k+/mo** |

---

## Open-Ecosystem Guardrails

- Third-party RPC providers (e.g., future Helius/QuickNode/Alchemy-style partners) receive identical documentation, snapshot access, and P2P peering.
- Community explorers can index the exact same public REST/gRPC endpoints (`/zabra/confidential/v1/audits`, `/zabra/settlement/v1/denom-stats`, `/zabra/issuer/v1/assets`, `/zabra/verifier/v1/attestations`).
- Governance (`docs/GOVERNANCE.md`) prohibits hard-coding any privileged Zabra Labs endpoint into consensus or default transaction validity.
