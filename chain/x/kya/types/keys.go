package types

import "cosmossdk.io/collections"

const (
	ModuleName = "kya"
	StoreKey   = ModuleName

	// DefaultSpendWindowBlocks defines the default rolling spend-limit window
	// (~24 hours at 5s blocks, or adjustable via genesis params).
	DefaultSpendWindowBlocks int64 = 17280
)

var (
	ParamsKey          = collections.NewPrefix(0)
	PrincipalsKey      = collections.NewPrefix(1)
	HandleIndexKey     = collections.NewPrefix(2)
	AgentsKey          = collections.NewPrefix(3)
	PrincipalAgentsKey = collections.NewPrefix(4)
)
