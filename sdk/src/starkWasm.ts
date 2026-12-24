/**
 * Zero-dependency WebAssembly loader for Zabra's Winterfell 0.13.1 post-quantum
 * STARK prover & verifier (`zabra_stark_wasm.wasm`). Works in both Browsers and Node.js.
 */

import { bytesToHex, hexToBytes } from "./pqcrypto.ts";

export interface StarkTransferWitness {
  sk_hex: string;
  amount_in: number;
  blinding_in_hex: string;
  merkle_path: string[];
  leaf_index: number;
  amount_out1: number;
  blinding_out1_hex: string;
  recipient1_pk_hash_hex: string;
  amount_out2: number;
  blinding_out2_hex: string;
  recipient2_pk_hash_hex: string;
  public_unshield: number;
  denom?: string;
  asset_id?: number;
  blinding_seed_hex?: string;
}

export interface StarkProveResult {
  merkle_root_hex: string;
  nullifier_hex: string;
  cm_out1_hex: string;
  cm_out2_hex: string;
  public_unshield: number;
  asset_id: number;
  pub_inputs_hex: string;
  proof_hex: string;
  proof_bytes: number;
}

interface StarkWasmExports {
  memory: WebAssembly.Memory;
  wasm_alloc(len: number): number;
  wasm_dealloc(ptr: number, len: number): void;
  wasm_derive_pk(skPtr: number, skLen: number, outPtr: number): number;
  wasm_asset_id(denomPtr: number, denomLen: number): bigint;
  wasm_note_commitment(assetId: bigint, amount: bigint, blindingPtr: number, pkPtr: number, outPtr: number): number;
  wasm_prove_transfer_json(reqPtr: number, reqLen: number, outPtrSlot: number, outLenSlot: number): number;
  wasm_verify_transfer(pubPtr: number, pubLen: number, proofPtr: number, proofLen: number): number;
}

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder();

export class ZabraStarkWasm {
  private readonly ex: StarkWasmExports;

  private constructor(exports: StarkWasmExports) {
    this.ex = exports;
  }

  static async fromBytes(wasmBytes: Uint8Array | ArrayBuffer): Promise<ZabraStarkWasm> {
    const source: ArrayBuffer =
      wasmBytes instanceof ArrayBuffer
        ? wasmBytes
        : (() => {
            const copy = new Uint8Array(wasmBytes.byteLength);
            copy.set(wasmBytes);
            return copy.buffer;
          })();
    const { instance } = await WebAssembly.instantiate(source, {});
    return new ZabraStarkWasm(instance.exports as unknown as StarkWasmExports);
  }

