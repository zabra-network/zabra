package types

import "cosmossdk.io/collections"

const (
	ModuleName           = "tokenfactory"
	StoreKey             = ModuleName
	DenomPrefix          = "factory"
	ProtectedNativeDenom = "uzbr"
)

var (
	ParamsKey = collections.NewPrefix(0)
	DenomsKey = collections.NewPrefix(1) // key: full denom ("factory/<creator>/<subdenom>") -> TokenDenom
)
