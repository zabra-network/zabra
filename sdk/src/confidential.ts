import {
  bytesToHex,
  grantDisclosure,
  hexToBytes,
  marshalWrappedKey,
  openEnvelope,
  sealEnvelope,
  unmarshalWrappedKey,
} from "./pqcrypto.ts";
import type { Bech32Address, HexString, ProtoMessage } from "./types.ts";

export interface ConfidentialAuditResponse {
  pool_state: {
    total_shielded_uzbr: string;
    total_unshielded_uzbr: string;
    window_unshielded_uzbr: string;
    window_start_height: string;
    next_leaf_index: string;
    paused: boolean;
    pause_reason: string;
    denom?: string;
    asset_id?: string;
  };
  supply_audit: {
    genesis_supply_uzbr: string;
    last_supply_uzbr: string;
    cumulative_minted_uzbr: string;
    cumulative_burned_uzbr: string;
    last_audited_height: string;
    conservation_ok: boolean;
    turnstile_ok: boolean;
    last_audit_error: string;
    denom?: string;
  };
  live_pool_balance_uzbr: string;
  live_global_supply_uzbr: string;
}

/**
 * Verifies whole-network confidential pool health from a `query confidential audit`
 * response: Turnstile balance match, global supply conservation, and unpaused status.
 */
export function isConfidentialPoolHealthy(audit: ConfidentialAuditResponse): {
  ok: boolean;
  reason?: string;
} {
  if (!audit.supply_audit.conservation_ok) {
    return { ok: false, reason: `supply conservation failed: ${audit.supply_audit.last_audit_error}` };
  }
  if (!audit.supply_audit.turnstile_ok) {
    return { ok: false, reason: `turnstile check failed: ${audit.supply_audit.last_audit_error}` };
  }
  if (audit.pool_state.paused) {
    return { ok: false, reason: `pool paused: ${audit.pool_state.pause_reason}` };
  }
  const shielded = BigInt(audit.pool_state.total_shielded_uzbr);
  const unshielded = BigInt(audit.pool_state.total_unshielded_uzbr);
  const live = BigInt(audit.live_pool_balance_uzbr);
  if (unshielded > shielded) {
    return { ok: false, reason: "total_unshielded exceeds total_shielded" };
  }
  if (shielded - unshielded !== live) {
    return { ok: false, reason: "live pool balance does not match shielded - unshielded" };
  }
  return { ok: true };
}

/**
 * Encrypts a confidential note memo (`{ amount, blinding, memo }`) under the
 * recipient's ML-KEM-768 public key so the note can be stored privately on-chain
 * and later audited via voluntary disclosure without re-encryption.
 */
export async function sealNoteMemo(
  memoPlaintext: Uint8Array,
  recipientKemPubKey: Uint8Array
): Promise<{
  encryptedMemoHex: HexString;
  nonceHex: HexString;
  wrappedKeyHex: HexString;
  payloadHashHex: HexString;
  dek: Uint8Array;
}> {
  const env = await sealEnvelope(memoPlaintext, { recipient: recipientKemPubKey });
  const flatGrant = marshalWrappedKey(env.grants.recipient);
  return {
    encryptedMemoHex: bytesToHex(env.ciphertext),
    nonceHex: bytesToHex(env.nonce),
    wrappedKeyHex: bytesToHex(flatGrant),
    payloadHashHex: env.payloadHashHex,
    dek: env.dek,
  };
}

/** Decrypts a confidential note memo using the recipient's or auditor's ML-KEM-768 secret key. */
export async function openNoteMemo(
  encryptedMemoHex: HexString,
  nonceHex: HexString,
  wrappedKeyHex: HexString,
  kemSecretKey: Uint8Array
): Promise<Uint8Array> {
  const grant = unmarshalWrappedKey(hexToBytes(wrappedKeyHex));
  return openEnvelope(hexToBytes(encryptedMemoHex), hexToBytes(nonceHex), grant, kemSecretKey);
}

/** Creates a 1,148-byte voluntary disclosure viewing key for an auditor over an existing note. */
export async function grantNoteAuditKey(
  dek: Uint8Array,
  auditorKemPubKey: Uint8Array
): Promise<HexString> {
  const grant = await grantDisclosure(dek, auditorKemPubKey);
  return bytesToHex(marshalWrappedKey(grant));
}

export function msgShield(input: {
  sender: Bech32Address;
  amountUzbr: string | number | bigint;
  blindingHex: HexString;
  ownerPkHashHex: HexString;
  encryptedMemoHex?: HexString;
  wrappedKeyHex?: HexString;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.confidential.v1.MsgShield",
    value: {
      sender: input.sender,
      amount_uzbr: String(input.amountUzbr),
      blinding: input.blindingHex,
      owner_pk_hash: input.ownerPkHashHex,
      encrypted_memo: input.encryptedMemoHex ?? "",
      wrapped_key: input.wrappedKeyHex ?? "",
      denom: input.denom ?? "uzbr",
    },
  };
}

