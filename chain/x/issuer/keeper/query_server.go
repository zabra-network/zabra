package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

type queryServer struct {
	Keeper
}

func NewQueryServerImpl(k Keeper) types.QueryServer {
	return &queryServer{Keeper: k}
}

var _ types.QueryServer = queryServer{}

func (q queryServer) Params(ctx context.Context, _ *types.QueryParamsRequest) (*types.QueryParamsResponse, error) {
	p, err := q.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	return &types.QueryParamsResponse{Params: p}, nil
}

func (q queryServer) Asset(ctx context.Context, req *types.QueryAssetRequest) (*types.QueryAssetResponse, error) {
	a, err := q.Assets.Get(ctx, req.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", req.Denom)
		}
		return nil, err
	}
	return &types.QueryAssetResponse{Asset: a}, nil
}

func (q queryServer) AllAssets(ctx context.Context, _ *types.QueryAllAssetsRequest) (*types.QueryAllAssetsResponse, error) {
	var all []types.IssuedAsset
	if err := q.Assets.Walk(ctx, nil, func(_ string, a types.IssuedAsset) (bool, error) {
		all = append(all, a)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryAllAssetsResponse{Assets: all}, nil
}

func (q queryServer) Frozen(ctx context.Context, req *types.QueryFrozenRequest) (*types.QueryFrozenResponse, error) {
	fa, err := q.FrozenAccounts.Get(ctx, collections.Join(req.Denom, req.Address))
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return &types.QueryFrozenResponse{Frozen: false}, nil
		}
		return nil, err
	}
	return &types.QueryFrozenResponse{Frozen: true, Account: &fa}, nil
}
