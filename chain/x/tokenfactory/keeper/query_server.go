package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/zabra-network/zabra/chain/x/tokenfactory/types"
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
		return nil, status.Error(codes.Internal, err.Error())
	}
	return &types.QueryParamsResponse{Params: p}, nil
}

func (q queryServer) Denom(ctx context.Context, req *types.QueryDenomRequest) (*types.QueryDenomResponse, error) {
	if req == nil || req.Denom == "" {
		return nil, status.Error(codes.InvalidArgument, "denom is required")
	}
	td, err := q.Denoms.Get(ctx, req.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, status.Errorf(codes.NotFound, "denom %s not found", req.Denom)
		}
		return nil, status.Error(codes.Internal, err.Error())
	}
	return &types.QueryDenomResponse{TokenDenom: td}, nil
}

func (q queryServer) AllDenoms(ctx context.Context, _ *types.QueryAllDenomsRequest) (*types.QueryAllDenomsResponse, error) {
	var out []types.TokenDenom
	err := q.Denoms.Walk(ctx, nil, func(_ string, v types.TokenDenom) (bool, error) {
		out = append(out, v)
		return false, nil
	})
	if err != nil {
		return nil, status.Error(codes.Internal, err.Error())
	}
	return &types.QueryAllDenomsResponse{Denoms: out}, nil
}

func (q queryServer) DenomsByCreator(ctx context.Context, req *types.QueryDenomsByCreatorRequest) (*types.QueryDenomsByCreatorResponse, error) {
	if req == nil || req.Creator == "" {
		return nil, status.Error(codes.InvalidArgument, "creator is required")
	}
	var out []types.TokenDenom
	err := q.Denoms.Walk(ctx, nil, func(_ string, v types.TokenDenom) (bool, error) {
		if v.Creator == req.Creator {
			out = append(out, v)
		}
		return false, nil
	})
	if err != nil {
		return nil, status.Error(codes.Internal, err.Error())
	}
	return &types.QueryDenomsByCreatorResponse{Denoms: out}, nil
}
