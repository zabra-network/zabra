package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrInvalidCodeHash        = sdkerrors.Register(ModuleName, 1, "invalid wasm code hash")
	ErrInvalidTier            = sdkerrors.Register(ModuleName, 2, "invalid verification tier")
	ErrMissingProofMetadata   = sdkerrors.Register(ModuleName, 3, "tier 2 Lean 4 attestation requires lean_proof_hash and invariants")
	ErrAttestationExists      = sdkerrors.Register(ModuleName, 4, "attestation already exists for code hash")
	ErrAttestationNotFound    = sdkerrors.Register(ModuleName, 5, "attestation not found")
	ErrUnauthorized           = sdkerrors.Register(ModuleName, 6, "unauthorized")
	ErrIncompleteInvariantSuite = sdkerrors.Register(ModuleName, 7, "missing mandatory invariants for program category")
	ErrProofHashMismatch      = sdkerrors.Register(ModuleName, 8, "co-signer lean_proof_hash does not match attestation")
	ErrAlreadyCoSigned        = sdkerrors.Register(ModuleName, 9, "verifier has already signed this attestation")
	ErrVerifierNotAuthorized  = sdkerrors.Register(ModuleName, 10, "verifier is not in authorized_verifiers allowlist")
	ErrAttestationRevoked     = sdkerrors.Register(ModuleName, 11, "attestation has been revoked")
)
