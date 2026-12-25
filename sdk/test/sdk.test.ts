import assert from "node:assert/strict";
import test from "node:test";

import {
  bytesToHex,
  computeBaseFeeBurn,
  computeFeeSplit,
  computeFeeSplitWithBuilder,
  computeMultiDenomFeeRouting,
  createIsolatedWalletHost,
  decodeBech32,
  decodePrivateAddress,
  DEFAULT_SETTLEMENT_PARAMS,
  decryptMasterSeed,
  deriveZabraAddress,
  encodePrivateAddress,
  encryptMasterSeed,
  generateKemKeyPair,
  generateSigningKeyPair,
  grantDisclosure,
  grantNoteAuditKey,
  hexToBytes,
  isAgentAuthorizedForAmount,
  isAgentAuthorizedForDenomAmount,
  isConfidentialPoolHealthy,
  isProgramSafeForAgent,
  loadNodeStarkWasm,
  marshalWrappedKey,
  MLKEM768_PUBKEY_SIZE,
  msgBankSend,
  msgChangeDenomAdmin,
  msgConfidentialTransfer,
  msgCoSignAttestation,
  msgCreateDenom,
  msgCreateEscrow,
  msgGrantDisclosure,
  msgIssuerBurn,
  msgIssuerFreezeAccount,
  msgIssuerMint,
  msgIssuerSetPaused,
  msgIssuerUnfreezeAccount,
  msgPausePool,
  msgRegisterAgent,
  msgRegisterAsset,
  msgRegisterAttestation,
  msgRegisterBuilder,
  msgSetAgentDenomLimit,
  msgSettle,
  msgShield,
  msgSponsorGas,
  msgSweepAgent,
  msgTokenFactoryBurn,
  msgTokenFactoryMint,
  msgUnshield,
  msgUpdateBuilder,
  msgWasmExecute,
  msgWasmInstantiate,
  openEnvelope,
  openNoteMemo,
  sealEnvelope,
  sealNoteMemo,
  signMessage,
  unmarshalWrappedKey,
  verifySignature,
  ZabraEmbeddedWallet,
  ZabraConnectClient,
  ZabraKeyring,
  ZabraSnapProvider,
  ZabraWallet,
  type WalletPopupTransport,
  type Agent,
  type ConfidentialAuditResponse,
  type ProgramAttestation,
} from "../src/index.ts";

test("computeFeeSplit strictly conserves every uzbr at 50 bps", () => {
  const split = computeFeeSplit(4_000_000n, DEFAULT_SETTLEMENT_PARAMS);
  assert.equal(split.netRecipientUzbr, 3_980_000n);
  assert.equal(split.feeUzbr, 20_000n);
  assert.equal(split.stakerUzbr, 10_000n);
  assert.equal(split.treasuryUzbr, 6_000n);
  assert.equal(split.burnUzbr, 4_000n);
  assert.equal(
    split.netRecipientUzbr + split.stakerUzbr + split.treasuryUzbr + split.burnUzbr,
    4_000_000n
  );
});

test("computeBaseFeeBurn splits base tx gas fees cleanly", () => {
  const res = computeBaseFeeBurn(10_000n, DEFAULT_SETTLEMENT_PARAMS);
  assert.equal(res.burnedUzbr, 5_000n);
  assert.equal(res.validatorKeptUzbr, 5_000n);
  assert.equal(computeBaseFeeBurn(10_000n, { ...DEFAULT_SETTLEMENT_PARAMS, base_fee_burn_bps: 0 }).burnedUzbr, 0n);
});

test("isAgentAuthorizedForAmount enforces caps, expiry, and revocation", () => {
  const agent: Agent = {
    agent_address: "zabra1agent",
    principal: "zabra1alice",
    label: "compute-buyer",
    max_per_tx_uzbr: "5000000",
    daily_spend_limit_uzbr: "10000000",
    spent_in_window_uzbr: "4000000",
    window_start_height: "1",
    expires_at_height: "100",
    active: true,
  };

  assert.equal(isAgentAuthorizedForAmount(agent, 5_000_000n, 50n).ok, true);
  assert.equal(isAgentAuthorizedForAmount(agent, 6_000_000n, 50n).ok, false); // > per-tx cap
  assert.equal(isAgentAuthorizedForAmount(agent, 5_000_000n, 101n).ok, false); // expired

  const nearCap: Agent = { ...agent, spent_in_window_uzbr: "7000000" };
  assert.equal(isAgentAuthorizedForAmount(nearCap, 4_000_000n, 50n).ok, false); // > daily cap

  const revoked: Agent = { ...agent, active: false };
  assert.equal(isAgentAuthorizedForAmount(revoked, 1_000n, 50n).ok, false);
});

