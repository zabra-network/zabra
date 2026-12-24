# Zabra L1 — Post-Quantum Wallet & User Distribution Strategy

> **Core Problem:** Zabra is neither EVM (`secp256k1`) nor SVM (`Ed25519`), and enforces **NIST ML-DSA-65 (FIPS 204)** from Block 0. Standard browser extensions (MetaMask, Phantom, Keplr) cannot natively sign ML-DSA-65 transactions or prove Winterfell STARK transfers.

Zabra solves wallet distribution **without weakening post-quantum security** through a 3-layer strategy:

| Layer | Target Audience | Stage | Mechanism |
| :--- | :--- | :--- | :--- |
| **Layer 1: Embedded Isolated-Origin Wallet** (`wallet.zabra.com` + `ZabraConnectClient`) | Everyday users, B2B apps, mobile/web onboarding | **Devnet (LIVE)** | Isolated-origin popup/iframe with strict CSP + WebAuthn Passkey PRF (FaceID/TouchID) or PBKDF2 AES-256-GCM vault + `x/feegrant` gas sponsorship + `window.zabra` provider |
| **Layer 2: MetaMask Snap** (`@zabra/snap`) | Existing 30M+ crypto/MetaMask users | **Scaffold Ready → Public Testnet** | Sandboxed Snap (`snap/`) deriving identical 3-key PQ keyring via `snap_getEntropy`, paired with `ZabraSnapProvider` |
| **Layer 3: Native Wallet, Privy & Enterprise Custody** | Power users, AI agents, institutional treasuries | **Testnet → Mainnet** | Native Chrome/Mobile wallet + **Privy / Turnkey / DFNS** adapters implementing the exact same `ZabraWindowProvider` interface (1-line swap) |

---

## 1. Why Classical Extensions Don't Work (Even on EVM/SVM)

Even if Zabra ran an EVM or SVM VM, incumbent wallets still wouldn't provide post-quantum security or private USD UX:
1. **Vulnerable signatures:** `secp256k1` and `Ed25519` are broken by Shor's algorithm. Adding a classical signer fallback would void Zabra's Block-0 post-quantum guarantee.
2. **Missing encryption & ZK:** No incumbent extension natively holds an **ML-KEM-768** viewing keypair or executes our **604 KB Winterfell Poseidon2 WASM STARK prover**.
3. **Better UX exists:** Modern consumer and B2B apps embed passkey wallets and sponsor gas behind the scenes — dramatically higher conversion than extension popups and 24-word seed phrases.

---

## 2. Deterministic 3-Key Post-Quantum Keyring (`ZabraKeyring`)

Implemented in [`sdk/src/passkeyWallet.ts`](../sdk/src/passkeyWallet.ts), a **single 32-byte `masterSeed`** deterministically derives all three Zabra post-quantum keypairs:

| Key | Standard | Derivation Formula | Purpose |
| :--- | :--- | :--- | :--- |
| **Transaction Signer** | NIST FIPS 204 (**ML-DSA-65**) | `xi = SHA-256("zabra/wallet/mldsa65/v1" \|\| masterSeed)` (32 B) | Derives `zabra1...` address & signs Cosmos `SIGN_MODE_DIRECT` transactions |
| **Privacy / Viewing Key** | NIST FIPS 203 (**ML-KEM-768**) | `d \|\| z = SHA-256("zabra/wallet/mlkem768/v1/a" \|\| masterSeed) \|\| SHA-256("zabra/wallet/mlkem768/v1/b" \|\| masterSeed)` (64 B) | Decrypts confidential memos & creates 1,148-byte voluntary disclosure grants |
| **Shielded Spend Secret** | Goldilocks Field Pair (`sk16`) | `raw = SHA-256("zabra/wallet/stark-sk/v1" \|\| masterSeed)[0..16]`; reduce each 64-bit LE limb `mod (2^64 - 2^32 + 1)` | Derives Poseidon2 `owner_pk_hash`, computes nullifiers, & proves STARK spends |

---

## 3. Vault Encryption Formats (`EncryptedVaultRecord` v1)

Both modes encrypt `masterSeed` (32 bytes) with **AES-256-GCM** (random 12-byte IV, 128-bit tag):

```json
{
  "version": 1,
  "kdf": "webauthn-prf | pbkdf2-sha256",
  "iterations": 210000,
  "saltHex": "<16-byte random hex>",
  "nonceHex": "<12-byte random hex>",
  "ciphertextHex": "<48-byte AES-256-GCM ciphertext+tag hex>",
  "address": "zabra1...",
  "credentialIdB64": "<optional WebAuthn credential ID>"
}
```

- **WebAuthn Passkey PRF (`kdf: "webauthn-prf"`):** Uses the authenticator's PRF extension with salt `"zabra/passkey-prf/vault/v1"`, then hashes `SHA-256("zabra/passkey-prf/kek/v1" || prfOutput)` to wrap `masterSeed`. Zero passwords, biometric unlock on FaceID/TouchID/YubiKey.
- **Passphrase Vault (`kdf: "pbkdf2-sha256"`):** Automatic fallback for browsers/devices without WebAuthn PRF support (`210,000` PBKDF2-SHA256 iterations). Also powers portable JSON backup export/import.

---

## 4. Standard `window.zabra` Provider API

Every embedded wallet, future MetaMask Snap bridge, and future Zabra Chrome Extension exposes the same minimal interface:

```ts
interface ZabraWindowProvider {
  readonly isZabra: true;
  readonly version: "1";
  connect(): Promise<{ address: string; kemPublicKeyHex: string }>;
  getAddress(): string;
  getKemPublicKeyHex(): string;
  getStarkSkHex(): string;
  signDirect(messages: ProtoMessage[], opts: SignDirectOptions): Uint8Array;
  signAndBroadcast(
    client: ZabraClient,
    messages: ProtoMessage[],
    opts?: { gasLimit?: bigint | number; feeUzbr?: bigint | number; memo?: string; waitForCommit?: boolean }
  ): Promise<{ txhash: string; code: number; rawLog: string; height?: string }>;
}
```

**Gasless App Onboarding (`x/feegrant`):** Apps sponsor tiny `uzbr` gas fees invisibly using `msgSponsorGas` so end users and AI agents only ever hold and reason about USD (`uusdc`).

---

## 5. Rollout Roadmap & Stablecoin Synergy

1. **Devnet (Complete):** `ZabraKeyring`, `ZabraEmbeddedWallet` (Passkey PRF + AES-256-GCM fallback), `window.zabra`, dual-asset faucet (`uzbr` + `uusdc`), and hosted Browser Devnet Playground.
2. **Public Testnet:** Publish `@zabra/sdk` to npm, ship **Zabra MetaMask Snap** (`@zabra/snap`) using the exact `ZabraKeyring` derivation spec, and add WalletConnect v2 / session keys (`x/authz`).
3. **Mainnet:** Launch native Zabra extension & mobile wallet showcasing private USD balances, 1-click auditor viewing-key grants, Lean 4 verified program badges, and `x/kya` agent kill switches — alongside institutional KMS/MPC integrations.
