/**
 * Zero-dependency Protobuf3 wire encoder for Cosmos SDK v0.55.2 `SIGN_MODE_DIRECT`
 * transactions signed with ML-DSA-65 (`/cosmos.crypto.mldsa65.PubKey`).
 */

import { hexToBytes } from "./pqcrypto.ts";
import type { Bech32Address, ProtoMessage } from "./types.ts";

const TEXT = new TextEncoder();

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function encodeVarint(val: bigint | number): Uint8Array {
  let n = typeof val === "bigint" ? val : BigInt(val);
  if (n < 0n) throw new Error(`Negative varint not supported: ${n}`);
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return new Uint8Array(out);
}

export function encodeTag(fieldNumber: number, wireType: 0 | 2): Uint8Array {
  return encodeVarint((fieldNumber << 3) | wireType);
}

export function encodeFieldUint64(fieldNumber: number, val: bigint | number | string): Uint8Array {
  const n = BigInt(val);
  if (n === 0n) return new Uint8Array(0);
  return concatBytes(encodeTag(fieldNumber, 0), encodeVarint(n));
}

export function encodeFieldBool(fieldNumber: number, val: boolean): Uint8Array {
  if (!val) return new Uint8Array(0);
  return concatBytes(encodeTag(fieldNumber, 0), new Uint8Array([1]));
}

export function encodeFieldBytes(fieldNumber: number, bytes: Uint8Array): Uint8Array {
  if (bytes.length === 0) return new Uint8Array(0);
  return concatBytes(encodeTag(fieldNumber, 2), encodeVarint(bytes.length), bytes);
}

export function encodeFieldString(fieldNumber: number, str: string): Uint8Array {
  if (!str) return new Uint8Array(0);
  return encodeFieldBytes(fieldNumber, TEXT.encode(str));
}

export function encodeFieldHexBytes(fieldNumber: number, hex: string | undefined): Uint8Array {
  if (!hex) return new Uint8Array(0);
  return encodeFieldBytes(fieldNumber, hexToBytes(hex));
}

export function encodeFieldMessage(fieldNumber: number, msgBytes: Uint8Array): Uint8Array {
  return concatBytes(encodeTag(fieldNumber, 2), encodeVarint(msgBytes.length), msgBytes);
}

export function encodeAny(typeUrl: string, value: Uint8Array): Uint8Array {
  return concatBytes(encodeFieldString(1, typeUrl), encodeFieldBytes(2, value));
}

export function encodeCoin(denom: string, amount: bigint | number | string): Uint8Array {
  return concatBytes(encodeFieldString(1, denom), encodeFieldString(2, String(amount)));
}

export function encodeMlDsa65PubKeyAny(pubKey: Uint8Array): Uint8Array {
  const inner = encodeFieldBytes(1, pubKey);
  return encodeAny("/cosmos.crypto.mldsa65.PubKey", inner);
}

export function encodeTxBody(encodedMessages: Uint8Array[], memo = ""): Uint8Array {
  const parts = encodedMessages.map((m) => encodeFieldMessage(1, m));
  if (memo) parts.push(encodeFieldString(2, memo));
  return concatBytes(...parts);
}

export function encodeAuthInfo(
  pubKey: Uint8Array,
  sequence: bigint | number,
  gasLimit: bigint | number,
  feeUzbr: bigint | number = 0n,
  denom = "uzbr"
): Uint8Array {
  // ModeInfo.Single { mode = SIGN_MODE_DIRECT (1) }
  const modeSingle = encodeFieldUint64(1, 1);
  const modeInfo = encodeFieldMessage(1, modeSingle);
  // SignerInfo { 1: public_key, 2: mode_info, 3: sequence }
  const signerInfo = concatBytes(
    encodeFieldMessage(1, encodeMlDsa65PubKeyAny(pubKey)),
    encodeFieldMessage(2, modeInfo),
    encodeFieldUint64(3, sequence)
  );
  // Fee { 1: repeated Coin amount, 2: gas_limit }
  const feeParts: Uint8Array[] = [];
  if (BigInt(feeUzbr) > 0n) {
    feeParts.push(encodeFieldMessage(1, encodeCoin(denom, feeUzbr)));
  }
  feeParts.push(encodeFieldUint64(2, gasLimit));
  const fee = concatBytes(...feeParts);

  return concatBytes(encodeFieldMessage(1, signerInfo), encodeFieldMessage(2, fee));
}

