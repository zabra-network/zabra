# Zabra L1 — Public Devnet Deployment Kit

This kit deploys a complete, builder-ready **Zabra L1 Devnet** (`zabra-devnet-1`) in minutes:
- **4 isolated ML-DSA-65 validators** (`val0..val3`, `pex = false`, zero public RPC exposure)
- **1 public RPC / REST / gRPC / P2P sentry** (`rpc-sentry`) with CORS enabled
- **First-Party RPC Cloud Gateway** (`scripts/zabra_rpc_gateway.ts`) with tiered API keys, rate limiting, and usage metering (`/admin/metrics`)
- **Dual-Asset Faucet** (`scripts/zabra_faucet.ts`) dripping `100 ZBR + 1,000 USDC` per cooldown window
- **Browser Devnet Playground & Block Explorer** (`scripts/zabra_playground_server.ts` serving `web/playground.html`, `web/explorer.html`, `web/wallet.html` + WASM STARK prover)
- **Multi-Asset Watchtower** (`scripts/zabra_watchtower.ts`) continuously auditing `uzbr` and `uusdc` Turnstiles & supply conservation
- **Caddy TLS Proxy** (`Caddyfile`) issuing automatic HTTPS certs for `rpc.`, `api.`, `explorer.`, `faucet.`, `play.`, and `wallet.zabra.com`

---

## Estimated Monthly Hosting Cost
- **Single-Host Devnet (recommended to start):** 1× dedicated server (e.g., Hetzner AX102 / OVH Rise — 16c/32t, 64–128 GB RAM, 2×1 TB NVMe) ≈ **\$120–\$220/mo**.
- **Separated HA Devnet:** 4 small validator VPS (8 vCPU / 32 GB) + 1 RPC/Faucet/Playground VPS ≈ **\$250–\$400/mo**.

---

## 1. Prerequisites
- Linux server (Ubuntu 22.04+ / Debian 12+) with Docker + Docker Compose v2
- DNS `A` records pointing to the host for:
  - `rpc.devnet.zabra.com` (routed through `rpc-gateway`)
  - `api.devnet.zabra.com` (routed through `rpc-gateway`)
  - `explorer.devnet.zabra.com`
  - `studio.devnet.zabra.com`
  - `swap.devnet.zabra.com`
  - `faucet.devnet.zabra.com`
  - `play.devnet.zabra.com`
  - `wallet.zabra.com`
- Built `zabrad` binary (`make build`) and `@zabra/sdk` (`cd sdk && npm run build`) on the machine running `init_devnet.sh`.

---

## 2. Initialize Genesis & Faucet Keys
```bash
chmod +x deploy/devnet/init_devnet.sh
./deploy/devnet/init_devnet.sh --chain-id zabra-devnet-1
```
This creates `.devnet/` containing:
- `val{0..3}/` — 4 independent ML-DSA-65 validator homes (`pex = false`)
- `rpc-sentry/` — public sentry home (`cors_allowed_origins = ["*"]`, REST/gRPC enabled)
- `faucet.env` (`chmod 600`) — dedicated ML-DSA-65 faucet seed pre-funded with **10,000,000 ZBR + 10,000,000 USDC**. Back this file up securely.

---

## 3. Launch the Full Devnet Stack
```bash
docker compose -f deploy/devnet/docker-compose.yml up -d
docker compose -f deploy/devnet/docker-compose.yml ps
```

### Auto-Bootstrap Verified Contracts & `ZBR / USDC` Pool
Once `val0` is producing blocks, run:
```bash
./deploy/devnet/bootstrap_devnet.sh --chain-id zabra-devnet-1 --node http://127.0.0.1:26657
```
This uploads all 5 canonical Wasm programs, instantiates `zabra-amm` + sample `zabra-nft`, seeds the initial `10,000 ZBR / 10,000 USDC` pool, and writes `web/devnet-addresses.json` so `studio.devnet.zabra.com` and `swap.devnet.zabra.com` auto-discover everything automatically.

Check health:
```bash
curl -s https://rpc.devnet.zabra.com/status | jq '.result.sync_info.latest_block_height'
curl -s https://faucet.devnet.zabra.com/health | jq .
curl -s https://api.devnet.zabra.com/zabra/confidential/v1/audits | jq '.audits[] | {denom: .pool_state.denom, turnstile_ok: .supply_audit.turnstile_ok, conservation_ok: .supply_audit.conservation_ok}'
docker compose -f deploy/devnet/docker-compose.yml logs -n 5 watchtower
```

---

## 4. Stress-Test & Verify Limits
```bash
node --experimental-strip-types scripts/zabra_bench.ts \
  --rest https://api.devnet.zabra.com \
  --rpc https://rpc.devnet.zabra.com \
  --chain-id zabra-devnet-1 \
  --faucet-url https://faucet.devnet.zabra.com \
  --suite all --workers 8 --txs-per-worker 10 --stark-txs 4
```
See [`docs/BENCHMARKING.md`](../../docs/BENCHMARKING.md) for methodology and baseline measurements.

---

## 5. Resetting or Upgrading Devnet
- **Coordinated Devnet reset:**
  ```bash
  docker compose -f deploy/devnet/docker-compose.yml down -v
  ./deploy/devnet/init_devnet.sh --chain-id zabra-devnet-2
  docker compose -f deploy/devnet/docker-compose.yml up -d
  ```
- **Binary rebuild:**
  ```bash
  docker compose -f deploy/devnet/docker-compose.yml build
  docker compose -f deploy/devnet/docker-compose.yml up -d
  ```
- **Public Testnet migration note:** Before opening `zabra-testnet-1` to external validators, move `val0..val3` onto separate hosts/operators, enforce non-zero `minimum-gas-prices = "0.0025uzbr"`, and enable **Track #4 Protective Governance** (security council veto, timelocks, guarded parameter bounds).
