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
