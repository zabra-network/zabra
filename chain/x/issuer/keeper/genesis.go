package keeper

import (
	"context"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if err := gs.Validate(); err != nil {
		return err
	}
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	for _, a := range gs.Assets {
		if err := k.Assets.Set(ctx, a.Denom, a); err != nil {
			return err
		}
	}
	for _, f := range gs.FrozenAccounts {
		if err := k.FrozenAccounts.Set(ctx, collections.Join(f.Denom, f.Address), f); err != nil {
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
	var assets []types.IssuedAsset
	if err := k.Assets.Walk(ctx, nil, func(_ string, a types.IssuedAsset) (bool, error) {
		assets = append(assets, a)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var frozen []types.FrozenAccount
	if err := k.FrozenAccounts.Walk(ctx, nil, func(_ collections.Pair[string, string], f types.FrozenAccount) (bool, error) {
		frozen = append(frozen, f)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{
		Params:         params,
		Assets:         assets,
		FrozenAccounts: frozen,
	}, nil
}
