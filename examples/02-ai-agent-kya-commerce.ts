/**
 * Example 02 — Autonomous AI Agent Commerce (KYA Spend Caps + Multi-Denom Settlement)
 *
 * Demonstrates:
 *   1. Principal registering an AI Agent with hard `uusdc` spend caps ($25/tx, $100/day)
 *   2. ML-KEM-768 encrypted invoice receipt attached to settlement
 *   3. Zero-oracle multi-denom fee split (50% stakers / 30% treasury / 20% buyback pool)
 *   4. Signed ML-DSA-65 transaction bundle ready for Devnet broadcast
 *
 * Run:
 *   node --experimental-strip-types examples/02-ai-agent-kya-commerce.ts
 */

import assert from "node:assert/strict";
import {
  computeMultiDenomFeeRouting,
  DEFAULT_SETTLEMENT_PARAMS,
  isAgentAuthorizedForDenomAmount,
  msgRegisterAgent,
  msgSetAgentDenomLimit,
  msgSettle,
  openEnvelope,
  sealEnvelope,
  ZabraEmbeddedWallet,
  type Agent,
} from "../sdk/src/index.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const principal = await ZabraEmbeddedWallet.createWithPassphrase("acme-principal");
const agent = await ZabraEmbeddedWallet.createWithPassphrase("acme-agent");
const vendor = await ZabraEmbeddedWallet.createWithPassphrase("vendor-pass");

// 1. Check protocol-enforced USD spend caps before submitting.
const agentPolicy: Agent = {
  agent_address: agent.keyring.address,
  principal: principal.keyring.address,
  label: "cloud-buyer-01",
  max_per_tx_uzbr: "0",
  daily_spend_limit_uzbr: "0",
  spent_in_window_uzbr: "0",
  window_start_height: "1",
  expires_at_height: "100000",
  active: true,
  require_verified_programs: true,
  denom_limits: [
    {
      denom: "uusdc",
      max_per_tx: "25000000", // $25 per tx
      daily_spend_limit: "100000000", // $100 per day
      spent_in_window: "0",
      window_start_height: "1",
    },
  ],
};
assert.equal(isAgentAuthorizedForDenomAmount(agentPolicy, "uusdc", 20_000_000n, 10n).ok, true);
assert.equal(isAgentAuthorizedForDenomAmount(agentPolicy, "uusdc", 30_000_000n, 10n).ok, false);

// 2. Compute exact $20.00 USDC commercial settlement fee routing (stablecoins are NEVER burned).
const routing = computeMultiDenomFeeRouting(20_000_000n, "uusdc", DEFAULT_SETTLEMENT_PARAMS);
assert.equal(routing.burned, 0n);
assert.equal(routing.buybackRouted, 20_000n);

// 3. Encrypt invoice receipt for the vendor using ML-KEM-768.
const receipt = { orderId: "ord_901", item: "GPU hours (20h)", totalUsdc: "20.00" };
const env = await sealEnvelope(enc.encode(JSON.stringify(receipt)), { recipient: vendor.keyring.kemPublicKey });
const opened = JSON.parse(dec.decode(await openEnvelope(env.ciphertext, env.nonce, env.grants.recipient, vendor.keyring.kemSecretKey)));
assert.deepEqual(opened, receipt);

// 4. Build and sign onboarding + settlement transactions.
const setupTx = principal.keyring.wallet.signDirectTx(
  [
    msgRegisterAgent({
      principal: principal.keyring.address,
      agentAddress: agent.keyring.address,
      label: "cloud-buyer-01",
      maxPerTxUzbr: 0n,
      dailySpendLimitUzbr: 0n,
      expiresAtHeight: 100_000n,
      requireVerifiedPrograms: true,
    }),
    msgSetAgentDenomLimit({
      principal: principal.keyring.address,
      agentAddress: agent.keyring.address,
      denom: "uusdc",
      maxPerTx: 25_000_000n,
      dailySpendLimit: 100_000_000n,
    }),
  ],
  { chainId: "zabra-devnet-1", accountNumber: 1, sequence: 0, gasLimit: 500_000 }
);

const settleTx = agent.keyring.wallet.signDirectTx(
  [
    msgSettle({
      payer: agent.keyring.address,
      recipient: vendor.keyring.address,
      amountUzbr: 20_000_000n,
      denom: "uusdc",
      receiptHash: env.payloadHashHex,
      disclosureRecordId: 1n,
    }),
  ],
  { chainId: "zabra-devnet-1", accountNumber: 2, sequence: 0, gasLimit: 400_000 }
);

console.log(
  JSON.stringify(
    {
      example: "02-ai-agent-kya-commerce",
      ok: true,
      feeRoutingUsdc: {
        netRecipient: routing.netRecipient.toString(),
        stakerRealYield: routing.staker.toString(),
        treasury: routing.treasury.toString(),
        burned: routing.burned.toString(),
        buybackPool: routing.buybackRouted.toString(),
      },
      setupTxBytes: setupTx.length,
      settleTxBytes: settleTx.length,
    },
    null,
    2
  )
);
