# `zabra-vault` — Rate-Limited Circuit-Breaker Vault Blueprint

Runtime defense-in-depth template for Zabra Programs:
- **Guardian pause:** Either `owner` or `guardian` can pause immediately on anomalies; only `owner` can unpause.
- **Rolling outflow cap:** Withdrawals cannot exceed `max_outflow_per_window_uzbr` inside any `window_blocks` window.
- **Lean 4 Proofs (`verification/VaultSpec.lean`, zero `sorry`):**
  1. `paused_blocks_all_withdrawals`
  2. `only_owner_can_withdraw`
  3. `withdraw_respects_rate_limit`
  4. `withdraw_preserves_solvency`

Run all checks with:
```bash
./scripts/zabra_verify.sh programs/zabra-vault
```
