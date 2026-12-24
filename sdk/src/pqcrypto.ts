/**
 * Client-side post-quantum cryptography for Zabra L1.
 *
 * Wire-compatible with Go `chain/pkg/pqprivacy` (`crypto/mlkem` + AES-256-GCM + SHA-256):
 * - ML-DSA-65 (NIST FIPS 204) for signing and verification
 * - ML-KEM-768 (NIST FIPS 203) + WebCrypto AES-256-GCM for confidential envelopes
 *   and voluntary selective disclosure grants
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

/** AES-256 data encryption key size in bytes. */
export const DEK_SIZE = 32;
/** AES-GCM standard 96-bit nonce size in bytes. */
export const NONCE_SIZE = 12;
/** NIST FIPS 203 ML-KEM-768 encapsulation (public) key size in bytes. */
export const MLKEM768_PUBKEY_SIZE = 1184;
/** NIST FIPS 203 ML-KEM-768 ciphertext size in bytes. */
export const MLKEM768_CIPHERTEXT_SIZE = 1088;
/** AES-256-GCM authentication tag size in bytes. */
export const AES_GCM_TAG_SIZE = 16;

const KEK_DOMAIN_TAG = new TextEncoder().encode("zabra/pqprivacy/mlkem768/v1");

export interface PqKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/**
 * Compact wrapped DEK matching Go `pqprivacy.WrappedKey`.
 * Serializes to `kemCiphertext (1088B) || keyNonce (12B) || encryptedDek (48B)` = 1,148 bytes.
 */
export interface WrappedKey {
  kemCiphertext: Uint8Array;
  keyNonce: Uint8Array;
  encryptedDek: Uint8Array;
}

/**
 * Encrypted envelope matching Go `pqprivacy.Envelope`.
 * `dek` is returned in memory so future voluntary disclosure grants can be
 * created without re-encrypting `ciphertext`. Do NOT persist or publish `dek`.
 */
