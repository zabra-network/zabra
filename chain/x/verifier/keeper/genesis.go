package keeper

import (
	"context"

	"github.com/zabra-network/zabra/chain/x/verifier/types"
)

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	for _, a := range gs.Attestations {
		if err := k.Attestations.Set(ctx, a.CodeHash, a); err != nil {
			return err
		}
		if a.CodeId > 0 {
			if err := k.CodeIDIndex.Set(ctx, a.CodeId, a.CodeHash); err != nil {
				return err
			}
		}
	}
	return nil
}

func ExportGenesis(ctx context.Context, k Keeper) (*types.GenesisState, error) {
	params, err := k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	var out []types.Attestation
	if err := k.Attestations.Walk(ctx, nil, func(_ string, a types.Attestation) (bool, error) {
		out = append(out, a)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{
		Params:       params,
		Attestations: out,
	}, nil
}
