package keeper

import (
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/tokenfactory/types"
)

func InitGenesis(ctx sdk.Context, k Keeper, gs types.GenesisState) error {
	if err := gs.Validate(); err != nil {
		return err
	}
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	for _, d := range gs.Denoms {
		if err := k.Denoms.Set(ctx, d.Denom, d); err != nil {
			return err
		}
	}
	return nil
}

func ExportGenesis(ctx sdk.Context, k Keeper) (*types.GenesisState, error) {
	params, err := k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	var denoms []types.TokenDenom
	if err := k.Denoms.Walk(ctx, nil, func(_ string, v types.TokenDenom) (bool, error) {
		denoms = append(denoms, v)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{Params: params, Denoms: denoms}, nil
}
