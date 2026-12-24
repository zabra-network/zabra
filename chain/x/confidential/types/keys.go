package types

import "cosmossdk.io/collections"

const (
	ModuleName = "confidential"
	StoreKey   = ModuleName
	Denom      = "uzbr"
)

var (
	ParamsKey        = collections.NewPrefix(0)
	PoolStateKey     = collections.NewPrefix(1)
	SupplyAuditKey   = collections.NewPrefix(2)
	MerkleNodesKey   = collections.NewPrefix(3) // key: (level, index) -> 32B node hash
	ValidRootsKey    = collections.NewPrefix(4) // key: 32B root -> bool
	NullifiersKey    = collections.NewPrefix(5) // key: 32B nullifier -> bool
	NotesKey         = collections.NewPrefix(6) // key: leaf_index -> EncryptedNote
	RootRingKey      = collections.NewPrefix(7) // key: slot (0..63) -> 32B root
	RootRingCountKey = collections.NewPrefix(8) // key: uint64 counter
)

const MaxValidRootHistory = uint64(64)
