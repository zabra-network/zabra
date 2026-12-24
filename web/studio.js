/* Create: tokens and collections of digital items. */
import {
  msgChangeDenomAdmin, msgCreateDenom, msgTokenFactoryBurn, msgTokenFactoryMint, msgWasmExecute, msgWasmInstantiate, queryWasmSmart,
} from "/sdk/dist/index.js";
import {
  account, balances, checkAddress, confirmSheet, errorLine, field, onChange, refreshTokens, rest, run, settings, sheet, signIn, submit, success, tabs,
} from "./app-shell.js";
import { code, details, facts, fromUnits, h, learnTokens, money, shortAddr, token, toUnits } from "./messages.js";

function wholeNumber(text, what) {
  const s = text.trim().replace(/,/g, "");
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s))) throw new Error(`${what} must be a whole number.`);
  return Number(s);
}

export function mount(root) {
  const $ = (id) => root.querySelector(`#${id}`);
  let shownFor = null;
  let view = "token";

  /* ----- New token ----- */

  $("tokenForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    void run($("btnToken"), $("tokenOut"), "Creating…", async () => {
      const name = $("tkName").value.trim();
      const symbol = $("tkSymbol").value.trim().toUpperCase();
      if (!name) throw new Error("Give your token a name.");
      if (!/^[A-Z0-9][A-Z0-9._-]{1,11}$/.test(symbol)) throw new Error("Symbols are 2 to 12 letters or numbers, like COFFEE.");
      const id = $("tkId").value.trim().toLowerCase() || symbol.toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(id)) throw new Error("The network ID can use lowercase letters, numbers, dots, dashes and underscores.");
      const decimals = wholeNumber($("tkDecimals").value, "Decimal places");
      if (decimals > 18) throw new Error("Use 18 decimal places or fewer.");
      const initial = toUnits($("tkAmount").value, decimals);
      const maxText = $("tkMax").value.trim();
      const max = maxText ? toUnits(maxText, decimals) : initial;
      if (max !== 0n && initial > max) throw new Error("You can’t start with more than the most that can ever exist.");
      if (!maxText && initial === 0n) throw new Error("How many do you want to make?");
      const res = await submit([msgCreateDenom({
        creator: account.address, subdenom: id, name, symbol, decimals,
        metadataUri: $("tkUri").value.trim(), maxSupply: max.toString(), initialSupply: initial.toString(),
      })]);
      await refreshTokens();
      for (const f of ["tkName", "tkSymbol", "tkMax", "tkId", "tkUri"]) $(f).value = "";
      await loadMine();
      const denom = `factory/${account.address}/${id}`;
      return success(`${symbol} is live, and all ${fromUnits(initial, decimals, { min: 0 })} are in your account.`, res,
        h("a", { class: "btn quiet", href: `./swap.html?token=${encodeURIComponent(denom)}`, "data-app": true }, "Let people trade it"));
    });
  });

  /* ----- New collection ----- */

  $("itemsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    void run($("btnItems"), $("itemsOut"), "Creating…", async () => {
      const name = $("clName").value.trim();
      const symbol = $("clSymbol").value.trim().toUpperCase();
      if (!name) throw new Error("Give your collection a name.");
      if (!symbol) throw new Error("Give your collection a short symbol, like PASS.");
      const max = wholeNumber($("clMax").value, "The number of items");
      const royalty = Number($("clRoyalty").value);
      if (!(royalty >= 0 && royalty <= 10)) throw new Error("Your share of resales can be 0 to 10%.");
      const res = await submit([msgWasmInstantiate({
        sender: account.address, admin: account.address, codeId: settings.collectionCode, label: name,
        msg: { name, symbol, max_supply: max, royalty_bps: Math.round(royalty * 100), royalty_recipient: account.address, kya_handle: $("clHandle").value.trim() || null },
      })], 600_000n);
      for (const f of ["clName", "clSymbol"]) $(f).value = "";
      await loadMine();
      return success(`${name} is ready. Add your first item below.`, res);
    });
  });

  /* ----- Yours ----- */

  const addressBox = (value = "") => h("input", { autocomplete: "off", spellcheck: "false", placeholder: "zabra1…", class: "mono", value });

  function tokenRow(t) {
    const info = token(t.denom);
    const total = BigInt(t.total_minted) - BigInt(t.total_burned);
    const max = BigInt(t.max_supply);
    const out = h("div", { "aria-live": "polite" });
    const canMake = t.admin === account.address && (max === 0n || BigInt(t.total_minted) < max);
    const after = async (text, res) => { await refreshTokens(); await loadMine(); $("tokenOut").replaceChildren(success(text, res)); };

    const make = () => sheet(`Make more ${info.symbol}`, (close) => {
      const amount = h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "0" });
      const to = addressBox(account.address);
      const o = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn go", type: "submit" }, "Make more");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, o, "Making…", async () => {
        const n = toUnits(amount.value, info.decimals);
        const res = await submit([msgTokenFactoryMint({ sender: account.address, denom: t.denom, recipient: checkAddress(to.value), amount: n })]);
        close();
        await after(`Made ${money(n, t.denom)}.`, res);
      }); } }, field("How many", amount, max ? `Up to ${money(max - BigInt(t.total_minted), t.denom)} more` : "No limit"), field("Send them to", to), btn), o];
    });

    const burn = () => sheet(`Destroy some ${info.symbol}`, (close) => {
      const amount = h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "0" });
      const o = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn danger", type: "submit" }, "Destroy for good");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, o, "Working…", async () => {
        const n = toUnits(amount.value, info.decimals);
        const res = await submit([msgTokenFactoryBurn({ sender: account.address, denom: t.denom, amount: n })]);
        close();
        await after(`${money(n, t.denom)} no longer exists.`, res);
      }); } }, h("p", null, "This only affects your own tokens, and can’t be undone."), field("How many", amount, `You have ${money(balances.get(t.denom) ?? 0n, t.denom)}`), btn), o];
    });

    const lock = async (e) => {
      const button = e.currentTarget;
      const ok = await confirmSheet({
        title: `Give up control of ${info.symbol}?`,
        note: "Nobody will ever be able to make more or change it, including you. This can’t be undone.",
        action: "Give up control", danger: true,
      });
      if (!ok) return;
      await run(button, out, "Locking…", async () => {
        const res = await submit([msgChangeDenomAdmin({ sender: account.address, denom: t.denom, newAdmin: "" })]);
        await after(`${info.symbol} is locked. Nobody can make more.`, res);
      });
    };

    return h("li", null,
      h("div", { class: "row" },
        h("div", null, h("strong", null, t.name || info.symbol), h("p", { class: "hint" }, `${money(total, t.denom)} in existence`)),
        h("div", { class: "actions" },
          h("a", { class: "btn quiet small", href: `./swap.html?token=${encodeURIComponent(t.denom)}`, "data-app": true }, "Trade"),
          canMake && h("button", { class: "btn quiet small", type: "button", onclick: () => void make() }, "Make more"))),
      details("Manage and details",
        facts([
          ["Network ID", t.denom],
          ["Limit", max ? money(max, t.denom) : "None"],
          ["Destroyed", money(t.total_burned, t.denom)],
          ["Controlled by", t.admin ? (t.admin === account.address ? "You" : t.admin) : "Nobody. It’s locked."],
        ]),
        h("div", { class: "actions" },
          h("button", { class: "btn quiet small", type: "button", onclick: () => void burn() }, "Destroy some"),
          t.admin === account.address && h("button", { class: "btn quiet small", type: "button", onclick: lock }, "Lock supply")),
        out));
  }

  const ask = (contract, q) => queryWasmSmart(settings.rest, contract, q);
  const tell = (contract, msg) => submit([msgWasmExecute({ sender: account.address, contract, msg })], 600_000n);

  function collectionRow({ address, info, tokens }) {
    const after = async (text, res) => { await loadMine(); $("itemsOut").replaceChildren(success(text, res)); };
    const nextId = String(tokens.reduce((m, t) => (/^\d{1,15}$/.test(t.token_id) ? Math.max(m, Number(t.token_id)) : m), 0) + 1);

    const add = () => sheet(`Add to ${info.name}`, (close) => {
      const id = h("input", { autocomplete: "off", value: nextId, maxlength: "64" });
      const link = h("input", { type: "url", autocomplete: "off", placeholder: "https://" });
      const to = addressBox(account.address);
      const secret = h("input", { class: "mono", autocomplete: "off", spellcheck: "false", placeholder: "Hex" });
      const o = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn go", type: "submit" }, "Add item");
      return [h("form", { class: "stack", novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(btn, o, "Adding…", async () => {
        const hex = secret.value.trim();
        if (hex && !/^([0-9a-f]{2})+$/i.test(hex)) throw new Error("Encrypted details must be hex.");
        if (!id.value.trim()) throw new Error("Give this item a number or a name.");
        const res = await tell(address, { mint: { token_id: id.value.trim(), owner: checkAddress(to.value), token_uri: link.value.trim(), encrypted_metadata_hex: hex || null, wrapped_key_hex: null } });
        close();
        await after(`Item ${id.value.trim()} added to ${info.name}.`, res);
      }); } },
        field("Number or name", id),
        field("Link to its picture or details", link, "Optional"),
        details("More options", h("div", { class: "stack" }, field("Who gets it", to), field("Encrypted details", secret, "Private information only the holder can open (ML-KEM-768)"))),
        btn), o];
    });

    const give = (item) => sheet(`Give away item ${item.token_id}`, (close) => {
      const to = addressBox();
      const o = h("div", { "aria-live": "polite" });
      const btn = h("button", { class: "btn go", type: "submit" }, "Give it away");
      return [h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); void run(btn, o, "Sending…", async () => {
        const res = await tell(address, { transfer: { token_id: item.token_id, recipient: checkAddress(to.value) } });
        close();
        await after(`Item ${item.token_id} has a new owner.`, res);
      }); } }, h("p", null, "The new owner keeps it. You can’t take it back."), field("To", to), btn), o];
    });

    const count = info.active_supply;
    return h("li", null,
      h("div", { class: "row" },
        h("div", null, h("strong", null, info.name), h("p", { class: "hint" }, `${count} ${count === 1 ? "item" : "items"}${info.max_supply ? ` of ${info.max_supply.toLocaleString()}` : ""}`)),
        h("button", { class: "btn quiet small", type: "button", onclick: () => void add() }, "Add item")),
      tokens.length > 0 && h("ul", { class: "items" }, tokens.map((t) => h("li", null,
        h("span", null, /^\d+$/.test(t.token_id) ? `#${t.token_id}` : t.token_id),
        t.owner === account.address
          ? h("button", { class: "link", type: "button", onclick: () => void give(t) }, "Give away")
          : h("span", { class: "hint" }, `Owned by ${shortAddr(t.owner)}`)))),
      details("Technical details",
        facts([["Address", address], ["Symbol", info.symbol], ["Share of resales", `${info.royalty_bps / 100}%`], info.kya_handle && ["Username", info.kya_handle]].filter(Boolean)),
        tokens.length > 0 && code(tokens)));
  }

  async function loadMine() {
    const who = account.address;
    const what = view;
    $("mine").hidden = !who;
    if (!who) return;
    try {
      let rows;
      if (what === "token") {
        const { denoms = [] } = await rest(`/zabra/tokenfactory/v1/creators/${who}/denoms`);
        learnTokens(denoms);
        rows = denoms.map(tokenRow);
      } else {
        const { contracts = [] } = await rest(`/cosmwasm/wasm/v1/code/${encodeURIComponent(settings.collectionCode)}/contracts?pagination.limit=200`)
          .then(async (all) => {
            const { contract_addresses: mine = [] } = await rest(`/cosmwasm/wasm/v1/contracts/creator/${who}?pagination.limit=200`);
            return { contracts: mine.filter((a) => all.contracts.includes(a)) };
          });
        rows = (await Promise.all(contracts.map(async (address) => {
          const [info, all] = await Promise.all([ask(address, { collection_info: {} }), ask(address, { all_tokens: { limit: 25 } })]);
          return { address, info, tokens: all.tokens ?? [] };
        }))).map(collectionRow);
      }
      if (who !== account.address || what !== view || !root.isConnected) return;
      $("mineList").replaceChildren(...(rows.length ? rows : [h("li", { class: "quiet-row" }, what === "token" ? "Tokens you make will show up here." : "Collections you make will show up here.")]));
    } catch (err) { if (what === view) $("mineList").replaceChildren(h("li", null, errorLine(err))); }
  }

  tabs($("createTabs"), (name) => { view = name; $("mineList").replaceChildren(); void loadMine(); });

  function update() {
    if (!root.isConnected) return;
    $("btnToken").textContent = account.address ? "Create token" : "Sign in to create";
    $("btnItems").textContent = account.address ? "Create collection" : "Sign in to create";
    if (shownFor === account.address) return;
    shownFor = account.address;
    void loadMine();
  }
  update();
  return onChange(update);
}
