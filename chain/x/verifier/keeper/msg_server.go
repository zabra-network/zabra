package keeper

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"cosmossdk.io/collections"

	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/verifier/types"
)

type msgServer struct {
	k Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{k: k}
}

var _ types.MsgServer = msgServer{}

func (ms msgServer) RegisterAttestation(ctx context.Context, msg *types.MsgRegisterAttestation) (*types.MsgRegisterAttestationResponse, error) {
	if _, err := sdk.AccAddressFromBech32(msg.Verifier); err != nil {
		return nil, err
	}
	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if !params.IsVerifierAuthorized(msg.Verifier) {
		return nil, types.ErrVerifierNotAuthorized.Wrap(msg.Verifier)
	}
	if len(msg.CodeHash) < 16 {
		return nil, types.ErrInvalidCodeHash.Wrap("code_hash must be a hex digest (SHA-256 recommended)")
	}
	if msg.Tier == types.VerificationTier_VERIFICATION_TIER_UNSPECIFIED {
		return nil, types.ErrInvalidTier.Wrap("tier must be standard, kani, or lean4")
	}
	if msg.Tier == types.VerificationTier_VERIFICATION_TIER_LEAN4 {
		if len(msg.LeanProofHash) < 16 || len(msg.Invariants) == 0 {
			return nil, types.ErrMissingProofMetadata
		}
		if err := types.ValidateInvariantSuite(msg.Category, msg.Invariants); err != nil {
			return nil, err
		}
	}

	exists, err := ms.k.Attestations.Has(ctx, msg.CodeHash)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, types.ErrAttestationExists.Wrap(msg.CodeHash)
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	coSigners := []string{msg.Verifier}
	quorumReached := uint32(len(coSigners)) >= params.QuorumThreshold

	att := types.Attestation{
		CodeHash:             msg.CodeHash,
		CodeId:               msg.CodeId,
		Tier:                 msg.Tier,
		Verifier:             msg.Verifier,
		LeanProofHash:        msg.LeanProofHash,
		Invariants:           msg.Invariants,
		ReproducibleBuildUri: msg.ReproducibleBuildUri,
		AttestedAtHeight:     sdkCtx.BlockHeight(),
		Revoked:              false,
		Category:             msg.Category,
		CoSigners:            coSigners,
		QuorumReached:        quorumReached,
	}

	if err := ms.k.Attestations.Set(ctx, msg.CodeHash, att); err != nil {
		return nil, err
	}
	if msg.CodeId > 0 {
		if err := ms.k.CodeIDIndex.Set(ctx, msg.CodeId, msg.CodeHash); err != nil {
			return nil, err
		}
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"verifier_register_attestation",
			sdk.NewAttribute("code_hash", msg.CodeHash),
			sdk.NewAttribute("code_id", fmt.Sprintf("%d", msg.CodeId)),
			sdk.NewAttribute("tier", msg.Tier.String()),
			sdk.NewAttribute("category", msg.Category.String()),
			sdk.NewAttribute("quorum_reached", fmt.Sprintf("%t", quorumReached)),
			sdk.NewAttribute("verifier", msg.Verifier),
		),
	)
	return &types.MsgRegisterAttestationResponse{Attestation: att}, nil
}

func (ms msgServer) CoSignAttestation(ctx context.Context, msg *types.MsgCoSignAttestation) (*types.MsgCoSignAttestationResponse, error) {
	if _, err := sdk.AccAddressFromBech32(msg.Verifier); err != nil {
		return nil, err
	}
	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if !params.IsVerifierAuthorized(msg.Verifier) {
		return nil, types.ErrVerifierNotAuthorized.Wrap(msg.Verifier)
	}

	att, err := ms.k.Attestations.Get(ctx, msg.CodeHash)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAttestationNotFound.Wrap(msg.CodeHash)
		}
		return nil, err
	}
	if att.Revoked {
		return nil, types.ErrAttestationRevoked.Wrap(msg.CodeHash)
	}
	if att.LeanProofHash != msg.LeanProofHash {
		return nil, types.ErrProofHashMismatch.Wrapf("expected %s, got %s", att.LeanProofHash, msg.LeanProofHash)
	}
	if slices.Contains(att.CoSigners, msg.Verifier) {
		return nil, types.ErrAlreadyCoSigned.Wrap(msg.Verifier)
	}

	att.CoSigners = append(att.CoSigners, msg.Verifier)
	att.QuorumReached = uint32(len(att.CoSigners)) >= params.QuorumThreshold

	if err := ms.k.Attestations.Set(ctx, msg.CodeHash, att); err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"verifier_cosign_attestation",
			sdk.NewAttribute("code_hash", msg.CodeHash),
			sdk.NewAttribute("verifier", msg.Verifier),
			sdk.NewAttribute("co_signers", fmt.Sprintf("%d", len(att.CoSigners))),
			sdk.NewAttribute("quorum_reached", fmt.Sprintf("%t", att.QuorumReached)),
		),
	)
	return &types.MsgCoSignAttestationResponse{Attestation: att}, nil
}

func (ms msgServer) RevokeAttestation(ctx context.Context, msg *types.MsgRevokeAttestation) (*types.MsgRevokeAttestationResponse, error) {
	att, err := ms.k.Attestations.Get(ctx, msg.CodeHash)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAttestationNotFound.Wrap(msg.CodeHash)
		}
		return nil, err
	}
	if msg.Verifier != att.Verifier && msg.Verifier != ms.k.authority {
		return nil, types.ErrUnauthorized.Wrap("only attesting verifier or governance authority can revoke")
	}

	att.Revoked = true
	att.QuorumReached = false
	att.RevokeReason = msg.Reason
	if err := ms.k.Attestations.Set(ctx, msg.CodeHash, att); err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"verifier_revoke_attestation",
			sdk.NewAttribute("code_hash", msg.CodeHash),
			sdk.NewAttribute("reason", msg.Reason),
		),
	)
	return &types.MsgRevokeAttestationResponse{}, nil
}

func (ms msgServer) UpdateParams(ctx context.Context, msg *types.MsgUpdateParams) (*types.MsgUpdateParamsResponse, error) {
	if msg.Authority != ms.k.authority {
		return nil, types.ErrUnauthorized.Wrapf("invalid authority; expected %s, got %s", ms.k.authority, msg.Authority)
	}
	if err := msg.Params.Validate(); err != nil {
		return nil, err
	}
	if err := ms.k.Params.Set(ctx, msg.Params); err != nil {
		return nil, err
	}
	return &types.MsgUpdateParamsResponse{}, nil
}
