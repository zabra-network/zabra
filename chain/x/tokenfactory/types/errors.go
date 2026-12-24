package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrInvalidSubdenom   = sdkerrors.Register(ModuleName, 1, "invalid tokenfactory subdenom")
	ErrDenomExists       = sdkerrors.Register(ModuleName, 2, "tokenfactory denom already exists")
	ErrDenomNotFound     = sdkerrors.Register(ModuleName, 3, "tokenfactory denom not found")
	ErrUnauthorized      = sdkerrors.Register(ModuleName, 4, "unauthorized tokenfactory operation")
	ErrAdminRenounced    = sdkerrors.Register(ModuleName, 5, "tokenfactory denom admin has been permanently renounced")
	ErrSupplyCapExceeded = sdkerrors.Register(ModuleName, 6, "mint amount exceeds token max_supply")
	ErrInvalidAmount     = sdkerrors.Register(ModuleName, 7, "amount must be positive")
	ErrProtectedDenom    = sdkerrors.Register(ModuleName, 8, "native denom uzbr cannot be managed by x/tokenfactory")
	ErrInvalidDenom      = sdkerrors.Register(ModuleName, 9, "denom must be a valid factory/<creator>/<subdenom> denom")
)
