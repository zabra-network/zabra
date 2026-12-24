/**
 * Zabra L1 Embedded Passkey & Encrypted Vault Wallet (`ZabraKeyring` + `ZabraEmbeddedWallet`).
 *
 * Derives all three post-quantum keypairs deterministically from one 32-byte master seed:
 *   1. ML-DSA-65 (FIPS 204) transaction & consensus signer -> `zabra1...` address
 *   2. ML-KEM-768 (FIPS 203) encryption keypair -> confidential memos & voluntary disclosure
 *   3. Canonical Goldilocks STARK spend secret (`sk16`, both limbs `< 2^64 - 2^32 + 1`)
 *
 * Seed protection supports:
 *   - WebAuthn Passkey PRF hardware-backed wrapping key (FaceID / TouchID / YubiKey)
 *   - Passphrase-derived AES-256-GCM vault (PBKDF2-SHA256, 210,000 iterations)
 *
 * Zero external dependencies beyond WebCrypto + `@noble/post-quantum`; works identically
 * in Node.js 22+ and modern browsers.
 */

import type { ZabraClient } from "./client.ts";
import { bytesToHex, generateKemKeyPair, hexToBytes } from "./pqcrypto.ts";
import type { Bech32Address, HexString, ProtoMessage } from "./types.ts";
import { ZabraWallet, type SignDirectOptions } from "./wallet.ts";

export const GOLDILOCKS_MODULUS = 0xffff_ffff_0000_0001n;
export const DEFAULT_PBKDF2_ITERATIONS = 210_000;
export const DEFAULT_VAULT_STORAGE_KEY = "zabra.embedded.vault.v1";

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder();

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto subtle API is required for ZabraEmbeddedWallet");
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function sha256Tag(tag: string, data: Uint8Array): Promise<Uint8Array> {
  const digest = await getSubtle().digest("SHA-256", toArrayBuffer(concatBytes(TEXT_ENC.encode(tag), data)));
  return new Uint8Array(digest);
}

/** Ensures both 64-bit LE limbs of a 16-byte STARK spend key are canonical (`< GOLDILOCKS_MODULUS`). */
function canonicalizeStarkSk16(raw16: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  const src = new DataView(raw16.buffer, raw16.byteOffset, 16);
  const dst = new DataView(out.buffer, out.byteOffset, 16);
  dst.setBigUint64(0, src.getBigUint64(0, true) % GOLDILOCKS_MODULUS, true);
  dst.setBigUint64(8, src.getBigUint64(8, true) % GOLDILOCKS_MODULUS, true);
  return out;
}

/**
 * Deterministic 3-key post-quantum keyring derived from a single 32-byte master seed.
 */
export class ZabraKeyring {
  readonly masterSeed: Uint8Array;
  readonly wallet: ZabraWallet;
  readonly address: Bech32Address;
  readonly kemPublicKey: Uint8Array;
  readonly kemSecretKey: Uint8Array;
  readonly kemPublicKeyHex: HexString;
  readonly starkSk16: Uint8Array;
  readonly starkSkHex: HexString;

  private constructor(
    masterSeed: Uint8Array,
    wallet: ZabraWallet,
    kemPublicKey: Uint8Array,
    kemSecretKey: Uint8Array,
    starkSk16: Uint8Array
  ) {
    this.masterSeed = masterSeed;
    this.wallet = wallet;
    this.address = wallet.address;
    this.kemPublicKey = kemPublicKey;
    this.kemSecretKey = kemSecretKey;
    this.kemPublicKeyHex = bytesToHex(kemPublicKey);
    this.starkSk16 = starkSk16;
    this.starkSkHex = bytesToHex(starkSk16);
  }

  /** Generates a fresh random 32-byte master seed and derives all 3 PQ keypairs. */
  static async generate(prefix = "zabra"): Promise<ZabraKeyring> {
    const seed = new Uint8Array(32);
    globalThis.crypto.getRandomValues(seed);
    return ZabraKeyring.fromMasterSeed(seed, prefix);
  }

