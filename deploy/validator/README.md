# Zabra L1 — Production Validator Operator Kit

Low-maintenance deployment package for running a **post-quantum ML-DSA-65 + Block-STM** Zabra validator.

## Minimum Hardware
- **Starter (Phase 0):** 8 vCPU (AVX2 / ARM NEON), 32 GB RAM, 500 GB NVMe, 1 Gbps (~\$60–\$120/mo)
- **Production High-TPS:** 16 vCPU, 64 GB RAM, 1–2 TB NVMe, 1–10 Gbps (~\$120–\$250/mo)

## 1. Initialize Keys (Strictly Post-Quantum)
`zabrad` defaults both consensus and account keys to **ML-DSA-65 (NIST FIPS 204)**:
```bash
zabrad init <moniker> --chain-id zabra-1 --consensus-key-algo ml_dsa_65
zabrad keys add validator --key-type ml_dsa_65
```
Back up `~/.zabra/config/priv_validator_key.json` and your validator mnemonic offline immediately.

## 2. Recommended Pruning & Block-STM Profile (`app.toml`)
`zabrad` writes these defaults automatically on `init`:
```toml
minimum-gas-prices = "0.0025uzbr"
block-executor = "block-stm"
block-stm-workers = 16
block-stm-pre-estimate = true
pruning = "custom"
pruning-keep-recent = "362880"
pruning-interval = "100"
```

## 3. Security: Sentry & Public RPC Separation
- Never expose ports `26657` (RPC), `1317` (REST), or `9090` (gRPC) directly to the public internet on a signing validator.
- Place 1–2 sentry nodes in front of your validator, set `pex = false` on the validator, and list only your sentries in `persistent_peers`.

## 4. Launch

**Option A — Docker Compose:**
```bash
docker compose up -d
docker compose logs -f
```

**Option B — Systemd:**
```bash
sudo cp zabrad.service /etc/systemd/system/zabrad.service
sudo systemctl daemon-reload
sudo systemctl enable --now zabrad
sudo journalctl -u zabrad -f
```

## 5. Zero-Downtime ML-DSA-65 Consensus Key Rotation
Cosmos SDK v0.55 supports native validator consensus key rotation without unbonding:
```bash
zabrad tx staking rotate-cons-pubkey '<new_ml_dsa_65_pubkey_json>' \
  --from validator --chain-id zabra-1 --gas auto --gas-adjustment 1.5
```
