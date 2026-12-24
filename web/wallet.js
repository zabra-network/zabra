/*
 * The wallet window. Keys stay here: other sites can only ask, and a person answers.
 */
import {
  createIsolatedWalletHost,
  queryTokenFactoryDenoms,
  ZABRA_WALLET_CHANNEL,
  ZabraEmbeddedWallet,
  ZabraStarkWasm,
} from "/sdk/dist/index.js";
import { code, describe, details, facts, friendly, h, learnTokens, money, saveFile, shortAddr } from "./messages.js";

const view = document.getElementById("view");
const PASSWORD_MIN = 8;
let wallet = null;
let stark = null;
let finished = "";
const waiting = []; // Requests from other sites, answered one at a time.

const siteName = (origin) => { try { return new URL(origin).host; } catch { return origin; } };
const show = (...nodes) => { view.replaceChildren(...nodes.flat().filter(Boolean)); view.querySelector("[autofocus]")?.focus(); };
const button = (label, kind, onclick, more = {}) => h("button", { class: `btn ${kind}`, type: "button", onclick, ...more }, label);
const saveBackup = (vault) => saveFile(`zabra-backup-${vault.address.slice(-6)}.json`, JSON.stringify(vault, null, 2));

async function getStarkWasm() {
  if (!stark) {
    const res = await fetch("/sdk/wasm/zabra_stark_wasm.wasm");
    if (!res.ok) throw new Error(`Could not load the privacy engine (${res.status})`);
    stark = await ZabraStarkWasm.fromBytes(new Uint8Array(await res.arrayBuffer()));
  }
  return stark;
}

async function attempt(btn, out, busy, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = busy;
  out.replaceChildren();
  try { await fn(); } catch (err) {
    const text = friendly(err);
    const raw = String(err?.message ?? err);
    out.replaceChildren(h("div", { class: "result bad" }, h("p", null, text), raw !== text && details("Technical details", code(raw))));
  } finally { btn.disabled = false; btn.textContent = label; }
}

/* ---------- Requests from other sites ---------- */

function review(req) {
  const site = siteName(req.origin);
  let title;
  let body;
  let action = "Approve";
  if (req.method === "zabra_connect") {
    title = `Connect to ${site}?`;
    body = [h("p", null, "It will see your address and balance. It can’t move money without asking you here first.")];
    action = "Connect";
  } else if (req.method === "zabra_signDirect") {
    const parts = (req.payload.messages ?? []).map((m) => describe(m));
    const o = req.payload.opts ?? {};
    const fee = /^\d+$/.test(o.feeUzbr ?? "") ? BigInt(o.feeUzbr) : null;
    title = parts.length === 1 ? parts[0].title : `Approve ${parts.length} things`;
    body = [
      ...parts.map((p) => [
        parts.length > 1 && h("h2", null, p.title),
        p.lines.length > 0 && facts(p.lines),
        p.unknown && h("p", { class: "warning" }, "We can’t tell what this does. Only approve it if you know and trust the site."),
      ]),
      facts([["Asked by", site], ["Network fee", fee === null ? `Unclear: ${o.feeUzbr}` : fee > 0n ? money(fee, o.denom || "uzbr") : "Free"], o.memo && ["Note", o.memo]].filter(Boolean)),
    ];
  } else if (req.method === "zabra_proveConfidentialTransfer") {
    const w = req.payload.witness ?? {};
    title = "Prepare a private transfer?";
    body = [facts([["Amount", Number.isSafeInteger(w.amount_in) ? money(w.amount_in, w.denom || "uzbr") : "Unclear"], ["Asked by", site]])];
  } else {
    title = "Unknown request";
    body = [facts([["Asked by", site]]), h("p", { class: "warning" }, "We don’t recognize this. Decline unless you know what it is.")];
  }
  return new Promise((resolve) => {
    show(
      h("h1", null, title),
      body.flat(),
      h("div", { class: "stack" }, button(action, "go", () => resolve(true)), button("Decline", "quiet", () => resolve(false))),
      details("Technical details", facts([["Site", req.origin], ["Request", req.method]]), code(JSON.stringify(req.payload, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2))));
  });
}

const answer = createIsolatedWalletHost({
  getKeyring: () => wallet?.keyring ?? null,
  getStarkWasm,
  onReviewRequest: review,
  reply(origin, response) {
    window.opener?.postMessage(response, origin);
    finished = response.ok ? `Done. You can go back to ${siteName(origin)}.` : `Nothing was approved for ${siteName(origin)}.`;
  },
});

let answering = false;
async function answerNext() {
  if (answering || !wallet) return;
  answering = true;
  while (waiting.length) {
    const { data, origin } = waiting.shift();
    await answer(data, origin);
  }
  answering = false;
  home();
}

window.addEventListener("message", (ev) => {
  // Only the window that opened this one may ask, and only in the wallet's own format.
  if (!window.opener || ev.source !== window.opener) return;
  if (ev.data?.channel !== ZABRA_WALLET_CHANNEL || ev.data.kind !== "request") return;
  waiting.push({ data: ev.data, origin: ev.origin });
  if (wallet) void answerNext();
  else start();
});

