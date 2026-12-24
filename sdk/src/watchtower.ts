/**
 * Standalone whole-network multi-asset supply & Turnstile auditability watchtower helper.
 */

import type { ZabraClient } from "./client.ts";
import { isConfidentialPoolHealthy } from "./confidential.ts";

export interface AssetWatchtowerReport {
  denom: string;
  assetId: string;
  ok: boolean;
  poolShielded: string;
  poolUnshielded: string;
  poolLive: string;
  genesisSupply: string;
  cumulativeMinted: string;
  cumulativeBurned: string;
  globalSupply: string;
  paused: boolean;
  errors: string[];
}

export interface WatchtowerReport {
  ok: boolean;
  height: string;
  poolShieldedUzbr: string;
  poolUnshieldedUzbr: string;
  poolLiveUzbr: string;
  genesisSupplyUzbr: string;
  cumulativeMintedUzbr: string;
  cumulativeBurnedUzbr: string;
  globalSupplyUzbr: string;
  paused: boolean;
  assets: AssetWatchtowerReport[];
  errors: string[];
}

export async function runSupplyAuditCheck(client: ZabraClient): Promise<WatchtowerReport> {
  const [audits, height] = await Promise.all([
    client.getAllConfidentialAudits(),
    client.getLatestBlockHeight(),
  ]);

  const effectiveAudits = audits.length > 0 ? audits : [await client.getConfidentialAudit(client.denom)];
  const assets: AssetWatchtowerReport[] = [];
  const allErrors: string[] = [];

  for (const audit of effectiveAudits) {
    const denom = audit.pool_state.denom || client.denom;
    const bankSupply = await client.getSupplyByDenom(denom);
    const errors: string[] = [];
    const health = isConfidentialPoolHealthy(audit);
    if (!health.ok && health.reason) errors.push(`[${denom}] ${health.reason}`);

    const genesis = BigInt(audit.supply_audit.genesis_supply_uzbr);
    const minted = BigInt(audit.supply_audit.cumulative_minted_uzbr);
    const burned = BigInt(audit.supply_audit.cumulative_burned_uzbr);
    const auditLive = BigInt(audit.live_global_supply_uzbr);
    if (genesis + minted - burned !== auditLive) {
      errors.push(
        `[${denom}] global supply conservation mismatch: ${genesis} + ${minted} - ${burned} != ${auditLive}`
      );
    }
    if (bankSupply !== auditLive) {
      const auditH = BigInt(audit.supply_audit.last_audited_height);
      if (height === auditH) {
        errors.push(`[${denom}] bank supply (${bankSupply}) != audited supply (${auditLive}) at height ${height}`);
      }
    }

    allErrors.push(...errors);
    assets.push({
      denom,
      assetId: audit.pool_state.asset_id ?? "0",
      ok: errors.length === 0,
      poolShielded: audit.pool_state.total_shielded_uzbr,
      poolUnshielded: audit.pool_state.total_unshielded_uzbr,
      poolLive: audit.live_pool_balance_uzbr,
      genesisSupply: audit.supply_audit.genesis_supply_uzbr,
      cumulativeMinted: audit.supply_audit.cumulative_minted_uzbr,
      cumulativeBurned: audit.supply_audit.cumulative_burned_uzbr,
      globalSupply: audit.live_global_supply_uzbr,
      paused: audit.pool_state.paused,
      errors,
    });
  }

  const primary = assets.find((a) => a.denom === "uzbr") ?? assets[0];
  return {
    ok: allErrors.length === 0,
    height: height.toString(),
    poolShieldedUzbr: primary.poolShielded,
    poolUnshieldedUzbr: primary.poolUnshielded,
    poolLiveUzbr: primary.poolLive,
    genesisSupplyUzbr: primary.genesisSupply,
    cumulativeMintedUzbr: primary.cumulativeMinted,
    cumulativeBurnedUzbr: primary.cumulativeBurned,
    globalSupplyUzbr: primary.globalSupply,
    paused: assets.some((a) => a.paused),
    assets,
    errors: allErrors,
  };
}
