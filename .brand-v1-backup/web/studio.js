import {
  ZabraClient,
  ZabraConnectClient,
  ZabraEmbeddedWallet,
  ZabraWallet,
  msgChangeDenomAdmin,
  msgCreateDenom,
  msgTokenFactoryBurn,
  msgTokenFactoryMint,
  msgWasmExecute,
  msgWasmInstantiate,
  queryTokenFactoryDenoms,
  queryWasmSmart,
} from "/sdk/dist/index.js";

const $ = (id) => document.getElementById(id);
const restInput = $("restUrl");
if (window.location.hostname === "studio.devnet.zabra.com") {
  restInput.value = "https://api.devnet.zabra.com";
}

let activeAddress = null;
let localSigner = null;
let isolatedClient = null;

const getRest = () => restInput.value.trim().replace(/\/$/, "") || "/rest";
const getChainId = () => $("chainId").value.trim() || "zabra-local-1";

function setWalletStatus(text, ok) {
  const el = $("walletStatus");
  el.textContent = text;
  el.className = `pg-status${ok ? " ok" : ""}`;
}

async function signAndBroadcast(msgs, gasLimit = 500_000) {
  if (!activeAddress) throw new Error("Unlock local vault or connect wallet.zabra.com first");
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
  const pass = $("walletPass").value;
  const saved = localStorage.getItem("zabra_pg_vault");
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
  if (!$("mgrRecip").value) $("mgrRecip").value = activeAddress;
  if (!$("nftOwner").value) $("nftOwner").value = activeAddress;
}

async function connectIsolated() {
  const walletOrigin =
    window.location.hostname.endsWith("zabra.com")
      ? "https://wallet.zabra.com"
      : window.location.origin;
  isolatedClient = new ZabraConnectClient(`${walletOrigin}/wallet.html`, walletOrigin);
  const res = await isolatedClient.connect();
  localSigner = null;
  activeAddress = res.address;
  setWalletStatus(`${activeAddress.slice(0, 12)}… (isolated)`, true);
}

async function refreshDenoms() {
  try {
    const denoms = await queryTokenFactoryDenoms(getRest());
    $("denomCount").textContent = `${denoms.length} tokens`;
    $("denomsList").textContent = denoms.length
      ? JSON.stringify(
          denoms.map((d) => ({
            denom: d.denom,
            symbol: d.symbol,
            minted: d.total_minted,
            burned: d.total_burned,
            max_supply: d.max_supply,
            admin: d.admin || "RENOUNCED",
          })),
          null,
          2
        )
      : "No factory tokens deployed yet.";
  } catch (err) {
    $("denomsList").textContent = `Registry error: ${err.message}`;
  }
}

function updateSeedLink() {
  const d = $("mgrDenom").value.trim();
  $("btnSeedLink").href = d ? `./swap.html?token=${encodeURIComponent(d)}` : "./swap.html";
}

$("btnUnlock").addEventListener("click", () => unlockLocal().catch((e) => ($("tfOut").textContent = `Wallet error: ${e.message}`)));
$("btnIsolated").addEventListener("click", () => connectIsolated().catch((e) => ($("tfOut").textContent = `Popup error: ${e.message}`)));
$("btnRefreshDenoms").addEventListener("click", refreshDenoms);
$("mgrDenom").addEventListener("input", updateSeedLink);

$("btnCreateDenom").addEventListener("click", async () => {
  try {
    const sub = $("tfSub").value.trim().toLowerCase();
    const res = await signAndBroadcast([
      msgCreateDenom({
        creator: activeAddress,
        subdenom: sub,
        name: $("tfName").value.trim() || sub,
        symbol: $("tfSymbol").value.trim() || sub.toUpperCase(),
        decimals: Number.parseInt($("tfDecimals").value, 10) || 6,
        metadataUri: $("tfUri").value.trim(),
        maxSupply: $("tfMax").value.trim() || "0",
        initialSupply: $("tfInit").value.trim() || "0",
      }),
    ]);
    const fullDenom = `factory/${activeAddress}/${sub}`;
    $("mgrDenom").value = fullDenom;
    updateSeedLink();
    $("tfOut").textContent = JSON.stringify({ denom: fullDenom, tx: res }, null, 2);
    setTimeout(refreshDenoms, 1500);
  } catch (err) {
    $("tfOut").textContent = `Error: ${err.message}`;
  }
});