export function encodeSignDoc(
  bodyBytes: Uint8Array,
  authInfoBytes: Uint8Array,
  chainId: string,
  accountNumber: bigint | number
): Uint8Array {
  return concatBytes(
    encodeFieldBytes(1, bodyBytes),
    encodeFieldBytes(2, authInfoBytes),
    encodeFieldString(3, chainId),
    encodeFieldUint64(4, accountNumber)
  );
}

export function encodeTxRaw(
  bodyBytes: Uint8Array,
  authInfoBytes: Uint8Array,
  signatures: Uint8Array[]
): Uint8Array {
  return concatBytes(
    encodeFieldBytes(1, bodyBytes),
    encodeFieldBytes(2, authInfoBytes),
    ...signatures.map((s) => encodeFieldBytes(3, s))
  );
}

/** Helper builder for `/cosmos.bank.v1beta1.MsgSend` (supports single- or multi-coin transfers). */
export function msgBankSend(input: {
  fromAddress: Bech32Address;
  toAddress: Bech32Address;
  amountUzbr?: string | number | bigint;
  denom?: string;
  coins?: Array<{ denom: string; amount: string | number | bigint }>;
}): ProtoMessage {
  const amount =
    input.coins && input.coins.length > 0
      ? input.coins
          .map((c) => ({ denom: c.denom, amount: String(c.amount) }))
          .sort((a, b) => (a.denom < b.denom ? -1 : a.denom > b.denom ? 1 : 0))
      : [{ denom: input.denom ?? "uzbr", amount: String(input.amountUzbr ?? 0) }];
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: {
      from_address: input.fromAddress,
      to_address: input.toAddress,
      amount,
    },
  };
}

