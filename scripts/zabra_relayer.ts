#!/usr/bin/env node
/**
 * Zabra L1 Confidential Relayer (`relay.devnet.zabra.com`).
 *
 * Broadcasts user-generated ZK-STARK confidential transfers (`MsgConfidentialTransfer`)
 * and unshields (`MsgUnshield`) using the relayer's own ML-DSA-65 key so the user's
 * gas-payer address NEVER appears on-chain.
 *
 * Security invariants:
 *   - Accepts ONLY MsgConfidentialTransfer & MsgUnshield (never arbitrary txs).
 *   - Reconstructs canonical 144-byte public inputs and pre-verifies the Winterfell
 *     STARK proof locally via WASM BEFORE signing/broadcasting (zero gas griefing).
 *   - Cryptographically cannot tamper with recipient, amount, or change: all outputs
 *     are locked inside the user's ZK-STARK proof.
 */

import http from "node:http";
import {
  bytesToHex,
  hexToBytes,
  loadNodeStarkWasm,
  msgConfidentialTransfer,
  msgUnshield,
  ZabraClient,
  ZabraWallet,
} from "../sdk/src/index.ts";

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  return fallback;
}

const port = Number.parseInt(getArg("--port", process.env.PORT ?? "4800"), 10);
const host = getArg("--host", process.env.HOST ?? "127.0.0.1");
const restUrl = getArg("--rest", process.env.ZABRA_REST ?? "http://127.0.0.1:1317");
const rpcUrl = getArg("--rpc", process.env.ZABRA_RPC ?? "http://127.0.0.1:26657");
const chainId = getArg("--chain-id", process.env.ZABRA_CHAIN_ID ?? "zabra-devnet-1");
const printAddr = process.argv.includes("--print-address");

const seedHexArg = getArg("--seed-hex", process.env.ZABRA_RELAYER_SEED_HEX ?? "");
let seed: Uint8Array;
if (seedHexArg) {
  seed = hexToBytes(seedHexArg);
  if (seed.length !== 32) {
    console.error("ERROR: --seed-hex / ZABRA_RELAYER_SEED_HEX must be 32 bytes (64 hex chars)");
    process.exit(1);
  }
} else {
  seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  if (!printAddr) {
    console.warn(`WARN: No relayer seed provided; generated ephemeral seed=${bytesToHex(seed)}`);
  }
}

const wallet = await ZabraWallet.fromSeed(seed);
if (printAddr) {
  console.log(wallet.address);
  process.exit(0);
}

const stark = await loadNodeStarkWasm();
const client = new ZabraClient({ restUrl, rpcUrl, chainId });

let relayedCount = 0;
let rejectedInvalidProofs = 0;
let cachedAccNum: bigint | null = null;
let cachedSeq: bigint | null = null;
let queue: Promise<void> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const result = queue.then(fn, fn);
  queue = result.then(() => undefined, () => undefined);
  return result;
}

// Per-IP token bucket (15 req/min, burst 5) to block spam while keeping UX smooth.
const buckets = new Map<string, { tokens: number; lastMs: number }>();
function allowIp(ip: string): boolean {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: 5, lastMs: now };
  b.tokens = Math.min(5, b.tokens + ((now - b.lastMs) * 15) / 60000);
  b.lastMs = now;
  if (b.tokens < 1) {
    buckets.set(ip, b);
    return false;
  }
  b.tokens -= 1;
  buckets.set(ip, b);
  return true;
}

function buildPubInputsHex(
  merkleRootHex: string,
  nullifierHex: string,
  cmOut1Hex: string,
  cmOut2Hex: string,
  publicUnshield: bigint,
  denom: string
): string {
  const out = new Uint8Array(144);
  const root = hexToBytes(merkleRootHex);
  const nul = hexToBytes(nullifierHex);
  const c1 = hexToBytes(cmOut1Hex);
  const c2 = hexToBytes(cmOut2Hex);
  if (root.length !== 32 || nul.length !== 32 || c1.length !== 32 || c2.length !== 32) {
    throw new Error("merkleRoot, nullifier, cmOut1, and cmOut2 must each be 32 bytes");
  }
  out.set(root, 0);
  out.set(nul, 32);
  out.set(c1, 64);
  out.set(c2, 96);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(128, publicUnshield, true);
  dv.setBigUint64(136, BigInt(stark.assetId(denom)), true);
  return bytesToHex(out);
}

async function broadcastMsg(msg: ReturnType<typeof msgConfidentialTransfer>): Promise<{
  txhash: string;
  height?: string;
  code: number;
  rawLog: string;
}> {
  return enqueue(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (cachedAccNum === null || cachedSeq === null || attempt > 0) {
        const acc = await client.getAccount(wallet.address);
        cachedAccNum = acc.accountNumber;
        cachedSeq = acc.sequence;
      }
      const txRaw = wallet.signDirectTx([msg], {
        chainId: client.chainId,
        accountNumber: cachedAccNum,
        sequence: cachedSeq,
        gasLimit: 2_500_000n,
        feeUzbr: 0n,
        denom: "uzbr",
        memo: "zabra-confidential-relay",
      });
      const syncRes = await client.broadcastTxSync(txRaw);
      if (syncRes.code === 0) {
        cachedSeq += 1n;
        const committed = await client.waitForTx(syncRes.txhash);
        if (committed.code === 0) relayedCount += 1;
        return {
          txhash: committed.txhash,
          height: committed.height,
          code: committed.code,
          rawLog: committed.rawLog,
        };
      }
      if (attempt === 0 && /sequence/i.test(syncRes.rawLog)) continue;
      return { txhash: syncRes.txhash, code: syncRes.code, rawLog: syncRes.rawLog };
    }
    throw new Error("Relayer sequence retry exhausted");
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(body));
}