$("btnMintDenom").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgTokenFactoryMint({
        sender: activeAddress,
        denom: $("mgrDenom").value.trim(),
        recipient: $("mgrRecip").value.trim() || activeAddress,
        amount: $("mgrAmount").value.trim(),
      }),
    ]);
    $("tfOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(refreshDenoms, 1500);
  } catch (err) {
    $("tfOut").textContent = `Error: ${err.message}`;
  }
});

$("btnBurnDenom").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgTokenFactoryBurn({
        sender: activeAddress,
        denom: $("mgrDenom").value.trim(),
        amount: $("mgrAmount").value.trim(),
      }),
    ]);
    $("tfOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(refreshDenoms, 1500);
  } catch (err) {
    $("tfOut").textContent = `Error: ${err.message}`;
  }
});

$("btnRenounce").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgChangeDenomAdmin({
        sender: activeAddress,
        denom: $("mgrDenom").value.trim(),
        newAdmin: "",
      }),
    ]);
    $("tfOut").textContent = JSON.stringify(res, null, 2);
    setTimeout(refreshDenoms, 1500);
  } catch (err) {
    $("tfOut").textContent = `Error: ${err.message}`;
  }
});

$("btnDeployNft").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgWasmInstantiate({
        sender: activeAddress,
        admin: activeAddress,
        codeId: $("nftCodeId").value.trim(),
        label: $("nftName").value.trim() || "zabra-nft-collection",
        msg: {
          name: $("nftName").value.trim() || "Zabra Collection",
          symbol: $("nftSymbol").value.trim() || "ZNFT",
          max_supply: Number.parseInt($("nftMax").value, 10) || 0,
          royalty_bps: Number.parseInt($("nftRoyalty").value, 10) || 0,
          royalty_recipient: activeAddress,
          kya_handle: $("nftKya").value.trim() || null,
        },
      }),
    ]);
    $("nftOut").textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    $("nftOut").textContent = `Error: ${err.message}`;
  }
});

$("btnMintNft").addEventListener("click", async () => {
  try {
    const enc = $("nftEnc").value.trim();
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: $("nftContract").value.trim(),
        msg: {
          mint: {
            token_id: $("nftTokenId").value.trim(),
            owner: $("nftOwner").value.trim() || activeAddress,
            token_uri: $("nftUri").value.trim(),
            encrypted_metadata_hex: enc || null,
            wrapped_key_hex: null,
          },
        },
      }),
    ]);
    $("nftOut").textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    $("nftOut").textContent = `Error: ${err.message}`;
  }
});

$("btnTransferNft").addEventListener("click", async () => {
  try {
    const res = await signAndBroadcast([
      msgWasmExecute({
        sender: activeAddress,
        contract: $("nftContract").value.trim(),
        msg: {
          transfer: {
            token_id: $("nftTokenId").value.trim(),
            recipient: $("nftOwner").value.trim(),
          },
        },
      }),
    ]);
    $("nftOut").textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    $("nftOut").textContent = `Error: ${err.message}`;
  }
});

$("btnQueryNft").addEventListener("click", async () => {
  try {
    const c = $("nftContract").value.trim();
    const [info, all] = await Promise.all([
      queryWasmSmart(getRest(), c, { collection_info: {} }),
      queryWasmSmart(getRest(), c, { all_tokens: { limit: 25 } }),
    ]);
    $("nftOut").textContent = JSON.stringify({ collection: info, tokens: all }, null, 2);
  } catch (err) {
    $("nftOut").textContent = `Query error: ${err.message}`;
  }
});

refreshDenoms();
