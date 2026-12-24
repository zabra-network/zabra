#!/usr/bin/env node
/**
 * Zabra L1 Dual-Asset Devnet Faucet (`uzbr` + `uusdc`).
 *
 * Usage:
 *   node --experimental-strip-types scripts/zabra_faucet.ts \
 *     --rest http://127.0.0.1:1317 --rpc http://127.0.0.1:26657 \
 *     --chain-id zabra-devnet-1 --port 4500 --seed-hex <64-hex-chars>
 *
 * Endpoints:
 *   GET  /health  -> faucet address, balances, drip sizes, cooldown
 *   POST /drip    -> { "address": "zabra1..." } -> atomic MsgSend (uzbr + uusdc)
 */

import http from "node:http";
import {
  bytesToHex,
  decodeBech32,
  hexToBytes,
  msgBankSend,
  ZabraClient,
  ZabraWallet,
} from "../sdk/src/index.ts";

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const port = Number.parseInt(getArg("--port", process.env.PORT ?? "4500"), 10);
const host = getArg("--host", process.env.HOST ?? "127.0.0.1");
const restUrl = getArg("--rest", process.env.ZABRA_REST ?? "http://127.0.0.1:1317");
const rpcUrl = getArg("--rpc", process.env.ZABRA_RPC ?? "http://127.0.0.1:26657");
const chainId = getArg("--chain-id", process.env.ZABRA_CHAIN_ID ?? "zabra-devnet-1");
const dripUzbr = BigInt(getArg("--drip-uzbr", process.env.DRIP_UZBR ?? "100000000")); // 100 ZBR
const dripUusdc = BigInt(getArg("--drip-uusdc", process.env.DRIP_UUSDC ?? "1000000000")); // 1,000 USDC
const cooldownSec = Number.parseInt(getArg("--cooldown-sec", process.env.COOLDOWN_SEC ?? "300"), 10);
const printAddr = process.argv.includes("--print-address");

const seedHexArg = getArg("--seed-hex", process.env.ZABRA_FAUCET_SEED_HEX ?? "");
let seed: Uint8Array;
if (seedHexArg) {
  seed = hexToBytes(seedHexArg);
  if (seed.length !== 32) {
    console.error("ERROR: --seed-hex / ZABRA_FAUCET_SEED_HEX must be 32 bytes (64 hex chars)");
    process.exit(1);
  }
} else {
  seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  if (!printAddr) {
    console.warn(`WARN: No seed provided; generated ephemeral faucet seed=${bytesToHex(seed)}`);
  }
}

const wallet = await ZabraWallet.fromSeed(seed);
if (printAddr) {
  console.log(wallet.address);
  process.exit(0);
}

const client = new ZabraClient({ restUrl, rpcUrl, chainId });

// Rate limiting maps (ms timestamps)
const lastAddrDrip = new Map<string, number>();
const lastIpDrip = new Map<string, number>();

// Serialized tx queue + cached sequence number so concurrent /drip bursts never collide.
let queue: Promise<void> = Promise.resolve();
let cachedAccNum: bigint | null = null;
let cachedSeq: bigint | null = null;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const result = queue.then(fn, fn);
  queue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

async function sendDrip(recipient: string): Promise<{ txhash: string; height?: string; code: number; rawLog: string }> {
  return enqueue(async () => {
    const coins: Array<{ denom: string; amount: bigint }> = [];
    if (dripUzbr > 0n) coins.push({ denom: "uzbr", amount: dripUzbr });
    if (dripUusdc > 0n) coins.push({ denom: "uusdc", amount: dripUusdc });
    const msg = msgBankSend({ fromAddress: wallet.address, toAddress: recipient, coins });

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
        gasLimit: 400_000n,
        feeUzbr: 0n,
        denom: "uzbr",
        memo: "zabra-devnet-faucet",
      });
      const syncRes = await client.broadcastTxSync(txRaw);
      if (syncRes.code === 0) {
        cachedSeq += 1n;
        const committed = await client.waitForTx(syncRes.txhash);
        return {
          txhash: committed.txhash,
          height: committed.height,
          code: committed.code,
          rawLog: committed.rawLog,
        };
      }
      // Refresh account sequence once if mismatched
      if (attempt === 0 && /sequence/i.test(syncRes.rawLog)) {
        continue;
      }
      return { txhash: syncRes.txhash, code: syncRes.code, rawLog: syncRes.rawLog };
    }
    throw new Error("Faucet sequence retry exhausted");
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

