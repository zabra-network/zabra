/*
 * Shared shell for the consumer apps (Pay, Swap, Create, Explorer).
 *
 * One account and one connection serve every page. Moving between apps swaps the
 * <main> element in place, so an unlocked account stays in memory and its keys are
 * never written to disk unencrypted just to survive a page change.
 */
import {
  decodeBech32,
  queryTokenFactoryDenoms,
  ZabraClient,
  ZabraConnectClient,
  ZabraEmbeddedWallet,
} from "/sdk/dist/index.js";
import { about, code, details, facts, friendly, h, learnTokens, saveFile, shortAddr } from "./messages.js";

/* ---------- Settings ---------- */

const host = location.hostname;
const onDevnetApp = host.endsWith(".devnet.zabra.com") && !host.startsWith("play.");
const DEFAULTS = {
  rest: onDevnetApp ? "https://api.devnet.zabra.com" : "/rest",
  faucet: onDevnetApp ? "https://faucet.devnet.zabra.com" : "/faucet",
  relay: onDevnetApp ? "https://relay.devnet.zabra.com" : "/relay",
  chainId: "", // Empty means: ask the network.
  swapContract: "",
  collectionCode: "1",
};
const SETTINGS_KEY = "zabra.settings.v1";
const readSaved = () => {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {}; } catch { return {}; }
};
export const settings = { ...DEFAULTS, apiKey: "" };