/** Encodes a `ProtoMessage` into a serialized `google.protobuf.Any`. */
export function encodeProtoMessage(msg: ProtoMessage): Uint8Array {
  const v = msg.value as Record<string, any>;
  let body: Uint8Array;
  switch (msg.typeUrl) {
    case "/cosmos.bank.v1beta1.MsgSend": {
      const coins = (v.amount as Array<{ denom: string; amount: string }>).map((c) =>
        encodeFieldMessage(3, encodeCoin(c.denom, c.amount))
      );
      body = concatBytes(
        encodeFieldString(1, v.from_address),
        encodeFieldString(2, v.to_address),
        ...coins
      );
      break;
    }
    case "/zabra.kya.v1.MsgRegisterPrincipal":
      body = concatBytes(
        encodeFieldString(1, v.creator),
        encodeFieldString(2, v.handle),
        encodeFieldString(3, v.attestation_commitment),
        encodeFieldHexBytes(4, v.kem_pub_key),
        encodeFieldString(5, v.metadata_uri ?? "")
      );
      break;
    case "/zabra.kya.v1.MsgRegisterAgent": {
      const limitMsgs = ((v.denom_limits as Array<Record<string, any>>) ?? []).map((dl) =>
        encodeFieldMessage(
          8,
          concatBytes(
            encodeFieldString(1, dl.denom),
            encodeFieldString(2, String(dl.max_per_tx)),
            encodeFieldString(3, String(dl.daily_spend_limit)),
            encodeFieldString(4, String(dl.spent_in_window ?? "0")),
            encodeFieldUint64(5, dl.window_start_height ?? 0)
          )
        )
      );
      body = concatBytes(
        encodeFieldString(1, v.principal),
        encodeFieldString(2, v.agent_address),
        encodeFieldString(3, v.label),
        encodeFieldString(4, String(v.max_per_tx_uzbr)),
        encodeFieldString(5, String(v.daily_spend_limit_uzbr)),
        encodeFieldUint64(6, v.expires_at_height ?? 0),
        encodeFieldBool(7, Boolean(v.require_verified_programs)),
        ...limitMsgs
      );
      break;
    }
    case "/zabra.kya.v1.MsgSetAgentDenomLimit":
      body = concatBytes(
        encodeFieldString(1, v.principal),
        encodeFieldString(2, v.agent_address),
        encodeFieldString(3, v.denom),
        encodeFieldString(4, String(v.max_per_tx)),
        encodeFieldString(5, String(v.daily_spend_limit))
      );
      break;
    case "/zabra.kya.v1.MsgRevokeAgent":
      body = concatBytes(
        encodeFieldString(1, v.principal),
        encodeFieldString(2, v.agent_address)
      );
      break;
    case "/zabra.kya.v1.MsgSweepAgent":
      body = concatBytes(
        encodeFieldString(1, v.principal),
        encodeFieldString(2, v.agent_address),
        encodeFieldString(3, v.denom ?? "")
      );
      break;
    case "/zabra.disclosure.v1.MsgCommitEnvelope":
      body = concatBytes(
        encodeFieldString(1, v.owner),
        encodeFieldString(2, v.counterparty),
        encodeFieldString(3, v.payload_hash),
        encodeFieldString(4, v.ciphertext_uri)
      );
      break;
    case "/zabra.disclosure.v1.MsgGrantDisclosure":
      body = concatBytes(
        encodeFieldString(1, v.owner),
        encodeFieldUint64(2, v.record_id),
        encodeFieldString(3, v.grantee),
        encodeFieldHexBytes(4, v.wrapped_key),
        encodeFieldString(5, v.scope),
        encodeFieldUint64(6, v.expires_at_height ?? 0)
      );
      break;
    case "/zabra.settlement.v1.MsgSettle":
      body = concatBytes(
        encodeFieldString(1, v.payer),
        encodeFieldString(2, v.recipient),
        encodeFieldString(3, String(v.amount_uzbr)),
        encodeFieldString(4, v.receipt_hash ?? ""),
        encodeFieldUint64(5, v.disclosure_record_id ?? 0),
        encodeFieldString(6, v.denom ?? ""),
        encodeFieldString(7, v.builder_id ?? "")
      );
      break;
    case "/zabra.settlement.v1.MsgCreateEscrow":
      body = concatBytes(
        encodeFieldString(1, v.payer),
        encodeFieldString(2, v.recipient),
        encodeFieldString(3, v.arbiter ?? ""),
        encodeFieldString(4, String(v.amount_uzbr)),
        encodeFieldString(5, v.receipt_hash ?? ""),
        encodeFieldUint64(6, v.disclosure_record_id ?? 0),
        encodeFieldString(7, v.denom ?? ""),
        encodeFieldString(8, v.builder_id ?? "")
      );
      break;
    case "/zabra.settlement.v1.MsgRegisterBuilder":
      body = concatBytes(
        encodeFieldString(1, v.owner),
        encodeFieldString(2, v.builder_id),
        encodeFieldString(3, v.payout_address ?? ""),
        encodeFieldString(4, v.metadata_uri ?? "")
      );
      break;
    case "/zabra.settlement.v1.MsgUpdateBuilder":
      body = concatBytes(
        encodeFieldString(1, v.owner),
        encodeFieldString(2, v.builder_id),
        encodeFieldString(3, v.new_owner ?? ""),
        encodeFieldString(4, v.payout_address ?? ""),
        encodeFieldString(5, v.metadata_uri ?? ""),
        encodeFieldBool(6, Boolean(v.active))
      );
      break;
    case "/zabra.confidential.v1.MsgShield":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldUint64(2, v.amount_uzbr),
        encodeFieldHexBytes(3, v.blinding),
        encodeFieldHexBytes(4, v.owner_pk_hash),
        encodeFieldHexBytes(5, v.encrypted_memo),
        encodeFieldHexBytes(6, v.wrapped_key),
        encodeFieldString(7, v.denom ?? "")
      );
      break;
    case "/zabra.confidential.v1.MsgConfidentialTransfer":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldHexBytes(2, v.merkle_root),
        encodeFieldHexBytes(3, v.nullifier),
        encodeFieldHexBytes(4, v.cm_out1),
        encodeFieldHexBytes(5, v.cm_out2),
        encodeFieldHexBytes(6, v.stark_proof),
        encodeFieldHexBytes(7, v.encrypted_memo_1),
        encodeFieldHexBytes(8, v.wrapped_key_1),
        encodeFieldHexBytes(9, v.encrypted_memo_2),
        encodeFieldHexBytes(10, v.wrapped_key_2),
        encodeFieldString(11, v.denom ?? "")
      );
      break;
    case "/zabra.confidential.v1.MsgUnshield":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.recipient),
        encodeFieldUint64(3, v.amount_uzbr),
        encodeFieldHexBytes(4, v.merkle_root),
        encodeFieldHexBytes(5, v.nullifier),
        encodeFieldHexBytes(6, v.cm_out1),
        encodeFieldHexBytes(7, v.cm_out2),
        encodeFieldHexBytes(8, v.stark_proof),
        encodeFieldHexBytes(9, v.change_encrypted_memo_1),
        encodeFieldHexBytes(10, v.change_wrapped_key_1),
        encodeFieldHexBytes(11, v.change_encrypted_memo_2),
        encodeFieldHexBytes(12, v.change_wrapped_key_2),
        encodeFieldString(13, v.denom ?? "")
      );
      break;
    case "/zabra.confidential.v1.MsgPausePool":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.reason),
        encodeFieldString(3, v.denom ?? "")
      );
      break;
    case "/zabra.issuer.v1.MsgRegisterAsset":
      body = concatBytes(
        encodeFieldString(1, v.authority),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.issuer),
        encodeFieldString(4, v.pauser ?? ""),
        encodeFieldString(5, String(v.supply_cap)),
        encodeFieldBool(6, Boolean(v.freeze_enabled)),
        encodeFieldString(7, v.metadata_uri ?? "")
      );
      break;
    case "/zabra.issuer.v1.MsgMint":
      body = concatBytes(
        encodeFieldString(1, v.issuer),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.recipient),
        encodeFieldString(4, String(v.amount))
      );
      break;
    case "/zabra.issuer.v1.MsgBurn":
      body = concatBytes(
        encodeFieldString(1, v.issuer),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, String(v.amount))
      );
      break;
    case "/zabra.issuer.v1.MsgSetPaused":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldBool(3, Boolean(v.paused))
      );
      break;
    case "/zabra.issuer.v1.MsgFreezeAccount":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.address),
        encodeFieldString(4, v.reason ?? "")
      );
      break;
    case "/zabra.issuer.v1.MsgUnfreezeAccount":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.address)
      );
      break;
    case "/zabra.tokenfactory.v1.MsgCreateDenom":
      body = concatBytes(
        encodeFieldString(1, v.creator),
        encodeFieldString(2, v.subdenom),
        encodeFieldString(3, v.name ?? ""),
        encodeFieldString(4, v.symbol ?? ""),
        encodeFieldUint64(5, v.decimals ?? 6),
        encodeFieldString(6, v.description ?? ""),
        encodeFieldString(7, v.metadata_uri ?? ""),
        encodeFieldString(8, String(v.max_supply ?? "0")),
        encodeFieldString(9, String(v.initial_supply ?? "0"))
      );
      break;
    case "/zabra.tokenfactory.v1.MsgMint":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.recipient),
        encodeFieldString(4, String(v.amount))
      );
      break;
    case "/zabra.tokenfactory.v1.MsgBurn":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, String(v.amount))
      );
      break;
    case "/zabra.tokenfactory.v1.MsgChangeAdmin":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.new_admin ?? "")
      );
      break;
    case "/zabra.tokenfactory.v1.MsgSetMetadata":
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.denom),
        encodeFieldString(3, v.name ?? ""),
        encodeFieldString(4, v.symbol ?? ""),
        encodeFieldString(5, v.description ?? ""),
        encodeFieldString(6, v.metadata_uri ?? "")
      );
      break;
    case "/cosmwasm.wasm.v1.MsgInstantiateContract": {
      const sortedFunds = [...(v.funds ?? [])]
        .filter((c: { denom: string; amount: string | bigint }) => BigInt(c.amount) > 0n)
        .sort((a: { denom: string }, b: { denom: string }) => a.denom.localeCompare(b.denom));
      const msgBytes = typeof v.msg === "string" ? TEXT.encode(v.msg) : v.msg instanceof Uint8Array ? v.msg : TEXT.encode(JSON.stringify(v.msg));
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.admin ?? ""),
        encodeFieldUint64(3, v.code_id),
        encodeFieldString(4, v.label ?? ""),
        encodeFieldBytes(5, msgBytes),
        ...sortedFunds.map((c: { denom: string; amount: string | bigint }) =>
          encodeFieldMessage(6, encodeCoin(c.denom, c.amount))
        )
      );
      break;
    }
    case "/cosmwasm.wasm.v1.MsgExecuteContract": {
      const sortedFunds = [...(v.funds ?? [])]
        .filter((c: { denom: string; amount: string | bigint }) => BigInt(c.amount) > 0n)
        .sort((a: { denom: string }, b: { denom: string }) => a.denom.localeCompare(b.denom));
      const msgBytes = typeof v.msg === "string" ? TEXT.encode(v.msg) : v.msg instanceof Uint8Array ? v.msg : TEXT.encode(JSON.stringify(v.msg));
      body = concatBytes(
        encodeFieldString(1, v.sender),
        encodeFieldString(2, v.contract),
        encodeFieldBytes(3, msgBytes),
        ...sortedFunds.map((c: { denom: string; amount: string | bigint }) =>
          encodeFieldMessage(5, encodeCoin(c.denom, c.amount))
        )
      );
      break;
    }
    default:
      throw new Error(`Unsupported protobuf message typeUrl: ${msg.typeUrl}`);
  }
  return encodeAny(msg.typeUrl, body);
}
