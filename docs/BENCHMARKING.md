# Zabra L1 — Stress-Testing & Benchmark Guide

Use [`scripts/zabra_bench.ts`](../scripts/zabra_bench.ts) to measure real post-quantum throughput, Block-STM parallelism, multi-denom settlement scaling, and CGO Winterfell STARK verification limits against any live localnet, devnet, or testnet.

---

## 1. Theoretical ML-DSA-65 Byte-Budget Reference

| Workload | Payload Size | Theoretical Ceiling @ 8 MB block / 500–800 ms finality |
| :--- | :---: | :---: |
| Plain ML-DSA-65 `MsgSend` | ~5.4 KB (1,952 B PK + 3,309 B sig + proto) | ~1,400–1,500 tx/block (**~1,750–3,000 TPS** network-bound) |
| Multi-Denom `x/settlement` (`uusdc`) | ~5.5 KB | ~1,400 tx/block (state-parallel across disjoint accounts via Block-STM) |
| Confidential STARK Transfer (`x/confidential`) | ~47 KB (~42 KB proof + ~5.3 KB ML-DSA-65 tx) | ~165 proofs/block (CPU-bound by CGO Winterfell FRI verification) |

> **Why Devnet benchmarks matter:** On real hardware, the first bottlenecks to tune are HTTP/mempool ingestion, CometBFT `max_bytes` / `timeout_commit`, Go `CheckTx` ML-DSA-65 verification concurrency, and CGO Winterfell STARK verification CPU share.

---

## 2. Running the Benchmark Harness

Against a public Devnet (auto-funding workers via the Dual-Asset Faucet):
```bash
node --experimental-strip-types scripts/zabra_bench.ts \
  --rest https://api.devnet.zabra.com \
  --rpc https://rpc.devnet.zabra.com \
  --chain-id zabra-devnet-1 \
  --faucet-url https://faucet.devnet.zabra.com \
  --suite all --workers 8 --txs-per-worker 10 --stark-txs 4 \
  --json-out bench-devnet.json
```

Against a local 4-node cluster (funding directly from a funded ML-DSA-65 seed):
```bash
node --experimental-strip-types scripts/zabra_bench.ts \
  --rest http://127.0.0.1:1317 \
  --rpc http://127.0.0.1:26657 \
  --chain-id zabra-local-1 \
  --funder-seed-hex <64-hex-chars> \
  --suite all --workers 8 --txs-per-worker 5 --stark-txs 4
```

Every run finishes with `runSupplyAuditCheck(client)` across **all** confidential pools (`uzbr` + `uusdc`) and exits non-zero if any Turnstile or supply-conservation invariant drifts under load.

---

## 3. Baseline Localnet Measurements (4-Node ML-DSA-65 + Block-STM)

Measured on macOS arm64 (all 4 validators + client running on one host, `timeout_commit = 500ms`, `block-stm-workers = 4`, height `18`, timestamp `2026-12-24T09:21:59Z`). These are small-burst baselines verifying correctness and single-block packing — run higher `--workers` / `--txs-per-worker` on dedicated multi-host Devnet hardware to find saturation limits.

| Suite | Workers / Txs | Confirmed | Avg Bytes | Throughput (TPS) | p50 / p95 Latency | Peak Txs/Block |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `send` (ML-DSA-65 `MsgSend`) | 8 × 5 = 40 | **40/40** | 5,468 B | **36.94 TPS** *(1.08s incl. poll)* | 1,058 / 1,080 ms | **40** |
| `settlement` (`uusdc` `x/settlement`) | 8 × 5 = 40 | **40/40** | ~5.5 KB | **72.32 TPS** *(0.55s)* | 538 / 550 ms | **40** |
| `stark` (`uusdc` WASM + CGO) | 4 proofs | **4/4** | 42,834 B | **3.94 TPS** *(1.02s)* | 60 / 84 ms prove · 1,014 / 1,016 ms commit | **4** |

- **Settlement accounting check:** 40 × `$0.10 uusdc` settlements → `uusdcTotalReceipts = 40`, `uusdcBuybackRouted = 4000`, **`uusdcBurned = 0`**.
- **Post-stress whole-network audit:** `ok: true` across both isolated pools (`uzbr` + `uusdc`), `errors: []`.
