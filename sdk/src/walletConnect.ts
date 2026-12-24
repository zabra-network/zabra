/**
 * Cross-origin Isolated Signer (`wallet.zabra.com`) & MetaMask Snap (`@zabra/snap`)
 * adapters implementing the standard `ZabraWindowProvider` interface.
 *
 * Security model:
 *   - Third-party dApps NEVER touch `masterSeed`, ML-DSA-65 secret keys, ML-KEM-768
 *     secret keys, or STARK `sk16` spend secrets.
 *   - Every RPC message strictly validates `event.origin === new URL(walletUrl).origin`
 *     and matches an unpredictable per-request `requestId`.
 *   - Switching between `ZabraConnectClient` (wallet.zabra.com), `ZabraSnapProvider`
 *     (MetaMask Snap), or a future Privy/Turnkey adapter is a single-line swap.
 */

import type { ZabraClient } from "./client.ts";
import type { ZabraKeyring, ZabraWindowProvider } from "./passkeyWallet.ts";
import { bytesToHex, hexToBytes } from "./pqcrypto.ts";
import {
  encodeAuthInfo,
  encodeProtoMessage,
  encodeSignDoc,
  encodeTxBody,
  encodeTxRaw,
} from "./proto.ts";
import type { StarkProveResult, StarkTransferWitness, ZabraStarkWasm } from "./starkWasm.ts";
import type { Bech32Address, HexString, ProtoMessage } from "./types.ts";
import type { SignDirectOptions } from "./wallet.ts";

export const ZABRA_WALLET_CHANNEL = "zabra-wallet-v1";
export const DEFAULT_ISOLATED_WALLET_URL = "https://wallet.zabra.com";
export const DEFAULT_ZABRA_SNAP_ID = "npm:@zabra/snap";

export type WalletRpcMethod =
  | "zabra_connect"
  | "zabra_signDirect"
  | "zabra_proveConfidentialTransfer";

export interface WalletRpcRequest {
  channel: typeof ZABRA_WALLET_CHANNEL;
  kind: "request";
  requestId: string;
  method: WalletRpcMethod;
  payload: Record<string, unknown>;
}

export interface WalletRpcResponse {
  channel: typeof ZABRA_WALLET_CHANNEL;
  kind: "response";
  requestId: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

/** Injectable postMessage transport so tests can verify origin checks deterministically. */
export interface WalletPopupTransport {
  send(msg: WalletRpcRequest, targetOrigin: string): void;
  onMessage(handler: (data: unknown, origin: string) => void): () => void;
  close(): void;
}

export interface ConnectSessionInfo {
  address: Bech32Address;
  kemPublicKeyHex: HexString;
}

export interface ZabraConnectOptions {
  walletUrl?: string;
  timeoutMs?: number;
  transportFactory?: (walletUrl: string, targetOrigin: string) => WalletPopupTransport;
}

function randomRequestId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function createBrowserPopupTransport(walletUrl: string): WalletPopupTransport {
  const g = globalThis as unknown as {
    open?: (url: string, target: string, features: string) => {
      postMessage: (msg: unknown, targetOrigin: string) => void;
      close: () => void;
      closed: boolean;
    } | null;
    addEventListener?: (t: string, h: (ev: { data: unknown; origin: string }) => void) => void;
    removeEventListener?: (t: string, h: (ev: { data: unknown; origin: string }) => void) => void;
  };
  if (!g.open || !g.addEventListener || !g.removeEventListener) {
    throw new Error("Browser popup APIs are unavailable; supply a custom transportFactory");
  }
  const popup = g.open(walletUrl, "zabra-wallet", "popup=yes,width=440,height=680");
  if (!popup) {
    throw new Error("Wallet popup was blocked by the browser");
  }
  return {
    send(msg, targetOrigin) {
      popup.postMessage(msg, targetOrigin);
    },
    onMessage(handler) {
      const listener = (ev: { data: unknown; origin: string }) => handler(ev.data, ev.origin);
      g.addEventListener!("message", listener);
      return () => g.removeEventListener!("message", listener);
    },
    close() {
      if (!popup.closed) popup.close();
    },
  };
}

/**
 * dApp-side client talking to the isolated-origin `wallet.zabra.com` signer
 * strictly over origin-checked `postMessage`.
 */
export class ZabraConnectClient implements ZabraWindowProvider {
  readonly isZabra = true as const;
  readonly version = "1" as const;
  readonly walletUrl: string;
  readonly targetOrigin: string;
  private readonly timeoutMs: number;
  private readonly transportFactory: (walletUrl: string, targetOrigin: string) => WalletPopupTransport;
  private transport: WalletPopupTransport | null = null;
  private session: ConnectSessionInfo | null = null;