export function msgConfidentialTransfer(input: {
  sender: Bech32Address;
  merkleRootHex: HexString;
  nullifierHex: HexString;
  cmOut1Hex: HexString;
  cmOut2Hex: HexString;
  starkProofHex: HexString;
  encryptedMemo1Hex?: HexString;
  wrappedKey1Hex?: HexString;
  encryptedMemo2Hex?: HexString;
  wrappedKey2Hex?: HexString;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.confidential.v1.MsgConfidentialTransfer",
    value: {
      sender: input.sender,
      merkle_root: input.merkleRootHex,
      nullifier: input.nullifierHex,
      cm_out1: input.cmOut1Hex,
      cm_out2: input.cmOut2Hex,
      stark_proof: input.starkProofHex,
      encrypted_memo_1: input.encryptedMemo1Hex ?? "",
      wrapped_key_1: input.wrappedKey1Hex ?? "",
      encrypted_memo_2: input.encryptedMemo2Hex ?? "",
      wrapped_key_2: input.wrappedKey2Hex ?? "",
      denom: input.denom ?? "uzbr",
    },
  };
}

export function msgUnshield(input: {
  sender: Bech32Address;
  recipient: Bech32Address;
  amountUzbr: string | number | bigint;
  merkleRootHex: HexString;
  nullifierHex: HexString;
  cmOut1Hex: HexString;
  cmOut2Hex: HexString;
  starkProofHex: HexString;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.confidential.v1.MsgUnshield",
    value: {
      sender: input.sender,
      recipient: input.recipient,
      amount_uzbr: String(input.amountUzbr),
      merkle_root: input.merkleRootHex,
      nullifier: input.nullifierHex,
      cm_out1: input.cmOut1Hex,
      cm_out2: input.cmOut2Hex,
      stark_proof: input.starkProofHex,
      denom: input.denom ?? "uzbr",
    },
  };
}

export function msgPausePool(input: {
  sender: Bech32Address;
  reason: string;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.confidential.v1.MsgPausePool",
    value: {
      sender: input.sender,
      reason: input.reason,
      denom: input.denom ?? "",
    },
  };
}

/** Canonical prefix for portable private receive codes (`zpriv:<pkHash32Hex>:<kemPub1184Hex>`). */
export const PRIVATE_ADDRESS_PREFIX = "zpriv:";

/** Encodes a recipient's STARK owner pubkey hash + ML-KEM-768 pubkey into one shareable code. */
export function encodePrivateAddress(ownerPkHashHex: HexString, kemPublicKey: Uint8Array): string {
  const pk = ownerPkHashHex.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pk)) {
    throw new Error("ownerPkHashHex must be 32 bytes (64 hex chars)");
  }
  if (kemPublicKey.length !== 1184) {
    throw new Error(`ML-KEM-768 public key must be 1184 bytes, got ${kemPublicKey.length}`);
  }
  return `${PRIVATE_ADDRESS_PREFIX}${pk}:${bytesToHex(kemPublicKey)}`;
}

/** Decodes and validates a `zpriv:` private receive code. */
export function decodePrivateAddress(code: string): {
  ownerPkHashHex: HexString;
  kemPublicKey: Uint8Array;
} {
  const trimmed = code.trim();
  if (!trimmed.startsWith(PRIVATE_ADDRESS_PREFIX)) {
    throw new Error("Private receive code must start with 'zpriv:'");
  }
  const rest = trimmed.slice(PRIVATE_ADDRESS_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep !== 64) {
    throw new Error("Invalid zpriv code: expected 64-hex STARK owner hash");
  }
  const ownerPkHashHex = rest.slice(0, sep).toLowerCase();
  const kemHex = rest.slice(sep + 1).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(ownerPkHashHex)) {
    throw new Error("Invalid zpriv code: bad STARK owner hash hex");
  }
  if (!/^[0-9a-f]{2368}$/.test(kemHex)) {
    throw new Error("Invalid zpriv code: expected 1184-byte ML-KEM-768 public key hex");
  }
  return { ownerPkHashHex, kemPublicKey: hexToBytes(kemHex) };
}

export interface RelayedTransferPayload {
  denom?: string;
  merkleRootHex: HexString;
  nullifierHex: HexString;
  cmOut1Hex: HexString;
  cmOut2Hex: HexString;
  starkProofHex: HexString;
  encryptedMemo1Hex?: HexString;
  wrappedKey1Hex?: HexString;
  encryptedMemo2Hex?: HexString;
  wrappedKey2Hex?: HexString;
}

export interface RelayedUnshieldPayload {
  denom?: string;
  recipient: Bech32Address;
  amountUzbr: string | number | bigint;
  merkleRootHex: HexString;
  nullifierHex: HexString;
  cmOut1Hex: HexString;
  cmOut2Hex: HexString;
  starkProofHex: HexString;
}

export interface RelayResult {
  ok: boolean;
  txhash: string;
  code: number;
  height?: string;
  relayedBy: string;
}

export async function getRelayerHealth(relayerUrl: string): Promise<{
  ok: boolean;
  relayerAddress: string;
  chainId: string;
  relayedCount: number;
  rejectedInvalidProofs?: number;
}> {
  const base = relayerUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/health`);
  if (!res.ok) throw new Error(`Relayer health ${res.status}`);
  return res.json();
}

export async function submitRelayedConfidentialTransfer(
  relayerUrl: string,
  payload: RelayedTransferPayload
): Promise<RelayResult> {
  const base = relayerUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/relay/transfer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as RelayResult & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Relayer HTTP ${res.status}`);
  return data;
}

export async function submitRelayedUnshield(
  relayerUrl: string,
  payload: RelayedUnshieldPayload
): Promise<RelayResult> {
  const base = relayerUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/relay/unshield`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as RelayResult & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Relayer HTTP ${res.status}`);
  return data;
}
