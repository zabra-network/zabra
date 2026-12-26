export type Bech32Address = string;
export type HexString = string;
export type UzbrAmount = string; // base unit integer string (1 ZBR = 1_000_000 uzbr)

export interface ZabraClientConfig {
  /** REST/LCD endpoint (e.g. http://localhost:1317) */
  restUrl: string;
  /** CometBFT RPC endpoint (e.g. http://localhost:26657) */
  rpcUrl: string;
  /** Chain ID (e.g. zabra-1 or zabra-local-1) */
  chainId: string;
  /** Default settlement denom (defaults to "uzbr") */
  denom?: string;
}

export interface SettlementParams {
  settlement_fee_bps: number;
  staker_share_bps: number;
  treasury_share_bps: number;
  burn_share_bps: number;
  fee_denom: string;
  base_fee_burn_bps: number;
  allowed_denoms?: string[];
  builder_share_bps?: number;
}

export interface SettlementBuilder {
  builder_id: string;
  owner: Bech32Address;
  payout_address: Bech32Address;
  metadata_uri: string;
  registered_at_height: string;
  active: boolean;
}

export interface DenomLimit {
  denom: string;
  max_per_tx: UzbrAmount;
  daily_spend_limit: UzbrAmount;
  spent_in_window: UzbrAmount;
  window_start_height: string;
}

export interface SettlementDenomStats {
  denom: string;
  total_volume: UzbrAmount;
  total_fees: UzbrAmount;
  total_staker_fees: UzbrAmount;
  total_treasury_fees: UzbrAmount;
  total_burned: UzbrAmount;
  total_buyback_routed: UzbrAmount;
  total_receipts: string;
}

export interface FeeSplit {
  amountUzbr: bigint;
  netRecipientUzbr: bigint;
  feeUzbr: bigint;
  stakerUzbr: bigint;
  treasuryUzbr: bigint;
  burnUzbr: bigint;
}

export interface Principal {
  address: Bech32Address;
  handle: string;
  attestation_commitment: string;
  kem_pub_key: string;
  metadata_uri: string;
  created_at_height: string;
}

export interface Agent {
  agent_address: Bech32Address;
  principal: Bech32Address;
  label: string;
  max_per_tx_uzbr: UzbrAmount;
  daily_spend_limit_uzbr: UzbrAmount;
  spent_in_window_uzbr: UzbrAmount;
  window_start_height: string;
  expires_at_height: string;
  active: boolean;
  denom_limits?: DenomLimit[];
}

export interface DisclosureRecord {
  id: string;
  owner: Bech32Address;
  counterparty: Bech32Address;
  payload_hash: string;
  ciphertext_uri: string;
  created_at_height: string;
}

export interface DisclosureGrant {
  record_id: string;
  grantee: Bech32Address;
  wrapped_key: string;
  scope: string;
  granted_at_height: string;
  expires_at_height: string;
  revoked: boolean;
}

export interface SettlementReceipt {
  id: string;
  payer: Bech32Address;
  recipient: Bech32Address;
  amount_uzbr: UzbrAmount;
  fee_uzbr: UzbrAmount;
  burned_uzbr: UzbrAmount;
  receipt_hash: string;
  disclosure_record_id: string;
  agent_backed: boolean;
  settled_at_height: string;
  denom?: string;
  buyback_routed?: UzbrAmount;
  builder_id?: string;
  builder_fee?: UzbrAmount;
}

export interface SettlementBuilderStats {
  builder_id: string;
  denom: string;
  total_volume: UzbrAmount;
  total_fees: UzbrAmount;
  total_receipts: string;
  total_builder_fees?: UzbrAmount;
}

export interface SettlementStats {
  total_volume_uzbr: UzbrAmount;
  total_fees_uzbr: UzbrAmount;
  total_burned_uzbr: UzbrAmount;
  total_receipts: string;
}

export interface ProtoMessage {
  typeUrl: string;
  value: Record<string, unknown>;
}