test("message builders emit expected Zabra typeUrls", () => {
  assert.equal(
    msgRegisterAgent({
      principal: "zabra1alice",
      agentAddress: "zabra1agent",
      label: "buyer",
      maxPerTxUzbr: "5000000",
      dailySpendLimitUzbr: "10000000",
    }).typeUrl,
    "/zabra.kya.v1.MsgRegisterAgent"
  );
  assert.equal(
    msgGrantDisclosure({
      owner: "zabra1alice",
      recordId: 1,
      grantee: "zabra1auditor",
      wrappedKeyHex: "deadbeef",
      scope: "tax-2026",
    }).typeUrl,
    "/zabra.disclosure.v1.MsgGrantDisclosure"
  );
  assert.equal(
    msgSettle({
      payer: "zabra1agent",
      recipient: "zabra1merchant",
      amountUzbr: "4000000",
      disclosureRecordId: 1,
    }).typeUrl,
    "/zabra.settlement.v1.MsgSettle"
  );
  assert.equal(
    msgSponsorGas({
      granter: "zabra1alice",
      grantee: "zabra1agent",
      spendLimitUzbr: "1000000",
    }).typeUrl,
    "/cosmos.feegrant.v1beta1.MsgGrantAllowance"
  );
  assert.equal(
    msgRegisterAttestation({
      verifier: "zabra1auditor",
      codeHash: "abcdef0123456789abcdef0123456789",
      codeId: 1,
      tier: "VERIFICATION_TIER_LEAN4",
      leanProofHash: "deadbeef01234567deadbeef01234567",
      invariants: ["fee_split_conserves_value"],
    }).typeUrl,
    "/zabra.verifier.v1.MsgRegisterAttestation"
  );
});

test("isProgramSafeForAgent enforces Tier 1/2, quorum, and rejects revoked attestations", () => {
  const leanAtt: ProgramAttestation = {
    code_hash: "abc",
    code_id: "1",
    tier: "VERIFICATION_TIER_LEAN4",
    verifier: "zabra1auditor",
    lean_proof_hash: "def",
    invariants: ["solvency"],
    reproducible_build_uri: "https://example.com",
    attested_at_height: "10",
    revoked: false,
    revoke_reason: "",
    category: "PROGRAM_CATEGORY_ESCROW",
    co_signers: ["zabra1auditor", "zabra1bob"],
    quorum_reached: true,
  };
  assert.equal(isProgramSafeForAgent(null, false).ok, true);
  assert.equal(isProgramSafeForAgent(null, true).ok, false);
  assert.equal(isProgramSafeForAgent(leanAtt, true).ok, true);
  assert.equal(isProgramSafeForAgent({ ...leanAtt, quorum_reached: false, co_signers: ["zabra1auditor"] }, true).ok, false);
  assert.equal(isProgramSafeForAgent({ ...leanAtt, tier: "VERIFICATION_TIER_STANDARD" }, true).ok, false);
  assert.equal(isProgramSafeForAgent({ ...leanAtt, revoked: true, revoke_reason: "superseded" }, true).ok, false);
  assert.equal(
    msgCoSignAttestation({ verifier: "zabra1bob", codeHash: "abc", leanProofHash: "def" }).typeUrl,
    "/zabra.verifier.v1.MsgCoSignAttestation"
  );
});

test("ML-DSA-65 signs and verifies messages and rejects tampering", () => {
  const alice = generateSigningKeyPair();
  const mallory = generateSigningKeyPair();
  const msg = new TextEncoder().encode("zabra:settle:4000000uzbr");
  const sig = signMessage(alice.secretKey, msg);

  assert.equal(verifySignature(alice.publicKey, msg, sig), true);
  assert.equal(verifySignature(mallory.publicKey, msg, sig), false);

  const tampered = new TextEncoder().encode("zabra:settle:4000001uzbr");
  assert.equal(verifySignature(alice.publicKey, tampered, sig), false);
});

