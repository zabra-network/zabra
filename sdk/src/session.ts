import type { Bech32Address, ProtoMessage } from "./types.ts";

/**
 * Helper builders for Zabra Programs (post-quantum CosmWasm contracts).
 */
export function msgExecuteProgram(input: {
  sender: Bech32Address;
  programAddress: Bech32Address;
  msg: Record<string, unknown>;
  funds?: Array<{ denom: string; amount: string }>;
}): ProtoMessage {
  return {
    typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
    value: {
      sender: input.sender,
      contract: input.programAddress,
      msg: input.msg,
      funds: input.funds ?? [],
    },
  };
}

/**
 * Builds an x/authz GenericAuthorization grant so a cold ML-DSA-65 root key
 * can delegate scoped session execution without popup friction.
 */
export function msgGrantSession(input: {
  granter: Bech32Address;
  grantee: Bech32Address;
  allowedMsgTypeUrl: string;
  expirationIso: string;
}): ProtoMessage {
  return {
    typeUrl: "/cosmos.authz.v1beta1.MsgGrant",
    value: {
      granter: input.granter,
      grantee: input.grantee,
      grant: {
        authorization: {
          "@type": "/cosmos.authz.v1beta1.GenericAuthorization",
          msg: input.allowedMsgTypeUrl,
        },
        expiration: input.expirationIso,
      },
    },
  };
}

/**
 * Builds an x/feegrant BasicAllowance so applications or enterprises can
 * sponsor transaction gas for users and autonomous AI agents.
 */
export function msgSponsorGas(input: {
  granter: Bech32Address;
  grantee: Bech32Address;
  spendLimitUzbr: string;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/cosmos.feegrant.v1beta1.MsgGrantAllowance",
    value: {
      granter: input.granter,
      grantee: input.grantee,
      allowance: {
        "@type": "/cosmos.feegrant.v1beta1.BasicAllowance",
        spend_limit: [{ denom: input.denom ?? "uzbr", amount: input.spendLimitUzbr }],
      },
    },
  };
}
