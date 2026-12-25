package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/settlement/types"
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

func (qs queryServer) Receipt(ctx context.Context, req *types.QueryReceiptRequest) (*types.QueryReceiptResponse, error) {
	rec, err := qs.k.Receipts.Get(ctx, req.ReceiptId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrReceiptNotFound.Wrapf("receipt %d", req.ReceiptId)
		}
		return nil, err
	}
	return &types.QueryReceiptResponse{Receipt: rec}, nil
}

func (qs queryServer) Escrow(ctx context.Context, req *types.QueryEscrowRequest) (*types.QueryEscrowResponse, error) {
	e, err := qs.k.Escrows.Get(ctx, req.EscrowId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrEscrowNotFound.Wrapf("escrow %d", req.EscrowId)
		}
		return nil, err
	}
	return &types.QueryEscrowResponse{Escrow: e}, nil
}

func (qs queryServer) Stats(ctx context.Context, _ *types.QueryStatsRequest) (*types.QueryStatsResponse, error) {
	s, err := qs.k.GetStats(ctx)
	if err != nil {
		return nil, err
	}
	return &types.QueryStatsResponse{Stats: s}, nil
}

func (qs queryServer) DenomStats(ctx context.Context, req *types.QueryDenomStatsRequest) (*types.QueryDenomStatsResponse, error) {
	denom := req.Denom
	if denom == "" {
		denom = types.DefaultFeeDenom
	}
	ds, err := qs.k.GetDenomStats(ctx, denom)
	if err != nil {
		return nil, err
	}
	return &types.QueryDenomStatsResponse{Stats: ds}, nil
}

func (qs queryServer) AllDenomStats(ctx context.Context, _ *types.QueryAllDenomStatsRequest) (*types.QueryAllDenomStatsResponse, error) {
	var all []types.DenomStats
	if err := qs.k.DenomStats.Walk(ctx, nil, func(_ string, ds types.DenomStats) (bool, error) {
		all = append(all, ds)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryAllDenomStatsResponse{Stats: all}, nil
}

func (qs queryServer) BuilderStats(ctx context.Context, req *types.QueryBuilderStatsRequest) (*types.QueryBuilderStatsResponse, error) {
	if req.BuilderId == "" {
		return nil, types.ErrInvalidBuilderID.Wrap("builder_id cannot be empty")
	}
	if err := types.ValidateBuilderID(req.BuilderId); err != nil {
		return nil, err
	}
	var out []types.BuilderStats
	rng := collections.NewPrefixedPairRange[string, string](req.BuilderId)
	if err := qs.k.BuilderStats.Walk(ctx, rng, func(_ collections.Pair[string, string], bs types.BuilderStats) (bool, error) {
		out = append(out, bs)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryBuilderStatsResponse{Stats: out}, nil
}

func (qs queryServer) AllBuilderStats(ctx context.Context, _ *types.QueryAllBuilderStatsRequest) (*types.QueryAllBuilderStatsResponse, error) {
	var all []types.BuilderStats
	if err := qs.k.BuilderStats.Walk(ctx, nil, func(_ collections.Pair[string, string], bs types.BuilderStats) (bool, error) {
		all = append(all, bs)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryAllBuilderStatsResponse{Stats: all}, nil
}

func (qs queryServer) Builder(ctx context.Context, req *types.QueryBuilderRequest) (*types.QueryBuilderResponse, error) {
	if req.BuilderId == "" {
		return nil, types.ErrInvalidBuilderID.Wrap("builder_id cannot be empty")
	}
	if err := types.ValidateBuilderID(req.BuilderId); err != nil {
		return nil, err
	}
	b, err := qs.k.Builders.Get(ctx, req.BuilderId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrBuilderNotFound.Wrapf("builder_id %q not found", req.BuilderId)
		}
		return nil, err
	}
	return &types.QueryBuilderResponse{Builder: b}, nil
}

func (qs queryServer) AllBuilders(ctx context.Context, _ *types.QueryAllBuildersRequest) (*types.QueryAllBuildersResponse, error) {
	var all []types.Builder
	if err := qs.k.Builders.Walk(ctx, nil, func(_ string, b types.Builder) (bool, error) {
		all = append(all, b)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryAllBuildersResponse{Builders: all}, nil
}