/* ---------- Screens ---------- */

function unlocked(w) {
  wallet = w;
  if (waiting.length) void answerNext();
  else home();
}

const asker = () => waiting[0] && h("p", { class: "asker" }, `${siteName(waiting[0].origin)} is waiting for your answer.`);

function home() {
  const w = wallet;
  show(
    finished && h("div", { class: "result good" }, h("p", null, finished)),
    h("h1", null, "Your wallet is open"),
    h("p", null, "Keep this window open while you use Zabra. Sites will ask you here before anything happens."),
    h("div", { class: "stack" },
      w.vault.kdf !== "webauthn-prf" && button("Save backup file", "quiet", () => saveBackup(w.vault)),
      button("Lock", "quiet", () => { wallet = null; finished = ""; start(); })),
    details("Technical details", facts([
      ["Address", w.address],
      ["Locked with", w.vault.kdf === "webauthn-prf" ? "Passkey (WebAuthn PRF)" : "Password (PBKDF2, AES-256-GCM)"],
      ["Signatures", "ML-DSA-65"],
      ["Encryption key (ML-KEM-768)", `${w.keyring.kemPublicKeyHex.slice(0, 40)}…`],
    ])));
}

function start() {
  let vault = null;
  try { vault = ZabraEmbeddedWallet.loadStoredVault(); } catch { /* Unreadable: treat as none. */ }
  const out = h("div", { "aria-live": "polite" });
  const passkey = vault?.kdf === "webauthn-prf";
  if (passkey) {
    show(h("h1", null, "Welcome back"), asker(), h("p", null, `Account ${shortAddr(vault.address)}`),
      button("Unlock with your passkey", "go", (e) => attempt(e.currentTarget, out, "Waiting for your passkey…", async () => unlocked(await ZabraEmbeddedWallet.unlockWithPasskey(location.hostname || "localhost"))), { autofocus: true }), out);
    return;
  }
  const pass = h("input", { id: "pass", type: "password", autocomplete: vault ? "current-password" : "new-password", minlength: vault ? null : PASSWORD_MIN, required: true, autofocus: true });
  const btn = h("button", { class: "btn go", type: "submit" }, vault ? "Unlock" : "Create wallet");
  show(
    h("h1", null, vault ? "Welcome back" : "Create your wallet"),
    asker(),
    h("p", null, vault ? `Account ${shortAddr(vault.address)}` : "Choose a password. It locks your wallet on this device, and we can’t reset it for you."),
    h("form", { class: "stack", onsubmit: (e) => {
      e.preventDefault();
      void attempt(btn, out, vault ? "Unlocking…" : "Creating…", async () => {
        const w = vault ? await ZabraEmbeddedWallet.unlockWithPassphrase(pass.value) : await ZabraEmbeddedWallet.createWithPassphrase(pass.value);
        if (vault) unlocked(w); else backup(w);
      });
    } },
      h("div", { class: "field" }, h("label", { for: "pass" }, "Password"), pass, !vault && h("p", { class: "hint" }, `At least ${PASSWORD_MIN} characters`)),
      btn),
    !vault && ZabraEmbeddedWallet.isPasskeySupported() && button("Use a passkey instead", "quiet", (e) => attempt(e.currentTarget, out, "Waiting for your passkey…", async () => unlocked(await ZabraEmbeddedWallet.createWithPasskey(location.hostname || "localhost", "Zabra wallet")))),
    out,
    !vault && details("Restore from a backup file", restoreForm(out)));
}

function restoreForm(out) {
  const file = h("input", { id: "file", type: "file", accept: "application/json,.json", required: true });
  const pass = h("input", { id: "filePass", type: "password", autocomplete: "current-password", required: true });
  const btn = h("button", { class: "btn quiet", type: "submit" }, "Restore");
  return h("form", { class: "stack", onsubmit: (e) => {
    e.preventDefault();
    void attempt(btn, out, "Restoring…", async () => {
      const text = await file.files[0].text();
      try { if (!JSON.parse(text).ciphertextHex) throw new Error(); } catch { throw new Error("That isn’t a Zabra backup file."); }
      unlocked(await ZabraEmbeddedWallet.importVaultJson(text, pass.value));
    });
  } },
    h("div", { class: "field" }, h("label", { for: "file" }, "Backup file"), file),
    h("div", { class: "field" }, h("label", { for: "filePass" }, "Its password"), pass),
    btn);
}

function backup(w) {
  show(h("h1", null, "Save a backup"),
    h("p", null, "Your wallet lives only on this device. If you lose the device or clear your browser, this file and your password are the only way back in."),
    h("div", { class: "stack" },
      button("Save backup file", "go", () => { saveBackup(w.vault); unlocked(w); }, { autofocus: true }),
      button("I’ll do it later", "quiet", () => unlocked(w))));
}

start();
queryTokenFactoryDenoms("/rest").then(learnTokens).catch(() => { /* Unknown tokens show as raw units. */ });
// Tell the site that opened this window that it can send its request now. Carries nothing private.
window.opener?.postMessage({ channel: ZABRA_WALLET_CHANNEL, kind: "ready" }, "*");
