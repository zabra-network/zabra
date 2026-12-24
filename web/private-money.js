/*
 * Private balance: finding, adding and releasing private money.
 *
 * Each amount made private is one "note" on the network. Its value and secret blinding
 * travel with it in a memo only this account can open, so the balance can always be
 * rebuilt from the network, on any device that holds the account.
 */
import {
  bytesToHex,
  encodePrivateAddress,
  msgConfidentialTransfer,
  msgShield,
  msgUnshield,
  openNoteMemo,
  sealNoteMemo,
  submitRelayedConfidentialTransfer,
  submitRelayedUnshield,
  ZabraStarkWasm,
} from "/sdk/dist/index.js";
import { account, client, log, network, rest, settings, submit } from "./app-shell.js";

const DENOMS = ["uusdc", "uzbr"];
const NONCE_HEX = 24;
let starkLoading = null;

export function loadProver() {
  starkLoading ??= (async () => {
    const res = await fetch("/sdk/wasm/zabra_stark_wasm.wasm");
    if (!res.ok) throw new Error(`Could not load the privacy engine (${res.status})`);
    return ZabraStarkWasm.fromBytes(new Uint8Array(await res.arrayBuffer()));
  })().catch((err) => { starkLoading = null; throw err; });
  return starkLoading;
}

/** A random 16-byte value whose two halves are valid field elements. */
function randomBlinding() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const dv = new DataView(b.buffer);
  const p = 0xffffffff00000001n;
  dv.setBigUint64(0, dv.getBigUint64(0, true) % p, true);
  dv.setBigUint64(8, dv.getBigUint64(8, true) % p, true);
  return bytesToHex(b);
}

async function sealFor(kemPubKey, denom, amount, blinding) {
  const body = new TextEncoder().encode(JSON.stringify({ v: 1, denom, amount, blinding }));
  const memo = await sealNoteMemo(body, kemPubKey);
  return { memoHex: memo.nonceHex + memo.encryptedMemoHex, keyHex: memo.wrappedKeyHex };
}

/** Portable `zpriv:...` code so anyone can pay this account privately. */
export async function getPrivateReceiveCode() {
  const keyring = account.embedded?.keyring;
  if (!keyring) throw new Error("Unlock your account first to get a private receive code.");
  const stark = await loadProver();
  const ownerPk = stark.deriveOwnerPkHash(keyring.starkSkHex);
  return encodePrivateAddress(ownerPk, keyring.kemPublicKey);
}

async function openNote(stark, keyring, ownerPk, denom, leaf) {
  const note = await client().getConfidentialNote(leaf, denom);
  if (note.wrappedKeyHex === "" || note.encryptedMemoHex.length <= NONCE_HEX) return null;
  let memo;
  try {
    const plain = await openNoteMemo(
      note.encryptedMemoHex.slice(NONCE_HEX), note.encryptedMemoHex.slice(0, NONCE_HEX), note.wrappedKeyHex, keyring.kemSecretKey);
    memo = JSON.parse(new TextDecoder().decode(plain));
  } catch { return null; } // Someone else's note.
  if (!Number.isSafeInteger(memo.amount) || memo.amount <= 0 || !/^[0-9a-f]{32}$/.test(memo.blinding ?? "")) return null;
  // Anyone can send a memo claiming any amount. Only count it if the note really commits to it.
  if (stark.noteCommitment(memo.amount, memo.blinding, ownerPk, denom) !== note.commitmentHex) return null;
  return { denom, leaf, amount: memo.amount, blinding: memo.blinding };
}

