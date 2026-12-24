import type { Bech32Address, HexString, ProtoMessage } from "./types.ts";

export function msgCommitEnvelope(input: {
  owner: Bech32Address;
  counterparty: Bech32Address;
  payloadHash: string;
  ciphertextUri: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.disclosure.v1.MsgCommitEnvelope",
    value: {
      owner: input.owner,
      counterparty: input.counterparty,
      payload_hash: input.payloadHash,
      ciphertext_uri: input.ciphertextUri,
    },
  };
}

export function msgGrantDisclosure(input: {
  owner: Bech32Address;
  recordId: string | number;
  grantee: Bech32Address;
  wrappedKeyHex: HexString;
  scope: string;
  expiresAtHeight?: number;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.disclosure.v1.MsgGrantDisclosure",
    value: {
      owner: input.owner,
      record_id: String(input.recordId),
      grantee: input.grantee,
      wrapped_key: input.wrappedKeyHex,
      scope: input.scope,
      expires_at_height: String(input.expiresAtHeight ?? 0),
    },
  };
}

export function msgRevokeDisclosure(input: {
  owner: Bech32Address;
  recordId: string | number;
  grantee: Bech32Address;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.disclosure.v1.MsgRevokeDisclosure",
    value: {
      owner: input.owner,
      record_id: String(input.recordId),
      grantee: input.grantee,
    },
  };
}
