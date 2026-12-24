package types

import "cosmossdk.io/collections"

const (
	ModuleName           = "issuer"
	StoreKey             = ModuleName
	ProtectedNativeDenom = "uzbr"
)

var (
	ParamsKey         = collections.NewPrefix(0)
	AssetsKey         = collections.NewPrefix(1) // key: denom -> IssuedAsset
	FrozenAccountsKey = collections.NewPrefix(2) // key: (denom, address) -> FrozenAccount
)
