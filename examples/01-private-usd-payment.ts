/**
 * Example 01 — Private USD Payment with Voluntary Auditor Disclosure
 *
 * Demonstrates:
 *   1. Deterministic post-quantum keyrings (ML-DSA-65 + ML-KEM-768 + STARK)
 *   2. Client-side WebAssembly ZK-STARK proof for an isolated `uusdc` transfer
 *   3. ML-KEM-768 encrypted note memo + voluntary auditor viewing key
 *   4. Signed ML-DSA-65 `MsgConfidentialTransfer` ready to broadcast
 *
 * Run:
 *   node --experimental-strip-types examples/01-private-usd-payment.ts
 *
 * (Once published to npm, replace `../sdk/src/index.ts` with `@zabra/sdk`.)
 */

import assert from "node:assert/strict";
import {
  grantNoteAuditKey,
  loadNodeStarkWasm,
  msgConfidentialTransfer,
  openNoteMemo,
  sealNoteMemo,
  ZabraEmbeddedWallet,
} from "../sdk/src/index.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const alice = await ZabraEmbeddedWallet.createWithPassphrase("alice-demo-pass");
const bob = await ZabraEmbeddedWallet.createWithPassphrase("bob-demo-pass");
const auditor = await ZabraEmbeddedWallet.createWithPassphrase("auditor-demo-pass");

const stark = await loadNodeStarkWasm();
const alicePk = stark.deriveOwnerPkHash(alice.keyring.starkSkHex);
const bobPk = stark.deriveOwnerPkHash(bob.keyring.starkSkHex);

// 1. Prove a private $3.00 USDC payment + $2.00 change (zero plaintext on-chain).
const proof = stark.proveTransfer({
  sk_hex: alice.keyring.starkSkHex,
  amount_in: 5_000_000,
  blinding_in_hex: "05".repeat(16),
  merkle_path: Array.from({ length: 16 }, () => "00".repeat(32)),
  leaf_index: 0,
  amount_out1: 3_000_000,
  blinding_out1_hex: "06".repeat(16),
  recipient1_pk_hash_hex: bobPk,
  amount_out2: 2_000_000,
  blinding_out2_hex: "07".repeat(16),
  recipient2_pk_hash_hex: alicePk,
  public_unshield: 0,
  denom: "uusdc",
});
assert.equal(stark.verifyTransfer(proof.pub_inputs_hex, proof.proof_hex), true);

// 2. Seal the memo for Bob using ML-KEM-768 and grant voluntary read access to Auditor.
const memoPayload = {
  amount_uusdc: "3000000",
  blinding_hex: "06".repeat(16),
  owner_pk_hash_hex: bobPk,
  memo: "Invoice #2026-041 (API compute)",
};
const sealed = await sealNoteMemo(enc.encode(JSON.stringify(memoPayload)), bob.keyring.kemPublicKey);
const auditorWrappedKeyHex = await grantNoteAuditKey(sealed.dek, auditor.keyring.kemPublicKey);

// 3. Both Bob and Auditor can decrypt — zero public leakage on-chain.
const bobRead = JSON.parse(
  dec.decode(
    await openNoteMemo(
      sealed.encryptedMemoHex,
      sealed.nonceHex,
      sealed.wrappedKeyHex,
      bob.keyring.kemSecretKey
    )
  )
);
const auditorRead = JSON.parse(
  dec.decode(
    await openNoteMemo(
      sealed.encryptedMemoHex,
      sealed.nonceHex,
      auditorWrappedKeyHex,
      auditor.keyring.kemSecretKey
    )
  )
);
assert.equal(bobRead.memo, memoPayload.memo);
assert.equal(auditorRead.memo, memoPayload.memo);

// 4. Construct and sign a post-quantum ML-DSA-65 confidential transfer transaction.
const msg = msgConfidentialTransfer({
  sender: alice.keyring.address,
  merkleRootHex: "aa".repeat(32),
  nullifierHex: "bb".repeat(32),
  cmOut1Hex: "cc".repeat(32),
  cmOut2Hex: "dd".repeat(32),
  starkProofHex: proof.proof_hex,
  denom: "uusdc",
});
const txRaw = alice.keyring.wallet.signDirectTx([msg], {
  chainId: "zabra-devnet-1",
  accountNumber: 1,
  sequence: 0,
  gasLimit: 800_000,
});

console.log(
  JSON.stringify(
    {
      example: "01-private-usd-payment",
      ok: true,
      denom: "uusdc",
      starkVerified: true,
      memoVerifiedByRecipientAndAuditor: true,
      signedTxBytes: txRaw.length,
      alice: alice.keyring.address,
      bob: bob.keyring.address,
    },
    null,
    2
  )
);
