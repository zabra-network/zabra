# Zabra Asset & DEX Architecture (`x/tokenfactory`, `zabra-nft`, `zabra-amm`)

Zabra provides a **canonical, formally verified asset & liquidity bedrock** for builders creating native tokens, digital objects/NFTs, software licenses, game items, and real-world assets — without forcing creators to write unaudited boilerplate contracts.

---

## 1. Components

| Component | Path | Security / Assurance | Purpose |
| :--- | :--- | :--- | :--- |
| **`x/tokenfactory`** | `chain/x/tokenfactory/` | Native Go module (hard-blocks `uzbr`, non-confiscatory burn, irreversible admin renounce) | Permissionless native `x/bank` tokens (`factory/<creator>/<subdenom>`) |
| **`programs/zabra-nft`** | `programs/zabra-nft/` | Pure Rust core + **4 zero-`sorry` Lean 4 theorems** (`NftSpec.lean`) | Metaplex-Core-style NFTs with optional ML-KEM-768 encrypted private metadata |
| **`programs/zabra-amm`** | `programs/zabra-amm/` | Pure Rust core + **4 zero-`sorry` Lean 4 theorems** (`AmmSpec.lean`) | Singleton upgradeable multi-pool constant-product DEX (`x * y = k`) |
| **Zabra Studio** | `web/studio.html` | Connects via local PQ vault or isolated `wallet.zabra.com` | One-click token + NFT deployer & pool launch hand-off |
| **Zabra Swap** | `web/swap.html` | Live quote + slippage guard + isolated PQ signer | Swap UI, pool creation, and LP add/remove |

### Why Native `x/tokenfactory` Beats CW20 for Fungible Tokens
Every `factory/<creator>/<subdenom>` token is a real `x/bank` coin: it works automatically in `wallet.zabra.com`, `explorer.zabra.com`, IBC transfers, `x/kya` per-denom spend caps, and `zabra-amm` pools with zero wrapping or approval transactions.
*(For teams that need custom programmable token hooks, `programs/zabra-token/` remains available as a Lean-4-verified CosmWasm blueprint.)*

---

## 2. Lean 4 Mathematical Guarantees

- **`programs/zabra-nft/verification/NftSpec.lean`:**
  1. `mint_unique_and_bounded` — creator-only, unlocked collection, unique ID, respects `maxSupply`.
  2. `transfer_preserves_supply_and_requires_owner` — strictly owner-only, rejects self-transfer.
  3. `burn_decreases_supply_and_requires_owner` — owner-only, decrements `activeSupply` safely.
  4. `mint_then_burn_roundtrip` — mint + burn leaves `activeSupply` invariant.
- **`programs/zabra-amm/verification/AmmSpec.lean`:**
  1. `swap_preserves_k_invariant` — `newReserveIn * newReserveOut ≥ reserveIn * reserveOut` on every swap (zero rounding-drain exploits).
  2. `swap_output_strictly_bounded` — `0 < amountOut < reserveOut` and `amountOut ≥ minOut`.
  3. `remove_liquidity_conserves_solvency` — proportional withdrawals never exceed pool reserves.
  4. `protocol_fee_never_exceeds_input` — `protocolFee ≤ amountIn` and `protocolFee + netIn = amountIn`.

---

## 3. Where Does Liquidity Come From?

A DEX contract provides the **rails**, not the capital. On a new L1, liquidity comes from four practical, compounding sources:

1. **Creator-Seeded Launch Pools (`Zabra Studio` → `Zabra Swap`):**
   - Just like deploying a token on Solana/Base, projects creating a `factory/<creator>/<subdenom>` token seed their own initial `Token / USDC` or `Token / ZBR` pool directly in the launch flow.
   - `MINIMUM_LIQUIDITY = 1,000` is permanently locked on pool creation to prevent first-LP share-inflation attacks.
2. **Protocol-Owned Anchor Liquidity + the `zbr_buyback_pool` Loop:**
   - The Zabra Foundation / Treasury seeds the foundational **`ZBR / USDC`** pool at Mainnet launch (e.g., modest initial depth paired with licensed `x/issuer` USD).
   - Once that pool is live, `x/settlement`'s `zbr_buyback_pool` (which receives 20% of all non-`uzbr` commercial settlement fees) can be swapped via a permissionless crank through `ZBR / USDC` and burned — creating continuous organic volume and deepening buy-side liquidity.
3. **Organic LP Fee Yield + Targeted Ecosystem Incentives:**
   - LPs earn **0.25% (`25 bps`)** of every swap (adjustable per pool up to `100 bps`), automatically compounded into the pool reserves.
   - Optionally, Year-1 ecosystem grants/liquidity-mining rewards can bootstrap depth on key pairs (`ZBR/USDC`, verified RWA/stablecoin pairs) without diluting long-term `ZBR` monetary policy.
4. **Licensed Stablecoin Issuers & IBC Bridges:**
   - Regulated native USD minted via `x/issuer` and Cosmos IBC assets bring real external stablecoin liquidity onto Zabra as the quote asset for every pair.

---

## 4. Upgradeability & Path to a Full Institutional DEX

**Yes — `zabra-amm` is explicitly built to evolve into a full DEX without migrating user funds.**

1. **Built-In `migrate` Entry Point (No Liquidity Drain on Upgrade):**
   - Both `zabra-amm` and `zabra-nft` expose `#[entry_point] pub fn migrate(...)` controlled by the contract `admin` (set to **timelocked `x/gov` / multisig** on Mainnet — guarded by `GovernanceGuardDecorator` against surprise upgrades).
   - Pools and native `x/bank` balances stay right inside the same singleton contract address across upgrades.
2. **Why Native `x/bank` Denoms Prevent Lock-In:**
   - Because tokens live in `x/bank` rather than locked inside a proprietary DEX wrapper, third-party DEXs, orderbooks, and aggregators can coexist and compete freely on Zabra.
3. **Evolution Roadmap:**
   - **v1 (Live Today):** Constant-product `x * y = k` multi-pool AMM, Lean-4-verified, 0.25% LP + 0.05% protocol fee, native `x/bank` coins.
   - **v2 (Curve Expansion):** Add **StableSwap** pools (`uusdc` ↔ `uzusd` ↔ other licensed stables with near-zero slippage) + **multi-hop router** (`Token A → USDC → Token B`).
   - **v3 (Institutional Grade):** Concentrated liquidity (Uniswap v3-style ticks) or a **hybrid CLOB** running on Block-STM parallel execution + **private/ZK intent-based execution** leveraging `x/confidential` so large institutional trades avoid MEV front-running.