function readBody(req: http.IncomingMessage, maxBytes = 8192): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
      if (data.length > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const method = req.method ?? "GET";
  const urlPath = (req.url ?? "/").split("?")[0];

  if (method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end();
    return;
  }

  if (method === "GET" && (urlPath === "/health" || urlPath === "/")) {
    try {
      const [uzbr, uusdc] = await Promise.all([
        client.getBalance(wallet.address, "uzbr"),
        client.getBalance(wallet.address, "uusdc"),
      ]);
      sendJson(res, 200, {
        ok: true,
        chainId,
        faucetAddress: wallet.address,
        balances: { uzbr: uzbr.toString(), uusdc: uusdc.toString() },
        drip: { uzbr: dripUzbr.toString(), uusdc: dripUusdc.toString() },
        cooldownSec,
      });
    } catch (err) {
      sendJson(res, 503, { ok: false, error: String(err), faucetAddress: wallet.address });
    }
    return;
  }

  if (method === "POST" && urlPath === "/drip") {
    try {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw || "{}") as { address?: string };
      const address = (parsed.address ?? "").trim();
      if (!address) {
        sendJson(res, 400, { ok: false, error: "Missing 'address' field" });
        return;
      }
      let decoded: { hrp: string; bytes: Uint8Array };
      try {
        decoded = decodeBech32(address);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid Bech32 address" });
        return;
      }
      if (decoded.hrp !== "zabra") {
        sendJson(res, 400, { ok: false, error: `Expected 'zabra1...' address, got hrp '${decoded.hrp}'` });
        return;
      }

      const now = Date.now();
      const cooldownMs = cooldownSec * 1000;
      const clientIp = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "local").split(",")[0].trim();
      if (cooldownMs > 0) {
        const lastAddr = lastAddrDrip.get(address) ?? 0;
        if (now - lastAddr < cooldownMs) {
          const retryAfterSec = Math.ceil((cooldownMs - (now - lastAddr)) / 1000);
          sendJson(res, 429, { ok: false, error: `Address cooldown active; retry in ${retryAfterSec}s`, retryAfterSec });
          return;
        }
        const lastIp = lastIpDrip.get(clientIp) ?? 0;
        if (now - lastIp < cooldownMs) {
          const retryAfterSec = Math.ceil((cooldownMs - (now - lastIp)) / 1000);
          sendJson(res, 429, { ok: false, error: `IP cooldown active; retry in ${retryAfterSec}s`, retryAfterSec });
          return;
        }
      }

      const txRes = await sendDrip(address);
      if (txRes.code !== 0) {
        sendJson(res, 502, { ok: false, error: `Tx failed (code=${txRes.code}): ${txRes.rawLog}`, txhash: txRes.txhash });
        return;
      }
      if (cooldownMs > 0) {
        lastAddrDrip.set(address, now);
        lastIpDrip.set(clientIp, now);
      }
      sendJson(res, 200, {
        ok: true,
        txhash: txRes.txhash,
        height: txRes.height,
        recipient: address,
        sent: { uzbr: dripUzbr.toString(), uusdc: dripUusdc.toString() },
      });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err) });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      service: "zabra-faucet",
      listening: `http://${host}:${port}`,
      chainId,
      restUrl,
      faucetAddress: wallet.address,
      dripUzbr: dripUzbr.toString(),
      dripUusdc: dripUusdc.toString(),
      cooldownSec,
    })
  );
});