  constructor(opts: ZabraConnectOptions = {}) {
    this.walletUrl = opts.walletUrl ?? DEFAULT_ISOLATED_WALLET_URL;
    this.targetOrigin = new URL(this.walletUrl).origin;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.transportFactory = opts.transportFactory ?? ((url) => createBrowserPopupTransport(url));
  }

  private ensureTransport(): WalletPopupTransport {
    if (!this.transport) {
      this.transport = this.transportFactory(this.walletUrl, this.targetOrigin);
    }
    return this.transport;
  }

  private rpc(method: WalletRpcMethod, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const transport = this.ensureTransport();
    const requestId = randomRequestId();
    const req: WalletRpcRequest = {
      channel: ZABRA_WALLET_CHANNEL,
      kind: "request",
      requestId,
      method,
      payload,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error(`Zabra wallet request timed out (${method})`));
      }, this.timeoutMs);

      const unsub = transport.onMessage((data, origin) => {
        // STRICT ORIGIN CHECK: never accept messages from any origin other than walletUrl.origin
        if (origin !== this.targetOrigin) return;
        const msg = data as Partial<WalletRpcResponse> | null;
        if (!msg || msg.channel !== ZABRA_WALLET_CHANNEL || msg.kind !== "response") return;
        if (msg.requestId !== requestId) return;
        clearTimeout(timer);
        unsub();
        if (msg.ok) {
          resolve(msg.result ?? {});
        } else {
          reject(new Error(msg.error ?? "Wallet rejected request"));
        }
      });

      transport.send(req, this.targetOrigin);
    });
  }

  async connect(): Promise<ConnectSessionInfo> {
    const res = await this.rpc("zabra_connect", {});
    const info: ConnectSessionInfo = {
      address: String(res.address ?? ""),
      kemPublicKeyHex: String(res.kemPublicKeyHex ?? ""),
    };
    if (!info.address) throw new Error("Wallet returned empty address");
    this.session = info;
    return info;
  }

  getAddress(): Bech32Address {
    if (!this.session) throw new Error("ZabraConnectClient is not connected");
    return this.session.address;
  }

  getKemPublicKeyHex(): HexString {
    if (!this.session) throw new Error("ZabraConnectClient is not connected");
    return this.session.kemPublicKeyHex;
  }

  /** Private spend keys NEVER leave the isolated wallet origin. */
  getStarkSkHex(): HexString {
    throw new Error("STARK spend secret stays strictly inside isolated wallet origin; call proveConfidentialTransfer()");
  }

  signDirect(_messages: ProtoMessage[], _opts: SignDirectOptions): Uint8Array {
    throw new Error("Use async signAndBroadcast() or signDirectAsync() with isolated-origin ZabraConnectClient");
  }

  async signDirectAsync(messages: ProtoMessage[], opts: SignDirectOptions): Promise<Uint8Array> {
    const res = await this.rpc("zabra_signDirect", {
      messages,
      opts: {
        chainId: opts.chainId,
        accountNumber: String(opts.accountNumber),
        sequence: String(opts.sequence),
        gasLimit: String(opts.gasLimit),
        feeUzbr: String(opts.feeUzbr ?? 0n),
        denom: opts.denom ?? "uzbr",
        memo: opts.memo ?? "",
      },
    });
    const txHex = String(res.txRawHex ?? "");
    if (!txHex) throw new Error("Wallet returned empty signed transaction");
    return hexToBytes(txHex);
  }

  async proveConfidentialTransfer(
    witness: Omit<StarkTransferWitness, "sk_hex">
  ): Promise<StarkProveResult> {
    const res = await this.rpc("zabra_proveConfidentialTransfer", { witness });
    return res as unknown as StarkProveResult;
  }

  async signAndBroadcast(
    client: ZabraClient,
    messages: ProtoMessage[],
    opts: { gasLimit?: bigint | number; feeUzbr?: bigint | number; memo?: string; waitForCommit?: boolean } = {}
  ): Promise<{ txhash: string; code: number; rawLog: string; height?: string }> {
    const addr = this.getAddress();
    const acc = await client.getAccount(addr);
    const txRaw = await this.signDirectAsync(messages, {
      chainId: client.chainId,
      accountNumber: acc.accountNumber,
      sequence: acc.sequence,
      gasLimit: opts.gasLimit ?? 600_000n,
      feeUzbr: opts.feeUzbr ?? 0n,
      denom: client.denom,
      memo: opts.memo,
    });
    const sync = await client.broadcastTxSync(txRaw);
    if (sync.code !== 0 || opts.waitForCommit === false) return sync;
    return client.waitForTx(sync.txhash);
  }

  disconnect(): void {
    this.transport?.close();
    this.transport = null;
    this.session = null;
  }
}

