package keeper

import (
	"context"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if gs.NextRecordId > 1 {
		if err := k.NextRecordID.Set(ctx, gs.NextRecordId-1); err != nil {
			return err
		}
	}
	for _, r := range gs.Records {
		if err := k.Records.Set(ctx, r.Id, r); err != nil {
			return err
		}
	}
	for _, g := range gs.Grants {
		if err := k.Grants.Set(ctx, collections.Join(g.RecordId, g.Grantee), g); err != nil {
			return err
		}
		if err := k.GranteeIndex.Set(ctx, collections.Join(g.Grantee, g.RecordId)); err != nil {
			return err
		}
	}
	return nil
}

func ExportGenesis(ctx context.Context, k Keeper) (*types.GenesisState, error) {
	seq, err := k.NextRecordID.Peek(ctx)
	if err != nil {
		return nil, err
	}
	var records []types.DisclosureRecord
	if err := k.Records.Walk(ctx, nil, func(_ uint64, r types.DisclosureRecord) (bool, error) {
		records = append(records, r)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var grants []types.DisclosureGrant
	if err := k.Grants.Walk(ctx, nil, func(_ collections.Pair[uint64, string], g types.DisclosureGrant) (bool, error) {
		grants = append(grants, g)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{
		NextRecordId: seq + 1,
		Records:      records,
		Grants:       grants,
	}, nil
}
