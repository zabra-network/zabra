/*
 * Plain-language helpers shared by the apps, the explorer and the wallet window:
 * amounts, token names, and a readable description of any network message.
 */

export const NATIVE = {
  uzbr: { symbol: "ZBR", name: "Zabra", decimals: 6 },
  uusdc: { symbol: "USDC", name: "Test dollars", decimals: 6 },
};

const registry = new Map();

/** Remember what the network says about community-made tokens. */
export function learnTokens(list) {
  for (const t of list) {
    registry.set(t.denom, {
      symbol: t.symbol || t.subdenom,
      name: t.name || t.symbol || t.subdenom,
      decimals: Number(t.decimals ?? 6),
      creator: t.creator,
      admin: t.admin,
      raw: t,
    });
  }
}

/** `known` is false when the network has no record, so callers must show raw units. */
export function token(denom) {
  if (NATIVE[denom]) return { ...NATIVE[denom], denom, official: true, known: true };
  const t = registry.get(denom);
  if (!t) return { symbol: denom, name: denom, decimals: 0, denom, official: false, known: false };
  // Anyone can name a token "USDC". Say so when a community token borrows an official name.
  const copycat = Object.values(NATIVE).some((n) => n.symbol.toLowerCase() === t.symbol.trim().toLowerCase());
  return { ...t, symbol: copycat ? `${t.symbol} (unofficial)` : t.symbol, denom, official: false, known: true };
}

/** "12.5" -> 12500000n. Throws a readable error for anything that isn't a plain amount. */
export function toUnits(text, decimals) {
  const s = String(text ?? "").trim().replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) throw new Error("Enter an amount, like 25 or 25.50.");
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) {
    throw new Error(decimals ? `Use at most ${decimals} decimal places.` : "Use a whole number.");
  }
  return BigInt((whole || "0") + frac.padEnd(decimals, "0"));
}

