/**
 * Example 03 — Deploy Native Token, Verified NFT Collection & AMM Pool
 *
 * Demonstrates:
 *   1. Native `x/tokenfactory` denom creation (`factory/<creator>/credits`)
 *   2. Lean-4-verified `zabra-nft` collection instantiation
 *   3. `zabra-amm` pool creation (`credits / uusdc`) + slippage-protected swap
 *   4. Automatic lexicographical coin sorting inside `MsgExecuteContract`
 *
 * Run:
 *   node --experimental-strip-types examples/03-token-and-amm-launch.ts
 */

import assert from "node:assert/strict";
import {
  msgCreateDenom,
  msgWasmExecute,
  msgWasmInstantiate,
  ZabraEmbeddedWallet,
} from "../sdk/src/index.ts";

const creator = await ZabraEmbeddedWallet.createWithPassphrase("studio-creator");
const tokenDenom = `factory/${creator.keyring.address}/credits`;
const demoAmmContract = creator.keyring.address; // placeholder addr for offline demo signing

const msgs = [
  msgCreateDenom({
    creator: creator.keyring.address,
    subdenom: "credits",
    name: "Compute Credits",
    symbol: "CRD",
    decimals: 6,
    maxSupply: 1_000_000_000_000n,
    initialSupply: 500_000_000_000n,
  }),
  msgWasmInstantiate({
    sender: creator.keyring.address,
    admin: creator.keyring.address,
    codeId: 4, // canonical zabra-nft code_id on devnet
    label: "founding-passes",
    msg: {
      name: "Founding Passes",
      symbol: "FPASS",
      max_supply: 500,
      royalty_bps: 250,
    },
  }),
  msgWasmExecute({
    sender: creator.keyring.address,
    contract: demoAmmContract,
    msg: { create_pool: { lp_fee_bps: 25 } },
    // SDK automatically sorts funds lexicographically (`factory/...` < `uusdc`).
    funds: [
      { denom: "uusdc", amount: "1000000000" },
      { denom: tokenDenom, amount: "1000000000" },
    ],
  }),
  msgWasmExecute({
    sender: creator.keyring.address,
    contract: demoAmmContract,
    msg: { swap: { pool_id: 1, min_amount_out: "9000" } },
    funds: [{ denom: "uusdc", amount: "10000" }],
  }),
];

const txRaw = creator.keyring.wallet.signDirectTx(msgs, {
  chainId: "zabra-devnet-1",
  accountNumber: 1,
  sequence: 0,
  gasLimit: 900_000,
});

assert.ok(txRaw.length > 5261);
const rawLatin = new TextDecoder("latin1").decode(txRaw);
assert.ok(rawLatin.indexOf(tokenDenom) < rawLatin.indexOf("uusdc"));

console.log(
  JSON.stringify(
    {
      example: "03-token-and-amm-launch",
      ok: true,
      nativeDenom: tokenDenom,
      sortedFundsVerified: true,
      messageCount: msgs.length,
      signedTxBytes: txRaw.length,
    },
    null,
    2
  )
);