  /** Deterministically derives ML-DSA-65, ML-KEM-768, and canonical STARK `sk16` from `masterSeed32`. */
  static async fromMasterSeed(masterSeed32: Uint8Array, prefix = "zabra"): Promise<ZabraKeyring> {
    if (masterSeed32.length !== 32) {
      throw new Error(`masterSeed must be exactly 32 bytes (got ${masterSeed32.length})`);
    }
    const seedCopy = masterSeed32.slice();
    const mldsaSeed = await sha256Tag("zabra/wallet/mldsa65/v1", seedCopy);
    const kemSeedA = await sha256Tag("zabra/wallet/mlkem768/v1/a", seedCopy);
    const kemSeedB = await sha256Tag("zabra/wallet/mlkem768/v1/b", seedCopy);
    const starkRaw = await sha256Tag("zabra/wallet/stark-sk/v1", seedCopy);

    const wallet = await ZabraWallet.fromSeed(mldsaSeed, prefix);
    const kem = generateKemKeyPair(concatBytes(kemSeedA, kemSeedB));
    const starkSk16 = canonicalizeStarkSk16(starkRaw.slice(0, 16));
    return new ZabraKeyring(seedCopy, wallet, kem.publicKey, kem.secretKey, starkSk16);
  }
}

export interface EncryptedVaultRecord {
  version: 1;
  kdf: "pbkdf2-sha256" | "webauthn-prf";
  iterations?: number;
  saltHex: HexString;
  nonceHex: HexString;
  ciphertextHex: HexString;
  address: Bech32Address;
  credentialIdB64?: string;
}

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    toArrayBuffer(TEXT_ENC.encode(passphrase)),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt: toArrayBuffer(salt), iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function importRawAesKey(rawKey32: Uint8Array): Promise<CryptoKey> {
  if (rawKey32.length !== 32) {
    throw new Error(`PRF wrapping key must be 32 bytes (got ${rawKey32.length})`);
  }
  return getSubtle().importKey("raw", toArrayBuffer(rawKey32), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Encrypts a 32-byte master seed using either a passphrase (PBKDF2-SHA256) or a
 * raw 32-byte hardware wrapping key (e.g. WebAuthn Passkey PRF output).
 */
export async function encryptMasterSeed(
  masterSeed32: Uint8Array,
  opts: {
    passphrase?: string;
    wrappingKey?: Uint8Array;
    address: Bech32Address;
    iterations?: number;
    credentialIdB64?: string;
  }
): Promise<EncryptedVaultRecord> {
  if (masterSeed32.length !== 32) {
    throw new Error(`masterSeed must be 32 bytes (got ${masterSeed32.length})`);
  }
  const subtle = getSubtle();
  const salt = new Uint8Array(16);
  const nonce = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(nonce);

  let aesKey: CryptoKey;
  let kdf: EncryptedVaultRecord["kdf"];
  let iterations: number | undefined;
  if (opts.wrappingKey) {
    aesKey = await importRawAesKey(opts.wrappingKey);
    kdf = "webauthn-prf";
  } else if (opts.passphrase && opts.passphrase.length >= 6) {
    iterations = opts.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
    aesKey = await derivePassphraseKey(opts.passphrase, salt, iterations);
    kdf = "pbkdf2-sha256";
  } else {
    throw new Error("Provide either a 32-byte wrappingKey or a passphrase of at least 6 characters");
  }

  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: 128 },
    aesKey,
    toArrayBuffer(masterSeed32)
  );
  return {
    version: 1,
    kdf,
    iterations,
    saltHex: bytesToHex(salt),
    nonceHex: bytesToHex(nonce),
    ciphertextHex: bytesToHex(new Uint8Array(ct)),
    address: opts.address,
    credentialIdB64: opts.credentialIdB64,
  };
}

