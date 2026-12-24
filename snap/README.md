# `@zabra/snap` — Zabra Post-Quantum MetaMask Snap

Gives existing MetaMask users **2-click access to Zabra L1** with **zero new seed phrases** and **zero compromise on post-quantum security**.

- Uses MetaMask's isolated `snap_getEntropy` endpoint with salt `"zabra/metamask-snap/master-seed/v1"`.
- Derives the exact same 3-key post-quantum keyring (`ZabraKeyring`: **ML-DSA-65** signer, **ML-KEM-768** encryption/disclosure key, canonical **Goldilocks STARK `sk16`**).
- Displays a native MetaMask `snap_dialog` confirmation before every ML-DSA-65 signature or ML-KEM-768 memo decryption.
- Connects seamlessly via `ZabraSnapProvider` in `@zabra/sdk`, implementing the exact same `ZabraWindowProvider` interface as `wallet.zabra.com` and future Privy/Turnkey adapters.

## Usage in Any Zabra dApp

```ts
import { ZabraSnapProvider, ZabraClient, msgSettle } from "@zabra/sdk";

const snap = new ZabraSnapProvider(window.ethereum, "npm:@zabra/snap");
const { address } = await snap.connect();

const client = new ZabraClient({
  restUrl: "https://api.devnet.zabra.com",
  rpcUrl: "https://rpc.devnet.zabra.com",
  chainId: "zabra-devnet-1",
});

await snap.signAndBroadcast(client, [
  msgSettle({ payer: address, recipient: "zabra1merchant...", amountUzbr: "40000000", denom: "uusdc" }),
]);
```

## Development & Publishing (Public Testnet)
1. Install dependencies (`npm install`) with internet access.
2. Bundle `dist/index.js` with `@metamask/snaps-cli` (`mm-snap build`) and update `snap.manifest.json` `shasum`.
3. Test locally in **MetaMask Flask** (`local:http://localhost:8080`).
4. Submit `@zabra/snap` to MetaMask's Snaps Directory for production one-click installs.