export interface ReviewRequest {
  origin: string;
  method: WalletRpcMethod;
  summary: string;
  payload: Record<string, unknown>;
}

/**
 * Host-side RPC handler running inside `wallet.zabra.com`.
 * Requires explicit human consent via `onReviewRequest` before returning any
 * address, ML-DSA-65 signature, or WASM STARK proof.
 */
export function createIsolatedWalletHost(opts: {
  getKeyring: () => ZabraKeyring | null;
  getStarkWasm?: () => Promise<ZabraStarkWasm>;
  onReviewRequest: (req: ReviewRequest) => Promise<boolean>;
  reply: (targetOrigin: string, response: WalletRpcResponse) => void;
}) {
  function summarize(method: WalletRpcMethod, payload: Record<string, unknown>): string {
    if (method === "zabra_connect") {
      return "Share your public Zabra address and ML-KEM-768 viewing public key.";
    }
    if (method === "zabra_signDirect") {
      const msgs = (payload.messages as ProtoMessage[] | undefined) ?? [];
      const labels = msgs.map((m) => m.typeUrl.split(".").pop() ?? m.typeUrl);
      const chainId = (payload.opts as { chainId?: string } | undefined)?.chainId ?? "";
      return `Sign ${msgs.length} message(s) [${labels.join(", ")}] on ${chainId}`;
    }
    const w = payload.witness as { denom?: string; amount_in?: number } | undefined;
    return `Generate ZK-STARK proof for ${w?.amount_in ?? "?"} ${w?.denom ?? "uzbr"}`;
  }

  return async function handleIncoming(data: unknown, origin: string): Promise<void> {
    const req = data as Partial<WalletRpcRequest> | null;
    if (!req || req.channel !== ZABRA_WALLET_CHANNEL || req.kind !== "request" || !req.requestId || !req.method) {
      return;
    }
    const replyErr = (error: string) =>
      opts.reply(origin, {
        channel: ZABRA_WALLET_CHANNEL,
        kind: "response",
        requestId: req.requestId!,
        ok: false,
        error,
      });

    const kr = opts.getKeyring();
    if (!kr) {
      replyErr("Wallet is locked; unlock your Zabra vault first");
      return;
    }
    const payload = req.payload ?? {};
    const approved = await opts.onReviewRequest({
      origin,
      method: req.method,
      summary: summarize(req.method, payload),
      payload,
    });
    if (!approved) {
      replyErr("User rejected request");
      return;
    }

    try {
      if (req.method === "zabra_connect") {
        opts.reply(origin, {
          channel: ZABRA_WALLET_CHANNEL,
          kind: "response",
          requestId: req.requestId,
          ok: true,
          result: { address: kr.address, kemPublicKeyHex: kr.kemPublicKeyHex },
        });
        return;
      }

      if (req.method === "zabra_signDirect") {
        const messages = (payload.messages as ProtoMessage[]) ?? [];
        const o = payload.opts as Record<string, string>;
        const txRaw = kr.wallet.signDirectTx(messages, {
          chainId: o.chainId,
          accountNumber: BigInt(o.accountNumber ?? "0"),
          sequence: BigInt(o.sequence ?? "0"),
          gasLimit: BigInt(o.gasLimit ?? "600000"),
          feeUzbr: BigInt(o.feeUzbr ?? "0"),
          denom: o.denom ?? "uzbr",
          memo: o.memo ?? "",
        });
        opts.reply(origin, {
          channel: ZABRA_WALLET_CHANNEL,
          kind: "response",
          requestId: req.requestId,
          ok: true,
          result: { txRawHex: bytesToHex(txRaw) },
        });
        return;
      }

      if (req.method === "zabra_proveConfidentialTransfer") {
        if (!opts.getStarkWasm) {
          replyErr("WASM STARK prover is not configured in this wallet host");
          return;
        }
        const stark = await opts.getStarkWasm();
        const w = payload.witness as Omit<StarkTransferWitness, "sk_hex">;
        const result = stark.proveTransfer({ ...w, sk_hex: kr.starkSkHex });
        opts.reply(origin, {
          channel: ZABRA_WALLET_CHANNEL,
          kind: "response",
          requestId: req.requestId,
          ok: true,
          result: result as unknown as Record<string, unknown>,
        });
        return;
      }

      replyErr(`Unsupported wallet method: ${String(req.method)}`);
    } catch (err) {
      replyErr(err instanceof Error ? err.message : String(err));
    }
  };
}