/** Decrypts an `EncryptedVaultRecord` back into its 32-byte master seed. */
export async function decryptMasterSeed(
  vault: EncryptedVaultRecord,
  opts: { passphrase?: string; wrappingKey?: Uint8Array }
): Promise<Uint8Array> {
  if (vault.version !== 1) {
    throw new Error(`Unsupported Zabra vault version: ${String((vault as { version: unknown }).version)}`);
  }
  const subtle = getSubtle();
  const salt = hexToBytes(vault.saltHex);
  const nonce = hexToBytes(vault.nonceHex);
  const ciphertext = hexToBytes(vault.ciphertextHex);

  let aesKey: CryptoKey;
  if (vault.kdf === "webauthn-prf") {
    if (!opts.wrappingKey) throw new Error("Passkey PRF wrappingKey is required to unlock this vault");
    aesKey = await importRawAesKey(opts.wrappingKey);
  } else {
    if (!opts.passphrase) throw new Error("Passphrase is required to unlock this vault");
    aesKey = await derivePassphraseKey(
      opts.passphrase,
      salt,
      vault.iterations ?? DEFAULT_PBKDF2_ITERATIONS
    );
  }

  const pt = await subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: 128 },
    aesKey,
    toArrayBuffer(ciphertext)
  );
  return new Uint8Array(pt);
}

/** Minimal storage interface matching `localStorage` or an in-memory map. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** Standard `window.zabra` provider interface for web apps and dApps. */
export interface ZabraWindowProvider {
  readonly isZabra: true;
  readonly version: "1";
  connect(): Promise<{ address: Bech32Address; kemPublicKeyHex: HexString }>;
  getAddress(): Bech32Address;
  getKemPublicKeyHex(): HexString;
  getStarkSkHex(): HexString;
  signDirect(messages: ProtoMessage[], opts: SignDirectOptions): Uint8Array;
  signAndBroadcast(
    client: ZabraClient,
    messages: ProtoMessage[],
    opts?: { gasLimit?: bigint | number; feeUzbr?: bigint | number; memo?: string; waitForCommit?: boolean }
  ): Promise<{ txhash: string; code: number; rawLog: string; height?: string }>;
}

interface WebAuthnCredentialLike {
  rawId?: ArrayBuffer;
  getClientExtensionResults?: () => { prf?: { results?: { first?: ArrayBuffer } } };
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function defaultStorage(): StorageLike | undefined {
  const s = (globalThis as { localStorage?: StorageLike }).localStorage;
  return s && typeof s.getItem === "function" ? s : undefined;
}

/**
 * Drop-in embedded post-quantum wallet combining a deterministic 3-key keyring
 * with WebAuthn Passkey PRF (when supported) or PBKDF2 AES-256-GCM local vaults.
 */
export class ZabraEmbeddedWallet {
  readonly keyring: ZabraKeyring;
  readonly vault: EncryptedVaultRecord;

  private constructor(keyring: ZabraKeyring, vault: EncryptedVaultRecord) {
    this.keyring = keyring;
    this.vault = vault;
  }

  get address(): Bech32Address {
    return this.keyring.address;
  }

  /** Returns true if the current browser exposes WebAuthn (`navigator.credentials`). */
  static isPasskeySupported(): boolean {
    const nav = (globalThis as { navigator?: { credentials?: { create?: unknown; get?: unknown } } }).navigator;
    return Boolean(nav?.credentials?.create && nav?.credentials?.get);
  }

  static hasStoredVault(storage: StorageLike | undefined = defaultStorage(), key = DEFAULT_VAULT_STORAGE_KEY): boolean {
    return Boolean(storage?.getItem(key));
  }

  static loadStoredVault(
    storage: StorageLike | undefined = defaultStorage(),
    key = DEFAULT_VAULT_STORAGE_KEY
  ): EncryptedVaultRecord | null {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as EncryptedVaultRecord;
  }

