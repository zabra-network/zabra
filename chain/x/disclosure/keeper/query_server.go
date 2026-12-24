package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

type queryServer struct {
	k Keeper
}

func NewQueryServerImpl(k Keeper) types.QueryServer {
	return &queryServer{k: k}
}

var _ types.QueryServer = queryServer{}

func (qs queryServer) Record(ctx context.Context, req *types.QueryRecordRequest) (*types.QueryRecordResponse, error) {
	rec, err := qs.k.Records.Get(ctx, req.RecordId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrRecordNotFound.Wrapf("record %d", req.RecordId)
		}
		return nil, err
	}
	return &types.QueryRecordResponse{Record: rec}, nil
}

func (qs queryServer) Grant(ctx context.Context, req *types.QueryGrantRequest) (*types.QueryGrantResponse, error) {
	g, err := qs.k.Grants.Get(ctx, collections.Join(req.RecordId, req.Grantee))
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrGrantNotFound.Wrapf("grant (%d, %s)", req.RecordId, req.Grantee)
		}
		return nil, err
	}
	return &types.QueryGrantResponse{Grant: g}, nil
}

func (qs queryServer) GrantsByGrantee(ctx context.Context, req *types.QueryGrantsByGranteeRequest) (*types.QueryGrantsByGranteeResponse, error) {
	var grants []types.DisclosureGrant
	rng := collections.NewPrefixedPairRange[string, uint64](req.Grantee)
	err := qs.k.GranteeIndex.Walk(ctx, rng, func(key collections.Pair[string, uint64]) (bool, error) {
		g, err := qs.k.Grants.Get(ctx, collections.Join(key.K2(), key.K1()))
		if err != nil {
			return false, err
		}
		grants = append(grants, g)
		return false, nil
	})
	if err != nil {
		return nil, err
	}
	return &types.QueryGrantsByGranteeResponse{Grants: grants}, nil
}
