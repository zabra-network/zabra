package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/kya/types"
)

type queryServer struct {
	k Keeper
}

func NewQueryServerImpl(k Keeper) types.QueryServer {
	return &queryServer{k: k}
}

var _ types.QueryServer = queryServer{}

func (qs queryServer) Params(ctx context.Context, _ *types.QueryParamsRequest) (*types.QueryParamsResponse, error) {
	p, err := qs.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	return &types.QueryParamsResponse{Params: p}, nil
}

func (qs queryServer) Principal(ctx context.Context, req *types.QueryPrincipalRequest) (*types.QueryPrincipalResponse, error) {
	p, err := qs.k.Principals.Get(ctx, req.Address)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrPrincipalNotFound.Wrap(req.Address)
		}
		return nil, err
	}
	return &types.QueryPrincipalResponse{Principal: p}, nil
}

func (qs queryServer) PrincipalByHandle(ctx context.Context, req *types.QueryPrincipalByHandleRequest) (*types.QueryPrincipalByHandleResponse, error) {
	addr, err := qs.k.HandleIndex.Get(ctx, req.Handle)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrPrincipalNotFound.Wrap(req.Handle)
		}
		return nil, err
	}
	p, err := qs.k.Principals.Get(ctx, addr)
	if err != nil {
		return nil, err
	}
	return &types.QueryPrincipalByHandleResponse{Principal: p}, nil
}

func (qs queryServer) Agent(ctx context.Context, req *types.QueryAgentRequest) (*types.QueryAgentResponse, error) {
	a, err := qs.k.Agents.Get(ctx, req.AgentAddress)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAgentNotFound.Wrap(req.AgentAddress)
		}
		return nil, err
	}
	return &types.QueryAgentResponse{Agent: a}, nil
}

func (qs queryServer) AgentsByPrincipal(ctx context.Context, req *types.QueryAgentsByPrincipalRequest) (*types.QueryAgentsByPrincipalResponse, error) {
	var agents []types.Agent
	rng := collections.NewPrefixedPairRange[string, string](req.Principal)
	err := qs.k.PrincipalAgents.Walk(ctx, rng, func(key collections.Pair[string, string]) (bool, error) {
		a, err := qs.k.Agents.Get(ctx, key.K2())
		if err != nil {
			return false, err
		}
		agents = append(agents, a)
		return false, nil
	})
	if err != nil {
		return nil, err
	}
	return &types.QueryAgentsByPrincipalResponse{Agents: agents}, nil
}
