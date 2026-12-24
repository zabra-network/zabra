package types

import sdkerrors "cosmossdk.io/errors"

var (
	ErrProtectedDenom    = sdkerrors.Register(ModuleName, 1, "native denom uzbr cannot be managed by x/issuer")
	ErrUnauthorized      = sdkerrors.Register(ModuleName, 2, "unauthorized issuer operation")
	ErrAssetExists       = sdkerrors.Register(ModuleName, 3, "issued asset denom already registered")
	ErrAssetNotFound     = sdkerrors.Register(ModuleName, 4, "issued asset denom not found")
	ErrAssetPaused       = sdkerrors.Register(ModuleName, 5, "regulated asset is paused")
	ErrSupplyCapExceeded = sdkerrors.Register(ModuleName, 6, "mint amount exceeds asset supply cap")
	ErrInvalidAmount     = sdkerrors.Register(ModuleName, 7, "amount must be positive")
	ErrFreezeDisabled    = sdkerrors.Register(ModuleName, 8, "account freezing is disabled for this asset")
	ErrAccountFrozen     = sdkerrors.Register(ModuleName, 9, "account is frozen for this regulated asset")
)
