package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrInvalidHandle         = sdkerrors.Register(ModuleName, 1, "invalid handle format")
	ErrHandleTaken           = sdkerrors.Register(ModuleName, 2, "handle already registered")
	ErrPrincipalExists       = sdkerrors.Register(ModuleName, 3, "principal already registered")
	ErrPrincipalNotFound     = sdkerrors.Register(ModuleName, 4, "principal not found")
	ErrInvalidKEMPubKey      = sdkerrors.Register(ModuleName, 5, "invalid ML-KEM-768 public key")
	ErrAgentExists           = sdkerrors.Register(ModuleName, 6, "agent already registered")
	ErrAgentNotFound         = sdkerrors.Register(ModuleName, 7, "agent not found")
	ErrUnauthorized          = sdkerrors.Register(ModuleName, 8, "unauthorized")
	ErrAgentInactive         = sdkerrors.Register(ModuleName, 9, "agent is inactive or revoked")
	ErrAgentExpired          = sdkerrors.Register(ModuleName, 10, "agent authorization expired")
	ErrAgentPerTxCapExceeded = sdkerrors.Register(ModuleName, 11, "amount exceeds agent max per-tx limit")
	ErrAgentDailyCapExceeded = sdkerrors.Register(ModuleName, 12, "amount exceeds agent daily spend limit")
	ErrInvalidLimit          = sdkerrors.Register(ModuleName, 13, "invalid spend limit")
	ErrDenomNotAuthorized    = sdkerrors.Register(ModuleName, 14, "agent is not authorized to spend denom")
	ErrAgentAccountInUse     = sdkerrors.Register(ModuleName, 15, "agent address must be an unused zero-balance account")
	ErrAgentStillActive      = sdkerrors.Register(ModuleName, 16, "agent must be revoked or expired before sweeping")
	ErrNothingToSweep        = sdkerrors.Register(ModuleName, 17, "agent account has no spendable balance to sweep")
)
