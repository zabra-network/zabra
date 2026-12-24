# Security Policy

Zabra L1 takes security seriously — across post-quantum cryptography (`ML-DSA-65`, `ML-KEM-768`), zero-knowledge STARK soundness (`crypto/zabra-stark`), formal verification (`x/verifier`), regulated stablecoin controls (`x/issuer`), and wallet isolation (`wallet.zabra.com`).

---

## Reporting a Vulnerability (Private Disclosure)

**Do NOT open a public GitHub issue for security vulnerabilities.**

Please report suspected vulnerabilities privately to:
- **Email:** `security@zabra.com`
- **Include:** affected component/commit, exact reproduction steps, proof-of-concept (if applicable), and estimated impact.

### Response SLAs
- **Acknowledgment:** within **24 hours** (Devnet/Testnet) / **12 hours** (Mainnet).
- **Initial triage & severity assessment:** within **72 hours**.
- **Patch / mitigation update:** ongoing until resolved, with coordinated public disclosure after fix rollout.

---

## Scope & Severity Tiers

| Severity | Examples | Target Pre-Mainnet Bounty Band* |
| :--- | :--- | :--- |
| **Critical** | Unsound `zabra-stark` proof (forged spend/unshield), Turnstile or supply-conservation bypass, unauthorized `uzbr` minting, consensus halt / double-sign flaw, remote validator takeover | Up to \$100,000+ (scaled for Mainnet) |
| **High** | `x/issuer` restriction bypass (frozen/paused asset transfer), `x/kya` spend-cap bypass, `GovernanceGuardDecorator` bypass, cross-origin `wallet.zabra.com` key exfiltration | \$10,000 – \$50,000 |
| **Medium** | RPC gateway rate-limit bypass or DoS, `x/disclosure` metadata leakage, explorer XSS, non-critical CosmWasm gas griefing | \$1,500 – \$10,000 |
| **Low / Informational** | Minor CLI/UX bugs, docs inaccuracies, hardening suggestions without direct exploit path | Recognition / Swag |

*\*Final bounty payouts and mainnet program rules will be formally published prior to Mainnet genesis; Devnet/Testnet reports receive priority recognition and eligible testnet rewards.*

---

## Emergency Circuit-Breaker Playbook

If a Watchtower (`scripts/zabra_watchtower.ts`) or researcher detects an active confidential-pool anomaly:
1. **Pause:** An authorized Guardian immediately submits `x/confidential/MsgPausePool` (per-denom or network-wide).
2. **Preserve:** Snapshot heights, Watchtower logs, and `/zabra/confidential/v1/audits` output.
3. **Verify & Patch:** Reproduce in localnet, write a regression test (and Lean 4 proof update if applicable), and ship a coordinated binary upgrade.
4. **Unpause:** Only `x/gov` authority can execute `MsgUnpausePool` after the fix is deployed and verified.

Note: `x/confidential` holds **zero `Minter`/`Burner` module permissions**, so even a compromised shielded circuit cannot print unbacked supply past the Turnstile balance.
