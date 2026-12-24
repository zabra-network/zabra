/* Swap: trade tokens, and earn by adding to a market. */
import { msgWasmExecute, queryWasmSmart } from "/sdk/dist/index.js";
import {
  account, balances, errorLine, field, onChange, run, settings, sheet, signIn, submit, success, tabs,
} from "./app-shell.js";
import { about, details, facts, fromUnits, h, money, NATIVE, token, toUnits } from "./messages.js";

const big = (v) => BigInt(v ?? 0);

export function mount(root) {
  const $ = (id) => root.querySelector(`#${id}`);
  const amm = settings.swapContract;
  $("swapOff").hidden = Boolean(amm);
  $("swapTabs").hidden = !amm;
  if (!amm) return undefined;

  let pools = null;
  let poolsError = null;
  let shares = new Map();
  let quote = null;
  let quoteRun = 0;
  let timer = 0;
  let last = "";
  const wanted = new URLSearchParams(location.search).get("token");
  const ask = (q) => queryWasmSmart(settings.rest, amm, q);
  const call = (msg, funds, gas) => submit([msgWasmExecute({
    sender: account.address, contract: amm, msg,
    // The network requires coins in alphabetical order.
    funds: (funds ?? []).filter((c) => c.amount > 0n).sort((a, b) => (a.denom < b.denom ? -1 : 1)).map((c) => ({ ...c, amount: c.amount.toString() })),
  })], gas ?? 600_000n);

  const poolFor = (a, b) => pools?.find((p) => (p.denom_a === a && p.denom_b === b) || (p.denom_a === b && p.denom_b === a));
  const reserves = (p, from) => (p.denom_a === from ? [big(p.reserve_a), big(p.reserve_b)] : [big(p.reserve_b), big(p.reserve_a)]);

  async function load() {
    try {
      pools = (await ask({ all_pools: {} })).pools ?? [];
      poolsError = null;
      const who = account.address;
      shares = new Map(!who ? [] : await Promise.all(pools.map(async (p) => [p.pool_id, big((await ask({ lp_balance: { pool_id: p.pool_id, address: who } })).shares)])));
    } catch (err) { poolsError = err; }
    if (!root.isConnected) return;
    paintTokens();
    paintPools();
  }

  /* ----- Swap ----- */

  function fill(sel, list, pick) {
    const keep = sel.value || pick;
    sel.replaceChildren(...list.map((d) => h("option", { value: d }, token(d).symbol)));
    if (list.includes(keep)) sel.value = keep;
  }

  function paintTokens() {
    const all = [...new Set(["uusdc", "uzbr", ...(pools ?? []).flatMap((p) => [p.denom_a, p.denom_b])])];
    fill($("payDenom"), all, "uusdc");
    fill($("getDenom"), all, wanted && all.includes(wanted) ? wanted : "uzbr");
    if ($("payDenom").value === $("getDenom").value) $("getDenom").value = all.find((d) => d !== $("payDenom").value);
    requote(0);
  }

  function paintSwap() {
    const from = $("payDenom").value;
    const have = balances.get(from) ?? 0n;
    $("payHint").textContent = account.address ? `You have ${about(have, from)}.` : "";
    $("btnSwap").textContent = account.address ? "Swap" : "Sign in to swap";
    $("btnSwap").disabled = Boolean(account.address) && !quote;
  }

  function requote(delay = 250) {
    clearTimeout(timer);
    quote = null;
    const id = ++quoteRun;
    const from = $("payDenom").value;
    const to = $("getDenom").value;
    const show = (amount, hint = "") => {
      $("getAmt").textContent = amount;
      $("getHint").textContent = hint;
      $("impact").hidden = true;
      $("swapFacts").replaceChildren();
      paintSwap();
    };
    const pool = poolFor(from, to);
    if (poolsError) return show("0", "Can’t load prices right now.");
    if (!pools) return show("0", "Loading prices…");
    if (!pool) return show("0", `Nobody has started a ${token(from).symbol} and ${token(to).symbol} market yet. You can, under Earn.`);
    let units;
    try { units = toUnits($("payAmt").value, token(from).decimals); }
    catch (err) { return show("0", $("payAmt").value.trim() ? err.message : ""); }
    if (units <= 0n) return show("0");
    timer = setTimeout(async () => {
      try {
        const q = await ask({ simulate_swap: { pool_id: pool.pool_id, offer_denom: from, offer_amount: units.toString() } });
        if (id !== quoteRun || !root.isConnected) return;
        const out = big(q.amount_out);
        const [rIn, rOut] = reserves(pool, from);
        const one = 10n ** BigInt(token(from).decimals);
        // How much worse this is than the price for a tiny trade, before fees, in hundredths of a percent.
        const impact = Number(10000n - (out * rIn * 10000n) / (units * rOut)) - pool.lp_fee_bps - pool.protocol_fee_bps;
        quote = { pool, from, to, units, out };
        $("getAmt").textContent = about(out, to, { symbol: false });
        $("getHint").textContent = `1 ${token(from).symbol} is about ${about((out * one) / units, to)}`;
        $("impact").hidden = impact < 300;
        $("impact").textContent = `This is a big trade for this market. You get about ${(impact / 100).toFixed(1)}% less than the going rate.`;
        $("swapFacts").replaceChildren(facts([
          ["You get at least", money(minimum(quote), to)],
          ["Fee", `${(pool.lp_fee_bps + pool.protocol_fee_bps) / 100}%, already included`],
          ["Market", `#${pool.pool_id}`],
          ["Program", amm],
        ]));
        paintSwap();
      } catch (err) { if (id === quoteRun) show("0", "This amount is too small or too large for this market."); }
    }, delay);
    paintSwap();
  }

  function minimum(q) {
    const pct = Number($("slip").value);
    if (!(pct >= 0 && pct <= 50)) throw new Error("Choose a price limit between 0 and 50%.");
    const min = (q.out * BigInt(Math.round(10000 - pct * 100))) / 10000n;
    return min > 0n ? min : 1n;
  }

  $("swapForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    void run($("btnSwap"), $("swapOut"), "Swapping…", async () => {
      const q = quote;
      if (!q) return null;
      if (q.units > (balances.get(q.from) ?? 0n)) throw new Error(`You only have ${money(balances.get(q.from) ?? 0n, q.from)}.`);
      const before = balances.get(q.to) ?? 0n;
      const res = await call({ swap: { pool_id: q.pool.pool_id, min_amount_out: minimum(q).toString(), recipient: null } }, [{ denom: q.from, amount: q.units }]);
      $("payAmt").value = "";
      await load();
      return success(`Swapped ${money(q.units, q.from)} for ${about((balances.get(q.to) ?? 0n) - before, q.to)}.`, res);
    }).then(paintSwap);
  });
  $("payAmt").addEventListener("input", () => requote());
  $("slip").addEventListener("input", () => requote());
  const switched = (changed, other) => () => {
    if ($(changed).value === $(other).value) $(other).value = [...$(other).options].map((o) => o.value).find((v) => v !== $(changed).value);
    requote(0);
  };
  $("payDenom").addEventListener("change", switched("payDenom", "getDenom"));
  $("getDenom").addEventListener("change", switched("getDenom", "payDenom"));
  $("btnFlip").addEventListener("click", () => {
    const a = $("payDenom").value;
    $("payDenom").value = $("getDenom").value;
    $("getDenom").value = a;
    requote(0);
  });

  /* ----- Earn ----- */

  const pair = (p) => `${token(p.denom_a).symbol} and ${token(p.denom_b).symbol}`;
  const holding = (p, s) => [(big(p.reserve_a) * s) / big(p.total_shares), (big(p.reserve_b) * s) / big(p.total_shares)];

  function paintPools() {
    if (poolsError) { $("pools").replaceChildren(h("li", null, errorLine(poolsError))); return; }
    $("pools").replaceChildren(...(pools.length ? pools.map((p) => {
      const mine = shares.get(p.pool_id) ?? 0n;
      const [a, b] = mine > 0n ? holding(p, mine) : [0n, 0n];
      return h("li", null,
        h("div", { class: "row" },
          h("div", null,
            h("strong", null, pair(p)),
            h("p", { class: "hint" }, mine > 0n
              ? `You have ${about(a, p.denom_a)} and ${about(b, p.denom_b)} in here`
              : `Earns ${p.lp_fee_bps / 100}% of every trade`)),
          h("div", { class: "actions" },
            h("button", { class: "btn quiet small", type: "button", onclick: () => void addTo(p) }, "Add"),
            mine > 0n && h("button", { class: "btn quiet small", type: "button", onclick: () => void takeOut(p, mine) }, "Take out"))),
        details("Technical details", facts([
          ["In this market", `${money(p.reserve_a, p.denom_a)} and ${money(p.reserve_b, p.denom_b)}`],
          ["Traded so far", `${money(p.total_volume_a, p.denom_a)} and ${money(p.total_volume_b, p.denom_b)}`],
          ["Fees", `${p.lp_fee_bps / 100}% to providers, ${p.protocol_fee_bps / 100}% to the protocol`],
          ["Market", `#${p.pool_id}`],
          ["Shares", `${mine} of ${p.total_shares}`],
        ])));
    }) : [h("li", { class: "quiet-row" }, "No markets yet. Be the first to start one.")]));
  }

  const amountBox = (denom, onInput) => h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": `Amount of ${token(denom).symbol}`, oninput: onInput });
  const enough = (denom, n) => { if (n > (balances.get(denom) ?? 0n)) throw new Error(`You only have ${money(balances.get(denom) ?? 0n, denom)}.`); };
  const finish = async (text, res) => { await load(); $("earnOut").replaceChildren(success(text, res)); };

  async function addTo(p) {
    if (!(await signIn())) return;
    await sheet(`Add ${pair(p)}`, (close) => {
      const [ra, rb] = [big(p.reserve_a), big(p.reserve_b)];
      const follow = (src, sd, sr, dst, dd, dr) => () => {
        // Both sides go in at the market's current ratio, rounded up so neither falls short.
        try { dst.value = fromUnits((toUnits(src.value, token(sd).decimals) * dr + sr - 1n) / sr, token(dd).decimals, { grouped: false, min: 0 }); }
        catch { dst.value = ""; }
      };
      const a = amountBox(p.denom_a, () => follow(a, p.denom_a, ra, b, p.denom_b, rb)());
      const b = amountBox(p.denom_b, () => follow(b, p.denom_b, rb, a, p.denom_a, ra)());
      const out = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn go", type: "submit" }, "Add");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, out, "Adding…", async () => {
        const [ua, ub] = [toUnits(a.value, token(p.denom_a).decimals), toUnits(b.value, token(p.denom_b).decimals)];
        enough(p.denom_a, ua); enough(p.denom_b, ub);
        const total = big(p.total_shares);
        const [sa, sb] = [(ua * total) / ra, (ub * total) / rb];
        const min = ((sa < sb ? sa : sb) * 99n) / 100n;
        if (min <= 0n) throw new Error("That’s too little to add.");
        const res = await call({ add_liquidity: { pool_id: p.pool_id, min_shares: min.toString() } }, [{ denom: p.denom_a, amount: ua }, { denom: p.denom_b, amount: ub }]);
        close();
        await finish(`Added to the ${pair(p)} market.`, res);
      }); } },
        field(token(p.denom_a).symbol, a, `You have ${about(balances.get(p.denom_a) ?? 0n, p.denom_a)}`),
        field(token(p.denom_b).symbol, b, `You have ${about(balances.get(p.denom_b) ?? 0n, p.denom_b)}`),
        btn), out];
    });
  }

  async function takeOut(p, mine) {
    await sheet(`Take out ${pair(p)}`, (close) => {
      const out = h("div", { "aria-live": "polite" });
      const [a, b] = holding(p, mine);
      const sel = h("select", null, [["100", "All of it"], ["50", "Half"], ["25", "A quarter"]].map(([v, t]) => h("option", { value: v }, t)));
      const btn = h("button", { class: "btn go", type: "submit" }, "Take out");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, out, "Taking out…", async () => {
        const s = (mine * BigInt(sel.value)) / 100n;
        const [ga, gb] = holding(p, s);
        const res = await call({ remove_liquidity: { pool_id: p.pool_id, shares: s.toString(), min_a: ((ga * 99n) / 100n).toString(), min_b: ((gb * 99n) / 100n).toString() } });
        close();
        await finish(`Took out about ${about(ga, p.denom_a)} and ${about(gb, p.denom_b)}.`, res);
      }); } },
        h("p", null, `You have ${about(a, p.denom_a)} and ${about(b, p.denom_b)} in this market.`),
        field("How much", sel), btn), out];
    });
  }

  async function startMarket(preset) {
    if (!(await signIn())) return;
    const held = [...balances.keys()];
    const known = [...new Set(["uusdc", "uzbr", ...held, preset].filter(Boolean))];
    await sheet("Start a new market", (close) => {
      const pick = (label, value) => h("select", { "aria-label": label }, known.map((d) => h("option", { value: d, selected: d === value }, token(d).symbol)));
      const dA = pick("First token", preset ?? known.find((d) => !NATIVE[d]) ?? "uzbr");
      const dB = pick("Second token", "uusdc");
      const price = h("p", { class: "hint" }, "The two amounts set the opening price.");
      const paint = () => {
        try {
          const [ua, ub] = [toUnits(a.value, token(dA.value).decimals), toUnits(b.value, token(dB.value).decimals)];
          price.textContent = `Opening price: 1 ${token(dA.value).symbol} is about ${about((ub * 10n ** BigInt(token(dA.value).decimals)) / ua, dB.value)}`;
        } catch { price.textContent = "The two amounts set the opening price."; }
      };
      const a = h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": "First amount", oninput: paint });
      const b = h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": "Second amount", oninput: paint });
      dA.addEventListener("change", paint); dB.addEventListener("change", paint);
      const out = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn go", type: "submit" }, "Start market");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, out, "Starting…", async () => {
        if (dA.value === dB.value) throw new Error("Choose two different tokens.");
        if (poolFor(dA.value, dB.value)) throw new Error("There’s already a market for this pair. Add to it instead.");
        const [ua, ub] = [toUnits(a.value, token(dA.value).decimals), toUnits(b.value, token(dB.value).decimals)];
        if (ua <= 0n || ub <= 0n) throw new Error("Enter both amounts.");
        enough(dA.value, ua); enough(dB.value, ub);
        const res = await call({ create_pool: { lp_fee_bps: 25 } }, [{ denom: dA.value, amount: ua }, { denom: dB.value, amount: ub }]);
        close();
        await finish(`Your ${token(dA.value).symbol} and ${token(dB.value).symbol} market is open.`, res);
      }); } },
        h("div", { class: "amount" }, a, dA),
        h("div", { class: "amount" }, b, dB),
        price,
        h("p", { class: "hint" }, "You earn 0.25% of every trade. A tiny part of what you put in stays in the market for good."),
        btn), out];
    });
  }
  $("btnNewPool").addEventListener("click", () => void startMarket());

  /* ----- Wiring ----- */

  const pick = tabs($("swapTabs"));
  void load().then(() => {
    // Arriving from Create with a new token: go straight to opening its market.
    if (wanted && pools && !pools.some((p) => p.denom_a === wanted || p.denom_b === wanted)) {
      pick("earn");
      void startMarket(wanted);
    }
  });
  return onChange(() => {
    if (!root.isConnected) return;
    const now = `${account.address}|${[...balances].join()}|${[...$("payDenom").options].map((o) => token(o.value).symbol).join()}`;
    if (now === last) return;
    const moved = last.split("|")[0] !== account.address;
    last = now;
    paintSwap();
    if (moved) void load();
  });
}
