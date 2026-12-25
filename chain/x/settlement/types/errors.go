package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrInvalidAmount    = sdkerrors.Register(ModuleName, 1, "amount must be positive")
	ErrInvalidParams    = sdkerrors.Register(ModuleName, 2, "invalid settlement params")
	ErrReceiptNotFound  = sdkerrors.Register(ModuleName, 3, "receipt not found")
	ErrEscrowNotFound   = sdkerrors.Register(ModuleName, 4, "escrow not found")
	ErrEscrowNotOpen    = sdkerrors.Register(ModuleName, 5, "escrow is not open")
	ErrUnauthorized     = sdkerrors.Register(ModuleName, 6, "unauthorized")
	ErrDisclosureMissing = sdkerrors.Register(ModuleName, 7, "referenced disclosure record does not exist")
	ErrDenomNotAllowed   = sdkerrors.Register(ModuleName, 8, "settlement denom is not whitelisted")
	ErrInvalidBuilderID  = sdkerrors.Register(ModuleName, 9, "invalid builder_id")
	ErrBuilderExists     = sdkerrors.Register(ModuleName, 10, "builder_id already registered")
	ErrBuilderNotFound   = sdkerrors.Register(ModuleName, 11, "builder_id not found")
)
