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
