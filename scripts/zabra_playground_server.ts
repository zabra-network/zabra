#!/usr/bin/env node
/**
 * Zero-dependency Devnet Playground static & CORS-free proxy server.
 *
 * Serves:
 *   /                 -> web/ (landing page + playground.html)
 *   /sdk/dist/*       -> sdk/dist/
 *   /sdk/wasm/*       -> sdk/wasm/
 *   /vendor/@noble/*  -> sdk/node_modules/@noble/
 *   /rest/*           -> reverse-proxied to Zabra REST (--rest)
 *   /faucet/*         -> reverse-proxied to Zabra Faucet (--faucet)
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number.parseInt(getArg("--port", process.env.PORT ?? "4600"), 10);
const host = getArg("--host", process.env.HOST ?? "127.0.0.1");
const restTarget = getArg("--rest", process.env.ZABRA_REST ?? "http://127.0.0.1:1317").replace(/\/$/, "");
const faucetTarget = getArg("--faucet", process.env.ZABRA_FAUCET ?? "http://127.0.0.1:4500").replace(/\/$/, "");
const relayTarget = getArg("--relay", process.env.ZABRA_RELAY ?? "http://127.0.0.1:4800").replace(/\/$/, "");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".md": "text/markdown; charset=utf-8",
};

function proxyRequest(req: http.IncomingMessage, res: http.ServerResponse, targetBase: string, strippedPath: string): void {
  const target = new URL(targetBase + strippedPath);
  const proxyReq = http.request(
    {
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      path: target.pathname + target.search,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    },
    (proxyRes) => {
      const headers: http.OutgoingHttpHeaders = {
        ...proxyRes.headers,
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
      };
      res.writeHead(proxyRes.statusCode ?? 502, headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on("error", (err) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: `Proxy error: ${err.message}` }));
  });
  req.pipe(proxyReq);
}

function resolveStatic(urlPath: string): string | null {
  let clean = decodeURIComponent(urlPath.split("?")[0]);
  if (clean === "/") clean = "/playground.html";
  if (clean.includes("..")) return null;

  let baseDir: string;
  let relPath: string;
  if (clean.startsWith("/sdk/dist/")) {
    baseDir = path.join(ROOT_DIR, "sdk", "dist");
    relPath = clean.slice("/sdk/dist/".length);
  } else if (clean.startsWith("/sdk/wasm/")) {
    baseDir = path.join(ROOT_DIR, "sdk", "wasm");
    relPath = clean.slice("/sdk/wasm/".length);
  } else if (clean.startsWith("/vendor/@noble/")) {
    baseDir = path.join(ROOT_DIR, "sdk", "node_modules", "@noble");
    relPath = clean.slice("/vendor/@noble/".length);
  } else if (clean.startsWith("/docs/")) {
    baseDir = path.join(ROOT_DIR, "docs");
    relPath = clean.slice("/docs/".length);
  } else {
    baseDir = path.join(ROOT_DIR, "web");
    relPath = clean.slice(1);
  }

  const resolved = path.resolve(baseDir, relPath);
  if (!resolved.startsWith(baseDir)) return null;
  return resolved;
}

const server = http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (req.method === "OPTIONS" && (url.startsWith("/rest/") || url.startsWith("/faucet/") || url.startsWith("/relay/"))) {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end();
    return;
  }

  if (url.startsWith("/rest/")) {
    proxyRequest(req, res, restTarget, url.slice("/rest".length));
    return;
  }
  if (url.startsWith("/faucet/")) {
    proxyRequest(req, res, faucetTarget, url.slice("/faucet".length));
    return;
  }
  if (url.startsWith("/relay/")) {
    proxyRequest(req, res, relayTarget, url.slice("/relay".length));
    return;
  }

  const filePath = resolveStatic(url);
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const headers: http.OutgoingHttpHeaders = {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  };
  if (path.basename(filePath) === "wallet.html") {
    headers["content-security-policy"] =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-jkqtG0uvC75DDW7yoprbvD+A/qIgXIzDmnWCn5bEZK4='; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https:; frame-ancestors 'none'; object-src 'none'; base-uri 'none';";
    headers["x-frame-options"] = "DENY";
    headers["referrer-policy"] = "no-referrer";
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      service: "zabra-playground",
      url: `http://${host}:${port}/playground.html`,
      restProxy: `${restTarget} -> /rest/*`,
      faucetProxy: `${faucetTarget} -> /faucet/*`,
      relayProxy: `${relayTarget} -> /relay/*`,
    })
  );
});
