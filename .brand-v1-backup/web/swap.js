import {
  ZabraClient,
  ZabraConnectClient,
  ZabraEmbeddedWallet,
  ZabraWallet,
  msgWasmExecute,
  queryWasmSmart,
} from "/sdk/dist/index.js";

const $ = (id) => document.getElementById(id);
const restInput = $("restUrl");
if (window.location.hostname === "swap.devnet.zabra.com") {
  restInput.value = "https://api.devnet.zabra.com";
}

const savedAmm = localStorage.getItem("zabra_amm_addr");
if (savedAmm) $("ammAddr").value = savedAmm;
const params = new URLSearchParams(window.location.search);
if (params.get("token")) $("lpDenomB").value = params.get("token");

let activeAddress = null;
let localSigner = null;
let isolatedClient = null;
let lastQuote = null;

const getRest = () => restInput.value.trim().replace(/\/$/, "") || "/rest";
const getChainId = () => $("chainId").value.trim() || "zabra-local-1";
const getAmm = () => {
  const addr = $("ammAddr").value.trim();
  if (addr) localStorage.setItem("zabra_amm_addr", addr);
  return addr;
};

function setWalletStatus(text, ok) {
  const el = $("walletStatus");
  el.textContent = text;
  el.className = `pg-status${ok ? " ok" : ""}`;
}

async function signAndBroadcast(msgs, gasLimit = 500_000) {
  if (!activeAddress) throw new Error("Unlock vault or connect wallet.zabra.com first");
  const client = new ZabraClient(getRest());
  if (localSigner) {
    const acc = await client.getAccountInfo(activeAddress);
    const txRaw = localSigner.signDirectTx(msgs, {
      chainId: getChainId(),
      accountNumber: acc.accountNumber,
      sequence: acc.sequence,
      gasLimit,
      feeUzbr: 0n,
    });
    return client.broadcastTxSync(txRaw);
  }
  if (isolatedClient) {
    return isolatedClient.signAndBroadcast(msgs, { chainId: getChainId(), gasLimit, feeUzbr: 0n });
  }
  throw new Error("No active signer");
}

async function unlockLocal() {
  const saved = localStorage.getItem("zabra_pg_vault");
  const pass = prompt("Local vault passphrase:", "zabra-devnet-2026");
  if (!pass) return;
  if (saved) {
    const emb = await ZabraEmbeddedWallet.unlock(JSON.parse(saved), pass);
    localSigner = new ZabraWallet(emb.keyring.dsaSecretKey, emb.keyring.dsaPublicKey, emb.address);
  } else {
    const { wallet, vault } = await ZabraEmbeddedWallet.createWithPassphrase(pass);
    localStorage.setItem("zabra_pg_vault", JSON.stringify(vault));
    localSigner = new ZabraWallet(wallet.keyring.dsaSecretKey, wallet.keyring.dsaPublicKey, wallet.address);
  }
  isolatedClient = null;
  activeAddress = localSigner.address;
  setWalletStatus(`${activeAddress.slice(0, 12)}…`, true);
}

async function connectIsolated() {
  const walletOrigin = window.location.hostname.endsWith("zabra.com")
    ? "https://wallet.zabra.com"
    : window.location.origin;
  isolatedClient = new ZabraConnectClient(`${walletOrigin}/wallet.html`, walletOrigin);
  const res = await isolatedClient.connect();
  localSigner = null;
  activeAddress = res.address;
  setWalletStatus(`${activeAddress.slice(0, 12)}… (isolated)`, true);
}

async function loadPools() {
  try {
    const amm = getAmm();
    if (!amm) throw new Error("Set AMM Contract Address first");
    const res = await queryWasmSmart(getRest(), amm, { all_pools: {} });
    const pools = res.pools ?? [];
    $("poolCount").textContent = `${pools.length} pools`;
    $("poolsList").textContent = pools.length ? JSON.stringify(pools, null, 2) : "No pools created yet.";
  } catch (err) {
    $("poolsList").textContent = `Load error: ${err.message}`;
  }
}

async function quoteSwap() {
  const amm = getAmm();
  if (!amm) throw new Error("Set AMM Contract Address first");
  const q = await queryWasmSmart(getRest(), amm, {
    simulate_swap: {
      pool_id: Number.parseInt($("swPoolId").value, 10),
      offer_denom: $("swDenom").value.trim(),
      offer_amount: $("swAmt").value.trim(),
    },
  });
  lastQuote = q;
  $("swapOut").textContent = JSON.stringify(q, null, 2);
  return q;
}

$("btnUnlock").addEventListener("click", () => unlockLocal().catch((e) => ($("swapOut").textContent = e.message)));
$("btnIsolated").addEventListener("click", () => connectIsolated().catch((e) => ($("swapOut").textContent = e.message)));
$("btnLoadPools").addEventListener("click", loadPools);
$("btnQuote").addEventListener("click", () => quoteSwap().catch((e) => ($("swapOut").textContent = `Quote error: ${e.message}`)));

$("btnSwap").addEventListener("click", async () => {
  try {
    const q = lastQuote ?? (await quoteSwap());
    const slip = BigInt(Number.parseInt($("swSlip").value, 10) || 100);
    const minOut = (BigInt(q.amount_out) * (10000n - slip)) / 10000n;
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: getAmm(),
        msg: {
          swap: {
            pool_id: Number.parseInt($("swPoolId").value, 10),
            min_amount_out: String(minOut > 0n ? minOut : 1n),
            recipient: null,
          },
        },
        funds: [{ denom: $("swDenom").value.trim(), amount: $("swAmt").value.trim() }],
      }),
    ]);
    $("swapOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(loadPools, 1500);
  } catch (err) {
    $("swapOut").textContent = `Swap error: ${err.message}`;
  }
});

$("btnCreatePool").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: getAmm(),
        msg: { create_pool: { lp_fee_bps: 25 } },
        funds: [
          { denom: $("lpDenomA").value.trim(), amount: $("lpAmtA").value.trim() },
          { denom: $("lpDenomB").value.trim(), amount: $("lpAmtB").value.trim() },
        ],
      }),
    ]);
    $("lpOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(loadPools, 1500);
  } catch (err) {
    $("lpOut").textContent = `Error: ${err.message}`;
  }
});

$("btnAddLp").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: getAmm(),
        msg: { add_liquidity: { pool_id: Number.parseInt($("lpPoolId").value, 10), min_shares: "1" } },
        funds: [
          { denom: $("lpDenomA").value.trim(), amount: $("lpAmtA").value.trim() },
          { denom: $("lpDenomB").value.trim(), amount: $("lpAmtB").value.trim() },
        ],
      }),
    ]);
    $("lpOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(loadPools, 1500);
  } catch (err) {
    $("lpOut").textContent = `Error: ${err.message}`;
  }
});

$("btnRemoveLp").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: getAmm(),
        msg: {
          remove_liquidity: {
            pool_id: Number.parseInt($("lpPoolId").value, 10),
            shares: $("lpShares").value.trim(),
            min_a: "0",
            min_b: "0",
          },
        },
      }),
    ]);
    $("lpOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(loadPools, 1500);
  } catch (err) {
    $("lpOut").textContent = `Error: ${err.message}`;
  }
});

if (savedAmm) loadPools();
