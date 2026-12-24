# Zabra L1 Starter Examples

Three copy-paste TypeScript examples showing Zabra's core developer workflows using zero external services (replace `../sdk/src/index.ts` with `@zabra/sdk` once published to npm):

```bash
# 1. Private USD (uusdc) transfer with WASM STARK + ML-KEM-768 auditor viewing key
node --experimental-strip-types examples/01-private-usd-payment.ts

# 2. AI Agent KYA spend caps + multi-denom settlement + encrypted invoice receipt
node --experimental-strip-types examples/02-ai-agent-kya-commerce.ts

# 3. Native x/tokenfactory token + Lean-4-verified zabra-nft + zabra-amm pool & swap
node --experimental-strip-types examples/03-token-and-amm-launch.ts
```

For interactive browser testing against a live Devnet, open `play.devnet.zabra.com`, `studio.devnet.zabra.com`, `swap.devnet.zabra.com`, or `explorer.devnet.zabra.com`.