test("ML-KEM-768 confidential envelopes, voluntary disclosure, and tamper rejection", async () => {
  const alice = generateKemKeyPair();
  const merchant = generateKemKeyPair();
  const auditor = generateKemKeyPair();
  const eve = generateKemKeyPair();

  assert.equal(alice.publicKey.length, MLKEM768_PUBKEY_SIZE);

  const plaintext = new TextEncoder().encode('{"invoice":"inv-42","amount_uzbr":"4000000"}');
  const env = await sealEnvelope(plaintext, {
    alice: alice.publicKey,
    merchant: merchant.publicKey,
  });

  // Both initial recipients decrypt cleanly.
  const aliceOut = await openEnvelope(env.ciphertext, env.nonce, env.grants.alice, alice.secretKey);
  assert.deepEqual(aliceOut, plaintext);
  const merchOut = await openEnvelope(env.ciphertext, env.nonce, env.grants.merchant, merchant.secretKey);
  assert.deepEqual(merchOut, plaintext);

  // Unauthorized recipient fails to decrypt.
  await assert.rejects(() => openEnvelope(env.ciphertext, env.nonce, env.grants.merchant, eve.secretKey));

  // Voluntary auditor disclosure without re-encrypting payload.
  const auditorGrant = await grantDisclosure(env.dek, auditor.publicKey);
  const flatGrant = marshalWrappedKey(auditorGrant);
  assert.equal(flatGrant.length, 1148);
  const roundTripped = unmarshalWrappedKey(flatGrant);
  const auditorOut = await openEnvelope(env.ciphertext, env.nonce, roundTripped, auditor.secretKey);
  assert.deepEqual(auditorOut, plaintext);

  // Grant hex plugs straight into msgGrantDisclosure.
  const grantHex = bytesToHex(flatGrant);
  assert.equal(hexToBytes(grantHex).length, 1148);
  assert.equal(
    msgGrantDisclosure({
      owner: "zabra1alice",
      recordId: 1,
      grantee: "zabra1auditor",
      wrappedKeyHex: grantHex,
      scope: "audit-2026",
    }).value.wrapped_key,
    grantHex
  );

  // Tampered ciphertext fails AES-GCM auth.
  const badCt = env.ciphertext.slice();
  badCt[0] ^= 0xff;
  await assert.rejects(() => openEnvelope(badCt, env.nonce, env.grants.alice, alice.secretKey));
  // Tampered nonce fails AES-GCM auth.
  const badNonce = env.nonce.slice();
  badNonce[0] ^= 0xff;
  await assert.rejects(() => openEnvelope(env.ciphertext, badNonce, env.grants.alice, alice.secretKey));
});

test("confidential note memos, voluntary audit key, and pool health checks", async () => {
  const bob = generateKemKeyPair();
  const auditor = generateKemKeyPair();
  const memo = new TextEncoder().encode('{"amount":"3000000","memo":"private payroll"}');

  const sealed = await sealNoteMemo(memo, bob.publicKey);
  assert.equal(hexToBytes(sealed.wrappedKeyHex).length, 1148);
  const bobPlain = await openNoteMemo(
    sealed.encryptedMemoHex,
    sealed.nonceHex,
    sealed.wrappedKeyHex,
    bob.secretKey
  );
  assert.deepEqual(bobPlain, memo);

  const auditKeyHex = await grantNoteAuditKey(sealed.dek, auditor.publicKey);
  assert.equal(hexToBytes(auditKeyHex).length, 1148);
  const auditorPlain = await openNoteMemo(
    sealed.encryptedMemoHex,
    sealed.nonceHex,
    auditKeyHex,
    auditor.secretKey
  );
  assert.deepEqual(auditorPlain, memo);

  const healthy: ConfidentialAuditResponse = {
    pool_state: {
      total_shielded_uzbr: "5000000",
      total_unshielded_uzbr: "2000000",
      window_unshielded_uzbr: "2000000",
      window_start_height: "1",
      next_leaf_index: "5",
      paused: false,
      pause_reason: "",
    },
    supply_audit: {
      genesis_supply_uzbr: "1000000000000",
      last_supply_uzbr: "1000000000000",
      cumulative_minted_uzbr: "0",
      cumulative_burned_uzbr: "0",
      last_audited_height: "10",
      conservation_ok: true,
      turnstile_ok: true,
      last_audit_error: "",
    },
    live_pool_balance_uzbr: "3000000",
    live_global_supply_uzbr: "1000000000000",
  };
  assert.equal(isConfidentialPoolHealthy(healthy).ok, true);
  assert.equal(isConfidentialPoolHealthy({ ...healthy, live_pool_balance_uzbr: "2999999" }).ok, false);
  assert.equal(
    isConfidentialPoolHealthy({ ...healthy, supply_audit: { ...healthy.supply_audit, conservation_ok: false } }).ok,
    false
  );
  assert.equal(
    isConfidentialPoolHealthy({ ...healthy, pool_state: { ...healthy.pool_state, paused: true } }).ok,
    false
  );

  assert.equal(
    msgShield({ sender: "zabra1a", amountUzbr: 5_000_000n, blindingHex: "aa", ownerPkHashHex: "bb" }).typeUrl,
    "/zabra.confidential.v1.MsgShield"
  );
  assert.equal(
    msgConfidentialTransfer({
      sender: "zabra1a",
      merkleRootHex: "aa",
      nullifierHex: "bb",
      cmOut1Hex: "cc",
      cmOut2Hex: "dd",
      starkProofHex: "ee",
    }).typeUrl,
    "/zabra.confidential.v1.MsgConfidentialTransfer"
  );
  assert.equal(
    msgUnshield({
      sender: "zabra1b",
      recipient: "zabra1b",
      amountUzbr: 2_000_000n,
      merkleRootHex: "aa",
      nullifierHex: "bb",
      cmOut1Hex: "cc",
      cmOut2Hex: "dd",
      starkProofHex: "ee",
    }).typeUrl,
    "/zabra.confidential.v1.MsgUnshield"
  );
  assert.equal(msgPausePool({ sender: "zabra1g", reason: "drill" }).typeUrl, "/zabra.confidential.v1.MsgPausePool");
});