async function prove(keyring, note, outputs, release) {
  const stark = await loadProver();
  const path = await client().getConfidentialMerklePath(note.leaf, note.denom);
  const pk = stark.deriveOwnerPkHash(keyring.starkSkHex);
  const [a, b] = outputs;
  return stark.proveTransfer({
    sk_hex: keyring.starkSkHex,
    amount_in: note.amount,
    blinding_in_hex: note.blinding,
    merkle_path: path.siblingsHex,
    leaf_index: note.leaf,
    amount_out1: a.amount,
    blinding_out1_hex: a.blinding,
    recipient1_pk_hash_hex: pk,
    amount_out2: b.amount,
    blinding_out2_hex: b.blinding,
    recipient2_pk_hash_hex: pk,
    public_unshield: release,
    denom: note.denom,
  });
}

const empty = () => ({ amount: 0, blinding: randomBlinding() });
const proofFields = (p) => ({
  merkleRootHex: p.merkle_root_hex,
  nullifierHex: p.nullifier_hex,
  cmOut1Hex: p.cm_out1_hex,
  cmOut2Hex: p.cm_out2_hex,
  starkProofHex: p.proof_hex,
});

/* What has already been read, so that a refresh only looks at new notes. Memory only. */
let cache = { address: "", next: {}, notes: [] };
let scanning = null;

/** Every unspent private amount this account owns. */
export function findNotes() {
  scanning ??= scan().finally(() => { scanning = null; });
  return scanning;
}

async function scan() {
  const keyring = account.embedded?.keyring;
  if (!keyring) return [];
  const stark = await loadProver();
  const ownerPk = stark.deriveOwnerPkHash(keyring.starkSkHex);
  if (cache.address !== account.address) cache = { address: account.address, next: {}, notes: [] };
  const mine = cache;
  for (const denom of DENOMS) {
    const audit = await client().getConfidentialAudit(denom);
    const end = Number(audit.pool_state.next_leaf_index);
    for (let i = mine.next[denom] ?? 0; i < end; i += 8) {
      const batch = Array.from({ length: Math.min(8, end - i) }, (_, k) => openNote(stark, keyring, ownerPk, denom, i + k));
      for (const note of (await Promise.all(batch)).filter(Boolean)) {
        // The network keeps a one-way tag for each spent note. Only the owner can compute it.
        const probe = await prove(keyring, note, [empty(), empty()], note.amount);
        note.tag = probe.nullifier_hex;
        mine.notes.push(note);
      }
      mine.next[denom] = Math.min(end, i + 8);
    }
  }
  const spent = await Promise.all(mine.notes.map((n) => rest(`/zabra/confidential/v1/nullifiers/${n.tag}?denom=${encodeURIComponent(n.denom)}`)));
  mine.notes = mine.notes.filter((_, i) => !spent[i].spent);
  return [...mine.notes];
}

export async function makePrivate(denom, units) {
  const keyring = account.embedded.keyring;
  const amount = Number(units);
  if (!Number.isSafeInteger(amount)) throw new Error("That amount is too large to make private at once.");
  const stark = await loadProver();
  const blinding = randomBlinding();
  const memo = await sealFor(keyring.kemPublicKey, denom, amount, blinding);
  return submit([msgShield({
    sender: account.address,
    amountUzbr: amount,
    blindingHex: blinding,
    ownerPkHashHex: stark.deriveOwnerPkHash(keyring.starkSkHex),
    encryptedMemoHex: memo.memoHex,
    wrappedKeyHex: memo.keyHex,
    denom,
  })], 700_000n);
}

/** Releases the whole amount. Uses the confidential relayer when online so your address stays off-chain. */
export async function makePublic(note) {
  const proof = await prove(account.embedded.keyring, note, [empty(), empty()], note.amount);
  const fields = { recipient: account.address, amountUzbr: note.amount, ...proofFields(proof), denom: note.denom };
  if (network.relayer) {
    return submitRelayedUnshield(settings.relay, fields);
  }
  return submit([msgUnshield({ sender: account.address, ...fields })], 2_500_000n);
}

/**
 * Pays another account directly from your private balance (note-to-note) without
 * crossing the public Turnstile. When the relayer is online, the relayer pays gas
 * so your own address never appears anywhere on-chain.
 */
