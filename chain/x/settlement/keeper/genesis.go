package keeper

import (
	"context"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	if gs.NextReceiptId > 1 {
		if err := k.NextReceiptID.Set(ctx, gs.NextReceiptId-1); err != nil {
			return err
		}
	}
	if gs.NextEscrowId > 1 {
		if err := k.NextEscrowID.Set(ctx, gs.NextEscrowId-1); err != nil {
			return err
		}
	}
	for _, r := range gs.Receipts {
		if err := k.Receipts.Set(ctx, r.Id, r); err != nil {
			return err
		}
	}
	for _, e := range gs.Escrows {
		if err := k.Escrows.Set(ctx, e.Id, e); err != nil {
			return err
		}
	}
	if err := k.Stats.Set(ctx, gs.Stats); err != nil {
		return err
	}
	for _, ds := range gs.DenomStats {
		if ds.Denom == "" {
			continue
		}
		if err := k.DenomStats.Set(ctx, ds.Denom, ds); err != nil {
			return err
		}
	}
	for _, bs := range gs.BuilderStats {
		if bs.BuilderId == "" || bs.Denom == "" {
			continue
		}
		if err := k.BuilderStats.Set(ctx, collections.Join(bs.BuilderId, bs.Denom), bs); err != nil {
			return err
		}
	}
	for _, b := range gs.Builders {
		if b.BuilderId == "" {
			continue
		}
		if err := k.Builders.Set(ctx, b.BuilderId, b); err != nil {
			return err
		}
	}
	return nil
}

func ExportGenesis(ctx context.Context, k Keeper) (*types.GenesisState, error) {
	params, err := k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	stats, err := k.GetStats(ctx)
	if err != nil {
		return nil, err
	}
	rSeq, err := k.NextReceiptID.Peek(ctx)
	if err != nil {
		return nil, err
	}
	eSeq, err := k.NextEscrowID.Peek(ctx)
	if err != nil {
		return nil, err
	}
	var receipts []types.Receipt
	if err := k.Receipts.Walk(ctx, nil, func(_ uint64, r types.Receipt) (bool, error) {
		receipts = append(receipts, r)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var escrows []types.Escrow
	if err := k.Escrows.Walk(ctx, nil, func(_ uint64, e types.Escrow) (bool, error) {
		escrows = append(escrows, e)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var denomStats []types.DenomStats
	if err := k.DenomStats.Walk(ctx, nil, func(_ string, ds types.DenomStats) (bool, error) {
		denomStats = append(denomStats, ds)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var builderStats []types.BuilderStats
	if err := k.BuilderStats.Walk(ctx, nil, func(_ collections.Pair[string, string], bs types.BuilderStats) (bool, error) {
		builderStats = append(builderStats, bs)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var builders []types.Builder
	if err := k.Builders.Walk(ctx, nil, func(_ string, b types.Builder) (bool, error) {
		builders = append(builders, b)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{
		Params:        params,
		NextReceiptId: rSeq + 1,
		NextEscrowId:  eSeq + 1,
		Receipts:      receipts,
		Escrows:       escrows,
		Stats:         stats,
		DenomStats:    denomStats,
		BuilderStats:  builderStats,
		Builders:      builders,
	}, nil
}