test("ZabraWallet derives valid zabra1 bech32 addresses and signs TxRaw deterministically", async () => {
  const seed = new Uint8Array(32).fill(7);
  const w1 = await ZabraWallet.fromSeed(seed);
  const w2 = await ZabraWallet.fromSeed(seed);
  assert.equal(w1.address, w2.address);
  assert.ok(w1.address.startsWith("zabra1"));
  assert.equal(decodeBech32(w1.address).hrp, "zabra");
  assert.equal(
    await deriveZabraAddress(w1.publicKey),
    w1.address
  );

  const txRaw = w1.signDirectTx(
    [msgBankSend({ fromAddress: w1.address, toAddress: w2.address, amountUzbr: 1_000_000n })],
    { chainId: "zabra-local-1", accountNumber: 1, sequence: 0, gasLimit: 300_000, feeUzbr: 0 }
  );
  // TxRaw contains body + auth_info (1952B pubkey) + 3309B ML-DSA-65 signature.
  assert.ok(txRaw.length > 5261, `expected TxRaw > 5261B, got ${txRaw.length}`);
});

test("ZabraStarkWasm derives keys, proves transfer/unshield, verifies, and rejects tampering", async () => {
  const stark = await loadNodeStarkWasm();
  const skAlice = "11".repeat(16);
  const skBob = "22".repeat(16);
  const pkAlice = stark.deriveOwnerPkHash(skAlice);
  const pkBob = stark.deriveOwnerPkHash(skBob);
  assert.equal(pkAlice.length, 64);
  assert.notEqual(pkAlice, pkBob);

  const cm = stark.noteCommitment(5_000_000, "05".repeat(16), pkAlice);
  assert.equal(cm.length, 64);

  // Build empty-tree zero path using known empty root? Actually compute 16-level path via zero leaf hash mismatch check
  const zeros = Array.from({ length: 16 }, () => "00".repeat(32));
  const res = stark.proveTransfer({
    sk_hex: skAlice,
    amount_in: 5_000_000,
    blinding_in_hex: "05".repeat(16),
    merkle_path: zeros,
    leaf_index: 0,
    amount_out1: 3_000_000,
    blinding_out1_hex: "06".repeat(16),
    recipient1_pk_hash_hex: pkBob,
    amount_out2: 2_000_000,
    blinding_out2_hex: "07".repeat(16),
    recipient2_pk_hash_hex: pkAlice,
    public_unshield: 0,
  });
  assert.equal(stark.verifyTransfer(res.pub_inputs_hex, res.proof_hex), true);

  // Flip 1 byte in proof -> MUST fail WASM verifier.
  const badProof = hexToBytes(res.proof_hex);
  badProof[Math.floor(badProof.length / 2)] ^= 0x01;
  assert.equal(stark.verifyTransfer(res.pub_inputs_hex, bytesToHex(badProof)), false);
});

