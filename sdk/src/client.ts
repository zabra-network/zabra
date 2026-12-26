import type { ConfidentialAuditResponse } from "./confidential.ts";
import type { FrozenAccount, IssuedAsset } from "./issuer.ts";
import { bytesToHex } from "./pqcrypto.ts";
import type { ProgramAttestation } from "./verifier.ts";
import type {
  Agent,
  Bech32Address,
  DisclosureGrant,
  DisclosureRecord,
  Principal,
  ZabraClientConfig,
  SettlementBuilder,
  SettlementBuilderStats,
  SettlementDenomStats,
  SettlementParams,
  SettlementReceipt,
  SettlementStats,
} from "./types.ts";

/**
 * Lightweight read client for Zabra L1 REST/gRPC-gateway endpoints.
 * Designed to pair with ML-DSA-65 & ML-KEM-768 signers (WASM or server-side).
 */
export class ZabraClient {
  readonly restUrl: string;
  readonly rpcUrl: string;
  readonly chainId: string;
  readonly denom: string;

  constructor(config: ZabraClientConfig) {
    this.restUrl = config.restUrl.replace(/\/$/, "");
    this.rpcUrl = config.rpcUrl.replace(/\/$/, "");
    this.chainId = config.chainId;
    this.denom = config.denom ?? "uzbr";
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await fetch(`${this.restUrl}${path}`);
    if (!res.ok) {
      throw new Error(`Zabra query failed (${res.status}): ${path}`);
    }
    return (await res.json()) as T;
  }

  async getPrincipalByHandle(handle: string): Promise<Principal> {
    const data = await this.getJson<{ principal: Principal }>(`/zabra/kya/v1/handles/${encodeURIComponent(handle)}`);
    return data.principal;
  }

  async getAgent(agentAddress: Bech32Address): Promise<Agent> {
    const data = await this.getJson<{ agent: Agent }>(`/zabra/kya/v1/agents/${encodeURIComponent(agentAddress)}`);
    return data.agent;
  }

  async getDisclosureRecord(recordId: string | number): Promise<DisclosureRecord> {
    const data = await this.getJson<{ record: DisclosureRecord }>(`/zabra/disclosure/v1/records/${recordId}`);
    return data.record;
  }

  async getDisclosureGrantsForAuditor(grantee: Bech32Address): Promise<DisclosureGrant[]> {
    const data = await this.getJson<{ grants: DisclosureGrant[] }>(
      `/zabra/disclosure/v1/grantees/${encodeURIComponent(grantee)}/grants`
    );
    return data.grants ?? [];
  }

  async getSettlementParams(): Promise<SettlementParams> {
    const data = await this.getJson<{ params: SettlementParams }>("/zabra/settlement/v1/params");
    return data.params;
  }

  async getSettlementReceipt(receiptId: string | number): Promise<SettlementReceipt> {
    const data = await this.getJson<{ receipt: SettlementReceipt }>(`/zabra/settlement/v1/receipts/${receiptId}`);
    return data.receipt;
  }

  async getSettlementStats(): Promise<SettlementStats> {
    const data = await this.getJson<{ stats: SettlementStats }>("/zabra/settlement/v1/stats");
    return data.stats;
  }

  async getSettlementDenomStats(denom: string): Promise<SettlementDenomStats> {
    const data = await this.getJson<{ stats: SettlementDenomStats }>(
      `/zabra/settlement/v1/denom-stats/${encodeURIComponent(denom)}`
    );
    return data.stats;
  }

  async getAllSettlementDenomStats(): Promise<SettlementDenomStats[]> {
    const data = await this.getJson<{ stats: SettlementDenomStats[] }>("/zabra/settlement/v1/denom-stats");
    return data.stats ?? [];
  }

  async getSettlementBuilderStats(builderId: string): Promise<SettlementBuilderStats[]> {
    const data = await this.getJson<{ stats: SettlementBuilderStats[] }>(
      `/zabra/settlement/v1/builder-stats/${encodeURIComponent(builderId)}`
    );
    return data.stats ?? [];
  }

  async getAllSettlementBuilderStats(): Promise<SettlementBuilderStats[]> {
    const data = await this.getJson<{ stats: SettlementBuilderStats[] }>("/zabra/settlement/v1/builder-stats");
    return data.stats ?? [];
  }

  async getSettlementBuilder(builderId: string): Promise<SettlementBuilder> {
    const data = await this.getJson<{ builder: SettlementBuilder }>(
      `/zabra/settlement/v1/builders/${encodeURIComponent(builderId)}`
    );
    return data.builder;
  }

  async getAllSettlementBuilders(): Promise<SettlementBuilder[]> {
    const data = await this.getJson<{ builders: SettlementBuilder[] }>("/zabra/settlement/v1/builders");
    return data.builders ?? [];
  }

  async getIssuedAsset(denom: string): Promise<IssuedAsset> {
    const data = await this.getJson<{ asset: IssuedAsset }>(
      `/zabra/issuer/v1/assets/${encodeURIComponent(denom)}`
    );
    return data.asset;
  }

  async getAllIssuedAssets(): Promise<IssuedAsset[]> {
    const data = await this.getJson<{ assets: IssuedAsset[] }>("/zabra/issuer/v1/assets");
    return data.assets ?? [];
  }

  async isAccountFrozen(denom: string, address: Bech32Address): Promise<{ frozen: boolean; account?: FrozenAccount }> {
    return this.getJson<{ frozen: boolean; account?: FrozenAccount }>(
      `/zabra/issuer/v1/frozen/${encodeURIComponent(denom)}/${encodeURIComponent(address)}`
    );
  }