function readJson(req: http.IncomingMessage, maxBytes = 256_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let len = 0;
    req.on("data", (c: Buffer) => {
      len += c.length;
      if (len > maxBytes) {
        req.destroy(new Error("Payload too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }
  const urlPath = (req.url ?? "/").split("?")[0];

  if (urlPath === "/health" && req.method === "GET") {
    let balanceUzbr = "0";
    try {
      const bal = await fetch(`${restUrl.replace(/\/$/, "")}/cosmos/bank/v1beta1/balances/${wallet.address}/by_denom?denom=uzbr`);
      if (bal.ok) balanceUzbr = (await bal.json())?.balance?.amount ?? "0";
    } catch { /* non-fatal */ }
    sendJson(res, 200, {
      ok: true,
      service: "zabra-relayer",
      relayerAddress: wallet.address,
      chainId,
      balanceUzbr,
      relayedCount,
      rejectedInvalidProofs,
    });
    return;
  }

  const ip = (typeof req.headers["x-forwarded-for"] === "string" ? req.headers["x-forwarded-for"].split(",")[0].trim() : req.socket.remoteAddress) ?? "unknown";
  if (!allowIp(ip)) {
    sendJson(res, 429, { ok: false, error: "Relayer rate limit exceeded" });
    return;
  }

  if (urlPath === "/relay/transfer" && req.method === "POST") {
    try {
      const b = await readJson(req);
      const denom = String(b.denom || "uzbr");
      const pubInputsHex = buildPubInputsHex(b.merkleRootHex, b.nullifierHex, b.cmOut1Hex, b.cmOut2Hex, 0n, denom);
      if (!stark.verifyTransfer(pubInputsHex, String(b.starkProofHex ?? ""))) {
        rejectedInvalidProofs += 1;
        sendJson(res, 400, { ok: false, error: "Invalid STARK proof (rejected before broadcast)" });
        return;
      }
      const msg = msgConfidentialTransfer({
        sender: wallet.address,
        merkleRootHex: b.merkleRootHex,
        nullifierHex: b.nullifierHex,
        cmOut1Hex: b.cmOut1Hex,
        cmOut2Hex: b.cmOut2Hex,
        starkProofHex: b.starkProofHex,
        encryptedMemo1Hex: b.encryptedMemo1Hex ?? "",
        wrappedKey1Hex: b.wrappedKey1Hex ?? "",
        encryptedMemo2Hex: b.encryptedMemo2Hex ?? "",
        wrappedKey2Hex: b.wrappedKey2Hex ?? "",
        denom,
      });
      const out = await broadcastMsg(msg);
      sendJson(res, out.code === 0 ? 200 : 400, { ok: out.code === 0, ...out, relayedBy: wallet.address });
    } catch (err: any) {
      sendJson(res, 400, { ok: false, error: err?.message ?? String(err) });
    }
    return;
  }

  if (urlPath === "/relay/unshield" && req.method === "POST") {
    try {
      const b = await readJson(req);
      const denom = String(b.denom || "uzbr");
      const amount = BigInt(b.amountUzbr);
      if (amount <= 0n) throw new Error("amountUzbr must be positive");
      const pubInputsHex = buildPubInputsHex(b.merkleRootHex, b.nullifierHex, b.cmOut1Hex, b.cmOut2Hex, amount, denom);
      if (!stark.verifyTransfer(pubInputsHex, String(b.starkProofHex ?? ""))) {
        rejectedInvalidProofs += 1;
        sendJson(res, 400, { ok: false, error: "Invalid STARK proof (rejected before broadcast)" });
        return;
      }
      const msg = msgUnshield({
        sender: wallet.address,
        recipient: b.recipient,
        amountUzbr: amount,
        merkleRootHex: b.merkleRootHex,
        nullifierHex: b.nullifierHex,
        cmOut1Hex: b.cmOut1Hex,
        cmOut2Hex: b.cmOut2Hex,
        starkProofHex: b.starkProofHex,
        denom,
      });
      const out = await broadcastMsg(msg);
      sendJson(res, out.code === 0 ? 200 : 400, { ok: out.code === 0, ...out, relayedBy: wallet.address });
    } catch (err: any) {
      sendJson(res, 400, { ok: false, error: err?.message ?? String(err) });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      service: "zabra-relayer",
      listen: `http://${host}:${port}`,
      relayerAddress: wallet.address,
      chainId,
      restUrl,
    })
  );
});
