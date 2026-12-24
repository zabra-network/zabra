# Zabra Improvement Proposals (ZIPs)

ZIPs are design documents specifying new protocol features, cryptographic standards, asset/wallet schemas, and formal-verification suites for Zabra L1 (inspired by Ethereum EIPs and Solana SIMDs).

---

## Tracks

| Track | Scope | Examples |
| :--- | :--- | :--- |
| **Core** | Consensus, native Cosmos modules (`x/*`), `GovernanceGuardDecorator`, fee/burn mechanics | `x/kya` upgrades, StableSwap hooks, Block-STM scheduling |
| **Standards** | Off-chain & on-chain interoperability interfaces | `zabra-nft` private-metadata JSON schema, `window.zabra` RPC methods, AI agent manifests |
| **Verification** | Lean 4 theorem suites and `x/verifier` mandatory category rules | New `ProgramCategory` specs (auctions, lending, perpetuals) |

## Lifecycle

```text
Draft  ──►  Review  ──►  Last Call  ──►  Final / Active
                └──►  Withdrawn / Rejected
```

1. Copy [`ZIP-0001-template.md`](ZIP-0001-template.md) to `zips/ZIP-XXXX-short-title.md` and open a PR (`Draft`).
2. Maintainers and ecosystem builders review soundness, security invariants, backward compatibility, and operational cost (`Review`).
3. After consensus on the specification, the ZIP enters a **14-day `Last Call`** window before becoming `Final` (for Standards) or ready for implementation and `x/gov` activation (for Core changes).