async function loadSettings() {
  // network.json is where whoever runs the site points it at their swap and collectible programs.
  const site = await fetch("./network.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const filled = Object.fromEntries(Object.entries(site).filter(([k, v]) => k in DEFAULTS && v !== ""));
  const oldSwap = localStorage.getItem("zabra_amm_addr");
  Object.assign(settings, filled, oldSwap ? { swapContract: oldSwap } : {}, readSaved());
}

/* ---------- Network ---------- */

export const network = { online: null, height: 0, chainId: "", faucet: false, relayer: false, relayerAddress: "" };
export const account = { address: "", kind: "", embedded: null, provider: null, kemPublicKeyHex: "" };
export const balances = new Map();
const listeners = new Set();
const history_ = [];

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const announce = () => listeners.forEach((fn) => fn());

export function log(text, kind = "") {
  history_.unshift({ at: new Date().toLocaleTimeString(), text, kind });
  history_.length = Math.min(history_.length, 100);
}

const base = () => settings.rest.trim().replace(/\/$/, "") || "/rest";

/** GET from the network's public API. */
export async function rest(path) {
  const headers = settings.apiKey ? { "X-Zabra-Api-Key": settings.apiKey } : {};
  const res = await fetch(`${base()}${path}`, { headers });
  if (!res.ok) throw new Error(`Network query failed (${res.status}): ${path} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export function client() {
  const chainId = settings.chainId || network.chainId;
  if (!chainId) throw new Error("Failed to fetch: the network has not answered yet");
  return new ZabraClient({ restUrl: base(), rpcUrl: base(), chainId });
}

/** Checks the address's built-in checksum, so a typo is caught before anything is signed. */
export function checkAddress(text) {
  const s = String(text ?? "").trim();
  try {
    if (!/^zabra1[a-z0-9]{38,70}$/.test(s)) throw new Error();
    decodeBech32(s);
  } catch { throw new Error("That address doesn’t look right. Check it and try again."); }
  return s;
}

export async function refreshTokens() {
  try { learnTokens(await queryTokenFactoryDenoms(base())); } catch { /* Shown as raw units until it loads. */ }
}

export async function refresh() {
  try {
    const { block } = await rest("/cosmos/base/tendermint/v1beta1/blocks/latest");
    Object.assign(network, { online: true, height: Number(block.header.height), chainId: block.header.chain_id });
  } catch (err) {
    if (network.online !== false) log(`Network unreachable: ${err.message}`, "err");
    network.online = false;
  }
  if (network.online && account.address) {
    const who = account.address;
    try {
      const data = await rest(`/cosmos/bank/v1beta1/balances/${who}?pagination.limit=200`);
      if (who === account.address) {
        balances.clear();
        for (const c of data.balances ?? []) balances.set(c.denom, BigInt(c.amount));
      }
    } catch (err) { log(`Balance check failed: ${err.message}`, "err"); }
  }
  paintChrome();
  announce();
}

async function checkFaucet() {
  try {
    const res = await fetch(`${settings.faucet.replace(/\/$/, "")}/health`);
    network.faucet = res.ok && (await res.json()).ok === true;
  } catch { network.faucet = false; }
  announce();
}

async function checkRelayer() {
  try {
    const res = await fetch(`${settings.relay.replace(/\/$/, "")}/health`);
    const data = res.ok ? await res.json() : null;
    network.relayer = Boolean(data?.ok);
    network.relayerAddress = data?.relayerAddress ?? "";
  } catch {
    network.relayer = false;
    network.relayerAddress = "";
  }
  announce();
}

export async function getTestMoney() {
  const res = await fetch(`${settings.faucet.replace(/\/$/, "")}/drip`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: account.address }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    if (res.status === 429) throw new Error("You’ve just had some. Try again in a few minutes.");
    throw new Error(json.error || `Faucet error ${res.status}`);
  }
  log(`Test money added (${json.txhash})`, "ok");
  await refresh();
  return json;
}

/** Sign and send. Resolves once the network has confirmed it. */
export async function submit(msgs, gasLimit = 500_000n) {
  if (!account.address) throw new Cancelled();
  const res = await account.provider.signAndBroadcast(client(), msgs, { gasLimit, feeUzbr: 0n });
  if (res.code !== 0) throw new Error(res.rawLog || `Failed with code ${res.code}`);
  log(`Confirmed ${msgs.map((m) => m.typeUrl.split(".").pop()).join(", ")} (${res.txhash})`, "ok");
  await refresh();
  return res;
}

/* ---------- Wallet window ---------- */

const CHANNEL = "zabra-wallet-v1";

/**
 * The SDK's default transport posts the first request before the new window has loaded,
 * so it is lost. This one waits for the wallet to say it is ready, and reports it when
 * the window is closed without an answer.
 */
function walletWindow(url, origin) {
  let win = null;
  let ready = false;
  let queue = [];
  const handlers = new Set();
  const waiting = new Set();
  const listen = (ev) => {
    if (ev.origin !== origin || ev.source !== win || ev.data?.channel !== CHANNEL) return;
    if (ev.data.kind === "ready") {
      ready = true;
      queue.splice(0).forEach((m) => win.postMessage(m, origin));
      return;
    }
    waiting.delete(ev.data.requestId);
    handlers.forEach((fn) => fn(ev.data, ev.origin));
  };
  window.addEventListener("message", listen);
  const watch = setInterval(() => {
    if (!win?.closed) return;
    for (const requestId of [...waiting]) {
      waiting.delete(requestId);
      const reply = { channel: CHANNEL, kind: "response", requestId, ok: false, error: "The wallet window was closed." };
      handlers.forEach((fn) => fn(reply, origin));
    }
  }, 400);
  const open = () => {
    ready = false;
    queue = [];
    win = window.open(url, "zabra-wallet", "popup=yes,width=440,height=720");
    if (!win) throw new Error("Wallet popup was blocked by the browser");
  };
  open();
  return {
    send(msg) {
      if (win.closed) open();
      waiting.add(msg.requestId);
      if (ready) win.postMessage(msg, origin);
      else queue.push(msg);
      win.focus();
    },
    onMessage(fn) {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
    close() {
      clearInterval(watch);
      window.removeEventListener("message", listen);
      if (win && !win.closed) win.close();
    },
  };
}

async function connectWindow() {
  const walletUrl = host.endsWith("zabra.com") ? "https://wallet.zabra.com/wallet.html" : new URL("./wallet.html", location.href).href;
  const c = new ZabraConnectClient({
    walletUrl,
    timeoutMs: 600_000,
    transportFactory: (url, origin) => walletWindow(url, origin),
  });
  try {
    const s = await c.connect();
    useAccount({ address: s.address, kind: "window", provider: c, embedded: null, kemPublicKeyHex: s.kemPublicKeyHex });
  } catch (err) {
    c.disconnect();
    throw err;
  }
}

/* ---------- Account ---------- */

export class Cancelled extends Error {
  constructor() { super("Cancelled"); this.name = "Cancelled"; }
}

function useAccount(next) {
  Object.assign(account, next);
  window.zabra = next.provider ?? undefined;
  balances.clear();
  if (next.address) log(`Signed in as ${next.address}`, "ok");
  void refresh();
}

const useEmbedded = (w) =>
  useAccount({ address: w.address, kind: "page", provider: w.toWindowProvider(), embedded: w, kemPublicKeyHex: w.keyring.kemPublicKeyHex });

function signOut() {
  if (account.kind === "window") account.provider.disconnect();
  useAccount({ address: "", kind: "", provider: null, embedded: null, kemPublicKeyHex: "" });
}

/* ---------- Sheets ---------- */

/** Opens a dialog. `build(close)` returns its contents; the promise resolves with close(value). */
export function sheet(title, build) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "sheet", "aria-label": title });
    let result;
    const close = (value) => { result = value; dlg.close(); };
    const paint = (heading, nodes) =>
      dlg.replaceChildren(
        h("div", { class: "sheet-head" },
          h("h2", null, heading),
          h("button", { class: "x", type: "button", "aria-label": "Close", onclick: () => close() }, "Close")),
        ...[nodes].flat(),
      );
    paint(title, build(close, paint));
    dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector("[autofocus]")?.focus();
  });
}

/** Last look before something that can't be undone. */
export function confirmSheet({ title, lines = [], note, action, danger }) {
  return sheet(title, (close) => [
    lines.length > 0 && facts(lines),
    note && h("p", { class: "note" }, note),
    h("div", { class: "stack" },
      h("button", { class: `btn ${danger ? "danger" : "go"}`, type: "button", autofocus: true, onclick: () => close(true) }, action),
      h("button", { class: "btn quiet", type: "button", onclick: () => close(false) }, "Go back")),
  ].filter(Boolean));
}

export function errorLine(err) {
  const text = friendly(err);
  const raw = String(err?.message ?? err);
  return h("div", { class: "result bad" }, h("p", null, text), raw !== text && details("Technical details", code(raw)));
}

/** Runs an action from a button: shows progress, then the outcome, in `out`. */
export async function run(button, out, busy, fn) {
  if (button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busy;
  out?.replaceChildren();
  try {
    const node = await fn();
    if (node) out?.replaceChildren(node);
  } catch (err) {
    if (!(err instanceof Cancelled)) {
      log(String(err?.message ?? err), "err");
      out?.replaceChildren(errorLine(err));
    }
  } finally {
    button.disabled = false;
    if (button.textContent === busy) button.textContent = label;
  }
}

export function success(text, res, ...extra) {
  return h("div", { class: "result good" },
    h("p", null, text),
    ...extra,
    res?.txhash && details("Technical details",
      facts([["Transaction", res.txhash], res.height && ["Block", res.height]].filter(Boolean)),
      h("a", { href: `./explorer.html?q=${res.txhash}`, "data-app": true }, "Open in Explorer")));
}

export function field(label, input, hint) {
  const id = input.id || `f${Math.random().toString(36).slice(2, 8)}`;
  input.id = id;
  return h("div", { class: "field" }, h("label", { for: id }, label), input, hint && h("p", { class: "hint" }, hint));
}

/* ---------- Signing in ---------- */

const PASSWORD_MIN = 8;
const storedVault = () => { try { return ZabraEmbeddedWallet.loadStoredVault(); } catch { return null; } };

/** Resolves true once someone is signed in. */
export async function signIn() {
  if (account.address) return true;
  await sheet("", (close, paint) => {
    const out = h("div", { "aria-live": "polite" });
    const done = (w) => { useEmbedded(w); close(true); };

    const otherWays = (...extra) =>
      details("Other ways to sign in",
        h("div", { class: "stack" },
          h("button", { class: "btn quiet", type: "button", onclick: (e) => run(e.currentTarget, out, "Waiting for the wallet window…", async () => { await connectWindow(); close(true); }) }, "Use the separate wallet window"),
          h("p", { class: "hint" }, "Your keys stay in their own window, and you approve each action there."),
          h("button", { class: "btn quiet", type: "button", onclick: restore }, "Restore from a backup file"),
          ...extra));

    function restore() {
      const file = h("input", { type: "file", accept: "application/json,.json", required: true });
      const pass = h("input", { type: "password", autocomplete: "current-password", required: true });
      const btn = h("button", { class: "btn go", type: "submit" }, "Restore");
      paint("Restore your account", [
        h("form", { class: "stack", onsubmit: (e) => {
          e.preventDefault();
          run(btn, out, "Restoring…", async () => {
            const text = await file.files[0].text();
            const current = storedVault();
            let address;
            try { address = JSON.parse(text).address; } catch { throw new Error("That isn’t a Zabra backup file."); }
            if (current && current.address !== address) {
              throw new Error("This device already holds another account. Save its backup and remove it first.");
            }
            done(await ZabraEmbeddedWallet.importVaultJson(text, pass.value));
          });
        } },
          field("Backup file", file),
          field("Its password", pass),
          btn),
        out,
        h("button", { class: "link", type: "button", onclick: start }, "Back"),
      ]);
    }

    function replace(vault) {
      paint("Remove this account?", [
        h("p", null, `This takes ${shortAddr(vault.address)} off this device. Without its backup file, nobody can get its money back, including us.`),
        h("div", { class: "stack" },
          h("button", { class: "btn go", type: "button", onclick: () => saveFile(`zabra-backup-${vault.address.slice(-6)}.json`, JSON.stringify(vault, null, 2)) }, "Save a backup first"),
          h("button", { class: "btn danger", type: "button", onclick: () => { localStorage.removeItem("zabra.embedded.vault.v1"); log(`Removed ${vault.address} from this device`); start(); } }, "Remove it from this device"),
          h("button", { class: "btn quiet", type: "button", onclick: start }, "Go back")),
      ]);
    }

    function welcomeBack(vault) {
      const removal = h("button", { class: "btn quiet", type: "button", onclick: () => replace(vault) }, "Use a different account");
      if (vault.kdf === "webauthn-prf") {
        paint("Welcome back", [
          h("p", null, `Account ${shortAddr(vault.address)}`),
          h("button", { class: "btn go", type: "button", autofocus: true, onclick: (e) => run(e.currentTarget, out, "Waiting for your passkey…", async () => done(await ZabraEmbeddedWallet.unlockWithPasskey(host || "localhost"))) }, "Unlock with your passkey"),
          out, otherWays(removal)]);
        return;
      }
      const pass = h("input", { type: "password", autocomplete: "current-password", required: true, autofocus: true });
      const btn = h("button", { class: "btn go", type: "submit" }, "Unlock");
      paint("Welcome back", [
        h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); run(btn, out, "Unlocking…", async () => done(await ZabraEmbeddedWallet.unlockWithPassphrase(pass.value))); } },
          h("p", null, `Account ${shortAddr(vault.address)}`),
          field("Password", pass),
          btn),
        out, otherWays(removal)]);
      pass.focus();
    }

    function backup(w) {
      paint("Save a backup", [
        h("p", null, "Your account lives only on this device. If you lose the device or clear your browser, this file and your password are the only way back in."),
        h("div", { class: "stack" },
          h("button", { class: "btn go", type: "button", autofocus: true, onclick: () => { saveFile(`zabra-backup-${w.address.slice(-6)}.json`, w.exportVaultJson()); close(true); } }, "Save backup file"),
          h("button", { class: "btn quiet", type: "button", onclick: () => close(true) }, "I’ll do it later")),
      ]);
    }

    function create() {
      const pass = h("input", { type: "password", autocomplete: "new-password", minlength: PASSWORD_MIN, required: true, autofocus: true });
      const btn = h("button", { class: "btn go", type: "submit" }, "Create account");
      const made = (w) => { useEmbedded(w); backup(w); };
      paint("Create your account", [
        h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); run(btn, out, "Creating…", async () => made(await ZabraEmbeddedWallet.createWithPassphrase(pass.value))); } },
          h("p", null, "Choose a password. It locks your account on this device, and we can’t reset it for you."),
          field("Password", pass, `At least ${PASSWORD_MIN} characters`),
          btn),
        ZabraEmbeddedWallet.isPasskeySupported() &&
          h("button", { class: "btn quiet", type: "button", onclick: (e) => run(e.currentTarget, out, "Waiting for your passkey…", async () => {
            const w = await ZabraEmbeddedWallet.createWithPasskey(host || "localhost", "Zabra account");
            useEmbedded(w);
            close(true);
          }) }, "Use a passkey instead"),
        out, otherWays()].filter(Boolean));
      pass.focus();
    }

    function start() {
      out.replaceChildren();
      const vault = storedVault();
      if (vault) welcomeBack(vault);
      else create();
    }
    queueMicrotask(start);
    return [];
  });
  return Boolean(account.address);
}

export function openAccount() {
  if (!account.address) return signIn();
  return sheet("Your account", (close) => {
    const list = [...balances].map(([d, amt]) => h("li", null, about(amt, d)));
    const copied = h("button", { class: "btn quiet", type: "button", onclick: () => copy(account.address, "Address copied") }, "Copy address");
    return [
      list.length ? h("ul", { class: "holdings" }, list) : h("p", null, "No money yet."),
      h("div", { class: "stack" },
        copied,
        account.embedded && account.embedded.vault.kdf !== "webauthn-prf" &&
          h("button", { class: "btn quiet", type: "button", onclick: () => saveFile(`zabra-backup-${account.address.slice(-6)}.json`, account.embedded.exportVaultJson()) }, "Save backup file"),
        h("button", { class: "btn quiet", type: "button", onclick: () => { signOut(); close(); } }, "Sign out")),
      details("Technical details", facts([
        ["Address", account.address],
        ["Keys held in", account.kind === "window" ? "Separate wallet window" : "This page"],
        account.embedded && ["Locked with", account.embedded.vault.kdf === "webauthn-prf" ? "Passkey (WebAuthn PRF)" : "Password (PBKDF2, AES-256-GCM)"],
        ["Signatures", "ML-DSA-65"],
        ["Encryption key (ML-KEM-768)", `${account.kemPublicKeyHex.slice(0, 40)}…`],
      ].filter(Boolean))),
    ];
  });
}

function openSettings() {
  return sheet("Network settings", (close) => {
    const make = (key, placeholder = "") => h("input", { name: key, value: settings[key], placeholder, autocomplete: "off", spellcheck: "false", class: "mono" });
    const inputs = {
      rest: make("rest"),
      faucet: make("faucet"),
      chainId: make("chainId", network.chainId || "Automatic"),
      swapContract: make("swapContract", "zabra1…"),
      collectionCode: make("collectionCode"),
      apiKey: make("apiKey", "Optional"),
    };
    return [
      h("p", null, "For developers. The defaults work for everyone else."),
      h("form", { class: "stack", onsubmit: (e) => {
        e.preventDefault();
        const { apiKey, ...kept } = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()]));
        for (const k of ["rest", "faucet", "collectionCode"]) kept[k] ||= DEFAULTS[k];
        Object.assign(settings, kept, { apiKey });
        localStorage.removeItem("zabra_amm_addr");
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(Object.fromEntries(Object.entries(kept).filter(([k, v]) => v !== DEFAULTS[k]))));
        close();
        void connect().then(mountPage);
      } },
        field("Network address (REST)", inputs.rest),
        field("Test money address (faucet)", inputs.faucet),
        field("Chain ID", inputs.chainId, "Leave empty to ask the network."),
        field("Swap program", inputs.swapContract),
        field("Collectibles program (code ID)", inputs.collectionCode),
        field("API key", inputs.apiKey, "Kept until you close this page."),
        h("button", { class: "btn go", type: "submit" }, "Save"),
        h("button", { class: "btn quiet", type: "button", onclick: () => {
          localStorage.removeItem(SETTINGS_KEY);
          localStorage.removeItem("zabra_amm_addr");
          Object.assign(settings, DEFAULTS, { apiKey: "" });
          close();
          void loadSettings().then(connect).then(mountPage);
        } }, "Reset to defaults")),
      details("Activity log", code(history_.map((e) => `${e.at}  ${e.text}`).join("\n") || "Nothing yet.")),
    ];
  });
}

/* ---------- Chrome ---------- */

let toastTimer;
export function toast(text) {
  let el = document.querySelector(".toast");
  if (!el) document.body.append((el = h("div", { class: "toast", role: "status" })));
  el.textContent = text;
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
}

export async function copy(text, message = "Copied") {
  try { await navigator.clipboard.writeText(text); toast(message); }
  catch { toast("Couldn’t copy. Select the text instead."); }
}

function paintChrome() {
  const btn = document.getElementById("accountBtn");
  btn.textContent = account.address ? shortAddr(account.address) : "Sign in";
  const test = /local|devnet|testnet/i.test(network.chainId);
  document.getElementById("netStatus").textContent =
    network.online === null ? "Connecting…"
      : network.online ? (test ? "Test network. Nothing here has real value." : "Connected.")
        : "Can’t reach the network. Retrying…";
}

/** Wires up role="tab" buttons inside `root`. Panels are matched by id; the hash remembers the choice. */
export function tabs(root, onShow) {
  const list = [...root.querySelectorAll('[role="tab"]')];
  const show = (tab, focus) => {
    for (const t of list) {
      const on = t === tab;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      root.querySelector(`#${t.getAttribute("aria-controls")}`).hidden = !on;
    }
    if (focus) tab.focus();
    onShow?.(tab.dataset.tab);
  };
  list.forEach((t, i) => {
    t.addEventListener("click", () => { history.replaceState(null, "", `#${t.dataset.tab}`); show(t); });
    t.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) { e.preventDefault(); show(list[(i + step + list.length) % list.length], true); }
    });
  });
  const pick = (name) => show(list.find((t) => t.dataset.tab === name) ?? list[0]);
  pick(location.hash.slice(1));
  return pick;
}