  async getProgramAttestation(codeHash: string): Promise<ProgramAttestation> {
    const data = await this.getJson<{ attestation: ProgramAttestation }>(
      `/zabra/verifier/v1/attestations/${encodeURIComponent(codeHash)}`
    );
    return data.attestation;
  }

  async getProgramAttestationByCodeId(codeId: string | number): Promise<ProgramAttestation> {
    const data = await this.getJson<{ attestation: ProgramAttestation }>(
      `/zabra/verifier/v1/codes/${codeId}`
    );
    return data.attestation;
  }

  async getAccount(address: Bech32Address): Promise<{ accountNumber: bigint; sequence: bigint }> {
    const data = await this.getJson<{ account: Record<string, any> }>(
      `/cosmos/auth/v1beta1/accounts/${encodeURIComponent(address)}`
    );
    const acc = data.account?.base_account ?? data.account;
    return {
      accountNumber: BigInt(acc?.account_number ?? 0),
      sequence: BigInt(acc?.sequence ?? 0),
    };
  }

  async getBalance(address: Bech32Address, denom = this.denom): Promise<bigint> {
    const data = await this.getJson<{ balance: { amount: string } }>(
      `/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}/by_denom?denom=${encodeURIComponent(denom)}`
    );
    return BigInt(data.balance?.amount ?? 0);
  }

  async getSupplyByDenom(denom = this.denom): Promise<bigint> {
    const data = await this.getJson<{ amount: { amount: string } }>(
      `/cosmos/bank/v1beta1/supply/by_denom?denom=${encodeURIComponent(denom)}`
    );
    return BigInt(data.amount?.amount ?? 0);
  }

  async getLatestBlockHeight(): Promise<bigint> {
    const data = await this.getJson<{ block: { header: { height: string } } }>(
      "/cosmos/base/tendermint/v1beta1/blocks/latest"
    );
    return BigInt(data.block?.header?.height ?? 0);
  }

  async getConfidentialAudit(denom = "uzbr"): Promise<ConfidentialAuditResponse> {
    return this.getJson<ConfidentialAuditResponse>(
      `/zabra/confidential/v1/audit?denom=${encodeURIComponent(denom)}`
    );
  }

  async getAllConfidentialAudits(): Promise<ConfidentialAuditResponse[]> {
    const data = await this.getJson<{ audits: ConfidentialAuditResponse[] }>(
      "/zabra/confidential/v1/audits"
    );
    return data.audits ?? [];
  }

  async getConfidentialMerklePath(
    leafIndex: number | string | bigint,
    denom = "uzbr"
  ): Promise<{
    leafIndex: number;
    commitmentHex: string;
    siblingsHex: string[];
    rootHex: string;
  }> {
    const data = await this.getJson<{
      leaf_index: string;
      commitment: string;
      siblings: string[];
      root: string;
    }>(`/zabra/confidential/v1/merkle-path/${leafIndex}?denom=${encodeURIComponent(denom)}`);
    const b64ToHex = (b64: string) => bytesToHex(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    return {
      leafIndex: Number(data.leaf_index),
      commitmentHex: b64ToHex(data.commitment),
      siblingsHex: (data.siblings ?? []).map(b64ToHex),
      rootHex: b64ToHex(data.root),
    };
  }

  async getConfidentialNote(
    leafIndex: number | string | bigint,
    denom = "uzbr"
  ): Promise<{
    leafIndex: number;
    commitmentHex: string;
    encryptedMemoHex: string;
    wrappedKeyHex: string;
    createdAtHeight: string;
  }> {
    const data = await this.getJson<{
      note: {
        leaf_index: string;
        commitment: string;
        encrypted_memo: string;
        wrapped_key: string;
        created_at_height: string;
      };
    }>(`/zabra/confidential/v1/notes/${leafIndex}?denom=${encodeURIComponent(denom)}`);
    const n = data.note;
    const b64ToHex = (b64: string) =>
      b64 ? bytesToHex(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) : "";
    return {
      leafIndex: Number(n.leaf_index),
      commitmentHex: b64ToHex(n.commitment),
      encryptedMemoHex: b64ToHex(n.encrypted_memo),
      wrappedKeyHex: b64ToHex(n.wrapped_key),
      createdAtHeight: n.created_at_height,
    };
  }

  async broadcastTxSync(
    txRawBytes: Uint8Array
  ): Promise<{ txhash: string; code: number; rawLog: string }> {
    let bin = "";
    for (let i = 0; i < txRawBytes.length; i++) bin += String.fromCharCode(txRawBytes[i]);
    const txBytesB64 = btoa(bin);
    const res = await fetch(`${this.restUrl}/cosmos/tx/v1beta1/txs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx_bytes: txBytesB64, mode: "BROADCAST_MODE_SYNC" }),
    });
    if (!res.ok) {
      throw new Error(`Zabra tx broadcast failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      tx_response: { txhash: string; code?: number; raw_log?: string };
    };
    const r = json.tx_response;
    return {
      txhash: r.txhash,
      code: r.code ?? 0,
      rawLog: r.raw_log ?? "",
    };
  }

  async waitForTx(
    txhash: string,
    timeoutMs = 30_000
  ): Promise<{ txhash: string; code: number; height: string; rawLog: string }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await fetch(`${this.restUrl}/cosmos/tx/v1beta1/txs/${encodeURIComponent(txhash)}`);
      if (res.ok) {
        const json = (await res.json()) as {
          tx_response: { txhash: string; code?: number; height: string; raw_log?: string };
        };
        const r = json.tx_response;
        return {
          txhash: r.txhash,
          code: r.code ?? 0,
          height: r.height,
          rawLog: r.raw_log ?? "",
        };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Timed out waiting for tx ${txhash}`);
  }
}
