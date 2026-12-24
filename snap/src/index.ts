/**
 * Zabra L1 MetaMask Snap (`@zabra/snap`)
 *
 * Derives the exact same 3-key post-quantum identity (`ZabraKeyring`: ML-DSA-65,
 * ML-KEM-768, canonical STARK `sk16`) from MetaMask's isolated entropy endpoint
 * (`snap_getEntropy`), so 30M+ MetaMask users can use Zabra in 2 clicks with ZERO
 * new seed phrases and ZERO weakening to classical `secp256k1`.
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const TEXT_ENC = new TextEncoder();
const GOLDILOCKS_MODULUS = 0xffff_ffff_0000_0001n;

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const s = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function sha256Tag(tag: string, data: Uint8Array): Promise<Uint8Array> {
  const input = concatBytes(TEXT_ENC.encode(tag), data);
  const buf = new Uint8Array(input.byteLength);
  buf.set(input);
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", buf.buffer));
}

function encodeVarint(val: bigint | number): Uint8Array {
  let n = typeof val === "bigint" ? val : BigInt(val);
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return new Uint8Array(out);
}

function encodeFieldBytes(fieldNum: number, bz: Uint8Array): Uint8Array {
  if (bz.length === 0) return new Uint8Array(0);
  return concatBytes(encodeVarint((fieldNum << 3) | 2), encodeVarint(bz.length), bz);
}

function encodeFieldString(fieldNum: number, s: string): Uint8Array {
  return s ? encodeFieldBytes(fieldNum, TEXT_ENC.encode(s)) : new Uint8Array(0);
}

function encodeFieldUint64(fieldNum: number, v: bigint | number | string): Uint8Array {
  const n = BigInt(v);
  return n === 0n ? new Uint8Array(0) : concatBytes(encodeVarint((fieldNum << 3) | 0), encodeVarint(n));
}

function encodeBech32(hrp: string, data20: Uint8Array): string {
  const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const polymod = (values: number[]) => {
    const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let chk = 1;
    for (const v of values) {
      const b = chk >> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
    }
    return chk;
  };
  const hrpExpand = (h: string) => [
    ...Array.from(h, (c) => c.charCodeAt(0) >> 5),
    0,
    ...Array.from(h, (c) => c.charCodeAt(0) & 31),
  ];
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const byte of data20) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((w) => CHARSET[w]).join("")}`;
}

async function deriveSnapKeyring() {
  const entropyHex = await snap.request({
    method: "snap_getEntropy",
    params: { version: 1, salt: "zabra/metamask-snap/master-seed/v1" },
  });
  const masterSeed = hexToBytes(entropyHex).slice(0, 32);
  const mldsaSeed = await sha256Tag("zabra/wallet/mldsa65/v1", masterSeed);
  const kemA = await sha256Tag("zabra/wallet/mlkem768/v1/a", masterSeed);
  const kemB = await sha256Tag("zabra/wallet/mlkem768/v1/b", masterSeed);
  const starkRaw = await sha256Tag("zabra/wallet/stark-sk/v1", masterSeed);

  const dsa = ml_dsa65.keygen(mldsaSeed);
  const kem = ml_kem768.keygen(concatBytes(kemA, kemB));
  const pkBuf = new Uint8Array(dsa.publicKey.byteLength);
  pkBuf.set(dsa.publicKey);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", pkBuf.buffer));
  const address = encodeBech32("zabra", digest.slice(0, 20));

  const sk16 = starkRaw.slice(0, 16);
  const dv = new DataView(sk16.buffer, sk16.byteOffset, 16);
  dv.setBigUint64(0, dv.getBigUint64(0, true) % GOLDILOCKS_MODULUS, true);
  dv.setBigUint64(8, dv.getBigUint64(8, true) % GOLDILOCKS_MODULUS, true);

  return { address, dsa, kem, starkSk16: sk16 };
}

function encodeSignDoc(
  bodyBytes: Uint8Array,
  publicKey: Uint8Array,
  opts: { chainId: string; accountNumber: string; sequence: string; gasLimit: string; feeUzbr: string; denom: string }
): Uint8Array {
  const pubAny = concatBytes(
    encodeFieldString(1, "/cosmos.crypto.mldsa65.PubKey"),
    encodeFieldBytes(2, encodeFieldBytes(1, publicKey))
  );
  const modeInfo = encodeFieldBytes(1, encodeFieldUint64(1, 1));
  const signerInfo = concatBytes(
    encodeFieldBytes(1, pubAny),
    encodeFieldBytes(2, modeInfo),
    encodeFieldUint64(3, opts.sequence)
  );
  const feeParts: Uint8Array[] = [];
  if (BigInt(opts.feeUzbr || "0") > 0n) {
    feeParts.push(encodeFieldBytes(1, concatBytes(encodeFieldString(1, opts.denom), encodeFieldString(2, opts.feeUzbr))));
  }
  feeParts.push(encodeFieldUint64(2, opts.gasLimit));
  const authInfo = concatBytes(encodeFieldBytes(1, signerInfo), encodeFieldBytes(2, concatBytes(...feeParts)));
  return concatBytes(
    encodeFieldBytes(1, bodyBytes),
    encodeFieldBytes(2, authInfo),
    encodeFieldString(3, opts.chainId),
    encodeFieldUint64(4, opts.accountNumber)
  );
}

export async function onRpcRequest({ origin, request }: SnapRpcArgs): Promise<unknown> {
  const kr = await deriveSnapKeyring();

  switch (request.method) {
    case "zabra_getAccount":
      return {
        address: kr.address,
        kemPublicKeyHex: bytesToHex(kr.kem.publicKey),
      };

    case "zabra_signDirect": {
      const p = (request.params ?? {}) as {
        bodyBytesHex: string;
        chainId: string;
        accountNumber: string;
        sequence: string;
        gasLimit: string;
        feeUzbr: string;
        denom: string;
        summary?: string;
      };
      const approved = await snap.request({
        method: "snap_dialog",
        params: {
          type: "confirmation",
          content: {
            type: "panel",
            children: [
              { type: "heading", value: "Sign Zabra Post-Quantum Tx" },
              { type: "text", value: `Origin: ${origin}` },
              { type: "text", value: `Chain: ${p.chainId}` },
              { type: "text", value: `Action: ${p.summary ?? "Zabra transaction"}` },
              { type: "copyable", value: kr.address },
            ],
          },
        },
      });
      if (!approved) throw new Error("User rejected Zabra signature");

      const signDoc = encodeSignDoc(hexToBytes(p.bodyBytesHex), kr.dsa.publicKey, p);
      const signature = ml_dsa65.sign(signDoc, kr.dsa.secretKey);
      return {
        publicKeyHex: bytesToHex(kr.dsa.publicKey),
        signatureHex: bytesToHex(signature),
      };
    }

    case "zabra_decryptMemo": {
      const p = (request.params ?? {}) as {
        kemCiphertextHex: string;
        keyNonceHex: string;
        encryptedDekHex: string;
        memoNonceHex: string;
        ciphertextHex: string;
      };
      const approved = await snap.request({
        method: "snap_dialog",
        params: {
          type: "confirmation",
          content: {
            type: "panel",
            children: [
              { type: "heading", value: "Decrypt Confidential Note Memo" },
              { type: "text", value: `Origin: ${origin} requests access to decrypt one ML-KEM-768 note memo.` },
            ],
          },
        },
      });
      if (!approved) throw new Error("User rejected memo decryption");

      const shared = ml_kem768.decapsulate(hexToBytes(p.kemCiphertextHex), kr.kem.secretKey);
      const kek = await sha256Tag("zabra/pqprivacy/mlkem768/v1", shared);
      const toBuf = (u: Uint8Array) => {
        const c = new Uint8Array(u.byteLength);
        c.set(u);
        return c.buffer;
      };
      const kekKey = await globalThis.crypto.subtle.importKey("raw", toBuf(kek), { name: "AES-GCM" }, false, ["decrypt"]);
      const dek = new Uint8Array(
        await globalThis.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: toBuf(hexToBytes(p.keyNonceHex)), tagLength: 128 },
          kekKey,
          toBuf(hexToBytes(p.encryptedDekHex))
        )
      );
      const dekKey = await globalThis.crypto.subtle.importKey("raw", toBuf(dek), { name: "AES-GCM" }, false, ["decrypt"]);
      const pt = new Uint8Array(
        await globalThis.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: toBuf(hexToBytes(p.memoNonceHex)), tagLength: 128 },
          dekKey,
          toBuf(hexToBytes(p.ciphertextHex))
        )
      );
      return { plaintextHex: bytesToHex(pt) };
    }

    default:
      throw new Error(`Unsupported Zabra Snap RPC method: ${request.method}`);
  }
}
