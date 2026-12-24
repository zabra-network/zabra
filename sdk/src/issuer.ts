import type { Bech32Address, ProtoMessage } from "./types.ts";

export interface IssuedAsset {
  denom: string;
  issuer: Bech32Address;
  pauser: Bech32Address;
  supply_cap: string;
  total_minted: string;
  total_burned: string;
  paused: boolean;
  freeze_enabled: boolean;
  metadata_uri: string;
  created_at_height: string;
}

export interface FrozenAccount {
  denom: string;
  address: Bech32Address;
  reason: string;
  frozen_at_height: string;
}

export function msgRegisterAsset(input: {
  authority: Bech32Address;
  denom: string;
  issuer: Bech32Address;
  pauser?: Bech32Address;
  supplyCap: string | number | bigint;
  freezeEnabled?: boolean;
  metadataUri?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgRegisterAsset",
    value: {
      authority: input.authority,
      denom: input.denom,
      issuer: input.issuer,
      pauser: input.pauser ?? input.issuer,
      supply_cap: String(input.supplyCap),
      freeze_enabled: Boolean(input.freezeEnabled),
      metadata_uri: input.metadataUri ?? "",
    },
  };
}

export function msgIssuerMint(input: {
  issuer: Bech32Address;
  denom: string;
  recipient: Bech32Address;
  amount: string | number | bigint;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgMint",
    value: {
      issuer: input.issuer,
      denom: input.denom,
      recipient: input.recipient,
      amount: String(input.amount),
    },
  };
}

export function msgIssuerBurn(input: {
  issuer: Bech32Address;
  denom: string;
  amount: string | number | bigint;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgBurn",
    value: {
      issuer: input.issuer,
      denom: input.denom,
      amount: String(input.amount),
    },
  };
}

export function msgIssuerSetPaused(input: {
  sender: Bech32Address;
  denom: string;
  paused: boolean;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgSetPaused",
    value: {
      sender: input.sender,
      denom: input.denom,
      paused: input.paused,
    },
  };
}

export function msgIssuerFreezeAccount(input: {
  sender: Bech32Address;
  denom: string;
  address: Bech32Address;
  reason?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgFreezeAccount",
    value: {
      sender: input.sender,
      denom: input.denom,
      address: input.address,
      reason: input.reason ?? "",
    },
  };
}

export function msgIssuerUnfreezeAccount(input: {
  sender: Bech32Address;
  denom: string;
  address: Bech32Address;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.issuer.v1.MsgUnfreezeAccount",
    value: {
      sender: input.sender,
      denom: input.denom,
      address: input.address,
    },
  };
}
