package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/verifier/types"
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

func (qs queryServer) Attestation(ctx context.Context, req *types.QueryAttestationRequest) (*types.QueryAttestationResponse, error) {
	att, err := qs.k.Attestations.Get(ctx, req.CodeHash)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAttestationNotFound.Wrap(req.CodeHash)
		}
		return nil, err
	}
	return &types.QueryAttestationResponse{Attestation: att}, nil
}

func (qs queryServer) AttestationByCodeId(ctx context.Context, req *types.QueryAttestationByCodeIdRequest) (*types.QueryAttestationByCodeIdResponse, error) {
	codeHash, err := qs.k.CodeIDIndex.Get(ctx, req.CodeId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAttestationNotFound.Wrapf("code_id %d", req.CodeId)
		}
		return nil, err
	}
	att, err := qs.k.Attestations.Get(ctx, codeHash)
	if err != nil {
		return nil, err
	}
	return &types.QueryAttestationByCodeIdResponse{Attestation: att}, nil
}

func (qs queryServer) ListAttestations(ctx context.Context, _ *types.QueryListAttestationsRequest) (*types.QueryListAttestationsResponse, error) {
	var out []types.Attestation
	if err := qs.k.Attestations.Walk(ctx, nil, func(_ string, att types.Attestation) (bool, error) {
		out = append(out, att)
		return false, nil
	}); err != nil {
		return nil, err
	}
	return &types.QueryListAttestationsResponse{Attestations: out}, nil
}
