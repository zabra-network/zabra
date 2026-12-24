import type { Agent, Bech32Address, DenomLimit, HexString, Principal, ProtoMessage, UzbrAmount } from "./types.ts";

export function msgRegisterPrincipal(input: {
  creator: Bech32Address;
  handle: string;
  attestationCommitment: string;
  kemPubKeyHex: HexString;
  metadataUri?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.kya.v1.MsgRegisterPrincipal",
    value: {
      creator: input.creator,
      handle: input.handle,
      attestation_commitment: input.attestationCommitment,
      kem_pub_key: input.kemPubKeyHex,
      metadata_uri: input.metadataUri ?? "",
    },
  };
}

export function msgRegisterAgent(input: {
  principal: Bech32Address;
  agentAddress: Bech32Address;
  label: string;
  maxPerTxUzbr: UzbrAmount;
  dailySpendLimitUzbr: UzbrAmount;
  expiresAtHeight?: number;
  requireVerifiedPrograms?: boolean;
  denomLimits?: DenomLimit[];
}): ProtoMessage {
  return {
    typeUrl: "/zabra.kya.v1.MsgRegisterAgent",
    value: {
      principal: input.principal,
      agent_address: input.agentAddress,
      label: input.label,
      max_per_tx_uzbr: input.maxPerTxUzbr,
      daily_spend_limit_uzbr: input.dailySpendLimitUzbr,
      expires_at_height: String(input.expiresAtHeight ?? 0),
      require_verified_programs: input.requireVerifiedPrograms ?? false,
      denom_limits: input.denomLimits ?? [],
    },
  };
}

export function msgSetAgentDenomLimit(input: {
  principal: Bech32Address;
  agentAddress: Bech32Address;
  denom: string;
  maxPerTx: UzbrAmount;
  dailySpendLimit: UzbrAmount;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.kya.v1.MsgSetAgentDenomLimit",
    value: {
      principal: input.principal,
      agent_address: input.agentAddress,
      denom: input.denom,
      max_per_tx: input.maxPerTx,
      daily_spend_limit: input.dailySpendLimit,
    },
  };
}

export function msgRevokeAgent(input: {
  principal: Bech32Address;
  agentAddress: Bech32Address;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.kya.v1.MsgRevokeAgent",
    value: {
      principal: input.principal,
      agent_address: input.agentAddress,
    },
  };
}

export function msgSweepAgent(input: {
  principal: Bech32Address;
  agentAddress: Bech32Address;
  denom?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.kya.v1.MsgSweepAgent",
    value: {
      principal: input.principal,
      agent_address: input.agentAddress,
      denom: input.denom ?? "",
    },
  };
}

export function isAgentAuthorizedForDenomAmount(
  agent: Agent,
  denom: string,
  amount: bigint,
  currentHeight: bigint
): { ok: boolean; reason?: string } {
  if (!agent.active) {
    return { ok: false, reason: "agent revoked" };
  }
  const expires = BigInt(agent.expires_at_height);
  if (expires > 0n && currentHeight > expires) {
    return { ok: false, reason: "agent authorization expired" };
  }
  const explicit = agent.denom_limits?.find((d) => d.denom === denom);
  if (explicit) {
    if (amount > BigInt(explicit.max_per_tx)) {
      return { ok: false, reason: `amount exceeds ${denom} max_per_tx` };
    }
    if (BigInt(explicit.spent_in_window) + amount > BigInt(explicit.daily_spend_limit)) {
      return { ok: false, reason: `amount exceeds ${denom} daily_spend_limit` };
    }
    return { ok: true };
  }
  if (denom !== "uzbr") {
    return { ok: false, reason: `agent not authorized for denom ${denom}` };
  }
  if (amount > BigInt(agent.max_per_tx_uzbr)) {
    return { ok: false, reason: "amount exceeds max_per_tx_uzbr" };
  }
  const nextSpent = BigInt(agent.spent_in_window_uzbr) + amount;
  if (nextSpent > BigInt(agent.daily_spend_limit_uzbr)) {
    return { ok: false, reason: "amount exceeds daily_spend_limit_uzbr" };
  }
  return { ok: true };
}

export function isAgentAuthorizedForAmount(
  agent: Agent,
  amountUzbr: bigint,
  currentHeight: bigint
): { ok: boolean; reason?: string } {
  return isAgentAuthorizedForDenomAmount(agent, "uzbr", amountUzbr, currentHeight);
}

export type { Principal, Agent, DenomLimit };