/** Minimal EIP-1193 provider interface for invoking `@zabra/snap` inside MetaMask. */
export interface EthereumSnapProvider {
  request(args: { method: string; params?: Record<string, unknown> | unknown[] }): Promise<unknown>;
}

/**
 * dApp adapter for the Zabra MetaMask Snap (`@zabra/snap`).
 * Implements the exact same `ZabraWindowProvider` interface as `wallet.zabra.com`
 * and future Privy/Turnkey adapters.
 */
export class ZabraSnapProvider implements ZabraWindowProvider {
  readonly isZabra = true as const;
  readonly version = "1" as const;
  readonly snapId: string;
  private readonly ethereum: EthereumSnapProvider;
  private session: ConnectSessionInfo | null = null;

  constructor(ethereum: EthereumSnapProvider, snapId = DEFAULT_ZABRA_SNAP_ID) {
    this.ethereum = ethereum;
    this.snapId = snapId;
  }

  async connect(): Promise<ConnectSessionInfo> {
    await this.ethereum.request({
      method: "wallet_requestSnaps",
      params: { [this.snapId]: {} },
    });
    const res = (await this.ethereum.request({
      method: "wallet_invokeSnap",
      params: { snapId: this.snapId, request: { method: "zabra_getAccount" } },
    })) as ConnectSessionInfo;
    this.session = res;
    return res;
  }

  getAddress(): Bech32Address {
    if (!this.session) throw new Error("ZabraSnapProvider is not connected");
    return this.session.address;
  }

  getKemPublicKeyHex(): HexString {
    if (!this.session) throw new Error("ZabraSnapProvider is not connected");
    return this.session.kemPublicKeyHex;
  }

  getStarkSkHex(): HexString {
    throw new Error("STARK spend secret stays strictly inside MetaMask Snap sandbox");
  }

  signDirect(_messages: ProtoMessage[], _opts: SignDirectOptions): Uint8Array {
    throw new Error("Use async signAndBroadcast() or signDirectAsync() with ZabraSnapProvider");
  }

  async signDirectAsync(messages: ProtoMessage[], opts: SignDirectOptions): Promise<Uint8Array> {
    const bodyBytes = encodeTxBody(messages.map(encodeProtoMessage), opts.memo ?? "");
    const res = (await this.ethereum.request({
      method: "wallet_invokeSnap",
      params: {
        snapId: this.snapId,
        request: {
          method: "zabra_signDirect",
          params: {
            bodyBytesHex: bytesToHex(bodyBytes),
            chainId: opts.chainId,
            accountNumber: String(opts.accountNumber),
            sequence: String(opts.sequence),
            gasLimit: String(opts.gasLimit),
            feeUzbr: String(opts.feeUzbr ?? 0n),
            denom: opts.denom ?? "uzbr",
            summary: messages.map((m) => m.typeUrl.split(".").pop()).join(", "),
          },
        },
      },
    })) as { publicKeyHex: string; signatureHex: string };
    const authInfoBytes = encodeAuthInfo(
      hexToBytes(res.publicKeyHex),
      opts.sequence,
      opts.gasLimit,
      opts.feeUzbr ?? 0n,
      opts.denom ?? "uzbr"
    );
    // Return signed TxRaw ready for broadcastTxSync (also keeps SignDoc format canonical)
    void encodeSignDoc;
    return encodeTxRaw(bodyBytes, authInfoBytes, [hexToBytes(res.signatureHex)]);
  }

  async signAndBroadcast(
    client: ZabraClient,
    messages: ProtoMessage[],
    opts: { gasLimit?: bigint | number; feeUzbr?: bigint | number; memo?: string; waitForCommit?: boolean } = {}
  ): Promise<{ txhash: string; code: number; rawLog: string; height?: string }> {
    const addr = this.getAddress();
    const acc = await client.getAccount(addr);
    const txRaw = await this.signDirectAsync(messages, {
      chainId: client.chainId,
      accountNumber: acc.accountNumber,
      sequence: acc.sequence,
      gasLimit: opts.gasLimit ?? 600_000n,
      feeUzbr: opts.feeUzbr ?? 0n,
      denom: client.denom,
      memo: opts.memo,
    });
    const sync = await client.broadcastTxSync(txRaw);
    if (sync.code !== 0 || opts.waitForCommit === false) return sync;
    return client.waitForTx(sync.txhash);
  }
}
