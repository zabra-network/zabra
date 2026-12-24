#!/usr/bin/env node
/**
 * Zabra L1 Chain Stress-Test & Limit Benchmark Harness (`zabra_bench.ts`).
 *
 * Measures real post-quantum throughput against a live localnet, devnet, or testnet:
 *   1. `send`       -> Concurrent ML-DSA-65 MsgSend TPS (Block-STM + 8 MB block budget)
 *   2. `settlement` -> Concurrent multi-denom `uusdc` commercial settlement TPS + buyback verify
 *   3. `stark`      -> Concurrent WASM Winterfell Poseidon2 ZK-STARK proving + on-chain CGO verify
 *   4. `audit`      -> Post-stress whole-network Turnstile & supply conservation audit
 *
 * Usage:
 *   node --experimental-strip-types scripts/zabra_bench.ts \
 *     --rest http://127.0.0.1:1317 --rpc http://127.0.0.1:26657 \
 *     --chain-id zabra-local-1 --funder-seed-hex <64-hex> \
 *     --suite all --workers 8 --txs-per-worker 5 --stark-txs 4
 */

import {
  bytesToHex,
  hexToBytes,
  loadNodeStarkWasm,
  msgBankSend,
  msgConfidentialTransfer,
  msgSettle,
  msgShield,
  runSupplyAuditCheck,
  ZabraClient,
  ZabraWallet,
} from "../sdk/src/index.ts";

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const restUrl = getArg("--rest", "http://127.0.0.1:1317");
const rpcUrl = getArg("--rpc", "http://127.0.0.1:26657");
const chainId = getArg("--chain-id", "zabra-local-1");
const suite = getArg("--suite", "all"); // all | send | settlement | stark
const workers = Number.parseInt(getArg("--workers", "8"), 10);
const txsPerWorker = Number.parseInt(getArg("--txs-per-worker", "5"), 10);
const starkTxs = Number.parseInt(getArg("--stark-txs", "4"), 10);
const funderSeedHex = getArg("--funder-seed-hex", process.env.ZABRA_BENCH_FUNDER_SEED_HEX ?? "");
const faucetUrl = getArg("--faucet-url", "");
const jsonOut = getArg("--json-out", "");

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

async function getBlockTxCounts(startH: bigint, endH: bigint): Promise<{ maxTxsInBlock: number; blockCount: number }> {
  let maxTxs = 0;
  let blocks = 0;
  for (let h = startH; h <= endH; h++) {
    try {
      const res = await fetch(`${rpcUrl.replace(/\/$/, "")}/block?height=${h}`);
      if (!res.ok) continue;
      const data = (await res.json()) as { result?: { block?: { data?: { txs?: string[] } } } };
      const count = data.result?.block?.data?.txs?.length ?? 0;
      if (count > maxTxs) maxTxs = count;
      blocks += 1;
    } catch {
      // ignore transient RPC errors while summarizing
    }
  }
  return { maxTxsInBlock: maxTxs, blockCount: blocks };
}

const client = new ZabraClient({ restUrl, rpcUrl, chainId });

// Bootstrap worker wallets + a sink recipient
const workerWallets: ZabraWallet[] = [];
for (let i = 0; i < workers; i++) {
  workerWallets.push(await ZabraWallet.generate());
}
const sink = await ZabraWallet.generate();

console.log(`==> Funding ${workers} fresh ML-DSA-65 benchmark workers...`);
if (funderSeedHex) {
  const funder = await ZabraWallet.fromSeed(hexToBytes(funderSeedHex));
  const acc = await client.getAccount(funder.address);
  let seq = acc.sequence;
  const pendingHashes: string[] = [];
  for (const w of workerWallets) {
    const txRaw = funder.signDirectTx(
      [
        msgBankSend({
          fromAddress: funder.address,
          toAddress: w.address,
          coins: [
            { denom: "uzbr", amount: 5_000_000n },
            { denom: "uusdc", amount: 50_000_000n },
          ],
        }),
      ],
      { chainId, accountNumber: acc.accountNumber, sequence: seq, gasLimit: 400_000n, feeUzbr: 0n }
    );
    seq += 1n;
    const res = await client.broadcastTxSync(txRaw);
    if (res.code !== 0) throw new Error(`Funding tx failed (code=${res.code}): ${res.rawLog}`);
    pendingHashes.push(res.txhash);
  }
  await Promise.all(pendingHashes.map((h) => client.waitForTx(h, 45_000)));
} else if (faucetUrl) {
  for (const w of workerWallets) {
    const res = await fetch(`${faucetUrl.replace(/\/$/, "")}/drip`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: w.address }),
    });
    if (!res.ok) throw new Error(`Faucet funding failed (${res.status}): ${await res.text()}`);
  }
} else {
  console.error("ERROR: Provide either --funder-seed-hex or --faucet-url");
  process.exit(1);
}

