/**
 * Post-quantum ML-DSA-65 wallet for signing & broadcasting real Zabra L1 transactions
 * directly from Node.js or Browsers with zero external wallet/signing dependencies.
 */

import { deriveZabraAddress } from "./bech32.ts";
import type { ZabraClient } from "./client.ts";
import { generateSigningKeyPair, signMessage } from "./pqcrypto.ts";
import {
  encodeAuthInfo,
  encodeProtoMessage,
  encodeSignDoc,
  encodeTxBody,
  encodeTxRaw,
} from "./proto.ts";
import type { Bech32Address, ProtoMessage } from "./types.ts";

export interface SignDirectOptions {
  chainId: string;
  accountNumber: bigint | number;
  sequence: bigint | number;
  gasLimit: bigint | number;
  feeUzbr?: bigint | number;
  denom?: string;
  memo?: string;
}

export class ZabraWallet {
  readonly address: Bech32Address;
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;

  private constructor(address: Bech32Address, publicKey: Uint8Array, secretKey: Uint8Array) {
    this.address = address;
    this.publicKey = publicKey;
    this.secretKey = secretKey;
  }

  static async generate(prefix = "zabra"): Promise<ZabraWallet> {
    const pair = generateSigningKeyPair();
    const address = await deriveZabraAddress(pair.publicKey, prefix);
    return new ZabraWallet(address, pair.publicKey, pair.secretKey);
  }

  static async fromSeed(seed32: Uint8Array, prefix = "zabra"): Promise<ZabraWallet> {
    const pair = generateSigningKeyPair(seed32);
    const address = await deriveZabraAddress(pair.publicKey, prefix);
    return new ZabraWallet(address, pair.publicKey, pair.secretKey);
  }

  signDirectTx(messages: ProtoMessage[], opts: SignDirectOptions): Uint8Array {
    const encodedMsgs = messages.map(encodeProtoMessage);
    const bodyBytes = encodeTxBody(encodedMsgs, opts.memo ?? "");
    const authInfoBytes = encodeAuthInfo(
      this.publicKey,
      opts.sequence,
      opts.gasLimit,
      opts.feeUzbr ?? 0n,
      opts.denom ?? "uzbr"
    );
    const signDocBytes = encodeSignDoc(bodyBytes, authInfoBytes, opts.chainId, opts.accountNumber);
    const sig = signMessage(this.secretKey, signDocBytes);
    return encodeTxRaw(bodyBytes, authInfoBytes, [sig]);
  }

  async signAndBroadcast(
    client: ZabraClient,
    messages: ProtoMessage[],
    opts: {
      gasLimit?: bigint | number;
      feeUzbr?: bigint | number;
      memo?: string;
      waitForCommit?: boolean;
    } = {}
  ): Promise<{ txhash: string; code: number; rawLog: string; height?: string }> {
    const acc = await client.getAccount(this.address);
    const txRaw = this.signDirectTx(messages, {
      chainId: client.chainId,
      accountNumber: acc.accountNumber,
      sequence: acc.sequence,
      gasLimit: opts.gasLimit ?? 600_000n,
      feeUzbr: opts.feeUzbr ?? 0n,
      denom: client.denom,
      memo: opts.memo,
    });
    const res = await client.broadcastTxSync(txRaw);
    if (res.code !== 0 || opts.waitForCommit === false) {
      return res;
    }
    return client.waitForTx(res.txhash);
  }
}
