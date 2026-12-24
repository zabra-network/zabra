const $ = (id) => document.getElementById(id);

const restInput = $("restUrl");
const apiKeyInput = $("apiKey");
if (window.location.hostname === "explorer.devnet.zabra.com") {
  restInput.value = "https://api.devnet.zabra.com";
}

function getBase() {
  return restInput.value.trim().replace(/\/$/, "") || "/rest";
}

async function apiGet(path) {
  const headers = {};
  const key = apiKeyInput.value.trim();
  if (key) headers["X-Zabra-Api-Key"] = key;
  const res = await fetch(`${getBase()}${path}`, { headers });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${path}: ${body.slice(0, 180)}`);
  }
  return res.json();
}

function fmtUnits(raw, decimals = 6) {
  const s = String(raw ?? "0");
  if (!/^-?\d+$/.test(s)) return s;
  const neg = s.startsWith("-");
  const digits = neg ? s.slice(1) : s;
  const padded = digits.padStart(decimals + 1, "0");
  const intPart = padded.slice(0, -decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fracPart = padded.slice(-decimals).slice(0, 2);
  return `${neg ? "-" : ""}${intPart}.${fracPart}`;
}

function shortHex(h) {
  if (!h || h.length <= 16) return h || "—";
  return `${h.slice(0, 8)}…${h.slice(-6)}`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setStatus(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = `pg-status${cls ? " " + cls : ""}`;
}

async function lookupQuery(raw) {
  const q = raw.trim();
  const out = $("searchResult");
  if (!q) return;
  out.style.display = "block";
  out.textContent = "Loading…";

  try {
    if (/^\d+$/.test(q)) {
      const data = await apiGet(`/cosmos/base/tendermint/v1beta1/blocks/${q}`);
      const hdr = data.block?.header ?? {};
      const txs = data.block?.data?.txs ?? [];
      out.textContent = JSON.stringify(
        {
          kind: "block",
          height: hdr.height,
          chain_id: hdr.chain_id,
          time: hdr.time,
          hash: data.block_id?.hash,
          proposer_address: hdr.proposer_address,
          tx_count: txs.length,
        },
        null,
        2
      );
      return;
    }

    if (/^[0-9a-fA-F]{64}$/.test(q)) {
      const data = await apiGet(`/cosmos/tx/v1beta1/txs/${q.toUpperCase()}`);
      const r = data.tx_response ?? {};
      out.textContent = JSON.stringify(
        {
          kind: "transaction",
          txhash: r.txhash,
          height: r.height,
          code: r.code,
          gas_wanted: r.gas_wanted,
          gas_used: r.gas_used,
          fee: data.tx?.auth_info?.fee?.amount ?? [],
          messages: (data.tx?.body?.messages ?? []).map((m) => m["@type"]),
          raw_log: r.raw_log,
          events: r.events ?? [],
        },
        null,
        2
      );
      return;
    }

    if (q.startsWith("zabra1")) {
      const [balRes, accRes, princRes, agentRes] = await Promise.allSettled([
        apiGet(`/cosmos/bank/v1beta1/balances/${q}`),
        apiGet(`/cosmos/auth/v1beta1/accounts/${q}`),
        apiGet(`/zabra/kya/v1/principals/${q}`),
        apiGet(`/zabra/kya/v1/agents/${q}`),
      ]);
      out.textContent = JSON.stringify(
        {
          kind: "account",
          address: q,
          balances: balRes.status === "fulfilled" ? balRes.value.balances : [],
          account: accRes.status === "fulfilled" ? accRes.value.account : { error: accRes.reason?.message },
          kya_principal: princRes.status === "fulfilled" ? princRes.value.principal : null,
          kya_agent: agentRes.status === "fulfilled" ? agentRes.value.agent : null,
        },
        null,
        2
      );
      return;
    }

    out.textContent = "Unrecognized query. Enter a block height, 64-hex tx hash, or zabra1... address.";
  } catch (err) {
    out.textContent = `Lookup error: ${err.message}`;
  }
}

async function refreshDashboard() {
  setStatus("connStatus", "Syncing…", "");
  try {
    const [latestRes, valsRes, supplyRes, auditsRes, settleRes, issuerRes, verifRes] = await Promise.allSettled([
      apiGet("/cosmos/base/tendermint/v1beta1/blocks/latest"),
      apiGet("/cosmos/staking/v1beta1/validators?status=BOND_STATUS_BONDED"),
      apiGet("/cosmos/bank/v1beta1/supply"),
      apiGet("/zabra/confidential/v1/audits"),
      apiGet("/zabra/settlement/v1/denom-stats"),
      apiGet("/zabra/issuer/v1/assets"),
      apiGet("/zabra/verifier/v1/attestations"),
    ]);

    let latestHeight = 0;
    if (latestRes.status === "fulfilled") {
      const hdr = latestRes.value.block?.header ?? {};
      latestHeight = Number(hdr.height ?? 0);
      $("kpiChain").textContent = hdr.chain_id ?? "—";
      $("kpiHeight").textContent = latestHeight.toLocaleString();
      setStatus("connStatus", `Online • #${latestHeight}`, "ok");
    } else {
      setStatus("connStatus", "Offline", "err");
    }

    if (valsRes.status === "fulfilled") {
      $("kpiVals").textContent = String((valsRes.value.validators ?? []).length);
    }

    if (supplyRes.status === "fulfilled") {
      const coins = supplyRes.value.supply ?? [];
      const uzbr = coins.find((c) => c.denom === "uzbr")?.amount ?? "0";
      const uusdc = coins.find((c) => c.denom === "uusdc")?.amount ?? "0";
      $("kpiUzbr").textContent = fmtUnits(uzbr);
      $("kpiUusdc").textContent = fmtUnits(uusdc);
    }

    // Confidential pools & Turnstile health
    const auditBody = $("tblAudits").querySelector("tbody");
    if (auditsRes.status === "fulfilled") {
      const audits = auditsRes.value.audits ?? [];
      $("poolCount").textContent = `${audits.length} pools`;
      const allOk =
        audits.length > 0 &&
        audits.every((a) => a.supply_audit?.conservation_ok !== false && a.supply_audit?.turnstile_ok !== false);
      $("kpiTurnstile").textContent = allOk ? "SOLVENT" : "CHECK";
      setStatus("auditBadge", allOk ? "ALL POOLS SOLVENT" : "AUDIT ALERT", allOk ? "ok" : "err");
      auditBody.innerHTML = audits.length
        ? audits
            .map((a) => {
              const ps = a.pool_state ?? {};
              const sa = a.supply_audit ?? {};
              return `<tr>
                <td>${esc(ps.denom || "uzbr")}</td>
                <td>${esc(ps.asset_id ?? "—")}</td>
                <td>${esc(fmtUnits(ps.total_shielded_uzbr))}</td>
                <td>${esc(fmtUnits(ps.total_unshielded_uzbr))}</td>
                <td>${esc(fmtUnits(a.live_pool_balance_uzbr))}</td>
                <td>${sa.conservation_ok !== false ? "OK" : "FAIL"}</td>
                <td>${sa.turnstile_ok !== false ? "OK" : "FAIL"}</td>
                <td>${ps.paused ? "PAUSED" : "LIVE"}</td>
              </tr>`;
            })
            .join("")
        : `<tr><td colspan="8">No pools reported</td></tr>`;
    } else {
      setStatus("auditBadge", "Audit unavailable", "");
      auditBody.innerHTML = `<tr><td colspan="8">${esc(auditsRes.reason?.message)}</td></tr>`;
    }

    // Settlement multi-denom stats
    const settleBody = $("tblSettlement").querySelector("tbody");
    if (settleRes.status === "fulfilled") {
      const rows = settleRes.value.stats ?? [];
      $("settlementCount").textContent = `${rows.length} denoms`;
      settleBody.innerHTML = rows.length
        ? rows
            .map(
              (s) => `<tr>
                <td>${esc(s.denom)}</td>
                <td>${esc(fmtUnits(s.total_volume))}</td>
                <td>${esc(fmtUnits(s.total_staker_fees))}</td>
                <td>${esc(fmtUnits(s.total_treasury_fees))}</td>
                <td>${esc(fmtUnits(s.total_burned))}</td>
                <td>${esc(fmtUnits(s.total_buyback_routed))}</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="6">No settlements yet</td></tr>`;
    } else {
      settleBody.innerHTML = `<tr><td colspan="6">${esc(settleRes.reason?.message)}</td></tr>`;
    }

    // Issuer regulated native assets
    const issuerBody = $("tblIssuer").querySelector("tbody");
    if (issuerRes.status === "fulfilled") {
      const assets = issuerRes.value.assets ?? [];
      $("issuerCount").textContent = `${assets.length} assets`;
      issuerBody.innerHTML = assets.length
        ? assets
            .map(
              (a) => `<tr>
                <td>${esc(a.denom)}</td>
                <td>${esc(fmtUnits(a.total_minted))}</td>
                <td>${esc(fmtUnits(a.supply_cap))}</td>
                <td>${a.paused ? "PAUSED" : "ACTIVE"}</td>
                <td>${esc(shortHex(a.issuer))}</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="5">No regulated assets registered yet</td></tr>`;
    } else {
      issuerBody.innerHTML = `<tr><td colspan="5">${esc(issuerRes.reason?.message)}</td></tr>`;
    }

    // Verified Lean 4 programs
    const verifBody = $("tblVerifier").querySelector("tbody");
    if (verifRes.status === "fulfilled") {
      const list = verifRes.value.attestations ?? [];
      $("verifierCount").textContent = `${list.length} programs`;
      verifBody.innerHTML = list.length
        ? list
            .map(
              (v) => `<tr>
                <td>${esc(v.code_id)}</td>
                <td>${esc(String(v.tier ?? "").replace("VERIFICATION_TIER_", ""))}</td>
                <td>${esc(String(v.category ?? "").replace("PROGRAM_CATEGORY_", ""))}</td>
                <td>${v.quorum_reached ? "REACHED" : "PENDING"}</td>
                <td>${esc(shortHex(v.code_hash))}</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="5">No attestations registered yet</td></tr>`;
    } else {
      verifBody.innerHTML = `<tr><td colspan="5">${esc(verifRes.reason?.message)}</td></tr>`;
    }

    // Recent blocks
    const blocksBody = $("tblBlocks").querySelector("tbody");
    if (latestHeight > 0) {
      const heights = [];
      for (let h = latestHeight; h >= Math.max(1, latestHeight - 7); h--) heights.push(h);
      const blockRes = await Promise.allSettled(
        heights.map((h) => apiGet(`/cosmos/base/tendermint/v1beta1/blocks/${h}`))
      );
      blocksBody.innerHTML = blockRes
        .filter((r) => r.status === "fulfilled")
        .map((r) => {
          const b = r.value.block ?? {};
          const hdr = b.header ?? {};
          const txs = b.data?.txs ?? [];
          const timeStr = hdr.time ? new Date(hdr.time).toISOString().slice(11, 19) : "—";
          return `<tr>
            <td><button class="ex-link" data-height="${esc(hdr.height)}">#${esc(hdr.height)}</button></td>
            <td>${txs.length}</td>
            <td>${esc(timeStr)}</td>
            <td>${esc(shortHex(r.value.block_id?.hash))}</td>
          </tr>`;
        })
        .join("");
      blocksBody.querySelectorAll("button[data-height]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const h = btn.getAttribute("data-height");
          $("searchInput").value = h;
          lookupQuery(h);
        });
      });
    } else {
      blocksBody.innerHTML = `<tr><td colspan="4">Waiting for blocks…</td></tr>`;
    }
  } catch (err) {
    setStatus("connStatus", "Error", "err");
  }
}

$("btnSync").addEventListener("click", refreshDashboard);
$("btnSearch").addEventListener("click", () => lookupQuery($("searchInput").value));
$("searchInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") lookupQuery($("searchInput").value);
});

refreshDashboard();