// Fetch initial account numbers / sequences for all workers
const workerState = await Promise.all(
  workerWallets.map(async (w) => {
    const acc = await client.getAccount(w.address);
    return { wallet: w, accountNumber: acc.accountNumber, sequence: acc.sequence };
  })
);

const report: Record<string, unknown> = {
  chainId,
  restUrl,
  rpcUrl,
  workers,
  txsPerWorker,
  starkTxs,
  timestamp: new Date().toISOString(),
  results: {},
};
const results = report.results as Record<string, unknown>;

// 1. Parallel ML-DSA-65 MsgSend Benchmark
if (suite === "all" || suite === "send") {
  const startH = await client.getLatestBlockHeight();
  const totalBytesArr: number[] = [];
  const latencies: number[] = [];
  const hashes: Array<{ hash: string; t0: number }> = [];
  let accepted = 0;
  let confirmed = 0;

  const tStart = performance.now();
  await Promise.all(
    workerState.map(async (ws) => {
      for (let i = 0; i < txsPerWorker; i++) {
        const txRaw = ws.wallet.signDirectTx(
          [msgBankSend({ fromAddress: ws.wallet.address, toAddress: sink.address, amountUzbr: 1_000n, denom: "uzbr" })],
          { chainId, accountNumber: ws.accountNumber, sequence: ws.sequence, gasLimit: 300_000n, feeUzbr: 0n }
        );
        ws.sequence += 1n;
        totalBytesArr.push(txRaw.length);
        const t0 = performance.now();
        const res = await client.broadcastTxSync(txRaw);
        if (res.code === 0) {
          accepted += 1;
          hashes.push({ hash: res.txhash, t0 });
        }
      }
    })
  );
  await Promise.all(
    hashes.map(async ({ hash, t0 }) => {
      const committed = await client.waitForTx(hash, 60_000);
      if (committed.code === 0) {
        confirmed += 1;
        latencies.push(performance.now() - t0);
      }
    })
  );
  const elapsedSec = (performance.now() - tStart) / 1000;
  const endH = await client.getLatestBlockHeight();
  const blk = await getBlockTxCounts(startH, endH);
  const avgTxBytes = Math.round(totalBytesArr.reduce((a, b) => a + b, 0) / Math.max(1, totalBytesArr.length));

  results.send = {
    submitted: workers * txsPerWorker,
    accepted,
    confirmed,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    tps: Number((confirmed / Math.max(0.01, elapsedSec)).toFixed(2)),
    avgTxBytes,
    p50CommitMs: percentile(latencies, 50),
    p95CommitMs: percentile(latencies, 95),
    maxTxsInBlock: blk.maxTxsInBlock,
    blocksSpanned: blk.blockCount,
  };
  console.log("BENCH [send]:", JSON.stringify(results.send));
}

