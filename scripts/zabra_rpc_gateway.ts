#!/usr/bin/env node
/**
 * Zabra RPC Cloud Gateway (`rpc.zabra.com` / `api.zabra.com`).
 *
 * Zero-dependency first-party managed RPC/REST gateway sitting in front of
 * `rpc-sentry` with:
 *   - Tiered API key authentication (`X-Zabra-Api-Key`, `Authorization: Bearer`, `?api_key=`)
 *   - Per-key / per-IP token-bucket rate limiting (`429 Too Many Requests` + `Retry-After`)
 *   - Usage metering & latency tracking (`GET /admin/metrics`, protected by `X-Zabra-Admin-Token`)
 *   - Live upstream health check (`GET /health`)
 *   - Host- and path-aware routing to CometBFT RPC (`--rpc`) and Cosmos REST (`--rest`)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

type TierName = "free" | "builder" | "scale" | "enterprise";

interface ApiKeyConfig {
  key: string;
  label?: string;
  tier: TierName;
  rpm?: number;
  burst?: number;
}

interface ResolvedKey {
  id: string;
  label: string;
  tier: TierName;
  rpm: number;
  burst: number;
}

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

interface KeyMetrics {
  label: string;
  tier: TierName;
  totalRequests: number;
  rateLimited: number;
  upstreamErrors: number;
  latencies: number[];
  paths: Record<string, number>;
  lastSeenAt: string;
}

const TIER_DEFAULTS: Record<TierName, { rpm: number; burst: number }> = {
  free: { rpm: 60, burst: 20 },
  builder: { rpm: 600, burst: 120 },
  scale: { rpm: 3000, burst: 500 },
  enterprise: { rpm: 12000, burst: 2000 },
};

const RPC_PATH_PREFIXES = [
  "/status",
  "/block",
  "/blockchain",
  "/block_results",
  "/block_search",
  "/abci_query",
  "/abci_info",
  "/broadcast_tx_sync",
  "/broadcast_tx_async",
  "/broadcast_tx_commit",
  "/tx",
  "/tx_search",
  "/unconfirmed_txs",
  "/validators",
  "/consensus_state",
  "/dump_consensus_state",
  "/net_info",
  "/genesis",
  "/health",
  "/header",
  "/commit",
];

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  return fallback;
}

const host = getArg("--host", process.env.HOST ?? "127.0.0.1");
const port = Number.parseInt(getArg("--port", process.env.PORT ?? "4700"), 10);
const rpcTarget = getArg("--rpc", process.env.ZABRA_RPC ?? "http://127.0.0.1:26657").replace(/\/$/, "");
const restTarget = getArg("--rest", process.env.ZABRA_REST ?? "http://127.0.0.1:1317").replace(/\/$/, "");
const freeRpm = Number.parseInt(getArg("--free-rpm", process.env.ZABRA_FREE_RPM ?? "60"), 10);
const freeBurst = Number.parseInt(getArg("--free-burst", process.env.ZABRA_FREE_BURST ?? "20"), 10);
const keysFile = getArg("--keys-file", process.env.ZABRA_API_KEYS_FILE ?? "");
const adminToken =
  getArg("--admin-token", process.env.ZABRA_ADMIN_TOKEN ?? "") || crypto.randomBytes(18).toString("hex");
const generatedAdminToken = !getArg("--admin-token", process.env.ZABRA_ADMIN_TOKEN ?? "");

TIER_DEFAULTS.free = { rpm: freeRpm, burst: freeBurst };

const apiKeys = new Map<string, ResolvedKey>();
function loadKeys(): void {
  const rawList: ApiKeyConfig[] = [];
  if (process.env.ZABRA_API_KEYS_JSON) {
    const parsed = JSON.parse(process.env.ZABRA_API_KEYS_JSON) as ApiKeyConfig[];
    if (Array.isArray(parsed)) rawList.push(...parsed);
  }
  if (keysFile && fs.existsSync(keysFile)) {
    const parsed = JSON.parse(fs.readFileSync(keysFile, "utf8")) as ApiKeyConfig[];
    if (Array.isArray(parsed)) rawList.push(...parsed);
  }
  for (const item of rawList) {
    if (!item?.key || !item?.tier || !(item.tier in TIER_DEFAULTS)) continue;
    const def = TIER_DEFAULTS[item.tier];
    const id = "key_" + crypto.createHash("sha256").update(item.key).digest("hex").slice(0, 12);
    apiKeys.set(item.key, {
      id,
      label: item.label ?? id,
      tier: item.tier,
      rpm: item.rpm && item.rpm > 0 ? item.rpm : def.rpm,
      burst: item.burst && item.burst > 0 ? item.burst : def.burst,
    });
  }
}
loadKeys();

const startedAtMs = Date.now();
const buckets = new Map<string, BucketState>();
const metrics = new Map<string, KeyMetrics>();
let globalRequests = 0;
let globalRateLimited = 0;
let globalUpstreamErrors = 0;
const globalLatencies: number[] = [];

const MAX_LATENCY_SAMPLES = 500;

function recordLatency(arr: number[], value: number): void {
  arr.push(value);
  if (arr.length > MAX_LATENCY_SAMPLES) arr.shift();
}

function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function getOrCreateMetrics(keyId: string, label: string, tier: TierName): KeyMetrics {
  let m = metrics.get(keyId);
  if (!m) {
    m = {
      label,
      tier,
      totalRequests: 0,
      rateLimited: 0,
      upstreamErrors: 0,
      latencies: [],
      paths: {},
      lastSeenAt: new Date().toISOString(),
    };
    metrics.set(keyId, m);
  }
  return m;
}

function consumeToken(bucketId: string, rpm: number, burst: number): {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
} {
  const now = Date.now();
  const refillPerMs = rpm / 60000;
  let b = buckets.get(bucketId);
  if (!b) {
    b = { tokens: burst, lastRefillMs: now };
    buckets.set(bucketId, b);
  } else {
    const elapsed = Math.max(0, now - b.lastRefillMs);
    b.tokens = Math.min(burst, b.tokens + elapsed * refillPerMs);
    b.lastRefillMs = now;
  }

  if (b.tokens >= 1) {
    b.tokens -= 1;
    return { allowed: true, remaining: Math.floor(b.tokens), retryAfterSec: 0 };
  }
  const missing = 1 - b.tokens;
  const retryAfterSec = Math.max(1, Math.ceil(missing / (refillPerMs * 1000)));
  return { allowed: false, remaining: 0, retryAfterSec };
}

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket.remoteAddress ?? "unknown";
}

function extractApiKey(req: http.IncomingMessage, url: URL): string | null {
  const headerKey = req.headers["x-zabra-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) return headerKey.trim();

  const auth = req.headers["authorization"];
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }

  const queryKey = url.searchParams.get("api_key");
  if (queryKey && queryKey.trim()) return queryKey.trim();
  return null;
}

function setCorsHeaders(headers: http.OutgoingHttpHeaders): void {
  headers["access-control-allow-origin"] = "*";
  headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
  headers["access-control-allow-headers"] = "Content-Type, X-Zabra-Api-Key, Authorization";
  headers["access-control-expose-headers"] =
    "X-Zabra-Tier, X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After";
}

function writeJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: http.OutgoingHttpHeaders = {}
): void {
  const headers: http.OutgoingHttpHeaders = {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  };
  setCorsHeaders(headers);
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function resolveUpstream(
  req: http.IncomingMessage,
  url: URL
): { base: string; upstreamPath: string; targetKind: "rpc" | "rest" } {
  const pathname = url.pathname;
  if (pathname === "/rpc" || pathname.startsWith("/rpc/")) {
    const stripped = pathname.slice(4) || "/";
    return { base: rpcTarget, upstreamPath: stripped + url.search, targetKind: "rpc" };
  }
  if (pathname === "/rest" || pathname.startsWith("/rest/")) {
    const stripped = pathname.slice(5) || "/";
    return { base: restTarget, upstreamPath: stripped + url.search, targetKind: "rest" };
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    const stripped = pathname.slice(4) || "/";
    return { base: restTarget, upstreamPath: stripped + url.search, targetKind: "rest" };
  }

  const hostHeader = (req.headers.host ?? "").toLowerCase();
  if (hostHeader.startsWith("rpc.")) {
    return { base: rpcTarget, upstreamPath: pathname + url.search, targetKind: "rpc" };
  }
  if (hostHeader.startsWith("api.")) {
    return { base: restTarget, upstreamPath: pathname + url.search, targetKind: "rest" };
  }

  if (
    (req.method === "POST" && pathname === "/") ||
    RPC_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))
  ) {
    return { base: rpcTarget, upstreamPath: pathname + url.search, targetKind: "rpc" };
  }
  return { base: restTarget, upstreamPath: pathname + url.search, targetKind: "rest" };
}

function fetchJson(targetUrl: string, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method: "GET",
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 500) >= 400) {
              return reject(new Error(`upstream ${res.statusCode}: ${text.slice(0, 200)}`));
            }
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("upstream timeout")));
    req.on("error", reject);
    req.end();
  });
}

function normalizePathMetric(pathname: string): string {
  // Collapse long hex hashes or bech32 addresses so metric keys stay bounded.
  return pathname
    .replace(/\/[0-9a-fA-F]{40,64}/g, "/:hash")
    .replace(/\/zabra1[0-9a-z]{20,}/g, "/:addr")
    .replace(/\/\d+/g, "/:id");
}

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    const headers: http.OutgoingHttpHeaders = {};
    setCorsHeaders(headers);
    res.writeHead(204, headers);
    res.end();
    return;
  }

  const reqStart = performance.now();
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  // Gateway health endpoint
  if (url.pathname === "/health" && req.method === "GET") {
    try {
      const status = await fetchJson(`${rpcTarget}/status`);
      const nodeInfo = status?.result?.node_info ?? {};
      const syncInfo = status?.result?.sync_info ?? {};
      writeJson(res, 200, {
        ok: true,
        service: "zabra-rpc-gateway",
        chainId: nodeInfo.network ?? null,
        latestBlockHeight: syncInfo.latest_block_height ?? null,
        catchingUp: syncInfo.catching_up ?? null,
        configuredKeys: apiKeys.size,
        uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
      });
    } catch (err: any) {
      writeJson(res, 503, {
        ok: false,
        service: "zabra-rpc-gateway",
        error: err?.message ?? String(err),
        uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
      });
    }
    return;
  }

  // Protected admin metrics endpoint (billing / SRE integration)
  if (url.pathname === "/admin/metrics" && req.method === "GET") {
    const supplied = typeof req.headers["x-zabra-admin-token"] === "string" ? req.headers["x-zabra-admin-token"] : "";
    if (!supplied || !timingSafeMatch(supplied, adminToken)) {
      writeJson(res, 401, { ok: false, error: "Unauthorized: valid X-Zabra-Admin-Token required" });
      return;
    }
    const perKey: Record<string, unknown> = {};
    const byTier: Record<TierName, number> = { free: 0, builder: 0, scale: 0, enterprise: 0 };
    for (const [id, m] of metrics.entries()) {
      byTier[m.tier] += m.totalRequests;
      const topPaths = Object.entries(m.paths)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([path, count]) => ({ path, count }));
      perKey[id] = {
        label: m.label,
        tier: m.tier,
        totalRequests: m.totalRequests,
        rateLimited: m.rateLimited,
        upstreamErrors: m.upstreamErrors,
        latencyMs: { p50: percentile(m.latencies, 50), p95: percentile(m.latencies, 95) },
        topPaths,
        lastSeenAt: m.lastSeenAt,
      };
    }
    writeJson(res, 200, {
      ok: true,
      service: "zabra-rpc-gateway",
      uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
      totals: {
        totalRequests: globalRequests,
        rateLimited: globalRateLimited,
        upstreamErrors: globalUpstreamErrors,
        latencyMs: {
          p50: percentile(globalLatencies, 50),
          p95: percentile(globalLatencies, 95),
        },
        requestsByTier: byTier,
      },
      clients: perKey,
    });
    return;
  }

  // Authenticate API key or fall back to anonymous free IP tier
  const providedKey = extractApiKey(req, url);
  let resolved: ResolvedKey;
  let bucketId: string;
  if (providedKey !== null) {
    const match = apiKeys.get(providedKey);
    if (!match) {
      writeJson(res, 401, { ok: false, error: "Invalid API key" });
      return;
    }
    resolved = match;
    bucketId = match.id;
  } else {
    const ip = getClientIp(req);
    resolved = {
      id: `ip_${ip}`,
      label: `free:${ip}`,
      tier: "free",
      rpm: TIER_DEFAULTS.free.rpm,
      burst: TIER_DEFAULTS.free.burst,
    };
    bucketId = resolved.id;
  }

  // Strip api_key query param before forwarding upstream
  url.searchParams.delete("api_key");

  // Token-bucket rate limit check
  const rl = consumeToken(bucketId, resolved.rpm, resolved.burst);
  const m = getOrCreateMetrics(resolved.id, resolved.label, resolved.tier);
  m.lastSeenAt = new Date().toISOString();

  const rateHeaders: http.OutgoingHttpHeaders = {
    "x-zabra-tier": resolved.tier,
    "x-ratelimit-limit": String(resolved.rpm),
    "x-ratelimit-remaining": String(rl.remaining),
  };

  if (!rl.allowed) {
    globalRequests += 1;
    globalRateLimited += 1;
    m.totalRequests += 1;
    m.rateLimited += 1;
    writeJson(
      res,
      429,
      {
        ok: false,
        error: "Rate limit exceeded",
        tier: resolved.tier,
        limitRpm: resolved.rpm,
        retryAfterSec: rl.retryAfterSec,
      },
      { ...rateHeaders, "retry-after": String(rl.retryAfterSec) }
    );
    return;
  }

  const upstream = resolveUpstream(req, url);
  const target = new URL(upstream.base + upstream.upstreamPath);
  const normPath = `${upstream.targetKind}:${normalizePathMetric(url.pathname)}`;
  globalRequests += 1;
  m.totalRequests += 1;
  m.paths[normPath] = (m.paths[normPath] ?? 0) + 1;

  const fwdHeaders: http.OutgoingHttpHeaders = { ...req.headers, host: target.host };
  delete fwdHeaders["x-zabra-api-key"];
  delete fwdHeaders["x-zabra-admin-token"];
  if (providedKey !== null && typeof fwdHeaders["authorization"] === "string") {
    delete fwdHeaders["authorization"];
  }

  const proxyReq = http.request(
    {
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      path: target.pathname + target.search,
      method: req.method,
      headers: fwdHeaders,
    },
    (proxyRes) => {
      const elapsed = performance.now() - reqStart;
      recordLatency(globalLatencies, elapsed);
      recordLatency(m.latencies, elapsed);
      if ((proxyRes.statusCode ?? 500) >= 500) {
        globalUpstreamErrors += 1;
        m.upstreamErrors += 1;
      }
      const headers: http.OutgoingHttpHeaders = {
        ...proxyRes.headers,
        ...rateHeaders,
      };
      setCorsHeaders(headers);
      res.writeHead(proxyRes.statusCode ?? 502, headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    const elapsed = performance.now() - reqStart;
    recordLatency(globalLatencies, elapsed);
    recordLatency(m.latencies, elapsed);
    globalUpstreamErrors += 1;
    m.upstreamErrors += 1;
    writeJson(res, 502, { ok: false, error: `Upstream proxy error: ${err.message}` }, rateHeaders);
  });

  req.pipe(proxyReq);
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      service: "zabra-rpc-gateway",
      listen: `http://${host}:${port}`,
      rpcUpstream: rpcTarget,
      restUpstream: restTarget,
      configuredKeys: apiKeys.size,
      freeTier: TIER_DEFAULTS.free,
      adminMetrics: `GET /admin/metrics (header: X-Zabra-Admin-Token)`,
      adminTokenSource: generatedAdminToken ? "ephemeral-generated" : "configured",
    })
  );
  if (generatedAdminToken) {
    console.log(JSON.stringify({ warning: "Set ZABRA_ADMIN_TOKEN in production", adminToken }));
  }
});
