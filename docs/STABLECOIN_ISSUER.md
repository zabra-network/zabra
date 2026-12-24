# Zabra L1 — Native Regulated Stablecoin Issuer & Relayer Module (`x/issuer`)

`x/issuer` enables **licensed fiat-backed stablecoin issuers** (e.g., Brale, Bridge/Stripe Open Issuance, Paxos, Circle, Agora) and **testnet stablecoin relayers** to mint and redeem native `x/bank` denominations on Zabra L1 — plugging straight into `x/settlement`, `x/kya`, `x/confidential`, and `x/distribution` real-yield staker rewards.

---

## 1. Security Guarantees

| Rule | How It Is Enforced |
| :--- | :--- |
| **`uzbr` is untouchable** | `RegisterAsset`, `Mint`, `Burn`, and `SendRestrictionFn` all hard-reject/skip `uzbr` (`ErrProtectedDenom`). No issuer can ever mint, burn, pause, or freeze native `ZBR`. |
| **Governance-only onboarding on mainnet** | `Params.permissionless_register = false` and `Params.registrars = []` by default — registering a new regulated issuer requires an `x/gov` proposal. |
| **Hard supply caps** | Every `Mint` verifies `live_supply + amount <= asset.supply_cap` (`ErrSupplyCapExceeded`). |
| **Strictly non-confiscatory burn** | `MsgBurn` only burns tokens held by the issuer's **own** account (after a user sends tokens to redeem fiat). It can never pull funds from user wallets. |
| **Scoped compliance (`SendRestrictionFn`)** | Attached to `app.BankKeeper.AppendSendRestriction`, checking `Paused` and `FreezeEnabled` strictly for that asset's denom. Freezing an account on `uzusd` never affects `uzbr` or other tokens. |

---

## 2. How It Integrates With the Rest of Zabra

1. **Issuer onboarding:** Governance approves a regulated issuer via `MsgRegisterAsset` (setting `denom`, `issuer`, `pauser`, `supply_cap`, `freeze_enabled`, and reserve attestation `metadata_uri`).
2. **Commercial settlement whitelist:** Governance adds the denom (e.g., `uzusd`) to `x/settlement`'s `allowed_denoms` so:
   - **50%** of commercial settlement fees flow to `ZBR` stakers in real USD (`FeeCollector`),
   - **30%** flows to `protocol_treasury`,
   - **20%** flows to `zbr_buyback_pool` (**never burned**).
3. **Private shielded USD (optional):** Governance adds the denom to `x/confidential`'s `supported_assets` with its own isolated Merkle tree, nullifier set, Hard Turnstile, and outflow circuit breaker.
4. **Testnet relayer flow:** On public testnet, a relayer key is registered as the `issuer` for testnet bridged `uusdc`, calling `MsgMint` on verified inbound deposits and `MsgBurn` on verified outbound withdrawals.

---

## 3. CLI & SDK Commands

```bash
# Register a regulated asset (gov authority or whitelisted registrar only)
zabrad tx issuer register-asset uzusd zabra1issuer... 100000000 \
  --pauser zabra1pauser... --freeze-enabled --metadata-uri "https://zabra.com/reserves/uzusd"

# Mint within cap / Redeem burn from issuer balance
zabrad tx issuer mint uzusd zabra1alice... 50000000 --from issuer
zabrad tx issuer burn uzusd 5000000 --from issuer

# Compliance controls (strictly scoped to uzusd)
zabrad tx issuer freeze uzusd zabra1acct... "compliance-review" --from pauser
zabrad tx issuer unfreeze uzusd zabra1acct... --from pauser
zabrad tx issuer set-paused uzusd true --from pauser

# Queries (also exposed at /zabra/issuer/v1/*)
zabrad query issuer asset uzusd
zabrad query issuer assets
zabrad query issuer frozen uzusd zabra1acct...
```

TypeScript builders in `@zabra/sdk`: `msgRegisterAsset`, `msgIssuerMint`, `msgIssuerBurn`, `msgIssuerSetPaused`, `msgIssuerFreezeAccount`, `msgIssuerUnfreezeAccount`, plus `client.getIssuedAsset`, `client.getAllIssuedAssets`, and `client.isAccountFrozen`.