/* ---------- Moving between apps ---------- */

let unmount = null;

async function mountPage() {
  unmount?.();
  unmount = null;
  const main = document.querySelector("main[data-module]");
  const mod = await import(main.dataset.module);
  if (main.isConnected) unmount = mod.mount(main) ?? null;
}

async function go(url, push = true) {
  let doc;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    doc = new DOMParser().parseFromString(await res.text(), "text/html");
  } catch { location.href = url; return; }
  const next = doc.querySelector("main[data-module]");
  if (!next) { location.href = url; return; }
  if (push) history.pushState(null, "", url);
  here = location.pathname + location.search;
  document.title = doc.title;
  document.querySelector("main").replaceWith(document.adoptNode(next));
  markNav();
  document.querySelectorAll("dialog.sheet").forEach((d) => d.close());
  window.scrollTo(0, 0);
  next.setAttribute("tabindex", "-1");
  next.focus({ preventScroll: true });
  await mountPage();
}

function markNav() {
  const here = document.querySelector("main").dataset.page;
  document.querySelectorAll(".app-nav a").forEach((a) => {
    if (a.dataset.app === here) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-app]");
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  void go(a.href);
});
let here = location.pathname + location.search;
window.addEventListener("popstate", () => {
  const now = location.pathname + location.search;
  if (now !== here) void go(location.href, false);
});

/* ---------- Start ---------- */

async function connect() {
  await Promise.all([refresh(), refreshTokens()]);
  announce();
  void checkFaucet();
  void checkRelayer();
}

document.getElementById("accountBtn").addEventListener("click", () => void openAccount());
document.getElementById("settingsBtn").addEventListener("click", () => void openSettings());
markNav();

// A plain function rather than top-level await: the page modules import this file, so
// awaiting them while it is still loading would leave both waiting on each other.
void (async () => {
  await loadSettings();
  await mountPage();
  await connect();
  setInterval(() => { if (!document.hidden) void refresh(); }, 6000);
  setInterval(() => { if (!document.hidden) void checkFaucet(); }, 60_000);
  setInterval(() => { if (!document.hidden) void checkRelayer(); }, 60_000);
})();