// 2. Parallel Multi-Denom Commercial Settlement (`uusdc`) Benchmark
if (suite === "all" || suite === "settlement") {
  const startH = await client.getLatestBlockHeight();
  const latencies: number[] = [];
  const hashes: Array<{ hash: string; t0: number }> = [];
  let accepted = 0;
  let confirmed = 0;

  const tStart = performance.now();
  await Promise.all(
    workerState.map(async (ws) => {
      for (let i = 0; i < txsPerWorker; i++) {
        const txRaw = ws.wallet.signDirectTx(
          [
            msgSettle({
              payer: ws.wallet.address,
              recipient: sink.address,
              amountUzbr: "100000", // $0.10 uusdc
              denom: "uusdc",
              receiptHash: `bench-${ws.wallet.address.slice(-6)}-${i}`,
            }),
          ],
          { chainId, accountNumber: ws.accountNumber, sequence: ws.sequence, gasLimit: 400_000n, feeUzbr: 0n }
        );
        ws.sequence += 1n;
        const t0 = performance.now();
        const res = await client.broadcastTxSync(txRaw);
        if (res.code === 0) {
          accepted += 1;
          hashes.push({ hash: res.txhash, t0 });
        }
      }
    })
  );
  await Promise.all(
    hashes.map(async ({ hash, t0 }) => {
      const committed = await client.waitForTx(hash, 60_000);
      if (committed.code === 0) {
        confirmed += 1;
        latencies.push(performance.now() - t0);
      }
    })
  );
  const elapsedSec = (performance.now() - tStart) / 1000;
  const endH = await client.getLatestBlockHeight();
  const blk = await getBlockTxCounts(startH, endH);
  const dstats = await client.getSettlementDenomStats("uusdc");

  results.settlement = {
    submitted: workers * txsPerWorker,
    accepted,
    confirmed,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    tps: Number((confirmed / Math.max(0.01, elapsedSec)).toFixed(2)),
    p50CommitMs: percentile(latencies, 50),
    p95CommitMs: percentile(latencies, 95),
    maxTxsInBlock: blk.maxTxsInBlock,
    uusdcTotalReceipts: dstats.total_receipts,
    uusdcBuybackRouted: dstats.total_buyback_routed,
    uusdcBurned: dstats.total_burned,
  };
  console.log("BENCH [settlement]:", JSON.stringify(results.settlement));
}

