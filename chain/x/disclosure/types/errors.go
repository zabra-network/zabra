package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrRecordNotFound  = sdkerrors.Register(ModuleName, 1, "disclosure record not found")
	ErrGrantNotFound   = sdkerrors.Register(ModuleName, 2, "disclosure grant not found")
	ErrUnauthorized    = sdkerrors.Register(ModuleName, 3, "unauthorized")
	ErrInvalidPayload  = sdkerrors.Register(ModuleName, 4, "invalid payload commitment")
	ErrInvalidWrapKey  = sdkerrors.Register(ModuleName, 5, "invalid ML-KEM-768 wrapped key")
)
