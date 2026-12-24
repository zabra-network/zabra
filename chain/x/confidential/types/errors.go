package types

import errorsmod "cosmossdk.io/errors"

var (
	ErrPoolDisabled        = errorsmod.Register(ModuleName, 1, "confidential pool is disabled")
	ErrPoolPaused          = errorsmod.Register(ModuleName, 2, "confidential pool is paused")
	ErrInvalidAmount       = errorsmod.Register(ModuleName, 3, "invalid confidential amount")
	ErrInvalidInput        = errorsmod.Register(ModuleName, 4, "invalid confidential transfer input")
	ErrUnknownMerkleRoot   = errorsmod.Register(ModuleName, 5, "unknown or expired merkle root")
	ErrNullifierSpent      = errorsmod.Register(ModuleName, 6, "nullifier has already been spent")
	ErrInvalidSTARKProof   = errorsmod.Register(ModuleName, 7, "STARK proof verification failed")
	ErrTurnstileViolation  = errorsmod.Register(ModuleName, 8, "turnstile invariant violation: unshield exceeds shielded balance")
	ErrOutflowLimitReached = errorsmod.Register(ModuleName, 9, "rolling-window outflow circuit breaker exceeded")
	ErrUnauthorized        = errorsmod.Register(ModuleName, 10, "unauthorized confidential pool action")
	ErrMerkleTreeFull      = errorsmod.Register(ModuleName, 11, "confidential merkle tree is full")
	ErrNoteNotFound        = errorsmod.Register(ModuleName, 12, "confidential note not found")
	ErrUnsupportedAsset    = errorsmod.Register(ModuleName, 13, "asset denom is not supported in confidential pool")
)
