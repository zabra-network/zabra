package keeper

import (
	"context"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/kya/types"
)

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	for _, p := range gs.Principals {
		if err := k.Principals.Set(ctx, p.Address, p); err != nil {
			return err
		}
		if err := k.HandleIndex.Set(ctx, p.Handle, p.Address); err != nil {
			return err
		}
	}
	for _, a := range gs.Agents {
		if err := k.Agents.Set(ctx, a.AgentAddress, a); err != nil {
			return err
		}
		if err := k.PrincipalAgents.Set(ctx, collections.Join(a.Principal, a.AgentAddress)); err != nil {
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
	var principals []types.Principal
	if err := k.Principals.Walk(ctx, nil, func(_ string, p types.Principal) (bool, error) {
		principals = append(principals, p)
		return false, nil
	}); err != nil {
		return nil, err
	}
	var agents []types.Agent
	if err := k.Agents.Walk(ctx, nil, func(_ string, a types.Agent) (bool, error) {
		agents = append(agents, a)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.GenesisState{
		Params:     params,
		Principals: principals,
		Agents:     agents,
	}, nil
}