export function fromUnits(units, decimals, { grouped = true, min = 2 } = {}) {
  const n = BigInt(units ?? 0);
  const digits = (n < 0n ? -n : n).toString().padStart(decimals + 1, "0");
  const cut = digits.length - decimals;
  let whole = digits.slice(0, cut);
  if (grouped) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = digits.slice(cut).replace(/0+$/, "").padEnd(Math.min(min, decimals), "0");
  return `${n < 0n ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export function money(units, denom) {
  const t = token(denom);
  if (!t.known) return `${fromUnits(units, 0)} units of ${denom}`;
  return `${fromUnits(units, t.decimals)} ${t.symbol}`;
}

/** Rounded to cents for reading at a glance. Use money() wherever someone is about to agree to an amount. */
export function about(units, denom, { symbol = true } = {}) {
  const t = token(denom);
  if (!t.known) return money(units, denom);
  let n = BigInt(units ?? 0);
  const one = 10n ** BigInt(t.decimals);
  if (n >= one && t.decimals > 2) {
    const step = 10n ** BigInt(t.decimals - 2);
    n = ((n + step / 2n) / step) * step;
  }
  return `${fromUnits(n, t.decimals)}${symbol ? ` ${t.symbol}` : ""}`;
}

export function shortAddr(a) {
  return a && a.length > 18 ? `${a.slice(0, 9)}…${a.slice(-5)}` : a || "";
}

const coins = (list) => (list ?? []).map((c) => money(c.amount, c.denom)).join(" and ") || "Nothing";

function describeProgram(v, trusted) {
  const action = v.msg && typeof v.msg === "object" ? Object.keys(v.msg)[0] : "unknown";
  const args = v.msg?.[action] ?? {};
  const isSwap = trusted.swapContract && v.contract === trusted.swapContract;
  if (isSwap) {
    if (action === "swap") return { title: `Swap ${coins(v.funds)}`, lines: [["You give", coins(v.funds)]] };
    if (action === "create_pool") return { title: "Start a market", lines: [["You put in", coins(v.funds)]] };
    if (action === "add_liquidity") return { title: "Add to a market", lines: [["You put in", coins(v.funds)]] };
    if (action === "remove_liquidity") return { title: "Take money out of a market", lines: [] };
  }
  // The program is not one we know, so never dress its request up as something friendlier than it is.
  const lines = [["You send it", coins(v.funds)], ["Program", v.contract], ["Action", action.replace(/_/g, " ")]];
  if (args.token_id != null) lines.push(["Item", String(args.token_id)]);
  if (args.recipient || args.owner) lines.push(["Goes to", args.recipient || args.owner]);
  return { title: `Run a program: ${action.replace(/_/g, " ")}`, lines };
}

/**
 * Accepts the SDK shape ({typeUrl, value}) and the network shape ({"@type", ...}).
 * Returns { title, lines: [[label, value]], unknown }.
 */
export function describe(m, trusted = {}) {
  const type = m.typeUrl ?? m["@type"] ?? "";
  const v = m.value ?? m;
  switch (type.split("/").pop()) {
    case "zabra.settlement.v1.MsgSettle":
      return { title: `Commercial settlement: ${money(v.amount_uzbr, v.denom || "uzbr")}`, lines: [["To", v.recipient], ["Settlement fee", "Taken out of this amount (0.5% default)"]] };
    case "cosmos.bank.v1beta1.MsgSend":
      return { title: `Send ${coins(v.amount)}`, lines: [["To", v.to_address]] };
    case "zabra.confidential.v1.MsgShield":
      return { title: `Make ${money(v.amount_uzbr, v.denom || "uzbr")} private`, lines: [] };
    case "zabra.confidential.v1.MsgConfidentialTransfer":
      return { title: "Private transfer", lines: [["Amount", "Hidden"], ["Currency", token(v.denom || "uzbr").symbol]] };
    case "zabra.confidential.v1.MsgUnshield":
      return { title: `Make ${money(v.amount_uzbr, v.denom || "uzbr")} public`, lines: [["To", v.recipient]] };
    case "zabra.kya.v1.MsgRegisterPrincipal":
      return { title: `Claim the username @${v.handle}`, lines: [] };
    case "zabra.kya.v1.MsgRegisterAgent":
      return {
        title: `Let the agent “${v.label}” spend for you`,
        lines: [
          ["Agent", v.agent_address],
          ["Per payment", `Up to ${money(v.max_per_tx_uzbr, "uzbr")}`],
          ["Per day", `Up to ${money(v.daily_spend_limit_uzbr, "uzbr")}`],
          ...(v.denom_limits ?? []).flatMap((d) => [
            ["Per payment", `Up to ${money(d.max_per_tx, d.denom)}`],
            ["Per day", `Up to ${money(d.daily_spend_limit, d.denom)}`],
          ]),
        ],
      };
    case "zabra.kya.v1.MsgSetAgentDenomLimit":
      return {
        title: "Set an agent’s spending limit",
        lines: [
          ["Agent", v.agent_address],
          ["Per payment", `Up to ${money(v.max_per_tx, v.denom)}`],
          ["Per day", `Up to ${money(v.daily_spend_limit, v.denom)}`],
        ],
      };
    case "zabra.kya.v1.MsgRevokeAgent":
      return { title: "Stop an agent", lines: [["Agent", v.agent_address]] };
    case "zabra.tokenfactory.v1.MsgCreateDenom":
      return {
        title: `Create the token ${v.symbol}`,
        lines: [["Name", v.name], ["Amount", fromUnits(v.initial_supply || 0, Number(v.decimals ?? 6))]],
      };
    case "zabra.tokenfactory.v1.MsgMint":
      return { title: `Make ${money(v.amount, v.denom)} more`, lines: [["To", v.recipient]] };
    case "zabra.tokenfactory.v1.MsgBurn":
      return { title: `Destroy ${money(v.amount, v.denom)}`, lines: [] };
    case "zabra.tokenfactory.v1.MsgChangeAdmin":
      return v.new_admin
        ? { title: `Hand over control of ${token(v.denom).symbol}`, lines: [["To", v.new_admin]] }
        : { title: `Give up control of ${token(v.denom).symbol} for good`, lines: [] };
    case "cosmwasm.wasm.v1.MsgExecuteContract":
      return describeProgram(v, trusted);
    case "cosmwasm.wasm.v1.MsgInstantiateContract":
      return {
        title: `Set up “${v.label}”`,
        lines: [["Program", `#${v.code_id}`], ["You send it", coins(v.funds)]],
      };
    default:
      return { title: type.split(".").pop() || "Unknown request", lines: [["Type", type]], unknown: true };
  }
}

