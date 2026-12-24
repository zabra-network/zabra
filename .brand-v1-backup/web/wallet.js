import {
  createIsolatedWalletHost,
  ZabraEmbeddedWallet,
  ZabraStarkWasm,
} from "/sdk/dist/index.js";

const $ = (id) => document.getElementById(id);
let embedded = null;
let stark = null;
let pendingDecision = null;

function log(msg, kind = "info") {
  const row = document.createElement("div");
  row.className = `pg-log-entry ${kind}`;
  row.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  $("walletLog").prepend(row);
}

function showUnlocked(w) {
  embedded = w;
  $("vaultStatus").textContent = "Unlocked";
  $("vaultStatus").className = "pg-status ok";
  $("kdfBadge").textContent = w.vault.kdf === "webauthn-prf" ? "Passkey PRF" : "AES-256-GCM";
  $("acctAddr").textContent = w.address;
  $("acctKem").textContent = `ML-KEM-768: ${w.keyring.kemPublicKeyHex.slice(0, 32)}… (${w.keyring.kemPublicKey.length} B)`;
  $("accountPanel").style.display = "flex";
  $("vaultPanel").style.display = "none";
  log(`Vault unlocked: ${w.address}`, "ok");
}

async function getStarkWasm() {
  if (stark) return stark;
  const res = await fetch("/sdk/wasm/zabra_stark_wasm.wasm");
  if (!res.ok) throw new Error(`Failed to fetch WASM (${res.status})`);
  stark = await ZabraStarkWasm.fromBytes(new Uint8Array(await res.arrayBuffer()));
  return stark;
}

const handleIncoming = createIsolatedWalletHost({
  getKeyring: () => embedded?.keyring ?? null,
  getStarkWasm,
  onReviewRequest(req) {
    return new Promise((resolve) => {
      pendingDecision = resolve;
      $("reqOrigin").textContent = req.origin;
      $("reqSummary").textContent = req.summary;
      $("reqDetails").textContent = JSON.stringify(req.payload, null, 2);
      $("reviewPanel").style.display = "flex";
      log(`Review request (${req.method}) from ${req.origin}`, "info");
    });
  },
  reply(targetOrigin, response) {
    if (window.opener && targetOrigin) {
      window.opener.postMessage(response, targetOrigin);
    }
    log(`Replied ${response.ok ? "APPROVED" : `REJECTED (${response.error})`} to ${targetOrigin}`, response.ok ? "ok" : "err");
  },
});

window.addEventListener("message", (ev) => {
  void handleIncoming(ev.data, ev.origin);
});

$("btnApprove").onclick = () => {
  $("reviewPanel").style.display = "none";
  const fn = pendingDecision;
  pendingDecision = null;
  fn?.(true);
};

$("btnReject").onclick = () => {
  $("reviewPanel").style.display = "none";
  const fn = pendingDecision;
  pendingDecision = null;
  fn?.(false);
};

$("btnCreate").onclick = async () => {
  try {
    showUnlocked(await ZabraEmbeddedWallet.createWithPassphrase($("passInput").value));
  } catch (err) {
    log(`Create failed: ${err.message || err}`, "err");
  }
};

$("btnUnlock").onclick = async () => {
  try {
    showUnlocked(await ZabraEmbeddedWallet.unlockWithPassphrase($("passInput").value));
  } catch (err) {
    log(`Unlock failed: ${err.message || err}`, "err");
  }
};

$("btnPasskey").onclick = async () => {
  try {
    showUnlocked(await ZabraEmbeddedWallet.createWithPasskey(location.hostname || "localhost", "zabra-user"));
  } catch (err) {
    log(`Passkey PRF unavailable (${err.message || err}); use passphrase vault.`, "err");
  }
};

$("btnExport").onclick = () => {
  if (!embedded) return;
  const blob = new Blob([embedded.exportVaultJson()], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `zabra-wallet-${embedded.address.slice(-8)}.json`;
  a.click();
  log("Exported encrypted backup JSON", "ok");
};

if (ZabraEmbeddedWallet.hasStoredVault()) {
  $("vaultStatus").textContent = "Vault Ready";
}
log(window.opener ? "Opened in isolated popup RPC mode" : "Opened in standalone wallet mode", "info");
