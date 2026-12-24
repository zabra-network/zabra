package types

import "cosmossdk.io/collections"

const (
	ModuleName = "verifier"
	StoreKey   = ModuleName
)

var (
	ParamsKey       = collections.NewPrefix(0)
	AttestationsKey = collections.NewPrefix(1)
	CodeIDIndexKey  = collections.NewPrefix(2)
)
