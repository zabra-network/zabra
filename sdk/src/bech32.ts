/**
 * Minimal zero-dependency BIP-173 Bech32 codec & Zabra ML-DSA-65 address derivation.
 *
 * Matches Cosmos SDK v0.55.2 `mldsa65.PubKey.Address()`:
 *   address = bech32.encode("zabra", toWords(SHA-256(mlDsa65PubKey1952B).slice(0, 20)))
 */

import type { Bech32Address } from "./types.ts";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) chk ^= GENERATOR[i];
    }
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function createChecksum(hrp: string, data: number[]): number[] {
  const values = hrpExpand(hrp).concat(data, [0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ 1;
  const out: number[] = [];
  for (let p = 0; p < 6; p++) out.push((mod >>> (5 * (5 - p))) & 31);
  return out;
}

export function toWords(bytes: Uint8Array): number[] {
  let value = 0;
  let bits = 0;
  const result: number[] = [];
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result.push((value >>> bits) & 31);
    }
  }
  if (bits > 0) result.push((value << (5 - bits)) & 31);
  return result;
}

export function fromWords(words: number[]): Uint8Array {
  let value = 0;
  let bits = 0;
  const out: number[] = [];
  for (const word of words) {
    if (word < 0 || word >= 32) throw new Error("Invalid bech32 word");
    value = (value << 5) | word;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
  }
  if (bits >= 5 || ((value << (8 - bits)) & 255) !== 0) {
    throw new Error("Invalid bech32 padding");
  }
  return new Uint8Array(out);
}

export function encodeBech32(hrp: string, words: number[]): string {
  const combined = words.concat(createChecksum(hrp, words));
  let out = `${hrp}1`;
  for (const d of combined) out += CHARSET[d];
  return out;
}

export function decodeBech32(bech: string): { hrp: string; words: number[] } {
  const lower = bech.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lower.length) throw new Error(`Invalid bech32 string: ${bech}`);
  const hrp = lower.slice(0, sep);
  const data: number[] = [];
  for (let i = sep + 1; i < lower.length; i++) {
    const idx = CHARSET.indexOf(lower[i]);
    if (idx === -1) throw new Error(`Invalid bech32 character in ${bech}`);
    data.push(idx);
  }
  if (polymod(hrpExpand(hrp).concat(data)) !== 1) {
    throw new Error(`Invalid bech32 checksum: ${bech}`);
  }
  return { hrp, words: data.slice(0, -6) };
}

/** Derives a Zabra bech32 address from a 1,952-byte ML-DSA-65 public key. */
export async function deriveZabraAddress(
  mlDsa65PubKey: Uint8Array,
  prefix = "zabra"
): Promise<Bech32Address> {
  if (mlDsa65PubKey.length !== 1952) {
    throw new Error(`Expected 1,952-byte ML-DSA-65 public key, got ${mlDsa65PubKey.length}`);
  }
  const copy = new Uint8Array(mlDsa65PubKey.byteLength);
  copy.set(mlDsa65PubKey);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", copy.buffer));
  return encodeBech32(prefix, toWords(digest.slice(0, 20)));
}