  private writeBytes(bytes: Uint8Array): number {
    const ptr = this.ex.wasm_alloc(bytes.length);
    if (!ptr) throw new Error("WASM allocation failed");
    new Uint8Array(this.ex.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }

  deriveOwnerPkHash(skHex: string): string {
    const sk = hexToBytes(skHex);
    if (sk.length !== 16) throw new Error("sk_hex must be 16 bytes");
    const skPtr = this.writeBytes(sk);
    const outPtr = this.ex.wasm_alloc(32);
    try {
      const rc = this.ex.wasm_derive_pk(skPtr, sk.length, outPtr);
      if (rc !== 0) throw new Error(`wasm_derive_pk failed (code=${rc})`);
      const out = new Uint8Array(this.ex.memory.buffer, outPtr, 32).slice();
      return bytesToHex(out);
    } finally {
      this.ex.wasm_dealloc(skPtr, sk.length);
      this.ex.wasm_dealloc(outPtr, 32);
    }
  }

  assetId(denom: string): number {
    const bytes = TEXT_ENC.encode(denom);
    const ptr = this.writeBytes(bytes);
    try {
      const id = this.ex.wasm_asset_id(ptr, bytes.length);
      return Number(id);
    } finally {
      this.ex.wasm_dealloc(ptr, bytes.length);
    }
  }

  noteCommitment(
    amount: number | bigint,
    blindingHex: string,
    ownerPkHashHex: string,
    denom = "uzbr"
  ): string {
    const aid = BigInt(this.assetId(denom));
    const b = hexToBytes(blindingHex);
    const pk = hexToBytes(ownerPkHashHex);
    const bPtr = this.writeBytes(b);
    const pkPtr = this.writeBytes(pk);
    const outPtr = this.ex.wasm_alloc(32);
    try {
      const rc = this.ex.wasm_note_commitment(aid, BigInt(amount), bPtr, pkPtr, outPtr);
      if (rc !== 0) throw new Error(`wasm_note_commitment failed (code=${rc})`);
      return bytesToHex(new Uint8Array(this.ex.memory.buffer, outPtr, 32).slice());
    } finally {
      this.ex.wasm_dealloc(bPtr, b.length);
      this.ex.wasm_dealloc(pkPtr, pk.length);
      this.ex.wasm_dealloc(outPtr, 32);
    }
  }

  proveTransfer(witness: StarkTransferWitness): StarkProveResult {
    // Always supply fresh WebCrypto CSPRNG entropy for the 128 ZK blinding rows.
    const enriched: StarkTransferWitness = witness.blinding_seed_hex
      ? witness
      : {
          ...witness,
          blinding_seed_hex: bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32))),
        };
    const reqBytes = TEXT_ENC.encode(JSON.stringify(enriched));
    const reqPtr = this.writeBytes(reqBytes);
    const outPtrSlot = this.ex.wasm_alloc(4);
    const outLenSlot = this.ex.wasm_alloc(4);
    try {
      const rc = this.ex.wasm_prove_transfer_json(reqPtr, reqBytes.length, outPtrSlot, outLenSlot);
      if (rc !== 0) throw new Error(`wasm_prove_transfer_json failed (code=${rc})`);
      const view = new DataView(this.ex.memory.buffer);
      const outPtr = view.getUint32(outPtrSlot, true);
      const outLen = view.getUint32(outLenSlot, true);
      try {
        const jsonBytes = new Uint8Array(this.ex.memory.buffer, outPtr, outLen).slice();
        return JSON.parse(TEXT_DEC.decode(jsonBytes)) as StarkProveResult;
      } finally {
        this.ex.wasm_dealloc(outPtr, outLen);
      }
    } finally {
      this.ex.wasm_dealloc(reqPtr, reqBytes.length);
      this.ex.wasm_dealloc(outPtrSlot, 4);
      this.ex.wasm_dealloc(outLenSlot, 4);
    }
  }

  verifyTransfer(pubInputsHex: string, proofHex: string): boolean {
    const pub = hexToBytes(pubInputsHex);
    const proof = hexToBytes(proofHex);
    const pubPtr = this.writeBytes(pub);
    const proofPtr = this.writeBytes(proof);
    try {
      return this.ex.wasm_verify_transfer(pubPtr, pub.length, proofPtr, proof.length) === 0;
    } finally {
      this.ex.wasm_dealloc(pubPtr, pub.length);
      this.ex.wasm_dealloc(proofPtr, proof.length);
    }
  }
}

/** Convenience loader for Node.js environments (keeps package browser-clean without @types/node). */
export async function loadNodeStarkWasm(customPath?: string): Promise<ZabraStarkWasm> {
  const fsMod = "node:fs/promises";
  const urlMod = "node:url";
  const { readFile } = (await import(/* @vite-ignore */ fsMod)) as {
    readFile: (path: string) => Promise<Uint8Array>;
  };
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlMod)) as {
    fileURLToPath: (url: URL) => string;
  };
  const target = customPath ?? fileURLToPath(new URL("../wasm/zabra_stark_wasm.wasm", import.meta.url));
  const bytes = await readFile(target);
  return ZabraStarkWasm.fromBytes(bytes);
}
