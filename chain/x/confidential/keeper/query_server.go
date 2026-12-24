package keeper

import (
	"context"
	"encoding/hex"
	"strings"

	"cosmossdk.io/collections"

	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

type queryServer struct {
	Keeper
}

func NewQueryServerImpl(k Keeper) types.QueryServer {
	return &queryServer{Keeper: k}
}

func (q queryServer) Params(ctx context.Context, _ *types.QueryParamsRequest) (*types.QueryParamsResponse, error) {
	p, err := q.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	return &types.QueryParamsResponse{Params: p}, nil
}

func (q queryServer) buildAudit(ctx context.Context, denom string) (types.QueryAuditResponse, error) {
	d := resolveDenom(denom)
	ps, err := q.GetPoolStateForDenom(ctx, d)
	if err != nil {
		return types.QueryAuditResponse{}, err
	}
	sa, err := q.GetSupplyAuditForDenom(ctx, d)
	if err != nil {
		return types.QueryAuditResponse{}, err
	}
	return types.QueryAuditResponse{
		PoolState:            ps,
		SupplyAudit:          sa,
		LivePoolBalanceUzbr:  q.LivePoolBalanceForDenom(ctx, d).Amount,
		LiveGlobalSupplyUzbr: q.LiveGlobalSupplyForDenom(ctx, d).Amount,
	}, nil
}

func (q queryServer) Audit(ctx context.Context, req *types.QueryAuditRequest) (*types.QueryAuditResponse, error) {
	res, err := q.buildAudit(ctx, req.Denom)
	if err != nil {
		return nil, err
	}
	return &res, nil
}

func (q queryServer) AllAudits(ctx context.Context, _ *types.QueryAllAuditsRequest) (*types.QueryAllAuditsResponse, error) {
	params, err := q.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	assets := params.EffectiveAssets()
	audits := make([]types.QueryAuditResponse, 0, len(assets))
	for _, a := range assets {
		res, err := q.buildAudit(ctx, a.Denom)
		if err != nil {
			return nil, err
		}
		audits = append(audits, res)
	}
	return &types.QueryAllAuditsResponse{Audits: audits}, nil
}

func (q queryServer) MerklePath(ctx context.Context, req *types.QueryMerklePathRequest) (*types.QueryMerklePathResponse, error) {
	cm, siblings, root, err := q.GetMerklePathForDenom(ctx, req.Denom, req.LeafIndex)
	if err != nil {
		return nil, err
	}
	return &types.QueryMerklePathResponse{
		LeafIndex:  req.LeafIndex,
		Commitment: cm,
		Siblings:   siblings,
		Root:       root,
	}, nil
}

func (q queryServer) Nullifier(ctx context.Context, req *types.QueryNullifierRequest) (*types.QueryNullifierResponse, error) {
	raw, err := hex.DecodeString(strings.TrimPrefix(strings.TrimPrefix(req.NullifierHex, "0x"), "0X"))
	if err != nil || len(raw) != 32 {
		return nil, types.ErrInvalidInput.Wrap("nullifier_hex must be 32-byte hex")
	}
	spent, err := q.NullifierSpentForDenom(ctx, req.Denom, raw)
	if err != nil {
		return nil, err
	}
	return &types.QueryNullifierResponse{Spent: spent}, nil
}

func (q queryServer) Note(ctx context.Context, req *types.QueryNoteRequest) (*types.QueryNoteResponse, error) {
	note, err := q.Notes.Get(ctx, collections.Join(resolveDenom(req.Denom), req.LeafIndex))
	if err != nil {
		return nil, types.ErrNoteNotFound
	}
	return &types.QueryNoteResponse{Note: note}, nil
}
