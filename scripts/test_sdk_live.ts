/**
 * Live end-to-end test executed by `scripts/test_localnet.sh` Step [13/13].
 *
 * Proves a pure TypeScript client (zero CLI, zero Rust install) can:
 *   1. Derive a fresh ML-DSA-65 Zabra wallet & broadcast a signed `MsgSend` over REST
 *   2. Shield `4,000,000 uzbr` with an ML-KEM-768 encrypted memo
 *   3. Prove a real Winterfell STARK 1-to-2 confidential transfer inside WebAssembly
 *   4. Broadcast `MsgConfidentialTransfer` over REST & decrypt the on-chain note memo
 */

import assert from "node:assert/strict";
import {
  generateKemKeyPair,
  loadNodeStarkWasm,
  msgBankSend,
  msgConfidentialTransfer,
  msgShield,
  openNoteMemo,
  sealNoteMemo,
  ZabraClient,
  ZabraWallet,
} from "../sdk/src/index.ts";

const restUrl = process.env.ZABRA_REST ?? "http://127.0.0.1:1317";
const rpcUrl = process.env.ZABRA_RPC ?? "http://127.0.0.1:26657";
const chainId = process.env.ZABRA_CHAIN_ID ?? "zabra-local-1";
const bobAddress = process.env.ZABRA_BOB_ADDR!;
assert.ok(bobAddress, "ZABRA_BOB_ADDR env var required");

const mode = process.argv[2];
const client = new ZabraClient({ restUrl, rpcUrl, chainId });

if (mode === "print-wallet") {
  const seedHex = process.env.ZABRA_SDK_SEED ?? "42".repeat(32);
  const seed = Uint8Array.from(Buffer.from(seedHex, "hex"));
  const wallet = await ZabraWallet.fromSeed(seed);
  console.log(wallet.address);
  process.exit(0);
}

const seedHex = process.env.ZABRA_SDK_SEED ?? "42".repeat(32);
const wallet = await ZabraWallet.fromSeed(Uint8Array.from(Buffer.from(seedHex, "hex")));
const stark = await loadNodeStarkWasm();

// 13b: Pure-TS ML-DSA-65 MsgSend broadcast over REST
const bobBefore = await client.getBalance(bobAddress);
const sendRes = await wallet.signAndBroadcast(
  client,
  [msgBankSend({ fromAddress: wallet.address, toAddress: bobAddress, amountUzbr: 1_000_000n })],
  { gasLimit: 400_000n, feeUzbr: 0n }
);
assert.equal(sendRes.code, 0, `SDK MsgSend failed: ${sendRes.rawLog}`);
const bobAfter = await client.getBalance(bobAddress);
assert.equal(bobAfter - bobBefore, 1_000_000n);
console.log(`PASS [13b/13 SDK ML-DSA-65 MsgSend]: +1,000,000 uzbr confirmed (txhash=${sendRes.txhash})`);

// 13c: Pure-TS Shield (with ML-KEM-768 memo) + WASM STARK prove + live confidential transfer
const bobKem = generateKemKeyPair();
const skHex = "33".repeat(16);
const bInHex = "44".repeat(16);
const bOut1Hex = "55".repeat(16);
const bOut2Hex = "66".repeat(16);
const pkHex = stark.deriveOwnerPkHash(skHex);

const auditBefore = await client.getConfidentialAudit();
const shieldLeafIdx = Number(auditBefore.pool_state.next_leaf_index);

const memoPlaintext = new TextEncoder().encode('{"sdk":"@zabra/sdk","amount":"4000000","note":"wasm-stark"}');
const sealedMemo = await sealNoteMemo(memoPlaintext, bobKem.publicKey);
// Prefix nonce (12B) onto ciphertext in encrypted_memo so recipients recover both cleanly!
const packedMemoHex = sealedMemo.nonceHex + sealedMemo.encryptedMemoHex;

const shieldRes = await wallet.signAndBroadcast(
  client,
  [
    msgShield({
      sender: wallet.address,
      amountUzbr: 4_000_000n,
      blindingHex: bInHex,
      ownerPkHashHex: pkHex,
      encryptedMemoHex: packedMemoHex,
      wrappedKeyHex: sealedMemo.wrappedKeyHex,
    }),
  ],
  { gasLimit: 600_000n, feeUzbr: 0n }
);
assert.equal(shieldRes.code, 0, `SDK MsgShield failed: ${shieldRes.rawLog}`);