export async function sendPrivately(denom, units, recipientPkHashHex, recipientKemPubKey, availableNotes) {
  const keyring = account.embedded?.keyring;
  if (!keyring) throw new Error("Unlock your account on this page to send privately.");
  const amt = Number(units);
  if (!Number.isSafeInteger(amt) || amt <= 0) throw new Error("Enter a valid private payment amount.");
  const candidates = (availableNotes ?? [])
    .filter((n) => n.denom === denom && n.amount >= amt)
    .sort((a, b) => a.amount - b.amount);
  const note = candidates[0];
  if (!note) {
    throw new Error("No single private note is large enough. Shield enough funds or combine notes first.");
  }
  const change = note.amount - amt;
  const out1 = { amount: amt, blinding: randomBlinding() };
  const out2 = { amount: change, blinding: randomBlinding() };
  const stark = await loadProver();
  const selfPk = stark.deriveOwnerPkHash(keyring.starkSkHex);
  const path = await client().getConfidentialMerklePath(note.leaf, denom);

  const [m1, m2] = await Promise.all([
    sealFor(recipientKemPubKey, denom, out1.amount, out1.blinding),
    change > 0 ? sealFor(keyring.kemPublicKey, denom, out2.amount, out2.blinding) : Promise.resolve({ memoHex: "", keyHex: "" }),
  ]);

  const t0 = performance.now();
  const proof = stark.proveTransfer({
    sk_hex: keyring.starkSkHex,
    amount_in: note.amount,
    blinding_in_hex: note.blinding,
    merkle_path: path.siblingsHex,
    leaf_index: note.leaf,
    amount_out1: out1.amount,
    blinding_out1_hex: out1.blinding,
    recipient1_pk_hash_hex: recipientPkHashHex,
    amount_out2: out2.amount,
    blinding_out2_hex: out2.blinding,
    recipient2_pk_hash_hex: selfPk,
    public_unshield: 0,
    denom,
  });
  const ms = Math.round(performance.now() - t0);
  const payload = {
    ...proofFields(proof),
    encryptedMemo1Hex: m1.memoHex,
    wrappedKey1Hex: m1.keyHex,
    encryptedMemo2Hex: m2.memoHex,
    wrappedKey2Hex: m2.keyHex,
    denom,
  };
  if (network.relayer) {
    const res = await submitRelayedConfidentialTransfer(settings.relay, payload);
    log(`Relayed private payment in ${ms} ms (sender hidden on-chain)`, "ok");
    return { res, relayed: true, ms, bytes: proof.proof_bytes };
  }
  const res = await submit([msgConfidentialTransfer({ sender: account.address, ...payload })], 2_500_000n);
  log(`Direct private payment in ${ms} ms (no relayer connected)`, "ok");
  return { res, relayed: false, ms, bytes: proof.proof_bytes };
}

/** Splits one private amount into two, still private and still yours. Nothing about it is public. */
export async function splitPrivately(note) {
  const keyring = account.embedded.keyring;
  const first = Math.floor(note.amount * 0.6);
  const outs = [first, note.amount - first].map((amount) => ({ amount, blinding: randomBlinding() }));
  const [m1, m2] = await Promise.all(outs.map((o) => sealFor(keyring.kemPublicKey, note.denom, o.amount, o.blinding)));
  const t0 = performance.now();
  const proof = await prove(keyring, note, outs, 0);
  const ms = Math.round(performance.now() - t0);
  log(`Proof made in ${ms} ms (${proof.proof_bytes} bytes)`, "ok");
  const res = await submit([msgConfidentialTransfer({
    sender: account.address,
    ...proofFields(proof),
    encryptedMemo1Hex: m1.memoHex,
    wrappedKey1Hex: m1.keyHex,
    encryptedMemo2Hex: m2.memoHex,
    wrappedKey2Hex: m2.keyHex,
    denom: note.denom,
  })], 2_500_000n);
  return { res, ms, bytes: proof.proof_bytes };
}
