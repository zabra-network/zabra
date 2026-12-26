import type { Bech32Address, FeeSplit, ProtoMessage, SettlementParams, UzbrAmount } from "./types.ts";

export const DEFAULT_SETTLEMENT_PARAMS: SettlementParams = {
  settlement_fee_bps: 50, // 0.50%
  staker_share_bps: 5000, // 50% of fee -> validators & delegators
  treasury_share_bps: 3000, // 30% of fee -> protocol treasury
  burn_share_bps: 2000, // 20% of fee -> burned (uzbr) or buyback pool (stablecoins)
  fee_denom: "uzbr",
  base_fee_burn_bps: 5000, // 50% of base tx gas fees burned
  allowed_denoms: ["uzbr", "uusdc"],
  builder_share_bps: 2000, // 20% of fee (10 bps GMV) -> active registered builder
};

/**
 * Mirrors x/settlement multi-denom routing:
 *  - Native `fee_denom` ("uzbr"): burns the burn slice directly.
 *  - Stablecoins ("uusdc", etc.): routes the burn slice to `zbr_buyback_pool` (never burned).
 */
export function computeMultiDenomFeeRouting(
  amount: bigint,
  denom: string,
  params: SettlementParams = DEFAULT_SETTLEMENT_PARAMS,
  hasRegisteredBuilder = false
): {
  denom: string;
  amount: bigint;
  netRecipient: bigint;
  fee: bigint;
  builderFee: bigint;
  staker: bigint;
  treasury: bigint;
  burned: bigint;
  buybackRouted: bigint;
} {
  const split = computeFeeSplitWithBuilder(amount, hasRegisteredBuilder, params);
  const isNative = denom === params.fee_denom;
  return {
    denom,
    amount: split.amountUzbr,
    netRecipient: split.netRecipientUzbr,
    fee: split.feeUzbr,
    builderFee: split.builderFeeUzbr,
    staker: split.stakerUzbr,
    treasury: split.treasuryUzbr,
    burned: isNative ? split.burnUzbr : 0n,
    buybackRouted: isNative ? 0n : split.burnUzbr,
  };
}

/**
 * Mirrors x/settlement Params.ComputeFeeSplitWithBuilder using BigInt math:
 * netRecipient + builderFee + staker + treasury + burn === amount.
 */
export function computeFeeSplitWithBuilder(
  amountUzbr: bigint,
  hasRegisteredBuilder: boolean,
  params: SettlementParams = DEFAULT_SETTLEMENT_PARAMS
): FeeSplit & { builderFeeUzbr: bigint } {
  if (amountUzbr <= 0n) {
    throw new Error("amountUzbr must be positive");
  }
  const bpsBase = 10_000n;
  const fee = (amountUzbr * BigInt(params.settlement_fee_bps)) / bpsBase;
  const netRecipient = amountUzbr - fee;
  const builderBps = BigInt(params.builder_share_bps ?? 0);
  const builderFee = hasRegisteredBuilder && builderBps > 0n ? (fee * builderBps) / bpsBase : 0n;
  const remaining = fee - builderFee;
  const staker = (remaining * BigInt(params.staker_share_bps)) / bpsBase;
  const treasury = (remaining * BigInt(params.treasury_share_bps)) / bpsBase;
  const burn = remaining - staker - treasury;

  return {
    amountUzbr,
    netRecipientUzbr: netRecipient,
    feeUzbr: fee,
    builderFeeUzbr: builderFee,
    stakerUzbr: staker,
    treasuryUzbr: treasury,
    burnUzbr: burn,
  };
}

/**
 * Mirrors BaseFeeBurnDecorator integer math for EIP-1559-style base gas burn.
 */
export function computeBaseFeeBurn(
  feeUzbr: bigint,
  params: SettlementParams = DEFAULT_SETTLEMENT_PARAMS
): { burnedUzbr: bigint; validatorKeptUzbr: bigint } {
  if (feeUzbr <= 0n || params.base_fee_burn_bps <= 0) {
    return { burnedUzbr: 0n, validatorKeptUzbr: feeUzbr > 0n ? feeUzbr : 0n };
  }
  const burnedUzbr = (feeUzbr * BigInt(params.base_fee_burn_bps)) / 10_000n;
  return { burnedUzbr, validatorKeptUzbr: feeUzbr - burnedUzbr };
}

/**
 * Mirrors x/settlement Params.ComputeFeeSplit exactly using BigInt integer math:
 * netRecipient + staker + treasury + burn === amount.
 */
export function computeFeeSplit(
  amountUzbr: bigint,
  params: SettlementParams = DEFAULT_SETTLEMENT_PARAMS
): FeeSplit {
  if (amountUzbr <= 0n) {
    throw new Error("amountUzbr must be positive");
  }
  const bpsBase = 10_000n;
  const fee = (amountUzbr * BigInt(params.settlement_fee_bps)) / bpsBase;
  const netRecipient = amountUzbr - fee;
  const staker = (fee * BigInt(params.staker_share_bps)) / bpsBase;
  const treasury = (fee * BigInt(params.treasury_share_bps)) / bpsBase;
  const burn = fee - staker - treasury;

  return {
    amountUzbr,
    netRecipientUzbr: netRecipient,
    feeUzbr: fee,
    stakerUzbr: staker,
    treasuryUzbr: treasury,
    burnUzbr: burn,
  };
}

export function msgSettle(input: {
  payer: Bech32Address;
  recipient: Bech32Address;
  amountUzbr: UzbrAmount;
  receiptHash?: string;
  disclosureRecordId?: string | number;
  denom?: string;
  builderId?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.settlement.v1.MsgSettle",
    value: {
      payer: input.payer,
      recipient: input.recipient,
      amount_uzbr: input.amountUzbr,
      receipt_hash: input.receiptHash ?? "",
      disclosure_record_id: String(input.disclosureRecordId ?? 0),
      denom: input.denom ?? "uzbr",
      builder_id: input.builderId ?? "",
    },
  };
}

export function msgCreateEscrow(input: {
  payer: Bech32Address;
  recipient: Bech32Address;
  arbiter?: Bech32Address;
  amountUzbr: UzbrAmount;
  receiptHash?: string;
  disclosureRecordId?: string | number;
  denom?: string;
  builderId?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.settlement.v1.MsgCreateEscrow",
    value: {
      payer: input.payer,
      recipient: input.recipient,
      arbiter: input.arbiter ?? "",
      amount_uzbr: input.amountUzbr,
      receipt_hash: input.receiptHash ?? "",
      disclosure_record_id: String(input.disclosureRecordId ?? 0),
      denom: input.denom ?? "uzbr",
      builder_id: input.builderId ?? "",
    },
  };
}

export function msgRegisterBuilder(input: {
  owner: Bech32Address;
  builderId: string;
  payoutAddress?: Bech32Address;
  metadataUri?: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.settlement.v1.MsgRegisterBuilder",
    value: {
      owner: input.owner,
      builder_id: input.builderId,
      payout_address: input.payoutAddress ?? "",
      metadata_uri: input.metadataUri ?? "",
    },
  };
}

export function msgUpdateBuilder(input: {
  owner: Bech32Address;
  builderId: string;
  newOwner?: Bech32Address;
  payoutAddress?: Bech32Address;
  metadataUri?: string;
  active: boolean;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.settlement.v1.MsgUpdateBuilder",
    value: {
      owner: input.owner,
      builder_id: input.builderId,
      new_owner: input.newOwner ?? "",
      payout_address: input.payoutAddress ?? "",
      metadata_uri: input.metadataUri ?? "",
      active: input.active,
    },
  };
}
