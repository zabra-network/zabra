package types

import "cosmossdk.io/collections"

const (
	ModuleName = "disclosure"
	StoreKey   = ModuleName
)

var (
	NextRecordIDKey = collections.NewPrefix(0)
	RecordsKey      = collections.NewPrefix(1)
	GrantsKey       = collections.NewPrefix(2)
	GranteeIndexKey = collections.NewPrefix(3)
)
