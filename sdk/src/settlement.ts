import type { Bech32Address, FeeSplit, ProtoMessage, SettlementParams, UzbrAmount } from "./types.ts";

export const DEFAULT_SETTLEMENT_PARAMS: SettlementParams = {
  settlement_fee_bps: 50, // 0.50%
  staker_share_bps: 5000, // 50% of fee -> validators & delegators
  treasury_share_bps: 3000, // 30% of fee -> protocol treasury
  burn_share_bps: 2000, // 20% of fee -> burned (uzbr) or buyback pool (stablecoins)
  fee_denom: "uzbr",
  base_fee_burn_bps: 5000, // 50% of base tx gas fees burned
  allowed_denoms: ["uzbr", "uusdc"],
};

/**
 * Mirrors x/settlement multi-denom routing:
 *  - Native `fee_denom` ("uzbr"): burns the 20% slice directly.
 *  - Stablecoins ("uusdc", etc.): routes the 20% slice to `zbr_buyback_pool` (never burned).
 */
export function computeMultiDenomFeeRouting(
  amount: bigint,
  denom: string,
  params: SettlementParams = DEFAULT_SETTLEMENT_PARAMS
): {
  denom: string;
  amount: bigint;
  netRecipient: bigint;
  fee: bigint;
  staker: bigint;
  treasury: bigint;
  burned: bigint;
  buybackRouted: bigint;
} {
  const split = computeFeeSplit(amount, params);
  const isNative = denom === params.fee_denom;
  return {
    denom,
    amount: split.amountUzbr,
    netRecipient: split.netRecipientUzbr,
    fee: split.feeUzbr,
    staker: split.stakerUzbr,
    treasury: split.treasuryUzbr,
    burned: isNative ? split.burnUzbr : 0n,
    buybackRouted: isNative ? 0n : split.burnUzbr,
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