test("multi-denom settlement routing, KYA USD caps, and WASM cross-asset isolation", async () => {
  // Stablecoins MUST route the 20% slice to zbr_buyback_pool and NEVER burn.
  const usdcRoute = computeMultiDenomFeeRouting(40_000_000n, "uusdc", DEFAULT_SETTLEMENT_PARAMS);
  assert.equal(usdcRoute.netRecipient, 39_800_000n);
  assert.equal(usdcRoute.staker, 100_000n);
  assert.equal(usdcRoute.treasury, 60_000n);
  assert.equal(usdcRoute.burned, 0n);
  assert.equal(usdcRoute.buybackRouted, 40_000n);

  const zbrRoute = computeMultiDenomFeeRouting(4_000_000n, "uzbr", DEFAULT_SETTLEMENT_PARAMS);
  assert.equal(zbrRoute.burned, 4_000n);
  assert.equal(zbrRoute.buybackRouted, 0n);

  // KYA per-denom USD spend cap enforcement.
  const usdAgent: Agent = {
    agent_address: "zabra1usdagent",
    principal: "zabra1alice",
    label: "usd-buyer",
    max_per_tx_uzbr: "5000000",
    daily_spend_limit_uzbr: "10000000",
    spent_in_window_uzbr: "0",
    window_start_height: "1",
    expires_at_height: "0",
    active: true,
    denom_limits: [
      {
        denom: "uusdc",
        max_per_tx: "50000000",
        daily_spend_limit: "100000000",
        spent_in_window: "60000000",
        window_start_height: "1",
      },
    ],
  };
  assert.equal(isAgentAuthorizedForDenomAmount(usdAgent, "uusdc", 40_000_000n, 10n).ok, true);
  assert.equal(isAgentAuthorizedForDenomAmount(usdAgent, "uusdc", 45_000_000n, 10n).ok, false);
  assert.equal(isAgentAuthorizedForDenomAmount(usdAgent, "ueurc", 1_000n, 10n).ok, false);
  assert.equal(
    msgSetAgentDenomLimit({
      principal: "zabra1alice",
      agentAddress: "zabra1usdagent",
      denom: "uusdc",
      maxPerTx: "50000000",
      dailySpendLimit: "100000000",
    }).typeUrl,
    "/zabra.kya.v1.MsgSetAgentDenomLimit"
  );

  // WASM STARK cross-asset domain separation.
  const stark = await loadNodeStarkWasm();
  const uzbrId = stark.assetId("uzbr");
  const uusdcId = stark.assetId("uusdc");
  assert.notEqual(uzbrId, uusdcId);

  const skAlice = "11".repeat(16);
  const pkAlice = stark.deriveOwnerPkHash(skAlice);
  const cmZbr = stark.noteCommitment(25_000_000, "05".repeat(16), pkAlice, "uzbr");
  const cmUsdc = stark.noteCommitment(25_000_000, "05".repeat(16), pkAlice, "uusdc");
  assert.notEqual(cmZbr, cmUsdc);

  const usdcProof = stark.proveTransfer({
    sk_hex: skAlice,
    amount_in: 25_000_000,
    blinding_in_hex: "05".repeat(16),
    merkle_path: Array.from({ length: 16 }, () => "00".repeat(32)),
    leaf_index: 0,
    amount_out1: 15_000_000,
    blinding_out1_hex: "06".repeat(16),
    recipient1_pk_hash_hex: pkAlice,
    amount_out2: 10_000_000,
    blinding_out2_hex: "07".repeat(16),
    recipient2_pk_hash_hex: pkAlice,
    public_unshield: 0,
    denom: "uusdc",
  });
  assert.equal(usdcProof.asset_id, uusdcId);
  assert.equal(stark.verifyTransfer(usdcProof.pub_inputs_hex, usdcProof.proof_hex), true);

  // Spoof asset_id bytes [136..144] to uzbr -> MUST fail verification!
  const spoofedPub = hexToBytes(usdcProof.pub_inputs_hex);
  const view = new DataView(spoofedPub.buffer, spoofedPub.byteOffset, spoofedPub.byteLength);
  view.setBigUint64(136, BigInt(uzbrId), true);
  assert.equal(stark.verifyTransfer(bytesToHex(spoofedPub), usdcProof.proof_hex), false);
});

