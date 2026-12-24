package keeper

import (
	"context"
	"errors"
	"fmt"

	"cosmossdk.io/collections"

	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

type msgServer struct {
	k Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{k: k}
}

var _ types.MsgServer = msgServer{}

func (ms msgServer) CommitEnvelope(ctx context.Context, msg *types.MsgCommitEnvelope) (*types.MsgCommitEnvelopeResponse, error) {
	if _, err := sdk.AccAddressFromBech32(msg.Owner); err != nil {
		return nil, err
	}
	if msg.Counterparty != "" {
		if _, err := sdk.AccAddressFromBech32(msg.Counterparty); err != nil {
			return nil, err
		}
	}
	if len(msg.PayloadHash) < 16 {
		return nil, types.ErrInvalidPayload.Wrap("payload_hash must be a commitment digest (hex SHA-256 recommended)")
	}
	if msg.CiphertextUri == "" {
		return nil, types.ErrInvalidPayload.Wrap("ciphertext_uri is required")
	}

	seq, err := ms.k.NextRecordID.Next(ctx)
	if err != nil {
		return nil, err
	}
	recordID := seq + 1 // 1-indexed so 0 represents "none" in settlement receipts

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	rec := types.DisclosureRecord{
		Id:              recordID,
		Owner:           msg.Owner,
		Counterparty:    msg.Counterparty,
		PayloadHash:     msg.PayloadHash,
		CiphertextUri:   msg.CiphertextUri,
		CreatedAtHeight: sdkCtx.BlockHeight(),
	}
	if err := ms.k.Records.Set(ctx, recordID, rec); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"disclosure_commit_envelope",
			sdk.NewAttribute("record_id", fmt.Sprintf("%d", recordID)),
			sdk.NewAttribute("owner", msg.Owner),
			sdk.NewAttribute("payload_hash", msg.PayloadHash),
		),
	)
	return &types.MsgCommitEnvelopeResponse{RecordId: recordID, Record: rec}, nil
}

func (ms msgServer) GrantDisclosure(ctx context.Context, msg *types.MsgGrantDisclosure) (*types.MsgGrantDisclosureResponse, error) {
	rec, err := ms.k.Records.Get(ctx, msg.RecordId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrRecordNotFound.Wrapf("record %d not found", msg.RecordId)
		}
		return nil, err
	}
	if rec.Owner != msg.Owner {
		return nil, types.ErrUnauthorized.Wrap("only record owner can grant voluntary disclosure")
	}
	if _, err := sdk.AccAddressFromBech32(msg.Grantee); err != nil {
		return nil, err
	}
	if len(msg.WrappedKey) == 0 {
		return nil, types.ErrInvalidWrapKey.Wrap("wrapped_key cannot be empty")
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	grant := types.DisclosureGrant{
		RecordId:        msg.RecordId,
		Grantee:         msg.Grantee,
		WrappedKey:      msg.WrappedKey,
		Scope:           msg.Scope,
		GrantedAtHeight: sdkCtx.BlockHeight(),
		ExpiresAtHeight: msg.ExpiresAtHeight,
		Revoked:         false,
	}

	if err := ms.k.Grants.Set(ctx, collections.Join(msg.RecordId, msg.Grantee), grant); err != nil {
		return nil, err
	}
	if err := ms.k.GranteeIndex.Set(ctx, collections.Join(msg.Grantee, msg.RecordId)); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"disclosure_grant",
			sdk.NewAttribute("record_id", fmt.Sprintf("%d", msg.RecordId)),
			sdk.NewAttribute("owner", msg.Owner),
			sdk.NewAttribute("grantee", msg.Grantee),
			sdk.NewAttribute("scope", msg.Scope),
		),
	)
	return &types.MsgGrantDisclosureResponse{Grant: grant}, nil
}

func (ms msgServer) RevokeDisclosure(ctx context.Context, msg *types.MsgRevokeDisclosure) (*types.MsgRevokeDisclosureResponse, error) {
	rec, err := ms.k.Records.Get(ctx, msg.RecordId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrRecordNotFound.Wrapf("record %d not found", msg.RecordId)
		}
		return nil, err
	}
	if rec.Owner != msg.Owner {
		return nil, types.ErrUnauthorized.Wrap("only record owner can revoke disclosure")
	}

	key := collections.Join(msg.RecordId, msg.Grantee)
	grant, err := ms.k.Grants.Get(ctx, key)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrGrantNotFound.Wrapf("grant (%d, %s) not found", msg.RecordId, msg.Grantee)
		}
		return nil, err
	}
	grant.Revoked = true
	if err := ms.k.Grants.Set(ctx, key, grant); err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"disclosure_revoke",
			sdk.NewAttribute("record_id", fmt.Sprintf("%d", msg.RecordId)),
			sdk.NewAttribute("grantee", msg.Grantee),
		),
	)
	return &types.MsgRevokeDisclosureResponse{}, nil
}
