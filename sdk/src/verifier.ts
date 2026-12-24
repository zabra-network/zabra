import type { Bech32Address, ProtoMessage } from "./types.ts";

export type VerificationTier =
  | "VERIFICATION_TIER_UNSPECIFIED"
  | "VERIFICATION_TIER_STANDARD"
  | "VERIFICATION_TIER_KANI"
  | "VERIFICATION_TIER_LEAN4";

export type ProgramCategory =
  | "PROGRAM_CATEGORY_CUSTOM"
  | "PROGRAM_CATEGORY_ESCROW"
  | "PROGRAM_CATEGORY_VAULT"
  | "PROGRAM_CATEGORY_TOKEN";

export interface ProgramAttestation {
  code_hash: string;
  code_id: string;
  tier: VerificationTier;
  verifier: Bech32Address;
  lean_proof_hash: string;
  invariants: string[];
  reproducible_build_uri: string;
  attested_at_height: string;
  revoked: boolean;
  revoke_reason: string;
  category: ProgramCategory;
  co_signers: Bech32Address[];
  quorum_reached: boolean;
}

export function isProgramSafeForAgent(
  attestation: ProgramAttestation | null | undefined,
  requireVerifiedPrograms: boolean
): { ok: boolean; reason?: string } {
  if (!requireVerifiedPrograms) {
    return { ok: true };
  }
  if (!attestation) {
    return { ok: false, reason: "no on-chain verification attestation found" };
  }
  if (attestation.revoked) {
    return { ok: false, reason: `attestation revoked: ${attestation.revoke_reason}` };
  }
  if (!attestation.quorum_reached) {
    return { ok: false, reason: "multi-verifier quorum not yet reached" };
  }
  if (
    attestation.tier !== "VERIFICATION_TIER_KANI" &&
    attestation.tier !== "VERIFICATION_TIER_LEAN4"
  ) {
    return { ok: false, reason: `tier ${attestation.tier} below required Kani/Lean 4 assurance` };
  }
  return { ok: true };
}

export function msgRegisterAttestation(input: {
  verifier: Bech32Address;
  codeHash: string;
  codeId: string | number;
  tier: VerificationTier;
  leanProofHash: string;
  invariants: string[];
  reproducibleBuildUri?: string;
  category?: ProgramCategory;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.verifier.v1.MsgRegisterAttestation",
    value: {
      verifier: input.verifier,
      code_hash: input.codeHash,
      code_id: String(input.codeId),
      tier: input.tier,
      lean_proof_hash: input.leanProofHash,
      invariants: input.invariants,
      reproducible_build_uri: input.reproducibleBuildUri ?? "",
      category: input.category ?? "PROGRAM_CATEGORY_CUSTOM",
    },
  };
}

export function msgCoSignAttestation(input: {
  verifier: Bech32Address;
  codeHash: string;
  leanProofHash: string;
}): ProtoMessage {
  return {
    typeUrl: "/zabra.verifier.v1.MsgCoSignAttestation",
    value: {
      verifier: input.verifier,
      code_hash: input.codeHash,
      lean_proof_hash: input.leanProofHash,
    },
  };
}
