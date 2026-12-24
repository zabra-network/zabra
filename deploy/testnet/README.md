# Zabra L1 — Public Testnet Validator Join Guide

Welcome to the Zabra L1 public testnet (`zabra-testnet-1`). This guide takes an external validator operator from a fresh Linux server to a live **ML-DSA-65 + Block-STM** validating node.

---

## Hardware Checklist
- **Minimum:** 8 vCPU, 32 GB RAM, 500 GB NVMe SSD, 1 Gbps network (Ubuntu 22.04+ / Debian 12+).
- **Recommended:** 16 vCPU, 64 GB RAM, 1 TB NVMe SSD (handles peak STARK proof blocks with headroom).
- **Firewall:** Open TCP `26656` (P2P) only on validators; keep `26657` (RPC), `1317` (REST), `9090` (gRPC), and `26660` (Prometheus) private or behind a sentry/VPN.

---

## 1. Initialize & Join with `join_testnet.sh`

Build `zabrad` (`make build`) or download the pinned testnet release binary, then run:

```bash
chmod +x deploy/testnet/join_testnet.sh
./deploy/testnet/join_testnet.sh \
  --moniker "my-validator" \
  --chain-id zabra-testnet-1 \
  --genesis-url "https://api.testnet.zabra.com/genesis" \
  --genesis-sha256 "<OFFICIAL_SHA256>" \
  --seeds "<NODE_ID>@seed1.testnet.zabra.com:26656" \
  --home ~/.zabra-testnet
```

*(Note: verify the script behavior first with `--dry-run`.)*

---

## 2. Start & Verify Sync

```bash
./build/zabrad start --home ~/.zabra-testnet
```

Check sync progress:
```bash
curl -s http://127.0.0.1:26657/status | jq '.result.sync_info | {latest_block_height, catching_up}'
```
Wait until `catching_up` is `false`.

---

## 3. Create Your ML-DSA-65 Operator Key & Validator

```bash
./build/zabrad keys add operator --key-type ml_dsa_65 --home ~/.zabra-testnet
```
Back up your mnemonic and `~/.zabra-testnet/config/priv_validator_key.json` securely.

Create `validator.json`:
```json
{
  "pubkey": <OUTPUT_OF: zabrad comet show-validator --home ~/.zabra-testnet>,
  "amount": "100000000000uzbr",
  "moniker": "my-validator",
  "website": "https://example.com",
  "details": "Zabra testnet validator",
  "commission-rate": "0.10",
  "commission-max-rate": "0.20",
  "commission-max-change-rate": "0.01",
  "min-self-delegation": "1"
}
```

Submit the transaction:
```bash
./build/zabrad tx staking create-validator validator.json \
  --from operator \
  --chain-id zabra-testnet-1 \
  --fees 50000uzbr \
  --gas auto \
  --gas-adjustment 1.5 \
  --home ~/.zabra-testnet
```

---

## 4. Monitoring & Security Operations
- **Watchtower (mandatory habit):** Run `scripts/zabra_watchtower.ts` against your local sentry to alert on any `x/confidential` Turnstile or supply-conservation anomaly.
- **Prometheus:** Enabled automatically at `127.0.0.1:26660/metrics`.
- **Vulnerability reporting:** Report protocol bugs privately to `security@zabra.com` (see [`SECURITY.md`](../../SECURITY.md)).
- **Production hardening:** See [`deploy/validator/README.md`](../validator/README.md) for systemd units, sentry separation, and consensus key rotation.