test("ZabraKeyring, encrypted vault, ZabraEmbeddedWallet, and multi-coin MsgSend", async () => {
  const masterSeed = new Uint8Array(32).fill(0x2a);
  const kr1 = await ZabraKeyring.fromMasterSeed(masterSeed);
  const kr2 = await ZabraKeyring.fromMasterSeed(masterSeed);
  assert.equal(kr1.address, kr2.address);
  assert.ok(kr1.address.startsWith("zabra1"));
  assert.equal(kr1.kemPublicKey.length, MLKEM768_PUBKEY_SIZE);
  assert.equal(kr1.kemPublicKeyHex, kr2.kemPublicKeyHex);
  assert.equal(kr1.starkSkHex, kr2.starkSkHex);
  assert.equal(kr1.starkSk16.length, 16);

  // Derived canonical STARK secret key MUST work directly in WASM prover/key derivation.
  const stark = await loadNodeStarkWasm();
  const pkHash = stark.deriveOwnerPkHash(kr1.starkSkHex);
  assert.equal(pkHash.length, 64);

  // Passphrase vault roundtrip + wrong-passphrase & tamper rejection.
  const vault = await encryptMasterSeed(masterSeed, {
    passphrase: "correct-horse-battery",
    address: kr1.address,
    iterations: 10_000,
  });
  const recovered = await decryptMasterSeed(vault, { passphrase: "correct-horse-battery" });
  assert.deepEqual(recovered, masterSeed);
  await assert.rejects(() => decryptMasterSeed(vault, { passphrase: "wrong-passphrase" }));
  const tamperedVault = { ...vault, ciphertextHex: (vault.ciphertextHex[0] === "0" ? "1" : "0") + vault.ciphertextHex.slice(1) };
  await assert.rejects(() => decryptMasterSeed(tamperedVault, { passphrase: "correct-horse-battery" }));

  // Passkey PRF raw 32-byte wrapping key roundtrip.
  const prfKey = new Uint8Array(32).fill(0x99);
  const prfVault = await encryptMasterSeed(masterSeed, { wrappingKey: prfKey, address: kr1.address });
  assert.equal(prfVault.kdf, "webauthn-prf");
  assert.deepEqual(await decryptMasterSeed(prfVault, { wrappingKey: prfKey }), masterSeed);

  // ZabraEmbeddedWallet lifecycle with in-memory StorageLike + window.zabra provider.
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
  const created = await ZabraEmbeddedWallet.createWithPassphrase("devnet-pass-123", { storage });
  const unlocked = await ZabraEmbeddedWallet.unlockWithPassphrase("devnet-pass-123", { storage });
  assert.equal(created.address, unlocked.address);

  const provider = unlocked.toWindowProvider();
  assert.equal(provider.isZabra, true);
  assert.equal((await provider.connect()).address, created.address);

  // Multi-coin MsgSend (dual-asset faucet format).
  const multiSend = msgBankSend({
    fromAddress: created.address,
    toAddress: kr1.address,
    coins: [
      { denom: "uzbr", amount: 100_000_000n },
      { denom: "uusdc", amount: 1_000_000_000n },
    ],
  });
  const txBytes = provider.signDirect([multiSend], {
    chainId: "zabra-devnet-1",
    accountNumber: 1,
    sequence: 0,
    gasLimit: 350_000,
    feeUzbr: 0,
  });
  assert.ok(txBytes.length > 5261);
});

