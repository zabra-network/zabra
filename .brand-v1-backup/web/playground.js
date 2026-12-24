import {
  bytesToHex,
  computeMultiDenomFeeRouting,
  DEFAULT_SETTLEMENT_PARAMS,
  isConfidentialPoolHealthy,
  msgConfidentialTransfer,
  msgRegisterAgent,
  msgRegisterPrincipal,
  msgSetAgentDenomLimit,
  msgSettle,
  msgShield,
  sealNoteMemo,
  ZabraClient,
  ZabraConnectClient,
  ZabraEmbeddedWallet,
  ZabraKeyring,
  ZabraStarkWasm,
} from "/sdk/dist/index.js";

const $ = (id) => document.getElementById(id);

let embedded = null;
let stark = null;
let lastShieldedNote = null;

function log(msg, kind = "info") {
  const el = $("activityLog");
  const row = document.createElement("div");
  row.className = `pg-log-entry ${kind}`;
  const ts = new Date().toLocaleTimeString();
  row.textContent = `[${ts}] ${msg}`;
  el.prepend(row);
}

function getClient() {
  const restUrl = $("restUrl").value.trim().replace(/\/$/, "");
  const chainId = $("chainId").value.trim();
  return new ZabraClient({ restUrl, rpcUrl: restUrl, chainId });
}

function getFaucetUrl() {
  return $("faucetUrl").value.trim().replace(/\/$/, "");
}

function fmtUnits(raw) {
  const n = Number(BigInt(raw ?? "0")) / 1_000_000;
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function randomCanonical16Hex() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  const dv = new DataView(b.buffer);
  const p = 0xffffffff00000001n;
  dv.setBigUint64(0, dv.getBigUint64(0, true) % p, true);
  dv.setBigUint64(8, dv.getBigUint64(8, true) % p, true);
  return bytesToHex(b);
}

function setWalletActive(w) {
  embedded = w;
  window.zabra = w.toWindowProvider();
  $("walletBadge").textContent = w.vault.kdf === "webauthn-prf" ? "Passkey Unlocked" : "Vault Unlocked";
  $("walletBadge").className = "pg-status ok";
  $("walletAddr").textContent = w.address;
  $("faucetAddr").value = w.address;
  if (!$("settleRecipient").value) $("settleRecipient").value = w.address;
  $("kemPreview").textContent = `ML-KEM-768 pubkey: ${w.keyring.kemPublicKeyHex.slice(0, 32)}… (${w.keyring.kemPublicKey.length} B)`;
  for (const id of ["btnExportVault", "btnSettle", "btnShield", "btnRegPrincipal", "btnRegAgent"]) {
    $(id).disabled = false;
  }
  log(`Unlocked embedded PQ wallet ${w.address} (window.zabra attached)`, "ok");
  void refreshState();
}

function updateFeePreview() {
  const denom = $("settleDenom").value;
  let amt = 0n;
  try { amt = BigInt($("settleAmt").value.trim() || "0"); } catch { amt = 0n; }
  if (amt <= 0n) {
    $("settlePreview").textContent = "Preview: enter a positive integer base-unit amount";
    return;
  }
  const r = computeMultiDenomFeeRouting(amt, denom, DEFAULT_SETTLEMENT_PARAMS);
  const sink = denom === "uzbr" ? `burn=${r.burned}` : `buyback_pool=${r.buybackRouted} (burned=0)`;
  $("settlePreview").textContent =
    `net=${r.netRecipient} | stakers=${r.staker} | treasury=${r.treasury} | ${sink} ${denom}`;
}

