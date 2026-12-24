/* Explorer: look something up in plain words, with the full record one click below. */
import { network, onChange, rest, run, settings } from "./app-shell.js";
import { code, describe, details, facts, fromUnits, h, money, past, shortAddr, token } from "./messages.js";

const ago = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return "just now";
  const [n, unit] = s < 3600 ? [s / 60, "minute"] : s < 86400 ? [s / 3600, "hour"] : [s / 86400, "day"];
  const v = Math.floor(n);
  return `${v} ${unit}${v === 1 ? "" : "s"} ago`;
};
const when = (iso) => `${new Date(iso).toLocaleString()} (${ago(iso)})`;
const table = (heads, rows, none) => rows.length
  ? h("div", { class: "scroll", tabindex: "0", role: "region", "aria-label": "Table" }, h("table", null,
    h("thead", null, h("tr", null, heads.map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", null, rows.map((r) => h("tr", null, r.map((c) => h("td", null, c)))))))
  : h("p", null, none);

export function mount(root) {
  const $ = (id) => root.querySelector(`#${id}`);
  let seen = 0;

  const lookupLink = (q, text) => h("button", { class: "link", type: "button", onclick: () => search(q) }, text);

  function txCard(r, body, raw) {
    const ok = Number(r.code) === 0;
    const parts = (body?.messages ?? []).map((m) => ({ ...describe(m, settings), from: m.payer ?? m.from_address ?? m.sender ?? m.creator ?? m.principal }));
    return h("article", { class: "found" },
      h("p", { class: `state ${ok ? "ok" : "bad"}` }, ok ? "Completed" : "Failed. No money moved."),
      parts.map((p) => [h("h2", null, ok ? past(p.title) : p.title), facts([
        p.from && ["From", lookupLink(p.from, p.from)],
        ...p.lines.map(([k, v]) => [k, /^zabra1/.test(v) ? lookupLink(v, v) : v]),
      ].filter(Boolean))]),
      facts([["When", when(r.timestamp)], ["Block", lookupLink(r.height, Number(r.height).toLocaleString())]]),
      details("Technical details", facts([["Transaction", r.txhash], ["Gas used", `${r.gas_used} of ${r.gas_wanted}`]]), r.raw_log && code(r.raw_log), code(raw)));
  }

  async function find(q) {
    if (/^\d+$/.test(q)) {
      const data = await rest(`/cosmos/base/tendermint/v1beta1/blocks/${q}`).catch((err) => {
        throw /\((400|404|500)\)/.test(err.message) ? new Error(`There’s no block ${q} on this network yet.`) : err;
      });
      const hdr = data.block.header;
      const n = data.block.data?.txs?.length ?? 0;
      const txs = n ? await rest(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`tx.height=${q}`)}&limit=20`).catch(() => ({})) : {};
      return h("article", { class: "found" },
        h("h2", null, `Block ${Number(hdr.height).toLocaleString()}`),
        facts([["When", when(hdr.time)], ["Contains", n === 1 ? "1 transaction" : `${n} transactions`]]),
        (txs.tx_responses ?? []).length > 0 && h("ul", { class: "rows" }, txs.tx_responses.map(txRow)),
        details("Technical details", facts([["Hash", data.block_id.hash], ["Proposed by", hdr.proposer_address], ["Network", hdr.chain_id]]), code(hdr)));
    }
    if (/^(0x)?[0-9a-f]{64}$/i.test(q)) {
      const data = await rest(`/cosmos/tx/v1beta1/txs/${q.replace(/^0x/i, "").toUpperCase()}`).catch((err) => {
        throw /\((400|404)\)/.test(err.message) ? new Error("We can’t find a payment with that ID on this network.") : err;
      });
      return txCard(data.tx_response, data.tx?.body, data.tx_response);
    }
    let address = q;
    if (!q.startsWith("zabra1")) {
      const handle = q.replace(/^@/, "").toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{2,23}$/.test(handle)) throw new Error("Enter a payment ID, an address, a @username or a block number.");
      const p = await rest(`/zabra/kya/v1/handles/${encodeURIComponent(handle)}`).catch((err) => {
        throw /\((400|404|500)\)/.test(err.message) ? new Error(`Nobody has the username @${handle}.`) : err;
      });
      address = p.principal.address;
    }
    const path = encodeURIComponent(address);
    const get = (p) => rest(p).catch(() => null);
    const [bal, acc, who, agent, sent] = await Promise.all([
      rest(`/cosmos/bank/v1beta1/balances/${path}`),
      get(`/cosmos/auth/v1beta1/accounts/${path}`),
      get(`/zabra/kya/v1/principals/${path}`),
      get(`/zabra/kya/v1/agents/${path}`),
      get(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`message.sender='${address}'`)}&order_by=ORDER_BY_DESC&limit=6`),
    ]);
    const a = agent?.agent;
    return h("article", { class: "found" },
      h("h2", null, who?.principal?.handle ? `@${who.principal.handle}` : a ? `Agent: ${a.label}` : "Account"),
      facts([
        ["Address", address],
        ["Balance", (bal.balances ?? []).map((c) => money(c.amount, c.denom)).join(", ") || "Empty"],
        a && ["Spends for", lookupLink(a.principal, a.principal)],
        a && ["Status", a.active ? "Active" : "Stopped"],
      ].filter(Boolean)),
      (sent?.tx_responses ?? []).length > 0 && [h("h3", null, "Latest from this account"), h("ul", { class: "rows" }, sent.tx_responses.map(txRow))],
      details("Technical details", code({ account: acc?.account ?? null, identity: who?.principal ?? null, agent: a ?? null })));
  }

  function txRow(t) {
    const first = t.tx?.body?.messages?.[0] ?? {};
    const more = (t.tx?.body?.messages?.length ?? 1) - 1;
    return h("li", null, h("button", { class: "row", type: "button", onclick: () => search(t.txhash) },
      h("span", null, `${Number(t.code) ? "Failed: " : ""}${(Number(t.code) ? String : past)(describe(first, settings).title)}${more > 0 ? ` and ${more} more` : ""}`),
      h("time", { datetime: t.timestamp }, ago(t.timestamp))));
  }

  function search(q, push = true) {
    $("searchInput").value = q;
    const term = q.trim();
    if (!term) return;
    if (push) history.replaceState(null, "", `?q=${encodeURIComponent(term)}`);
    void run($("btnSearch"), $("searchResult"), "Searching…", () => find(term))
      .then(() => { if (push) $("searchResult").scrollIntoView({ block: "nearest" }); });
  }
  $("searchForm").addEventListener("submit", (e) => { e.preventDefault(); search($("searchInput").value); });

  /* ----- Network ----- */

  async function loadLatest() {
    try {
      const data = await rest("/cosmos/tx/v1beta1/txs?query=tx.height%3E0&order_by=ORDER_BY_DESC&limit=8");
      if (!root.isConnected) return;
      const list = data.tx_responses ?? [];
      $("latest").replaceChildren(...(list.length ? list.map(txRow) : [h("li", { class: "quiet-row" }, "Nothing has happened on this network yet.")]));
    } catch { $("latest").replaceChildren(h("li", { class: "quiet-row" }, "Can’t load activity right now.")); }
  }

  async function loadPools() {
    try {
      const { audits = [] } = await rest("/zabra/confidential/v1/audits");
      if (!root.isConnected) return;
      const ok = (a) => a.supply_audit?.conservation_ok !== false && a.supply_audit?.turnstile_ok !== false;
      const paused = audits.some((a) => a.pool_state?.paused);
      $("hPrivate").textContent = !audits.length ? "None yet" : !audits.every(ok) ? "Needs attention" : paused ? "Paused" : "Fully backed";
      $("hPrivate").className = audits.every(ok) && !paused ? "" : "bad";
      $("dPools").replaceChildren(
        h("p", null, "Nobody can see who owns private money, but anyone can check that every unit is really there. The network does this on every block."),
        table(["Currency", "Went private", "Came back", "Held now", "Adds up", "Backed", "Status", "Asset ID"], audits.map((a) => {
          const d = a.pool_state.denom || "uzbr";
          return [token(d).symbol, ...[a.pool_state.total_shielded_uzbr, a.pool_state.total_unshielded_uzbr, a.live_pool_balance_uzbr].map((n) => fromUnits(n, token(d).decimals)),
            a.supply_audit?.conservation_ok !== false ? "Yes" : "No", a.supply_audit?.turnstile_ok !== false ? "Yes" : "No", a.pool_state.paused ? "Paused" : "Open", a.pool_state.asset_id ?? "–"];
        }), "No private pools yet."));
    } catch { $("hPrivate").textContent = "Unknown"; }
  }

  const amount = (n, d) => fromUnits(n, token(d).known ? token(d).decimals : 0);
  const loaders = {
    dFees: async () => {
      const { stats = [] } = await rest("/zabra/settlement/v1/denom-stats");
      return table(["Currency", "Paid in total", "To stakers", "To the shared fund", "Removed for good", "Set aside to buy ZBR"],
        stats.map((s) => [token(s.denom).symbol, ...[s.total_volume, s.total_staker_fees, s.total_treasury_fees, s.total_burned, s.total_buyback_routed].map((n) => amount(n, s.denom))]), "No payments yet.");
    },
    dSupply: async () => {
      const [{ supply = [] }, { assets = [] }] = await Promise.all([rest("/cosmos/bank/v1beta1/supply"), rest("/zabra/issuer/v1/assets")]);
      return h("div", { class: "stack" },
        table(["Currency", "In existence"], supply.map((c) => [token(c.denom).symbol, amount(c.amount, c.denom)]), "Nothing issued yet."),
        h("h3", null, "Issued by regulated companies"),
        table(["Asset", "Issued", "Limit", "Status", "Issuer"], assets.map((a) => [token(a.denom).symbol, amount(a.total_minted, a.denom), amount(a.supply_cap, a.denom), a.paused ? "Paused" : "Active", shortAddr(a.issuer)]), "None yet."));
    },
    dPrograms: async () => {
      const { attestations = [] } = await rest("/zabra/verifier/v1/attestations");
      const tidy = (v, cut) => String(v ?? "").replace(cut, "").toLowerCase().replace(/_/g, " ");
      return h("div", { class: "stack" }, h("p", null, "Programs whose behavior has been mathematically proven and independently confirmed."),
        table(["Program", "Level", "Kind", "Confirmed", "Code hash"], attestations.map((v) => [`#${v.code_id}`, tidy(v.tier, "VERIFICATION_TIER_"), tidy(v.category, "PROGRAM_CATEGORY_"), v.quorum_reached ? "Yes" : "Waiting", h("code", null, v.code_hash ?? "")]), "None registered yet."));
    },
    dBlocks: async () => {
      const top = network.height;
      const heights = Array.from({ length: Math.min(8, top) }, (_, i) => top - i);
      const [vals, ...blocks] = await Promise.all([
        rest("/cosmos/staking/v1beta1/validators?status=BOND_STATUS_BONDED"),
        ...heights.map((n) => rest(`/cosmos/base/tendermint/v1beta1/blocks/${n}`)),
      ]);
      return h("div", { class: "stack" },
        facts([["Validators", String((vals.validators ?? []).length)], ["Chain ID", network.chainId]]),
        table(["Block", "Transactions", "Time (UTC)", "Hash"], blocks.map((b) => [
          lookupLink(b.block.header.height, b.block.header.height), String(b.block.data?.txs?.length ?? 0), b.block.header.time.slice(11, 19), h("code", null, b.block_id.hash.slice(0, 16) + "…")]), "No blocks yet."));
    },
  };
  // Each table loads when it's opened, not before.
  for (const [id, load] of Object.entries(loaders)) {
    $(id).closest("details").addEventListener("toggle", async (e) => {
      if (!e.currentTarget.open) return;
      $(id).replaceChildren(h("p", null, "Loading…"));
      try { $(id).replaceChildren(await load()); }
      catch { $(id).replaceChildren(h("p", null, "Can’t load this right now.")); }
    });
  }

  function update() {
    if (!root.isConnected) return;
    $("hState").textContent = network.online === null ? "Checking…" : network.online ? "Running" : "Unreachable";
    $("hState").className = network.online === false ? "bad" : "";
    $("hBlock").textContent = network.height ? network.height.toLocaleString() : "–";
    if (network.online !== null && (network.height - seen >= 5 || !seen)) {
      seen = network.height || 1;
      void loadLatest();
      void loadPools();
    }
  }
  update();
  const q = new URLSearchParams(location.search).get("q");
  if (q) search(q, false);
  return onChange(update);
}