// Fetch Merkle path over REST and prove 1-to-2 confidential transfer inside WebAssembly.
const mpath = await client.getConfidentialMerklePath(shieldLeafIdx);
const t0 = performance.now();
const proof = stark.proveTransfer({
  sk_hex: skHex,
  amount_in: 4_000_000,
  blinding_in_hex: bInHex,
  merkle_path: mpath.siblingsHex,
  leaf_index: shieldLeafIdx,
  amount_out1: 2_500_000,
  blinding_out1_hex: bOut1Hex,
  recipient1_pk_hash_hex: pkHex,
  amount_out2: 1_500_000,
  blinding_out2_hex: bOut2Hex,
  recipient2_pk_hash_hex: pkHex,
  public_unshield: 0,
});
const proveMs = Math.round(performance.now() - t0);
assert.equal(stark.verifyTransfer(proof.pub_inputs_hex, proof.proof_hex), true);

const trRes = await wallet.signAndBroadcast(
  client,
  [
    msgConfidentialTransfer({
      sender: wallet.address,
      merkleRootHex: proof.merkle_root_hex,
      nullifierHex: proof.nullifier_hex,
      cmOut1Hex: proof.cm_out1_hex,
      cmOut2Hex: proof.cm_out2_hex,
      starkProofHex: proof.proof_hex,
    }),
  ],
  { gasLimit: 2_500_000n, feeUzbr: 0n }
);
assert.equal(trRes.code, 0, `SDK MsgConfidentialTransfer failed: ${trRes.rawLog}`);

// Fetch encrypted note over REST & decrypt ML-KEM-768 memo with Bob's secret key.
const onChainNote = await client.getConfidentialNote(shieldLeafIdx);
const nonceHex = onChainNote.encryptedMemoHex.slice(0, 24);
const ctHex = onChainNote.encryptedMemoHex.slice(24);
const decrypted = await openNoteMemo(ctHex, nonceHex, onChainNote.wrappedKeyHex, bobKem.secretKey);
assert.deepEqual(decrypted, memoPlaintext);
console.log(
  `PASS [13c/15 SDK WASM STARK + ML-KEM-768]: shield(leaf=${shieldLeafIdx}) + WASM prove(${proof.proof_bytes}B, ${proveMs}ms) + live transfer + memo decrypted (txhash=${trRes.txhash})`
);

// 13c-usd: Pure-TS WASM STARK private uusdc shield + transfer in isolated uusdc pool
const usdcAuditBefore = await client.getConfidentialAudit("uusdc");
const usdcLeafIdx = Number(usdcAuditBefore.pool_state.next_leaf_index);
const usdcShieldRes = await wallet.signAndBroadcast(
  client,
  [
    msgShield({
      sender: wallet.address,
      amountUzbr: 10_000_000n,
      blindingHex: "77".repeat(16),
      ownerPkHashHex: pkHex,
      denom: "uusdc",
    }),
  ],
  { gasLimit: 600_000n, feeUzbr: 0n }
);
assert.equal(usdcShieldRes.code, 0, `SDK uusdc MsgShield failed: ${usdcShieldRes.rawLog}`);
const usdcPath = await client.getConfidentialMerklePath(usdcLeafIdx, "uusdc");
const usdcProof = stark.proveTransfer({
  sk_hex: skHex,
  amount_in: 10_000_000,
  blinding_in_hex: "77".repeat(16),
  merkle_path: usdcPath.siblingsHex,
  leaf_index: usdcLeafIdx,
  amount_out1: 6_000_000,
  blinding_out1_hex: "88".repeat(16),
  recipient1_pk_hash_hex: pkHex,
  amount_out2: 4_000_000,
  blinding_out2_hex: "99".repeat(16),
  recipient2_pk_hash_hex: pkHex,
  public_unshield: 0,
  denom: "uusdc",
});
const usdcTrRes = await wallet.signAndBroadcast(
  client,
  [
    msgConfidentialTransfer({
      sender: wallet.address,
      merkleRootHex: usdcProof.merkle_root_hex,
      nullifierHex: usdcProof.nullifier_hex,
      cmOut1Hex: usdcProof.cm_out1_hex,
      cmOut2Hex: usdcProof.cm_out2_hex,
      starkProofHex: usdcProof.proof_hex,
      denom: "uusdc",
    }),
  ],
  { gasLimit: 2_500_000n, feeUzbr: 0n }
);
assert.equal(usdcTrRes.code, 0, `SDK uusdc MsgConfidentialTransfer failed: ${usdcTrRes.rawLog}`);
console.log(
  `PASS [13c-usd/15 SDK WASM STARK Private USD]: uusdc shield(leaf=${usdcLeafIdx}) + WASM prove(${usdcProof.proof_bytes}B) + transfer (txhash=${usdcTrRes.txhash})`
);