async function ensureStark() {
  if (stark) return stark;
  $("wasmBadge").textContent = "Loading WASM…";
  const res = await fetch("/sdk/wasm/zabra_stark_wasm.wasm");
  if (!res.ok) throw new Error(`Failed to fetch WASM (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  stark = await ZabraStarkWasm.fromBytes(bytes);
  $("wasmBadge").textContent = `WASM ready (${Math.round(bytes.length / 1024)} KB)`;
  $("wasmBadge").className = "pg-status ok";
  log(`Loaded zabra_stark_wasm.wasm (${bytes.length.toLocaleString()} bytes) into browser`, "ok");
  return stark;
}

async function refreshState() {
  const client = getClient();
  try {
    const [height, audits] = await Promise.all([
      client.getLatestBlockHeight(),
      client.getAllConfidentialAudits(),
    ]);
    $("statHeight").textContent = height.toString();
    $("netStatus").textContent = `Live • h=${height}`;
    $("netStatus").className = "pg-status ok";

    // Render multi-asset audit cards
    const grid = $("auditGrid");
    grid.innerHTML = "";
    let allOk = true;
    for (const a of audits) {
      const h = isConfidentialPoolHealthy(a);
      if (!h.ok) allOk = false;
      const d = a.pool_state.denom || "uzbr";
      const card = document.createElement("div");
      card.className = "pg-metric";
      card.innerHTML = `
        <div class="k">${d} • asset_id=${a.pool_state.asset_id || "—"}</div>
        <div class="v" style="font-size:13px;color:${h.ok ? "var(--zabra-glow)" : "#fca5a5"};">
          ${h.ok ? "HEALTHY" : "ALERT"} • pool=${fmtUnits(a.live_pool_balance_uzbr)}
        </div>
        <div class="pg-mono" style="margin-top:4px;font-size:11px;">
          shielded=${a.pool_state.total_shielded_uzbr} | unshielded=${a.pool_state.total_unshielded_uzbr}<br/>
          conservation=${a.supply_audit.conservation_ok} | turnstile=${a.supply_audit.turnstile_ok}
        </div>
      `;
      grid.appendChild(card);
    }
    $("auditBadge").textContent = allOk ? `All ${audits.length} pools OK` : "Audit Alert";
    $("auditBadge").className = `pg-status ${allOk ? "ok" : "err"}`;

    try {
      const ds = await client.getSettlementDenomStats("uusdc");
      $("statBuyback").textContent = fmtUnits(ds.total_buyback_routed);
      $("statStakerUsdc").textContent = fmtUnits(ds.total_staker_fees);
    } catch {
      $("statBuyback").textContent = "0.00";
      $("statStakerUsdc").textContent = "0.00";
    }

    if (embedded) {
      const [zbr, usdc] = await Promise.all([
        client.getBalance(embedded.address, "uzbr"),
        client.getBalance(embedded.address, "uusdc"),
      ]);
      $("balZbr").textContent = fmtUnits(zbr);
      $("balUsdc").textContent = fmtUnits(usdc);
    }
  } catch (err) {
    $("netStatus").textContent = "Disconnected";
    $("netStatus").className = "pg-status err";
    log(`Sync error: ${err.message || err}`, "err");
  }

  try {
    const fRes = await fetch(`${getFaucetUrl()}/health`);
    if (fRes.ok) {
      const f = await fRes.json();
      $("faucetBadge").textContent = "Online";
      $("faucetBadge").className = "pg-status ok";
      $("faucetInfo").textContent = `Faucet ${f.faucetAddress} • ${fmtUnits(f.balances.uzbr)} ZBR / ${fmtUnits(f.balances.uusdc)} USDC`;
    } else {
      $("faucetBadge").textContent = "Offline";
      $("faucetBadge").className = "pg-status err";
    }
  } catch {
    $("faucetBadge").textContent = "Offline";
    $("faucetBadge").className = "pg-status err";
  }
}

// Event bindings
$("btnRefresh").onclick = () => void refreshState();
$("btnClearLog").onclick = () => { $("activityLog").innerHTML = ""; };
$("settleDenom").onchange = updateFeePreview;
$("settleAmt").oninput = updateFeePreview;

$("btnCreateVault").onclick = async () => {
  try {
    const w = await ZabraEmbeddedWallet.createWithPassphrase($("walletPass").value);
    setWalletActive(w);
  } catch (err) {
    log(`Create vault failed: ${err.message || err}`, "err");
  }
};

$("btnUnlockVault").onclick = async () => {
  try {
    const w = await ZabraEmbeddedWallet.unlockWithPassphrase($("walletPass").value);
    setWalletActive(w);
  } catch (err) {
    log(`Unlock vault failed: ${err.message || err}`, "err");
  }
};

$("btnPasskeyCreate").onclick = async () => {
  try {
    const w = await ZabraEmbeddedWallet.createWithPasskey(location.hostname || "localhost", "zabra-builder");
    setWalletActive(w);
  } catch (err) {
    log(`Passkey PRF unavailable (${err.message || err}). Use Create Vault passphrase fallback.`, "err");
  }
};

$("btnIsolatedConnect").onclick = async () => {
  try {
    const connector = new ZabraConnectClient({ walletUrl: `${location.origin}/wallet.html` });
    const session = await connector.connect();
    window.zabra = connector;
    $("walletBadge").textContent = "Isolated Popup Connected";
    $("walletBadge").className = "pg-status ok";
    $("walletAddr").textContent = session.address;
    $("faucetAddr").value = session.address;
    if (!$("settleRecipient").value) $("settleRecipient").value = session.address;
    $("kemPreview").textContent = `ML-KEM-768 pubkey: ${session.kemPublicKeyHex.slice(0, 32)}… (keys isolated in popup)`;
    for (const id of ["btnSettle", "btnRegPrincipal", "btnRegAgent"]) {
      $(id).disabled = false;
    }
    log(`Connected isolated wallet popup ${session.address} (keys never enter this DOM)`, "ok");
    await refreshState();
  } catch (err) {
    log(`Isolated wallet connect failed: ${err.message || err}`, "err");
  }
};

$("btnExportVault").onclick = () => {
  if (!embedded) return;
  const blob = new Blob([embedded.exportVaultJson()], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `zabra-vault-${embedded.address.slice(-8)}.json`;
  a.click();
  log("Exported encrypted AES-256-GCM vault JSON backup", "ok");
};

$("btnDrip").onclick = async () => {
  const addr = $("faucetAddr").value.trim() || embedded?.address;
  if (!addr) {
    log("Create a wallet or enter a zabra1... address first", "err");
    return;
  }
  $("btnDrip").disabled = true;
  try {
    const res = await fetch(`${getFaucetUrl()}/drip`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: addr }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
    log(`Faucet dripped 100 ZBR + 1,000 USDC -> ${addr} (tx=${json.txhash})`, "ok");
    await refreshState();
  } catch (err) {
    log(`Faucet error: ${err.message || err}`, "err");
  } finally {
    $("btnDrip").disabled = false;
  }
};

$("btnSettle").onclick = async () => {
  if (!embedded) return;
  const client = getClient();
  const denom = $("settleDenom").value;
  const amount = $("settleAmt").value.trim();
  const recipient = $("settleRecipient").value.trim() || embedded.address;
  $("btnSettle").disabled = true;
  try {
    const res = await window.zabra.signAndBroadcast(
      client,
      [msgSettle({ payer: embedded.address, recipient, amountUzbr: amount, denom, receiptHash: `pg-${Date.now()}` })],
      { gasLimit: 450_000n, feeUzbr: 0n }
    );
    if (res.code !== 0) throw new Error(`code=${res.code}: ${res.rawLog}`);
    log(`Settled ${amount} ${denom} via ML-DSA-65 (tx=${res.txhash})`, "ok");
    await refreshState();
  } catch (err) {
    log(`Settlement error: ${err.message || err}`, "err");
  } finally {
    $("btnSettle").disabled = false;
  }
};

$("btnShield").onclick = async () => {
  if (!embedded) return;
  const client = getClient();
  const denom = $("privDenom").value;
  const amount = Number.parseInt($("privAmt").value.trim(), 10);
  $("btnShield").disabled = true;
  try {
    const s = await ensureStark();
    const auditBefore = await client.getConfidentialAudit(denom);
    const leafIdx = Number(auditBefore.pool_state.next_leaf_index);
    const blindingHex = randomCanonical16Hex();
    const pkHex = s.deriveOwnerPkHash(embedded.keyring.starkSkHex);
    const memo = await sealNoteMemo(
      new TextEncoder().encode(JSON.stringify({ denom, amount, playground: true })),
      embedded.keyring.kemPublicKey
    );
    const res = await window.zabra.signAndBroadcast(
      client,
      [
        msgShield({
          sender: embedded.address,
          amountUzbr: amount,
          blindingHex,
          ownerPkHashHex: pkHex,
          encryptedMemoHex: memo.nonceHex + memo.encryptedMemoHex,
          wrappedKeyHex: memo.wrappedKeyHex,
          denom,
        }),
      ],
      { gasLimit: 700_000n, feeUzbr: 0n }
    );
    if (res.code !== 0) throw new Error(`code=${res.code}: ${res.rawLog}`);
    lastShieldedNote = { denom, amount, blindingHex, pkHex, leafIdx };
    $("btnPrivTransfer").disabled = false;
    $("privStatus").textContent = `Shielded ${amount} ${denom} at leaf_index=${leafIdx}. Ready to prove 1-to-2 STARK transfer!`;
    log(`Shielded ${amount} ${denom} at leaf=${leafIdx} with ML-KEM-768 memo (tx=${res.txhash})`, "ok");
    await refreshState();
  } catch (err) {
    log(`Shield error: ${err.message || err}`, "err");
  } finally {
    $("btnShield").disabled = false;
  }
};

$("btnPrivTransfer").onclick = async () => {
  if (!embedded || !lastShieldedNote) return;
  const client = getClient();
  $("btnPrivTransfer").disabled = true;
  try {
    const s = await ensureStark();
    const n = lastShieldedNote;
    const mpath = await client.getConfidentialMerklePath(n.leafIdx, n.denom);
    const out1 = Math.floor(n.amount * 0.6);
    const out2 = n.amount - out1;
    const t0 = performance.now();
    const proof = s.proveTransfer({
      sk_hex: embedded.keyring.starkSkHex,
      amount_in: n.amount,
      blinding_in_hex: n.blindingHex,
      merkle_path: mpath.siblingsHex,
      leaf_index: n.leafIdx,
      amount_out1: out1,
      blinding_out1_hex: randomCanonical16Hex(),
      recipient1_pk_hash_hex: n.pkHex,
      amount_out2: out2,
      blinding_out2_hex: randomCanonical16Hex(),
      recipient2_pk_hash_hex: n.pkHex,
      public_unshield: 0,
      denom: n.denom,
    });
    const proveMs = Math.round(performance.now() - t0);
    const res = await window.zabra.signAndBroadcast(
      client,
      [
        msgConfidentialTransfer({
          sender: embedded.address,
          merkleRootHex: proof.merkle_root_hex,
          nullifierHex: proof.nullifier_hex,
          cmOut1Hex: proof.cm_out1_hex,
          cmOut2Hex: proof.cm_out2_hex,
          starkProofHex: proof.proof_hex,
          denom: n.denom,
        }),
      ],
      { gasLimit: 2_500_000n, feeUzbr: 0n }
    );
    if (res.code !== 0) throw new Error(`code=${res.code}: ${res.rawLog}`);
    $("privStatus").textContent =
      `Verified on-chain! Browser WASM proved ${n.denom} STARK (${proof.proof_bytes.toLocaleString()} B) in ${proveMs} ms.`;
    log(`Private ${n.denom} STARK transfer confirmed! prove=${proveMs}ms, size=${proof.proof_bytes}B (tx=${res.txhash})`, "ok");
    lastShieldedNote = null;
    await refreshState();
  } catch (err) {
    log(`Private transfer error: ${err.message || err}`, "err");
    $("btnPrivTransfer").disabled = false;
  }
};

$("btnRegPrincipal").onclick = async () => {
  if (!embedded) return;
  const client = getClient();
  const handle = $("kyaHandle").value.trim().toLowerCase();
  try {
    const res = await window.zabra.signAndBroadcast(
      client,
      [
        msgRegisterPrincipal({
          creator: embedded.address,
          handle,
          attestationCommitment: `sha256:devnet-${handle}`,
          kemPubKeyHex: embedded.keyring.kemPublicKeyHex,
        }),
      ],
      { gasLimit: 500_000n, feeUzbr: 0n }
    );
    if (res.code !== 0) throw new Error(`code=${res.code}: ${res.rawLog}`);
    $("kyaOut").textContent = `Registered principal @${handle} (${embedded.address})`;
    log(`Registered x/kya principal @${handle} (tx=${res.txhash})`, "ok");
  } catch (err) {
    log(`Register principal error: ${err.message || err}`, "err");
  }
};

$("btnRegAgent").onclick = async () => {
  if (!embedded) return;
  const client = getClient();
  const label = $("kyaAgentLabel").value.trim() || "agent-v1";
  try {
    const agentKr = await ZabraKeyring.generate();
    const res = await window.zabra.signAndBroadcast(
      client,
      [
        msgRegisterAgent({
          principal: embedded.address,
          agentAddress: agentKr.address,
          label,
          maxPerTxUzbr: "5000000",
          dailySpendLimitUzbr: "10000000",
        }),
        msgSetAgentDenomLimit({
          principal: embedded.address,
          agentAddress: agentKr.address,
          denom: "uusdc",
          maxPerTx: "50000000",
          dailySpendLimit: "100000000",
        }),
      ],
      { gasLimit: 700_000n, feeUzbr: 0n }
    );
    if (res.code !== 0) throw new Error(`code=${res.code}: ${res.rawLog}`);
    $("kyaOut").textContent = `Agent ${agentKr.address} (${label}) • Cap: $50/tx, $100/day uusdc`;
    log(`Spawned bounded USD AI agent ${agentKr.address} (tx=${res.txhash})`, "ok");
  } catch (err) {
    log(`Spawn agent error: ${err.message || err}`, "err");
  }
};

updateFeePreview();
if (ZabraEmbeddedWallet.hasStoredVault()) {
  $("walletBadge").textContent = "Stored Vault Ready";
}
void refreshState();
setInterval(() => void refreshState(), 6000);