export interface ConfidentialEnvelope {
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  payloadHash: Uint8Array;
  payloadHashHex: string;
  grants: Record<string, WrappedKey>;
  dek: Uint8Array;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto subtle API is required for Zabra PQ encryption");
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (normalized.length % 2 !== 0) {
    throw new Error(`Invalid hex string: odd length (${normalized.length})`);
  }
  if (!/^[0-9a-fA-F]*$/.test(normalized)) {
    throw new Error("Invalid hex string: contains non-hex characters");
  }
  const out = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

// ---------------------------------------------------------------------------
// ML-DSA-65 (NIST FIPS 204)
// ---------------------------------------------------------------------------

/** Generates a fresh ML-DSA-65 signing key pair. */
export function generateSigningKeyPair(seed?: Uint8Array): PqKeyPair {
  return ml_dsa65.keygen(seed);
}

/** Signs `message` with an ML-DSA-65 secret key. */
export function signMessage(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  return ml_dsa65.sign(message, secretKey);
}

/** Verifies an ML-DSA-65 signature over `message`. */
export function verifySignature(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  try {
    return ml_dsa65.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// ML-KEM-768 (NIST FIPS 203) + AES-256-GCM Confidential Envelopes
// ---------------------------------------------------------------------------

/** Generates a fresh ML-KEM-768 key pair (1,184-byte public key). */
export function generateKemKeyPair(seed?: Uint8Array): PqKeyPair {
  const pair = ml_kem768.keygen(seed);
  if (pair.publicKey.length !== MLKEM768_PUBKEY_SIZE) {
    throw new Error(
      `Unexpected ML-KEM-768 public key length: got ${pair.publicKey.length}, want ${MLKEM768_PUBKEY_SIZE}`
    );
  }
  return pair;
}

/** Derives the 32-byte KEK matching Go `deriveKEK`: SHA-256(domainTag || sharedSecret). */
export async function deriveKEK(sharedSecret: Uint8Array): Promise<Uint8Array> {
  const material = concatBytes(KEK_DOMAIN_TAG, sharedSecret);
  const digest = await getSubtle().digest("SHA-256", toArrayBuffer(material));
  return new Uint8Array(digest);
}

async function sealAesGcm(
  key: Uint8Array,
  plaintext: Uint8Array
): Promise<{ ciphertext: Uint8Array; nonce: Uint8Array }> {
  const subtle = getSubtle();
  const cryptoKey = await subtle.importKey("raw", toArrayBuffer(key), { name: "AES-GCM" }, false, [
    "encrypt",
  ]);
  const nonce = new Uint8Array(NONCE_SIZE);
  globalThis.crypto.getRandomValues(nonce);
  const ctBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: AES_GCM_TAG_SIZE * 8 },
    cryptoKey,
    toArrayBuffer(plaintext)
  );
  return { ciphertext: new Uint8Array(ctBuf), nonce };
}

async function openAesGcm(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const cryptoKey = await subtle.importKey("raw", toArrayBuffer(key), { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const ptBuf = await subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: AES_GCM_TAG_SIZE * 8 },
    cryptoKey,
    toArrayBuffer(ciphertext)
  );
  return new Uint8Array(ptBuf);
}

/**
 * Wraps an existing 32-byte payload DEK for a grantee's ML-KEM-768 public key.
 * Enables voluntary selective disclosure without re-encrypting the payload.
 */
export async function grantDisclosure(
  dek: Uint8Array,
  recipientPubKey: Uint8Array
): Promise<WrappedKey> {
  if (dek.length !== DEK_SIZE) {
    throw new Error(`Invalid DEK length: got ${dek.length}, want ${DEK_SIZE}`);
  }
  if (recipientPubKey.length !== MLKEM768_PUBKEY_SIZE) {
    throw new Error(
      `Invalid ML-KEM-768 encapsulation key: got ${recipientPubKey.length} bytes, want ${MLKEM768_PUBKEY_SIZE}`
    );
  }
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(recipientPubKey);
  const kek = await deriveKEK(sharedSecret);
  const { ciphertext: encryptedDek, nonce: keyNonce } = await sealAesGcm(kek, dek);
  return {
    kemCiphertext: new Uint8Array(cipherText),
    keyNonce,
    encryptedDek,
  };
}

/**
 * Encrypts `plaintext` once with a fresh AES-256-GCM DEK and encapsulates that
 * DEK for each recipient's ML-KEM-768 public key.
 */
export async function sealEnvelope(
  plaintext: Uint8Array,
  recipients: Record<string, Uint8Array>
): Promise<ConfidentialEnvelope> {
  const entries = Object.entries(recipients);
  if (entries.length === 0) {
    throw new Error("At least one recipient ML-KEM-768 public key is required");
  }

  const dek = new Uint8Array(DEK_SIZE);
  globalThis.crypto.getRandomValues(dek);

  const { ciphertext, nonce } = await sealAesGcm(dek, plaintext);
  const grants: Record<string, WrappedKey> = {};
  for (const [id, pubKey] of entries) {
    grants[id] = await grantDisclosure(dek, pubKey);
  }

  const hashBuf = await getSubtle().digest("SHA-256", toArrayBuffer(ciphertext));
  const payloadHash = new Uint8Array(hashBuf);

  return {
    ciphertext,
    nonce,
    payloadHash,
    payloadHashHex: bytesToHex(payloadHash),
    grants,
    dek,
  };
}

/**
 * Decapsulates the DEK with the recipient's ML-KEM-768 secret key and decrypts
 * and authenticates the envelope payload.
 */
export async function openEnvelope(
  ciphertext: Uint8Array,
  nonce: Uint8Array,
  grant: WrappedKey,
  secretKey: Uint8Array
): Promise<Uint8Array> {
  if (
    grant.kemCiphertext.length !== MLKEM768_CIPHERTEXT_SIZE ||
    grant.keyNonce.length !== NONCE_SIZE ||
    grant.encryptedDek.length === 0
  ) {
    throw new Error("Invalid wrapped DEK envelope");
  }
  if (nonce.length !== NONCE_SIZE) {
    throw new Error(`Invalid AES-GCM nonce length: got ${nonce.length}, want ${NONCE_SIZE}`);
  }

  const sharedSecret = ml_kem768.decapsulate(grant.kemCiphertext, secretKey);
  const kek = await deriveKEK(sharedSecret);
  const dek = await openAesGcm(kek, grant.keyNonce, grant.encryptedDek);
  return openAesGcm(dek, nonce, ciphertext);
}

/** Serializes a WrappedKey into the flat 1,148-byte format stored in `x/disclosure`. */
export function marshalWrappedKey(wk: WrappedKey): Uint8Array {
  const out = new Uint8Array(
    wk.kemCiphertext.length + wk.keyNonce.length + wk.encryptedDek.length
  );
  out.set(wk.kemCiphertext, 0);
  out.set(wk.keyNonce, wk.kemCiphertext.length);
  out.set(wk.encryptedDek, wk.kemCiphertext.length + wk.keyNonce.length);
  return out;
}

/** Reverses `marshalWrappedKey`, matching Go `pqprivacy.UnmarshalWrappedKey`. */
export function unmarshalWrappedKey(bz: Uint8Array): WrappedKey {
  const minLen = MLKEM768_CIPHERTEXT_SIZE + NONCE_SIZE + AES_GCM_TAG_SIZE;
  if (bz.length < minLen) {
    throw new Error(`Invalid wrapped DEK envelope: got ${bz.length} bytes, need at least ${minLen}`);
  }
  return {
    kemCiphertext: bz.slice(0, MLKEM768_CIPHERTEXT_SIZE),
    keyNonce: bz.slice(MLKEM768_CIPHERTEXT_SIZE, MLKEM768_CIPHERTEXT_SIZE + NONCE_SIZE),
    encryptedDek: bz.slice(MLKEM768_CIPHERTEXT_SIZE + NONCE_SIZE),
  };
}
