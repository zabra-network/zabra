# Zabra L1 — 10-Minute Devnet Builder Quickstart

Go from zero to deploying a **Lean-4-verified Rust Program**, funding a **post-quantum Passkey/Vault wallet**, settling **`uusdc`**, and sending **private browser-proved WASM STARK USD transfers** in under 10 minutes.

---

## 1. Devnet Endpoints

| Service | Public Devnet Template | Local Devnet / Localnet |
| :--- | :--- | :--- |
| **Chain ID** | `zabra-devnet-1` | `zabra-local-1` |
| **CometBFT RPC** | `https://rpc.devnet.zabra.com` | `http://127.0.0.1:26657` |
| **REST / LCD API** | `https://api.devnet.zabra.com` | `http://127.0.0.1:1317` |
| **Dual-Asset Faucet** | `https://faucet.devnet.zabra.com` | `http://127.0.0.1:4500` |
| **Browser Playground** | `https://play.devnet.zabra.com` | `http://127.0.0.1:4600/playground.html` |

---

## 2. Option A — Zero-Install Browser Onboarding (2 Minutes)

Open **Zabra Pay** (`play.devnet.zabra.com` or `http://127.0.0.1:4600/playground.html`). The everyday controls are on the page. The protocol detail is one click down, under **Technical details** and **Network settings**.

1. **Create an account:** Click **Create an account** and choose a password (AES-256-GCM vault), or **Use a passkey instead** (WebAuthn PRF). This creates your **ML-DSA-65**, **ML-KEM-768**, and **STARK** keys in the browser. Save the backup file: it and your password are the only way back in.
2. **Get test money:** Click **Get test money** for 1,000 USDC + 100 ZBR in one transaction.
3. **Send a payment (`x/settlement`):** On the **Send** tab, enter an amount such as `40` USDC and a `@username` or address, then click **Send** and confirm. Open **Where the fee goes** to see the 0.50% split:
   - **50%** to `ZBR` stakers (`FeeCollector`) in real `uusdc`,
   - **30%** to `protocol_treasury`,
   - **20%** to `zbr_buyback_pool` (**`uusdc` is never burned**).
4. **Hold money privately (`x/confidential`):** On the **Private** tab:
   - **Make it private** locks the amount behind an ML-KEM-768 encrypted memo.
   - **How it stays private → Split it privately** generates a real **Winterfell Poseidon2 ZK-STARK** proof (~42 KB) in browser WebAssembly and submits it on-chain.
   - **Make public** brings an amount back to your normal balance.
5. **Give an agent a limit (`x/kya`):** On the **Agents** tab, name it, set the most it can spend per payment and per day, and click **Add agent**. Save its key when it is offered, because no copy is kept.
6. **Check the books:** In **Explorer**, open **Private money, checked every block** to see Turnstile solvency (`shielded - unshielded == bank_balance`) and supply conservation for every asset pool.

**Swap** and collectibles need their programs on the network. `deploy/devnet/bootstrap_devnet.sh` deploys them and writes their addresses to `web/network.json`. On a local network, enter them under **Network settings** at the bottom of any page.

---

## 3. Option B — Build With `@zabra/sdk` (TypeScript / Node / Browser)

```ts
import {
  ZabraClient,
  ZabraEmbeddedWallet,
  ZabraStarkWasm,
  msgSettle,
  msgRegisterPrincipal,
  msgRegisterAgent,
  msgSetAgentDenomLimit,
} from "@zabra/sdk";

const client = new ZabraClient({
  restUrl: "https://api.devnet.zabra.com",
  rpcUrl: "https://rpc.devnet.zabra.com",
  chainId: "zabra-devnet-1",
});

// 1. Embedded 3-key PQ wallet (ML-DSA-65 + ML-KEM-768 + canonical STARK sk16)
const wallet = await ZabraEmbeddedWallet.createWithPassphrase("strong-devnet-pass");
const provider = wallet.toWindowProvider(); // Standard window.zabra interface

// 2. Request 100 ZBR + 1,000 test USDC from the dual-asset faucet
await fetch("https://faucet.devnet.zabra.com/drip", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: wallet.address }),
});

// 3. Register principal (@handle + ML-KEM-768 pubkey) & spawn a USD-capped AI agent
await provider.signAndBroadcast(client, [
  msgRegisterPrincipal({
    creator: wallet.address,
    handle: "acme_ai",
    attestationCommitment: "sha256:kyb-hash",
    kemPubKeyHex: wallet.keyring.kemPublicKeyHex,
  }),
]);

// 4. Settle a $40.00 uusdc commercial invoice
const res = await provider.signAndBroadcast(client, [
  msgSettle({
    payer: wallet.address,
    recipient: "zabra1merchant...",
    amountUzbr: "40000000",
    denom: "uusdc",
    receiptHash: "sha256:invoice-1042",
  }),
]);
console.log("Settled tx:", res.txhash);
```

See [`docs/WALLET_STRATEGY.md`](WALLET_STRATEGY.md) for Passkey PRF, `window.zabra`, and `x/feegrant` gas abstraction details.

---

## 4. Option C — Scaffold, Lean-4 Verify & Deploy a Zabra Program (Rust)

```bash
# 1. Scaffold a Pure-Core + Thin-Adapter + Lean 4 Rust program
./scripts/create_zabra_program.sh my-app escrow

# 2. Run Rust unit tests + Lean 4 formal proof check (0 sorry)
./scripts/zabra_verify.sh programs/my-app

# 3. Compile & lower to CosmWasm MVP (outputs ~185 KB .wasm)
make build-programs

# 4. Store & instantiate on Devnet
build/zabrad tx program store programs/my-app/contract/target/wasm32-unknown-unknown/release/my_app_contract.wasm \
  --from builder --chain-id zabra-devnet-1 --node https://rpc.devnet.zabra.com --gas 4000000 --fees 0uzbr -y
```

See [`docs/FORMAL_VERIFICATION.md`](FORMAL_VERIFICATION.md) for the 3-tier verification ladder and 2-of-2 `x/verifier` quorum attestation flow.

---

## 5. Run the Full Local Devnet Stack on Your Laptop

```bash
# Terminal 1: Start 4-validator ML-DSA-65 + Block-STM cluster
make localnet-start

# Terminal 2: Start Dual-Asset Faucet (replace seed with any funded ML-DSA-65 key)
make faucet

# Terminal 3: Start CORS-free Browser Playground at http://127.0.0.1:4600/playground.html
make playground
```

---

## 6. Stablecoin Path From Devnet → Testnet → Mainnet

- **Devnet:** Genesis test `uusdc` distributed by the dual-asset faucet so builders can immediately ship USD-denominated apps, AI agents, and private payments.
- **Public Testnet:** Live relayer testing (`ibc-go v11` + Wasm ML-DSA-65 light client / relayer bridge) alongside sandbox API integration with a target licensed fiat-backed issuer.
- **Mainnet:** Native regulated USD stablecoin minted directly on Zabra by a licensed issuer (e.g., Brale, Paxos, Bridge/Stripe Open Issuance, or Agora) with **zero bridge risk**, full post-quantum end-to-end security, and built-in ACH/Wire on/off-ramps.
