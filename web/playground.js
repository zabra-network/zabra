/* Pay: balance, sending, private money and agents. */
import {
  bytesToHex,
  computeMultiDenomFeeRouting,
  decodePrivateAddress,
  DEFAULT_SETTLEMENT_PARAMS,
  hexToBytes,
  msgBankSend,
  msgRegisterAgent,
  msgRegisterPrincipal,
  msgRevokeAgent,
  msgSetAgentDenomLimit,
  msgSettle,
  ZabraEmbeddedWallet,
  ZabraKeyring,
} from "/sdk/dist/index.js";
import {
  account, balances, checkAddress, client, confirmSheet, copy, errorLine, getTestMoney, network, onChange, openAccount, rest, run,
  settings, signIn, submit, success, tabs,
} from "./app-shell.js";
import { about, details, describe, facts, fromUnits, h, money, NATIVE, past, saveFile, shortAddr, token, toUnits } from "./messages.js";
import { findNotes, getPrivateReceiveCode, loadProver, makePrivate, makePublic, sendPrivately, splitPrivately } from "./private-money.js";

export function mount(root) {
  const $ = (id) => root.querySelector(`#${id}`);
  let notes = [];
  let notesError = null;
  let revealed = false;
  let privateTouched = false;
  let principal = null;
  let feeParams = DEFAULT_SETTLEMENT_PARAMS;
  let shownFor = null;
  let seenHeight = 0;
  let seenBalances = "";
  const alive = () => root.isConnected;

  /* ----- Balance ----- */

  function paintPurse() {
    const on = Boolean(account.address);
    $("signedOut").hidden = on;
    $("signedIn").hidden = !on;
    $("activityBox").hidden = !on;
    $("btnSend").textContent = on ? "Send" : "Sign in to send";
    $("btnHide").textContent = on ? "Make it private" : "Sign in to continue";
    $("btnAgent").textContent = on ? "Add agent" : "Sign in to continue";
    $("btnFaucet").hidden = !network.faucet;
    if (!on) {
      const returning = ZabraEmbeddedWallet.hasStoredVault();
      $("startHint").textContent = returning ? "Welcome back. Your account is on this device." : "Make an account in a few seconds. You only need a password.";
      $("btnStart").textContent = returning ? "Unlock your account" : "Create an account";
      return;
    }
    $("mainBalance").textContent = about(balances.get("uusdc") ?? 0n, "uusdc");
    const others = [["uzbr", balances.get("uzbr") ?? 0n], ...[...balances].filter(([d]) => !NATIVE[d])];
    $("otherBalances").replaceChildren(...others.map(([d, n]) => h("li", null, about(n, d))));
  }

  function paintPrivate() {
    const box = $("privateBalance");
    box.hidden = !account.address || account.kind === "window";
    const sums = ["uusdc", "uzbr"]
      .map((d) => [d, notes.filter((n) => n.denom === d).reduce((a, n) => a + BigInt(n.amount), 0n)])
      .filter(([, n]) => n > 0n);
    $("btnReveal").setAttribute("aria-pressed", revealed);
    $("btnReveal").setAttribute("aria-label", revealed ? "Hide private balance" : "Show private balance");
    $("privateSum").textContent = !revealed ? "Show"
      : notesError ? "Couldn’t load" : sums.map(([d, n]) => about(n, d)).join(" + ") || "0.00 USDC";
    $("notesBox").hidden = !revealed || notes.length === 0;
    $("btnNotes").hidden = revealed || notes.length === 0;
    if ($("btnCopyPrivate")) $("btnCopyPrivate").hidden = !account.embedded;
    if ($("relayerNote")) {
      $("relayerNote").textContent = network.relayer
        ? "Relayer active — private payments hide your gas-payer address on-chain too."
        : "Direct mode — recipient & amount are hidden, but your submitter address pays gas (start scripts/zabra_relayer.ts to hide it).";
    }
    $("notes").replaceChildren(...notes.map((n) => {
      const out = h("div", { "aria-live": "polite" });
      return h("li", null,
        h("div", { class: "row" },
          h("strong", null, money(n.amount, n.denom)),
          h("button", { class: "btn quiet small", type: "button", onclick: (e) => run(e.currentTarget, out, "Working…", async () => {
            const res = await makePublic(n);
            await loadNotes(); // Before the message, so a used amount is never left on screen to press again.
            $("hideOut").replaceChildren(success(`${money(n.amount, n.denom)} is back in your normal balance.`, res));
          }) }, "Make public")),
        out);
    }));
  }

  async function loadNotes() {
    const who = account.address;
    if (!account.embedded) { notes = []; paintPrivate(); return; }
    try {
      const found = await findNotes();
      if (who !== account.address || !alive()) return;
      [notes, notesError] = [found, null];
    } catch (err) { notesError = err; }
    paintPrivate();
    paintPrivateDetails();
    // Shielded-first UX: default Send to Private automatically once user holds private funds.
    if (!privateTouched && $("sendPrivate")) {
      const denom = $("sendDenom")?.value || "uusdc";
      const hasPrivate = notes.some((n) => n.denom === denom && n.amount > 0);
      if (hasPrivate) {
        $("sendPrivate").checked = true;
        if ($("sendCommercial")) $("sendCommercial").checked = false;
        paintSend();
      }
    }
  }

  /* ----- Send ----- */

  function paintDenoms() {
    const sel = $("sendDenom");
    const list = ["uusdc", "uzbr", ...[...balances.keys()].filter((d) => !NATIVE[d])];
    if ([...sel.options].map((o) => o.value + o.text).join() === list.map((d) => d + token(d).symbol).join()) return;
    const keep = sel.value;
    sel.replaceChildren(...list.map((d) => h("option", { value: d }, token(d).symbol)));
    if (list.includes(keep)) sel.value = keep;
  }

  function sendQuote() {
    const denom = $("sendDenom").value;
    const units = toUnits($("sendAmt").value, token(denom).decimals);
    if (units <= 0n) throw new Error("Enter an amount above zero.");
    const isPrivate = Boolean(NATIVE[denom] && $("sendPrivate")?.checked);
    // Standard transfers are 0% protocol fee (x/bank MsgSend). Commercial settlement
    // (x/settlement MsgSettle, 0.5% fee with on-chain receipt) is strictly opt-in.
    const commercial = Boolean(!isPrivate && NATIVE[denom] && $("sendCommercial")?.checked);
    const split = commercial ? computeMultiDenomFeeRouting(units, denom, feeParams) : null;
    return { denom, units, split, isPrivate };
  }

  function paintSend() {
    const denom = $("sendDenom").value || "uusdc";
    const pWrap = $("sendPrivateWrap");
    const pChk = $("sendPrivate");
    const wrap = $("sendCommercialWrap");
    const chk = $("sendCommercial");
    if (pWrap && pChk) {
      const allowed = Boolean(NATIVE[denom] && account.embedded);
      pWrap.hidden = !allowed;
      if (!allowed) pChk.checked = false;
      if ($("sendPrivateLabel")) {
        $("sendPrivateLabel").textContent = network.relayer
          ? "Send privately (hidden amount, recipient & sender — relayed)"
          : "Send privately (hidden amount & recipient; direct gas)";
      }
    }
    if (wrap && chk) {
      const allowed = Boolean(NATIVE[denom] && !pChk?.checked);
      wrap.hidden = !allowed;
      if (!allowed) chk.checked = false;
    }
    let hint = account.address ? `You have ${about(balances.get(denom) ?? 0n, denom)}.` : "";
    let split = null;
    let isPrivate = false;
    try {
      const q = sendQuote();
      split = q.split;
      isPrivate = q.isPrivate;
      if (isPrivate) {
        const privSum = notes.filter((n) => n.denom === denom).reduce((a, n) => a + BigInt(n.amount), 0n);
        hint = network.relayer
          ? `Private payment (0% fee, relayed). Private balance: ${money(privSum, denom)}.`
          : `Private payment (0% fee, direct gas). Private balance: ${money(privSum, denom)}.`;
      } else if (split) {
        hint = `Commercial settlement: they get ${money(split.netRecipient, denom)}. Fee is ${money(split.fee, denom)}.`;
      } else {
        hint = `Direct transfer: 0% protocol fee (network gas only).`;
      }
      if (account.address && !isPrivate && q.units > (balances.get(denom) ?? 0n)) hint = `You only have ${money(balances.get(denom) ?? 0n, denom)}.`;
    } catch { /* Nothing useful typed yet. */ }
    $("sendHint").textContent = hint;
    const pct = (feeParams.settlement_fee_bps / 100).toString();
    $("feeSplit").replaceChildren(
      isPrivate
        ? h("p", null, network.relayer
          ? "Private note-to-note transfer: 0% protocol fee. Relayed so your address never appears on-chain."
          : "Private note-to-note transfer: 0% protocol fee. Start the confidential relayer to hide your gas-payer address too.")
        : split
          ? h("p", null, `Commercial settlement (${pct}%) is split as follows:`)
          : h("p", null, `Standard transfers have 0% protocol fee (network gas only). Check “Commercial settlement receipt” above if you need an on-chain merchant/agent receipt or escrow (${pct}% fee).`),
      split && facts([
        ["People who secure the network", money(split.staker, denom)],
        ["Zabra’s shared fund", money(split.treasury, denom)],
        denom === "uzbr" ? ["Permanently removed", money(split.burned, denom)] : ["Set aside to buy ZBR", money(split.buybackRouted, denom)],
      ]) || "");
  }

  async function findRecipient(text) {
    const s = text.trim();
    if (!s) throw new Error("Who is it for? Enter a @username, address, or zpriv: code.");
    if (s.startsWith("zpriv:")) {
      const priv = decodePrivateAddress(s);
      return { address: "", label: `Private (${priv.ownerPkHashHex.slice(0, 8)}…)`, ...priv };
    }
    if (s.startsWith("zabra1")) return { address: checkAddress(s), label: s };
    const handle = s.replace(/^@/, "").toLowerCase();
    try {
      const p = await client().getPrincipalByHandle(handle);
      const match = /^zabra-stark-pk:([0-9a-f]{64})$/i.exec(p.metadata_uri ?? "");
      const kemHex = p.kem_pub_key_hex ?? "";
      return {
        address: p.address,
        label: `@${p.handle}`,
        ownerPkHashHex: match?.[1]?.toLowerCase(),
        kemPublicKey: kemHex && kemHex.length === 2368 ? hexToBytes(kemHex) : undefined,
      };
    } catch (err) {
      if (/\((404|400|500)\)/.test(err.message)) throw new Error(`Nobody has the username @${handle}.`);
      throw err;
    }
  }

  $("sendForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    await run($("btnSend"), $("sendOut"), "Checking…", async () => {
      const { denom, units, split, isPrivate } = sendQuote();
      const to = await findRecipient($("sendTo").value);
      if (isPrivate) {
        if (!to.ownerPkHashHex || !to.kemPublicKey) {
          throw new Error("To pay privately, paste their zpriv: receive code (or a @username registered with a private key).");
        }
        const ok = await confirmSheet({
          title: `Send ${money(units, denom)} privately?`,
          lines: [
            ["To", to.label],
            ["Protocol fee", "0%"],
            ["Sender on-chain", network.relayer ? "Hidden (relayed)" : "Visible (no relayer)"],
          ],
          note: "Payments can’t be reversed.",
          action: "Send privately",
        });
        if (!ok) return null;
        $("btnSend").textContent = "Making proof…";
        try {
          const { res, relayed, ms } = await sendPrivately(denom, units, to.ownerPkHashHex, to.kemPublicKey, notes);
          $("sendAmt").value = "";
          await loadNotes();
          paintSend();
          return success(
            `Sent ${money(units, denom)} privately to ${to.label} (${ms} ms${relayed ? ", relayed" : ""}).`,
            res
          );
        } finally { $("btnSend").textContent = "Send"; }
      }
      if (!to.address) {
        throw new Error("Enable “Send privately” to pay a zpriv: receive code.");
      }
      const ok = await confirmSheet({
        title: `Send ${money(units, denom)}?`,
        lines: [
          ["To", to.label],
          to.label !== to.address && ["Address", to.address],
          split ? ["They get", money(split.netRecipient, denom)] : ["Protocol fee", "0% (direct transfer)"],
          split && ["Commercial settlement fee", money(split.fee, denom)],
        ].filter(Boolean),
        note: "Payments can’t be reversed.",
        action: "Send",
      });
      if (!ok) return null;
      $("btnSend").textContent = "Sending…";
      const msg = split
        ? msgSettle({ payer: account.address, recipient: to.address, amountUzbr: units.toString(), denom, receiptHash: `pay-${Date.now()}` })
        : msgBankSend({ fromAddress: account.address, toAddress: to.address, amountUzbr: units, denom });
      try {
        const res = await submit([msg], 450_000n);
        $("sendAmt").value = "";
        paintSend();
        return success(`Sent ${money(units, denom)} to ${to.label === to.address ? shortAddr(to.address) : to.label}.`, res);
      } finally { $("btnSend").textContent = "Send"; }
    });
  });
  $("sendAmt").addEventListener("input", paintSend);
  $("sendDenom").addEventListener("change", paintSend);
  $("sendPrivate")?.addEventListener("change", () => {
    privateTouched = true;
    if ($("sendPrivate").checked && $("sendCommercial")) $("sendCommercial").checked = false;
    paintSend();
  });
  $("sendCommercial")?.addEventListener("change", () => {
    if ($("sendCommercial").checked && $("sendPrivate")) {
      privateTouched = true;
      $("sendPrivate").checked = false;
    }
    paintSend();
  });

  /* ----- Private ----- */

  function paintHide() {
    const denom = $("hideDenom").value;
    $("hideHint").textContent = !account.address ? ""
      : account.kind === "window" ? "Private money needs your account unlocked on this page. Sign out, then sign in here with your password."
        : `You have ${about(balances.get(denom) ?? 0n, denom)}. What you put in comes back out as one amount.`;
    $("btnHide").disabled = account.kind === "window";
  }

  function paintPrivateDetails() {
    const biggest = [...notes].sort((a, b) => b.amount - a.amount)[0];
    const out = h("div", { "aria-live": "polite" });
    $("privateDetails").replaceChildren(
      h("p", null, "The amount going in and coming out is public. In between, the network checks a mathematical proof made in your browser and never learns whose money moved, or how much."),
      facts([["Proof", "ZK-STARK, made on this device"], ["Your copy", "Encrypted with ML-KEM-768, stored on the network"]]),
      biggest && biggest.amount > 1
        ? h("div", { class: "stack" },
          h("p", null, `See it work: split your ${money(biggest.amount, biggest.denom)} into two private amounts. They stay yours, and nobody else can see the split.`),
          h("button", { class: "btn quiet", type: "button", onclick: (e) => run(e.currentTarget, out, "Making a proof…", async () => {
            const { res, ms, bytes } = await splitPrivately(biggest);
            await loadNotes();
            $("hideOut").replaceChildren(success(`Done privately. The proof took ${ms} ms and ${Math.round(bytes / 1024)} KB.`, res));
          }) }, "Split it privately"),
          out)
        : h("p", null, "Make some money private first, and you can try a private transfer here."));
  }

  $("hideForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    void run($("btnHide"), $("hideOut"), "Making it private…", async () => {
      const denom = $("hideDenom").value;
      const units = toUnits($("hideAmt").value, token(denom).decimals);
      if (units <= 0n) throw new Error("Enter an amount above zero.");
      if (units > (balances.get(denom) ?? 0n)) throw new Error(`You only have ${money(balances.get(denom) ?? 0n, denom)}.`);
      const res = await makePrivate(denom, units);
      $("hideAmt").value = "";
      await loadNotes();
      return success(`${money(units, denom)} is now private.`, res);
    });
  });
  $("hideDenom").addEventListener("change", paintHide);
  $("btnReveal").addEventListener("click", () => { revealed = !revealed; paintPrivate(); });
  $("btnNotes").addEventListener("click", () => { revealed = true; paintPrivate(); });
  $("btnCopyPrivate")?.addEventListener("click", () => {
    void getPrivateReceiveCode()
      .then((c) => copy(c, "Private receive code copied"))
      .catch((err) => $("hideOut").replaceChildren(errorLine(err)));
  });

  /* ----- Agents ----- */

  async function loadAgents() {
    const who = account.address;
    $("agents").replaceChildren();
    $("handleField").hidden = false;
    principal = null;
    if (!who) return;
    const [p, a] = await Promise.allSettled([
      rest(`/zabra/kya/v1/principals/${who}`),
      rest(`/zabra/kya/v1/principals/${who}/agents`),
    ]);
    if (who !== account.address || !alive()) return;
    principal = p.status === "fulfilled" ? p.value.principal : null;
    $("handleField").hidden = Boolean(principal);
    const list = a.status === "fulfilled" ? a.value.agents ?? [] : [];
    $("agents").replaceChildren(...list.filter((x) => x.active).map((x) => {
      const usd = x.denom_limits?.find((d) => d.denom === "uusdc");
      const out = h("div", { "aria-live": "polite" });
      return h("li", null,
        h("div", { class: "row" },
          h("div", null,
            h("strong", null, x.label || shortAddr(x.agent_address)),
            h("p", { class: "hint" }, usd
              ? `Up to ${money(usd.max_per_tx, "uusdc")} per payment and ${money(usd.daily_spend_limit, "uusdc")} per day`
              : `Up to ${money(x.max_per_tx_uzbr, "uzbr")} per payment and ${money(x.daily_spend_limit_uzbr, "uzbr")} per day`)),
          h("button", { class: "btn quiet small", type: "button", onclick: (e) => run(e.currentTarget, out, "Stopping…", async () => {
            const res = await submit([msgRevokeAgent({ principal: who, agentAddress: x.agent_address })]);
            $("agentOut").replaceChildren(success(`${x.label || "The agent"} can’t spend for you any more.`, res));
            await loadAgents();
          }) }, "Stop")),
        out,
        details("Technical details", facts([
          ["Address", x.agent_address],
          usd && ["Spent today (USDC)", fromUnits(usd.spent_in_window, 6)],
          ["ZBR limits", `${fromUnits(x.max_per_tx_uzbr, 6)} per payment, ${fromUnits(x.daily_spend_limit_uzbr, 6)} per day`],
        ].filter(Boolean))));
    }));
  }

  $("agentForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!account.address) return void signIn();
    void run($("btnAgent"), $("agentOut"), "Adding…", async () => {
      const label = $("agentName").value.trim();
      const handle = $("agentHandle").value.trim().replace(/^@/, "").toLowerCase();
      if (!principal && !/^[a-z0-9][a-z0-9_-]{2,23}$/.test(handle)) {
        throw new Error("Usernames are 3 to 24 characters: lowercase letters, numbers, - and _.");
      }
      if (!label) throw new Error("Give your agent a name.");
      const amt = (id) => toUnits($(id).value, 6);
      const lim = { tx: amt("agentTx"), day: amt("agentDay"), txZ: amt("agentTxZbr"), dayZ: amt("agentDayZbr") };
      if (lim.tx <= 0n || lim.txZ < 0n) throw new Error("The limit per payment must be above zero.");
      if (lim.tx > lim.day || lim.txZ > lim.dayZ) throw new Error("The limit per payment can’t be higher than the limit per day.");
      const given = $("agentAddr").value.trim();
      if (given) checkAddress(given);
      const keys = given ? null : await ZabraKeyring.generate();
      const agentAddress = given || keys.address;
      if (!principal) {
        if (!account.kemPublicKeyHex) throw new Error("Sign in again before choosing a username.");
        let metadataUri = "";
        if (account.embedded?.keyring) {
          try {
            const pkHash = (await loadProver()).deriveOwnerPkHash(account.embedded.keyring.starkSkHex);
            metadataUri = `zabra-stark-pk:${pkHash}`;
          } catch { /* optional */ }
        }
        await submit([msgRegisterPrincipal({
          creator: account.address, handle,
          attestationCommitment: `sha256:devnet-${handle}`,
          kemPubKeyHex: account.kemPublicKeyHex,
          metadataUri,
        })]);
        principal = { handle };
      }
      const res = await submit([
        msgRegisterAgent({ principal: account.address, agentAddress, label, maxPerTxUzbr: lim.txZ.toString(), dailySpendLimitUzbr: lim.dayZ.toString() }),
        msgSetAgentDenomLimit({ principal: account.address, agentAddress, denom: "uusdc", maxPerTx: lim.tx.toString(), dailySpendLimit: lim.day.toString() }),
      ], 700_000n);
      $("agentName").value = "";
      $("agentAddr").value = "";
      await loadAgents();
      return success(`${label} is ready.`, res, keys && h("div", { class: "stack" },
        h("p", null, "Save its key now and give it to your agent. We don’t keep a copy, so you can’t get it later."),
        h("button", { class: "btn quiet", type: "button", onclick: () => saveFile(`zabra-agent-${agentAddress.slice(-6)}.json`,
          JSON.stringify({ label, address: agentAddress, masterSeedHex: bytesToHex(keys.masterSeed) }, null, 2)) }, "Save agent key")));
    });
  });

  /* ----- Activity ----- */

  async function loadActivity() {
    const who = account.address;
    if (!who || !network.online) return;
    const search = (q) => rest(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(q)}&order_by=ORDER_BY_DESC&limit=6`);
    try {
      const [out, inn] = await Promise.all([search(`message.sender='${who}'`), search(`transfer.recipient='${who}'`)]);
      if (who !== account.address || !alive()) return;
      const seen = new Map();
      for (const r of [out, inn]) (r.tx_responses ?? []).forEach((t, i) => seen.set(t.txhash, { ...t, body: t.tx?.body ?? r.txs?.[i]?.body }));
      const list = [...seen.values()].sort((a, b) => Number(b.height) - Number(a.height)).slice(0, 6);
      $("activity").replaceChildren(...(list.length ? list.map((t) => activityRow(t, who)) : [h("li", { class: "quiet-row" }, "Nothing yet. Get some test money to start.")]));
    } catch (err) { $("activity").replaceChildren(h("li", null, errorLine(err))); }
  }

  function activityRow(t, me) {
    const first = t.body?.messages?.[0] ?? {};
    let { title } = describe(first, settings);
    const from = first.payer ?? first.from_address;
    title = from && from !== me ? title.replace(/^(Pay|Send)/, "Received") : past(title);
    if (Number(t.code)) title = `Failed: ${title}`;
    return h("li", null, h("a", { class: "row", href: `./explorer.html?q=${t.txhash}`, "data-app": true },
      h("span", null, title),
      h("time", { datetime: t.timestamp }, new Date(t.timestamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))));
  }

  /* ----- Wiring ----- */

  $("btnStart").addEventListener("click", () => void openAccount());
  $("btnCopy").addEventListener("click", () => void copy(account.address, "Address copied"));
  $("btnFaucet").addEventListener("click", (e) => run(e.currentTarget, $("purseOut"), "Adding…", async () => {
    await getTestMoney();
    return h("p", { class: "on-green" }, "Added 1,000 test USDC and 100 test ZBR.");
  }));
  tabs($("payTabs"));

  function update() {
    if (!alive()) return;
    paintPurse();
    paintDenoms();
    paintSend();
    paintHide();
    if (shownFor !== account.address) {
      shownFor = account.address;
      [notes, notesError, revealed] = [[], null, false];
      $("purseOut").replaceChildren();
      paintPrivate();
      paintPrivateDetails();
      void loadNotes();
      void loadAgents();
      seenHeight = 0;
    }
    // Look again when money has moved, and otherwise only now and then.
    const now = [...balances].join();
    if (now !== seenBalances || network.height - seenHeight >= 60 || network.height < seenHeight || !seenHeight) {
      seenBalances = now;
      seenHeight = network.height;
      void loadActivity();
    }
  }
  void rest("/zabra/settlement/v1/params").then((d) => { feeParams = d.params ?? feeParams; paintSend(); }).catch(() => {});
  update();
  return onChange(update);
}
