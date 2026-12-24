/**
 * Zabra native `x/tokenfactory` & CosmWasm (`zabra-nft`, `zabra-amm`) builders
 * and REST query helpers.
 */

import type { Bech32Address, ProtoMessage } from "./types.ts";

export interface Coin {
  denom: string;
  amount: string | bigint;
}

export interface TokenFactoryDenom {
  denom: string;
  creator: string;
  admin: string;
  subdenom: string;
  name: string;
  symbol: string;
  decimals: number;
  description: string;
  metadata_uri: string;
  max_supply: string;
  total_minted: string;
  total_burned: string;
  created_at_height: string;
}

export function msgCreateDenom(params: {
  creator: Bech32Address;
  subdenom: string;
  name: string;
  symbol: string;
  decimals?: number;
  description?: string;
  metadataUri?: string;
  maxSupply?: bigint | string | number;
  initialSupply?: bigint | string | number;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.tokenfactory.v1.MsgCreateDenom",
    value: {
      creator: params.creator,
      subdenom: params.subdenom,
      name: params.name,
      symbol: params.symbol,
      decimals: params.decimals ?? 6,
      description: params.description ?? "",
      metadata_uri: params.metadataUri ?? "",
      max_supply: String(params.maxSupply ?? "0"),
      initial_supply: String(params.initialSupply ?? "0"),
    },
  };
}

export function msgTokenFactoryMint(params: {
  sender: Bech32Address;
  denom: string;
  recipient: Bech32Address;
  amount: bigint | string | number;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.tokenfactory.v1.MsgMint",
    value: {
      sender: params.sender,
      denom: params.denom,
      recipient: params.recipient,
      amount: String(params.amount),
    },
  };
}

export function msgTokenFactoryBurn(params: {
  sender: Bech32Address;
  denom: string;
  amount: bigint | string | number;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.tokenfactory.v1.MsgBurn",
    value: {
      sender: params.sender,
      denom: params.denom,
      amount: String(params.amount),
    },
  };
}

export function msgChangeDenomAdmin(params: {
  sender: Bech32Address;
  denom: string;
  newAdmin: Bech32Address | "";
}): ProtoMessage {
  return {
    typeUrl: "/zabra.tokenfactory.v1.MsgChangeAdmin",
    value: {
      sender: params.sender,
      denom: params.denom,
      new_admin: params.newAdmin,
    },
  };
}

export function msgWasmInstantiate(params: {
  sender: Bech32Address;
  admin?: Bech32Address | "";
  codeId: bigint | string | number;
  label: string;
  msg: unknown;
  funds?: Coin[];
}): ProtoMessage {
  return {
    typeUrl: "/cosmwasm.wasm.v1.MsgInstantiateContract",
    value: {
      sender: params.sender,
      admin: params.admin ?? "",
      code_id: String(params.codeId),
      label: params.label,
      msg: params.msg,
      funds: params.funds ?? [],
    },
  };
}

export function msgWasmExecute(params: {
  sender: Bech32Address;
  contract: Bech32Address;
  msg: unknown;
  funds?: Coin[];
}): ProtoMessage {
  return {
    typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
    value: {
      sender: params.sender,
      contract: params.contract,
      msg: params.msg,
      funds: params.funds ?? [],
    },
  };
}

export async function queryTokenFactoryDenoms(restUrl: string): Promise<TokenFactoryDenom[]> {
  const base = restUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/zabra/tokenfactory/v1/denoms`);
  if (!res.ok) throw new Error(`REST ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { denoms?: TokenFactoryDenom[] };
  return data.denoms ?? [];
}

function toBase64Utf8(json: string): string {
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export async function queryWasmSmart<T = unknown>(
  restUrl: string,
  contract: string,
  queryMsg: unknown
): Promise<T> {
  const base = restUrl.replace(/\/$/, "");
  const b64 = encodeURIComponent(toBase64Utf8(JSON.stringify(queryMsg)));
  const res = await fetch(`${base}/cosmwasm/wasm/v1/contract/${contract}/smart/${b64}`);
  if (!res.ok) throw new Error(`Wasm query ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { data: T };
  return json.data;
}