// 3. Concurrent WASM Poseidon2 ZK-STARK Proving + On-Chain CGO Verification (`uusdc`)
if (suite === "all" || suite === "stark") {
  const stark = await loadNodeStarkWasm();
  const auditPre = await client.getConfidentialAudit("uusdc");
  const baseLeaf = Number(auditPre.pool_state.next_leaf_index);
  const count = Math.min(starkTxs, workerState.length);

  // Shield `count` notes sequentially (or per-worker concurrently) — record exact leaf index via tx or fresh denom query
  const shieldJobs: Array<{ ws: (typeof workerState)[number]; skHex: string; pkHex: string; bInHex: string; amount: number }> = [];
  for (let i = 0; i < count; i++) {
    const sk = new Uint8Array(16);
    globalThis.crypto.getRandomValues(sk);
    // Clamp limbs < Goldilocks modulus
    const dv = new DataView(sk.buffer);
    dv.setBigUint64(0, dv.getBigUint64(0, true) % 0xffffffff00000001n, true);
    dv.setBigUint64(8, dv.getBigUint64(8, true) % 0xffffffff00000001n, true);
    const bIn = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bIn);
    const bdv = new DataView(bIn.buffer);
    bdv.setBigUint64(0, bdv.getBigUint64(0, true) % 0xffffffff00000001n, true);
    bdv.setBigUint64(8, bdv.getBigUint64(8, true) % 0xffffffff00000001n, true);
    const skHex = bytesToHex(sk);
    shieldJobs.push({
      ws: workerState[i],
      skHex,
      pkHex: stark.deriveOwnerPkHash(skHex),
      bInHex: bytesToHex(bIn),
      amount: 1_000_000,
    });
  }

  // Shield sequentially so each leafIndex is deterministically known without log scraping
  const leaves: number[] = [];
  for (let i = 0; i < shieldJobs.length; i++) {
    const job = shieldJobs[i];
    const txRaw = job.ws.wallet.signDirectTx(
      [
        msgShield({
          sender: job.ws.wallet.address,
          amountUzbr: job.amount,
          blindingHex: job.bInHex,
          ownerPkHashHex: job.pkHex,
          denom: "uusdc",
        }),
      ],
      { chainId, accountNumber: job.ws.accountNumber, sequence: job.ws.sequence, gasLimit: 600_000n, feeUzbr: 0n }
    );
    job.ws.sequence += 1n;
    const syncRes = await client.broadcastTxSync(txRaw);
    if (syncRes.code !== 0) throw new Error(`STARK shield failed: ${syncRes.rawLog}`);
    await client.waitForTx(syncRes.txhash, 45_000);
    leaves.push(baseLeaf + i);
  }

  // Prove all `count` transfers in WASM and broadcast concurrently
  const proveMsList: number[] = [];
  const proofBytesList: number[] = [];
  const verifyLatencies: number[] = [];
  const prepared: Array<{ ws: (typeof workerState)[number]; txRaw: Uint8Array }> = [];

  for (let i = 0; i < shieldJobs.length; i++) {
    const job = shieldJobs[i];
    const leafIdx = leaves[i];
    const mpath = await client.getConfidentialMerklePath(leafIdx, "uusdc");
    const randB = () => {
      const b = new Uint8Array(16);
      globalThis.crypto.getRandomValues(b);
      const dv = new DataView(b.buffer);
      dv.setBigUint64(0, dv.getBigUint64(0, true) % 0xffffffff00000001n, true);
      dv.setBigUint64(8, dv.getBigUint64(8, true) % 0xffffffff00000001n, true);
      return bytesToHex(b);
    };
    const tp0 = performance.now();
    const proof = stark.proveTransfer({
      sk_hex: job.skHex,
      amount_in: job.amount,
      blinding_in_hex: job.bInHex,
      merkle_path: mpath.siblingsHex,
      leaf_index: leafIdx,
      amount_out1: 600_000,
      blinding_out1_hex: randB(),
      recipient1_pk_hash_hex: job.pkHex,
      amount_out2: 400_000,
      blinding_out2_hex: randB(),
      recipient2_pk_hash_hex: job.pkHex,
      public_unshield: 0,
      denom: "uusdc",
    });
    proveMsList.push(performance.now() - tp0);
    proofBytesList.push(proof.proof_bytes);
    const txRaw = job.ws.wallet.signDirectTx(
      [
        msgConfidentialTransfer({
          sender: job.ws.wallet.address,
          merkleRootHex: proof.merkle_root_hex,
          nullifierHex: proof.nullifier_hex,
          cmOut1Hex: proof.cm_out1_hex,
          cmOut2Hex: proof.cm_out2_hex,
          starkProofHex: proof.proof_hex,
          denom: "uusdc",
        }),
      ],
      { chainId, accountNumber: job.ws.accountNumber, sequence: job.ws.sequence, gasLimit: 2_500_000n, feeUzbr: 0n }
    );
    job.ws.sequence += 1n;
    prepared.push({ ws: job.ws, txRaw });
  }

  const startH = await client.getLatestBlockHeight();
  const tStart = performance.now();
  let confirmed = 0;
  const submittedHashes: Array<{ hash: string; t0: number }> = [];
  await Promise.all(
    prepared.map(async (p) => {
      const t0 = performance.now();
      const res = await client.broadcastTxSync(p.txRaw);
      if (res.code === 0) submittedHashes.push({ hash: res.txhash, t0 });
    })
  );
  await Promise.all(
    submittedHashes.map(async ({ hash, t0 }) => {
      const c = await client.waitForTx(hash, 60_000);
      if (c.code === 0) {
        confirmed += 1;
        verifyLatencies.push(performance.now() - t0);
      }
    })
  );
  const elapsedSec = (performance.now() - tStart) / 1000;
  const endH = await client.getLatestBlockHeight();
  const blk = await getBlockTxCounts(startH, endH);

  results.stark = {
    submitted: prepared.length,
    confirmed,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    starkTps: Number((confirmed / Math.max(0.01, elapsedSec)).toFixed(2)),
    p50WasmProveMs: percentile(proveMsList, 50),
    p95WasmProveMs: percentile(proveMsList, 95),
    avgProofBytes: Math.round(proofBytesList.reduce((a, b) => a + b, 0) / Math.max(1, proofBytesList.length)),
    p50VerifyCommitMs: percentile(verifyLatencies, 50),
    p95VerifyCommitMs: percentile(verifyLatencies, 95),
    maxTxsInBlock: blk.maxTxsInBlock,
  };
  console.log("BENCH [stark]:", JSON.stringify(results.stark));
}

// 4. Post-stress Whole-Network Supply & Turnstile Audit
const audit = await runSupplyAuditCheck(client);
report.postStressAudit = { ok: audit.ok, height: audit.height, errors: audit.errors, assets: audit.assets.length };
console.log("AUDIT [post-stress]:", JSON.stringify(report.postStressAudit));

if (jsonOut) {
  const fsMod = await import("node:fs/promises");
  await fsMod.writeFile(jsonOut, JSON.stringify(report, null, 2));
  console.log(`Saved benchmark JSON -> ${jsonOut}`);
}

if (!audit.ok) {
  console.error("FAIL: Post-stress audit detected invariant violation:", audit.errors);
  process.exit(2);
}