test("ZabraConnectClient isolated-origin RPC, origin-spoof rejection, Snap adapter, and x/issuer builders", async () => {
  const kr = await ZabraKeyring.fromMasterSeed(new Uint8Array(32).fill(0x55));
  const stark = await loadNodeStarkWasm();
  let approveNext = true;
  let spoofOrigin = false;
  const listeners: Array<(data: unknown, origin: string) => void> = [];

  const host = createIsolatedWalletHost({
    getKeyring: () => kr,
    getStarkWasm: async () => stark,
    onReviewRequest: async () => approveNext,
    reply(_targetOrigin, response) {
      const originToSend = spoofOrigin ? "https://evil.example" : "https://wallet.zabra.com";
      for (const fn of [...listeners]) fn(response, originToSend);
    },
  });

  const transport: WalletPopupTransport = {
    send(msg) {
      void host(msg, "https://dapp.example");
    },
    onMessage(h) {
      listeners.push(h);
      return () => {
        const idx = listeners.indexOf(h);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
    close() {},
  };

  const client = new ZabraConnectClient({
    walletUrl: "https://wallet.zabra.com",
    timeoutMs: 300,
    transportFactory: () => transport,
  });

  // 1. Approved connect returns public info only; STARK sk never exposed.
  const session = await client.connect();
  assert.equal(session.address, kr.address);
  assert.equal(session.kemPublicKeyHex, kr.kemPublicKeyHex);
  assert.throws(() => client.getStarkSkHex());

  // 2. Spoofed origin response is ignored -> times out cleanly.
  spoofOrigin = true;
  await assert.rejects(() => client.connect(), /timed out/i);
  spoofOrigin = false;

  // 3. Rejected transaction returns explicit error.
  approveNext = false;
  await assert.rejects(
    () =>
      client.signDirectAsync(
        [msgSettle({ payer: kr.address, recipient: kr.address, amountUzbr: "1000000", denom: "uusdc" })],
        { chainId: "zabra-devnet-1", accountNumber: 1, sequence: 0, gasLimit: 400_000 }
      ),
    /rejected/i
  );

  // 4. Approved signing & isolated WASM STARK proving work without exposing secret keys.
  approveNext = true;
  const signed = await client.signDirectAsync(
    [msgIssuerMint({ issuer: kr.address, denom: "uzusd", recipient: kr.address, amount: 50_000_000n })],
    { chainId: "zabra-devnet-1", accountNumber: 1, sequence: 0, gasLimit: 400_000 }
  );
  assert.ok(signed.length > 5261);

  const pkHex = stark.deriveOwnerPkHash(kr.starkSkHex);
  const proved = await client.proveConfidentialTransfer({
    amount_in: 5_000_000,
    blinding_in_hex: "05".repeat(16),
    merkle_path: Array.from({ length: 16 }, () => "00".repeat(32)),
    leaf_index: 0,
    amount_out1: 3_000_000,
    blinding_out1_hex: "06".repeat(16),
    recipient1_pk_hash_hex: pkHex,
    amount_out2: 2_000_000,
    blinding_out2_hex: "07".repeat(16),
    recipient2_pk_hash_hex: pkHex,
    public_unshield: 0,
    denom: "uusdc",
  });
  assert.equal(stark.verifyTransfer(proved.pub_inputs_hex, proved.proof_hex), true);

  // 5. ZabraSnapProvider connects & signs via EIP-1193 wallet_invokeSnap mock.
  const snapAdapter = new ZabraSnapProvider({
    async request(args) {
      if (args.method === "wallet_requestSnaps") return {};
      const req = (args.params as { request: { method: string } }).request;
      if (req.method === "zabra_getAccount") return { address: kr.address, kemPublicKeyHex: kr.kemPublicKeyHex };
      return {
        publicKeyHex: bytesToHex(kr.wallet.publicKey),
        signatureHex: bytesToHex(new Uint8Array(3309).fill(1)),
      };
    },
  });
  assert.equal((await snapAdapter.connect()).address, kr.address);
  assert.ok((await snapAdapter.signDirectAsync([msgRegisterAsset({ authority: kr.address, denom: "uzusd", issuer: kr.address, supplyCap: 100_000_000n, freezeEnabled: true })], { chainId: "zabra-devnet-1", accountNumber: 1, sequence: 0, gasLimit: 400_000 })).length > 5261);

  // 6. Verify all x/issuer message builder typeUrls.
  assert.equal(msgIssuerBurn({ issuer: kr.address, denom: "uzusd", amount: 1n }).typeUrl, "/zabra.issuer.v1.MsgBurn");
  assert.equal(msgIssuerSetPaused({ sender: kr.address, denom: "uzusd", paused: true }).typeUrl, "/zabra.issuer.v1.MsgSetPaused");
  assert.equal(msgIssuerFreezeAccount({ sender: kr.address, denom: "uzusd", address: kr.address }).typeUrl, "/zabra.issuer.v1.MsgFreezeAccount");
  assert.equal(msgIssuerUnfreezeAccount({ sender: kr.address, denom: "uzusd", address: kr.address }).typeUrl, "/zabra.issuer.v1.MsgUnfreezeAccount");
});

test("x/tokenfactory and CosmWasm encoders sort funds and sign cleanly", async () => {
  const wallet = await ZabraWallet.fromSeed(new Uint8Array(32).fill(9));
  const denom = `factory/${wallet.address}/gold`;
  const msgs = [
    msgCreateDenom({ creator: wallet.address, subdenom: "gold", name: "Gold", symbol: "GLD", maxSupply: 1_000_000n, initialSupply: 500_000n }),
    msgTokenFactoryMint({ sender: wallet.address, denom, recipient: wallet.address, amount: 100n }),
    msgTokenFactoryBurn({ sender: wallet.address, denom, amount: 50n }),
    msgChangeDenomAdmin({ sender: wallet.address, denom, newAdmin: "" }),
    msgWasmInstantiate({ sender: wallet.address, admin: wallet.address, codeId: 1, label: "nft", msg: { name: "Pass", symbol: "ZP", max_supply: 10 } }),
    msgWasmExecute({
      sender: wallet.address,
      contract: wallet.address,
      msg: { create_pool: { lp_fee_bps: 25 } },
      // Deliberately unsorted input order -> encoder must sort lexicographically.
      funds: [
        { denom: "uzbr", amount: "100000" },
        { denom: "uusdc", amount: "100000" },
      ],
    }),
  ];
  const txRaw = wallet.signDirectTx(msgs, { chainId: "zabra-local-1", accountNumber: 1, sequence: 0, gasLimit: 800_000 });
  assert.ok(txRaw.length > 5261);
  // Confirm "uusdc" appears before "uzbr" inside the encoded protobuf payload.
  const text = new TextDecoder("latin1").decode(txRaw);
  const idxUsdc = text.indexOf("uusdc");
  const idxUzbr = text.indexOf("uzbr");
  assert.ok(idxUsdc !== -1 && idxUzbr !== -1 && idxUsdc < idxUzbr, "CosmWasm funds must be sorted lexicographically");
});

test("encodePrivateAddress / decodePrivateAddress roundtrip and validation", () => {
  const pkHash = "ab".repeat(32);
  const kem = generateKemKeyPair();
  const code = encodePrivateAddress(pkHash, kem.publicKey);
  assert.ok(code.startsWith("zpriv:"));
  const decoded = decodePrivateAddress(code);
  assert.equal(decoded.ownerPkHashHex, pkHash);
  assert.deepEqual(decoded.kemPublicKey, kem.publicKey);
  assert.throws(() => decodePrivateAddress("zabra1abc"), /zpriv:/);
  assert.throws(() => decodePrivateAddress(`zpriv:${"aa".repeat(10)}:${bytesToHex(kem.publicKey)}`), /64-hex/);
});

test("msgSettle and msgCreateEscrow encode optional builderId cleanly", async () => {
  const wallet = await ZabraWallet.fromSeed(new Uint8Array(32).fill(11));
  const m1 = msgSettle({
    payer: wallet.address,
    recipient: wallet.address,
    amountUzbr: "5000000",
    denom: "uusdc",
    builderId: "acme-pay",
  });
  assert.equal(m1.value.builder_id, "acme-pay");
  const m2 = msgCreateEscrow({
    payer: wallet.address,
    recipient: wallet.address,
    amountUzbr: "5000000",
    denom: "uusdc",
    builderId: "acme-escrow",
  });
  assert.equal(m2.value.builder_id, "acme-escrow");
  const mDefault = msgSettle({
    payer: wallet.address,
    recipient: wallet.address,
    amountUzbr: "1000000",
  });
  assert.equal(mDefault.value.builder_id, "");

  const txRaw = wallet.signDirectTx([m1, m2, mDefault], {
    chainId: "zabra-local-1",
    accountNumber: 1,
    sequence: 0,
    gasLimit: 400_000,
  });
  const text = new TextDecoder("latin1").decode(txRaw);
  assert.ok(text.includes("acme-pay"), "MsgSettle builder_id must be encoded in tx bytes");
  assert.ok(text.includes("acme-escrow"), "MsgCreateEscrow builder_id must be encoded in tx bytes");
});

test("msgSweepAgent encodes optional denom cleanly", async () => {
  const wallet = await ZabraWallet.fromSeed(new Uint8Array(32).fill(13));
  const agent = await ZabraWallet.fromSeed(new Uint8Array(32).fill(14));
  const mAll = msgSweepAgent({ principal: wallet.address, agentAddress: agent.address });
  assert.equal(mAll.typeUrl, "/zabra.kya.v1.MsgSweepAgent");
  assert.equal(mAll.value.denom, "");
  const mUsdc = msgSweepAgent({ principal: wallet.address, agentAddress: agent.address, denom: "uusdc" });
  assert.equal(mUsdc.value.denom, "uusdc");

  const txRaw = wallet.signDirectTx([mAll, mUsdc], {
    chainId: "zabra-local-1",
    accountNumber: 1,
    sequence: 0,
    gasLimit: 300_000,
  });
  const text = new TextDecoder("latin1").decode(txRaw);
  assert.ok(text.includes("/zabra.kya.v1.MsgSweepAgent"));
  assert.ok(text.includes("uusdc"));
});

test("computeFeeSplitWithBuilder & builder registry messages conserve every unit", async () => {
  const split = computeFeeSplitWithBuilder(10_000_000n, true, DEFAULT_SETTLEMENT_PARAMS);
  assert.equal(split.feeUzbr, 50_000n);
  assert.equal(split.builderFeeUzbr, 10_000n); // 20% of fee = 10 bps GMV
  assert.equal(split.stakerUzbr, 20_000n);
  assert.equal(split.treasuryUzbr, 12_000n);
  assert.equal(split.burnUzbr, 8_000n);
  assert.equal(
    split.netRecipientUzbr + split.builderFeeUzbr + split.stakerUzbr + split.treasuryUzbr + split.burnUzbr,
    10_000_000n
  );

  const routing = computeMultiDenomFeeRouting(10_000_000n, "uusdc", DEFAULT_SETTLEMENT_PARAMS, true);
  assert.equal(routing.builderFee, 10_000n);
  assert.equal(routing.burned, 0n);
  assert.equal(routing.buybackRouted, 8_000n);

  const wallet = await ZabraWallet.fromSeed(new Uint8Array(32).fill(15));
  const txRaw = wallet.signDirectTx(
    [
      msgRegisterBuilder({ owner: wallet.address, builderId: "acme-pay", payoutAddress: wallet.address, metadataUri: "https://acme.example" }),
      msgUpdateBuilder({ owner: wallet.address, builderId: "acme-pay", active: false }),
    ],
    { chainId: "zabra-local-1", accountNumber: 1, sequence: 0, gasLimit: 400_000 }
  );
  const text = new TextDecoder("latin1").decode(txRaw);
  assert.ok(text.includes("/zabra.settlement.v1.MsgRegisterBuilder"));
  assert.ok(text.includes("/zabra.settlement.v1.MsgUpdateBuilder"));
  assert.ok(text.includes("acme-pay"));
});