const PAST = {
  Pay: "Sent", Send: "Sent", Make: "Made", Swap: "Swapped", Start: "Started", Add: "Added", Take: "Took", Create: "Created",
  Destroy: "Destroyed", Give: "Gave", Hand: "Handed", Claim: "Claimed", Stop: "Stopped", Run: "Ran",
};
/** "Swap 5 USDC" -> "Swapped 5 USDC", for things that already happened. */
export const past = (title) => title.replace(/^\w+/, (w) => PAST[w] ?? w);

/** Small DOM builder. Text always goes in as text, never as markup. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(2).filter((k) => k != null && k !== false && k !== ""));
  return el;
}

export function facts(lines) {
  return h("dl", { class: "facts" }, lines.map(([k, v]) => h("div", null, h("dt", null, k), h("dd", null, v))));
}

/** The one place technical detail lives: closed until someone asks for it. */
export function details(label, ...body) {
  return h("details", { class: "more" }, h("summary", null, label), h("div", { class: "more-body" }, body));
}

export const code = (value) => h("pre", { class: "code" }, typeof value === "string" ? value : JSON.stringify(value, null, 2));

export function saveFile(name, text) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Turn network and browser errors into something a person can act on. */
export function friendly(err) {
  const raw = String(err?.message ?? err);
  const rules = [
    [/insufficient funds|smaller than/i, "You don’t have enough for this."],
    [/user rejected/i, "You declined this in the wallet window."],
    [/popup was blocked/i, "Your browser blocked the wallet window. Allow pop-ups for this site and try again."],
    [/OperationError|operation-specific reason|decrypt/i, "That password doesn’t match this account."],
    [/\(404\).*accounts/i, "This account is empty. Get some test money first."],
    [/PRF|WebAuthn|passkey/i, "This device can’t protect an account with a passkey here. Use a password instead."],
    [/Failed to fetch|NetworkError|Load failed|\(50[234]\)|Proxy error/i, "Can’t reach the network right now. Try again in a moment."],
    [/timed out waiting/i, "The network is taking longer than usual. Check your activity before trying again."],
    [/request timed out/i, "The wallet window didn’t answer in time."],
    [/decoding bech32|invalid bech32|invalid address/i, "That address doesn’t look right. Check it and try again."],
    [/handle already registered/i, "That username is taken. Try another."],
    [/principal already registered/i, "You already have a username."],
    [/handle .* must match|invalid handle/i, "Usernames are 3 to 24 characters: lowercase letters, numbers, - and _."],
    [/denom already exists/i, "You already have a token with that short name. Change the symbol."],
    [/pool already exists/i, "There’s already a market for this pair. Add to it instead."],
    [/exceeds token max_supply/i, "That’s more than this token’s limit allows."],
    [/permanently renounced/i, "Nobody can change this token any more."],
    [/SlippageExceeded|slippage|min_amount/i, "The price moved while you were deciding. Check the new amount and try again."],
    [/OutflowLimit|outflow/i, "Too much private money is moving at once. The network has a safety limit, so try again later."],
    [/pool paused/i, "Private money is paused on this network right now."],
    [/nullifier/i, "This private money was already used."],
    [/unauthorized/i, "Only the owner can do that."],
    [/token_?id.*exist|AlreadyMinted|DuplicateToken/i, "That number is already used in this collection."],
  ];
  return rules.find(([re]) => re.test(`${err?.name ?? ""} ${raw}`))?.[1] ?? raw;
}
