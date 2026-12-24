package keeper

import (
	"context"

	"cosmossdk.io/collections"
	"cosmossdk.io/core/store"

	"github.com/cosmos/cosmos-sdk/codec"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

type Keeper struct {
	cdc          codec.BinaryCodec
	storeService store.KVStoreService
	Schema       collections.Schema

	NextRecordID collections.Sequence
	Records      collections.Map[uint64, types.DisclosureRecord]
	Grants       collections.Map[collections.Pair[uint64, string], types.DisclosureGrant]
	GranteeIndex collections.KeySet[collections.Pair[string, uint64]]
}

func NewKeeper(cdc codec.BinaryCodec, storeService store.KVStoreService) Keeper {
	sb := collections.NewSchemaBuilder(storeService)
	k := Keeper{
		cdc:          cdc,
		storeService: storeService,
		NextRecordID: collections.NewSequence(sb, types.NextRecordIDKey, "next_record_id"),
		Records:      collections.NewMap(sb, types.RecordsKey, "records", collections.Uint64Key, codec.CollValue[types.DisclosureRecord](cdc)),
		Grants:       collections.NewMap(sb, types.GrantsKey, "grants", collections.PairKeyCodec(collections.Uint64Key, collections.StringKey), codec.CollValue[types.DisclosureGrant](cdc)),
		GranteeIndex: collections.NewKeySet(sb, types.GranteeIndexKey, "grantee_index", collections.PairKeyCodec(collections.StringKey, collections.Uint64Key)),
	}
	schema, err := sb.Build()
	if err != nil {
		panic(err)
	}
	k.Schema = schema
	return k
}

// HasRecord reports whether a disclosure commitment record exists for recordID.
func (k Keeper) HasRecord(ctx context.Context, recordID uint64) (bool, error) {
	return k.Records.Has(ctx, recordID)
}
