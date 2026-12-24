#!/usr/bin/env node
/**
 * Standalone read-only Zabra L1 whole-network supply & Turnstile watchtower.
 *
 * Usage:
 *   node --experimental-strip-types scripts/zabra_watchtower.ts --rest http://127.0.0.1:1317 --once
 *   node --experimental-strip-types scripts/zabra_watchtower.ts --rest http://127.0.0.1:1317 --interval 5000
 */

import { runSupplyAuditCheck, ZabraClient } from "../sdk/src/index.ts";

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const restUrl = getArg("--rest", "http://127.0.0.1:1317");
const rpcUrl = getArg("--rpc", "http://127.0.0.1:26657");
const chainId = getArg("--chain-id", "zabra-local-1");
const once = process.argv.includes("--once");
const intervalMs = Number.parseInt(getArg("--interval", "5000"), 10);

const client = new ZabraClient({ restUrl, rpcUrl, chainId });

async function tick(): Promise<boolean> {
  const report = await runSupplyAuditCheck(client);
  console.log(JSON.stringify(report));
  return report.ok;
}

if (once) {
  const ok = await tick();
  process.exit(ok ? 0 : 2);
} else {
  const ok = await tick();
  if (!ok) process.exitCode = 2;
  setInterval(async () => {
    try {
      const healthy = await tick();
      if (!healthy) process.exitCode = 2;
    } catch (err) {
      console.error(JSON.stringify({ ok: false, errors: [String(err)] }));
      process.exitCode = 2;
    }
  }, intervalMs);
}