  static async createWithPassphrase(
    passphrase: string,
    opts: { storage?: StorageLike; storageKey?: string; prefix?: string } = {}
  ): Promise<ZabraEmbeddedWallet> {
    const keyring = await ZabraKeyring.generate(opts.prefix ?? "zabra");
    const vault = await encryptMasterSeed(keyring.masterSeed, {
      passphrase,
      address: keyring.address,
    });
    const store = opts.storage ?? defaultStorage();
    store?.setItem(opts.storageKey ?? DEFAULT_VAULT_STORAGE_KEY, JSON.stringify(vault));
    return new ZabraEmbeddedWallet(keyring, vault);
  }

  static async unlockWithPassphrase(
    passphrase: string,
    opts: { storage?: StorageLike; storageKey?: string; prefix?: string } = {}
  ): Promise<ZabraEmbeddedWallet> {
    const vault = ZabraEmbeddedWallet.loadStoredVault(opts.storage, opts.storageKey);
    if (!vault) throw new Error("No stored Zabra vault found");
    const seed = await decryptMasterSeed(vault, { passphrase });
    const keyring = await ZabraKeyring.fromMasterSeed(seed, opts.prefix ?? "zabra");
    return new ZabraEmbeddedWallet(keyring, vault);
  }

  /**
   * Creates a Passkey-PRF-encrypted Zabra vault via FaceID / TouchID / security key.
   * Throws clearly if the browser/authenticator does not return a WebAuthn PRF secret
   * so callers can seamlessly fall back to `createWithPassphrase`.
   */
  static async createWithPasskey(
    rpId: string,
    userName: string,
    opts: { storage?: StorageLike; storageKey?: string; prefix?: string } = {}
  ): Promise<ZabraEmbeddedWallet> {
    const nav = (globalThis as {
      navigator?: {
        credentials?: {
          create: (o: unknown) => Promise<WebAuthnCredentialLike | null>;
          get: (o: unknown) => Promise<WebAuthnCredentialLike | null>;
        };
      };
    }).navigator;
    if (!nav?.credentials?.create || !nav?.credentials?.get) {
      throw new Error("WebAuthn Passkeys are not available in this environment");
    }
    const prfSalt = TEXT_ENC.encode("zabra/passkey-prf/vault/v1");
    const challenge = new Uint8Array(32);
    const userId = new Uint8Array(16);
    globalThis.crypto.getRandomValues(challenge);
    globalThis.crypto.getRandomValues(userId);

    const created = await nav.credentials.create({
      publicKey: {
        rp: { name: "Zabra L1", id: rpId },
        user: { id: userId, name: userName, displayName: userName },
        challenge,
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    });
    if (!created?.rawId) throw new Error("Passkey registration cancelled");
    const credIdB64 = bytesToBase64(new Uint8Array(created.rawId));
    let prfOut = created.getClientExtensionResults?.().prf?.results?.first;
    if (!prfOut) {
      const getChallenge = new Uint8Array(32);
      globalThis.crypto.getRandomValues(getChallenge);
      const assertion = await nav.credentials.get({
        publicKey: {
          rpId,
          challenge: getChallenge,
          allowCredentials: [{ type: "public-key", id: created.rawId }],
          userVerification: "required",
          extensions: { prf: { eval: { first: prfSalt } } },
        },
      });
      prfOut = assertion?.getClientExtensionResults?.().prf?.results?.first;
    }
    if (!prfOut) {
      throw new Error("Authenticator did not return a WebAuthn PRF secret; use passphrase vault fallback");
    }
    const wrappingKey = await sha256Tag("zabra/passkey-prf/kek/v1", new Uint8Array(prfOut));
    const keyring = await ZabraKeyring.generate(opts.prefix ?? "zabra");
    const vault = await encryptMasterSeed(keyring.masterSeed, {
      wrappingKey,
      address: keyring.address,
      credentialIdB64: credIdB64,
    });
    const store = opts.storage ?? defaultStorage();
    store?.setItem(opts.storageKey ?? DEFAULT_VAULT_STORAGE_KEY, JSON.stringify(vault));
    return new ZabraEmbeddedWallet(keyring, vault);
  }

  static async unlockWithPasskey(
    rpId: string,
    opts: { storage?: StorageLike; storageKey?: string; prefix?: string } = {}
  ): Promise<ZabraEmbeddedWallet> {
    const vault = ZabraEmbeddedWallet.loadStoredVault(opts.storage, opts.storageKey);
    if (!vault || vault.kdf !== "webauthn-prf" || !vault.credentialIdB64) {
      throw new Error("No Passkey-protected Zabra vault found");
    }
    const nav = (globalThis as {
      navigator?: { credentials?: { get: (o: unknown) => Promise<WebAuthnCredentialLike | null> } };
    }).navigator;
    if (!nav?.credentials?.get) {
      throw new Error("WebAuthn Passkeys are not available in this environment");
    }
    const prfSalt = TEXT_ENC.encode("zabra/passkey-prf/vault/v1");
    const challenge = new Uint8Array(32);
    globalThis.crypto.getRandomValues(challenge);
    const assertion = await nav.credentials.get({
      publicKey: {
        rpId,
        challenge,
        allowCredentials: [{ type: "public-key", id: base64ToBytes(vault.credentialIdB64) }],
        userVerification: "required",
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    });
    const prfOut = assertion?.getClientExtensionResults?.().prf?.results?.first;
    if (!prfOut) throw new Error("Failed to derive Passkey PRF secret");
    const wrappingKey = await sha256Tag("zabra/passkey-prf/kek/v1", new Uint8Array(prfOut));
    const seed = await decryptMasterSeed(vault, { wrappingKey });
    const keyring = await ZabraKeyring.fromMasterSeed(seed, opts.prefix ?? "zabra");
    return new ZabraEmbeddedWallet(keyring, vault);
  }

  exportVaultJson(): string {
    return JSON.stringify(this.vault, null, 2);
  }

  static async importVaultJson(
    vaultJson: string,
    passphrase: string,
    opts: { storage?: StorageLike; storageKey?: string; prefix?: string } = {}
  ): Promise<ZabraEmbeddedWallet> {
    const vault = JSON.parse(vaultJson) as EncryptedVaultRecord;
    const seed = await decryptMasterSeed(vault, { passphrase });
    const keyring = await ZabraKeyring.fromMasterSeed(seed, opts.prefix ?? "zabra");
    const store = opts.storage ?? defaultStorage();
    store?.setItem(opts.storageKey ?? DEFAULT_VAULT_STORAGE_KEY, JSON.stringify(vault));
    return new ZabraEmbeddedWallet(keyring, vault);
  }

  /** Returns a standard `window.zabra` provider backed by this unlocked keyring. */
  toWindowProvider(): ZabraWindowProvider {
    const kr = this.keyring;
    return {
      isZabra: true,
      version: "1",
      async connect() {
        return { address: kr.address, kemPublicKeyHex: kr.kemPublicKeyHex };
      },
      getAddress: () => kr.address,
      getKemPublicKeyHex: () => kr.kemPublicKeyHex,
      getStarkSkHex: () => kr.starkSkHex,
      signDirect: (messages, opts) => kr.wallet.signDirectTx(messages, opts),
      signAndBroadcast: (client, messages, opts) => kr.wallet.signAndBroadcast(client, messages, opts),
    };
  }
}

export function encodeVaultBackupString(v: EncryptedVaultRecord): string {
  return bytesToBase64(TEXT_ENC.encode(JSON.stringify(v)));
}

export function decodeVaultBackupString(b64: string): EncryptedVaultRecord {
  return JSON.parse(TEXT_DEC.decode(base64ToBytes(b64))) as EncryptedVaultRecord;
}
