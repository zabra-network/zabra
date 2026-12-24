package keeper

import (
	"context"

	"cosmossdk.io/collections"
	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/pkg/starkverifier"
	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

type msgServer struct {
	Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{Keeper: k}
}

func (m msgServer) Shield(ctx context.Context, msg *types.MsgShield) (*types.MsgShieldResponse, error) {
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if !params.Enabled {
		return nil, types.ErrPoolDisabled
	}
	denom := resolveDenom(msg.Denom)
	if _, ok := params.GetAssetConfig(denom); !ok {
		return nil, types.ErrUnsupportedAsset.Wrapf("denom %q is not enabled", denom)
	}
	ps, err := m.GetPoolStateForDenom(ctx, denom)
	if err != nil {
		return nil, err
	}
	if ps.Paused {
		return nil, types.ErrPoolPaused
	}
	if msg.AmountUzbr == 0 || msg.AmountUzbr > starkverifier.MaxAmount {
		return nil, types.ErrInvalidAmount
	}
	senderAddr, err := sdk.AccAddressFromBech32(msg.Sender)
	if err != nil {
		return nil, err
	}

	assetID := types.DeriveAssetID(denom)
	// Recompute asset-domain-separated commitment on-chain to prevent inflation & cross-asset mismatch!
	cm, err := starkverifier.NoteCommitment(assetID, msg.AmountUzbr, msg.Blinding, msg.OwnerPkHash)
	if err != nil {
		return nil, types.ErrInvalidInput.Wrap(err.Error())
	}

	coins := sdk.NewCoins(sdk.NewCoin(denom, math.NewIntFromUint64(msg.AmountUzbr)))
	if err := m.bankKeeper.SendCoinsFromAccountToModule(ctx, senderAddr, types.ModuleName, coins); err != nil {
		return nil, err
	}

	leafIdx, newRoot, err := m.AppendCommitment(ctx, denom, &ps, cm)
	if err != nil {
		return nil, err
	}
	ps.TotalShieldedUzbr = ps.TotalShieldedUzbr.Add(math.NewIntFromUint64(msg.AmountUzbr))
	if err := m.PoolStates.Set(ctx, denom, ps); err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	note := types.EncryptedNote{
		LeafIndex:       leafIdx,
		Commitment:      cm,
		EncryptedMemo:   msg.EncryptedMemo,
		WrappedKey:      msg.WrappedKey,
		CreatedAtHeight: sdkCtx.BlockHeight(),
		Denom:           denom,
	}
	if err := m.Notes.Set(ctx, collections.Join(denom, leafIdx), note); err != nil {
		return nil, err
	}

	m.emitEvent(ctx, "confidential_shield",
		sdk.NewAttribute("denom", denom),
		sdk.NewAttribute("leaf_index", math.NewIntFromUint64(leafIdx).String()),
		sdk.NewAttribute("amount_uzbr", math.NewIntFromUint64(msg.AmountUzbr).String()),
		sdk.NewAttribute("commitment", hexStr(cm)),
		sdk.NewAttribute("merkle_root", hexStr(newRoot)),
	)
	return &types.MsgShieldResponse{
		LeafIndex:  leafIdx,
		Commitment: cm,
		MerkleRoot: newRoot,
	}, nil
}

func (m msgServer) ConfidentialTransfer(ctx context.Context, msg *types.MsgConfidentialTransfer) (*types.MsgConfidentialTransferResponse, error) {
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if !params.Enabled {
		return nil, types.ErrPoolDisabled
	}
	denom := resolveDenom(msg.Denom)
	if _, ok := params.GetAssetConfig(denom); !ok {
		return nil, types.ErrUnsupportedAsset.Wrapf("denom %q is not enabled", denom)
	}
	ps, err := m.GetPoolStateForDenom(ctx, denom)
	if err != nil {
		return nil, err
	}
	if ps.Paused {
		return nil, types.ErrPoolPaused
	}
	if err := m.verifySpendCommon(ctx, denom, msg.MerkleRoot, msg.Nullifier, msg.CmOut1, msg.CmOut2, 0, msg.StarkProof); err != nil {
		return nil, err
	}
	if err := m.Nullifiers.Set(ctx, collections.Join(denom, msg.Nullifier)); err != nil {
		return nil, err
	}

	idx1, _, err := m.AppendCommitment(ctx, denom, &ps, msg.CmOut1)
	if err != nil {
		return nil, err
	}
	idx2, newRoot, err := m.AppendCommitment(ctx, denom, &ps, msg.CmOut2)
	if err != nil {
		return nil, err
	}
	if err := m.PoolStates.Set(ctx, denom, ps); err != nil {
		return nil, err
	}

	h := sdk.UnwrapSDKContext(ctx).BlockHeight()
	if err := m.Notes.Set(ctx, collections.Join(denom, idx1), types.EncryptedNote{
		LeafIndex: idx1, Commitment: msg.CmOut1, EncryptedMemo: msg.EncryptedMemo_1, WrappedKey: msg.WrappedKey_1, CreatedAtHeight: h, Denom: denom,
	}); err != nil {
		return nil, err
	}
	if err := m.Notes.Set(ctx, collections.Join(denom, idx2), types.EncryptedNote{
		LeafIndex: idx2, Commitment: msg.CmOut2, EncryptedMemo: msg.EncryptedMemo_2, WrappedKey: msg.WrappedKey_2, CreatedAtHeight: h, Denom: denom,
	}); err != nil {
		return nil, err
	}

	m.emitEvent(ctx, "confidential_transfer",
		sdk.NewAttribute("denom", denom),
		sdk.NewAttribute("nullifier", hexStr(msg.Nullifier)),
		sdk.NewAttribute("leaf_index_1", math.NewIntFromUint64(idx1).String()),
		sdk.NewAttribute("leaf_index_2", math.NewIntFromUint64(idx2).String()),
		sdk.NewAttribute("merkle_root", hexStr(newRoot)),
	)
	return &types.MsgConfidentialTransferResponse{
		LeafIndex_1: idx1,
		LeafIndex_2: idx2,
		MerkleRoot:  newRoot,
	}, nil
}

func (m msgServer) Unshield(ctx context.Context, msg *types.MsgUnshield) (*types.MsgUnshieldResponse, error) {
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if !params.Enabled {
		return nil, types.ErrPoolDisabled
	}
	denom := resolveDenom(msg.Denom)
	assetCfg, ok := params.GetAssetConfig(denom)
	if !ok {
		return nil, types.ErrUnsupportedAsset.Wrapf("denom %q is not enabled", denom)
	}
	ps, err := m.GetPoolStateForDenom(ctx, denom)
	if err != nil {
		return nil, err
	}
	if ps.Paused {
		return nil, types.ErrPoolPaused
	}
	if msg.AmountUzbr == 0 || msg.AmountUzbr > starkverifier.MaxAmount {
		return nil, types.ErrInvalidAmount
	}
	recipientAddr, err := sdk.AccAddressFromBech32(msg.Recipient)
	if err != nil {
		return nil, err
	}

	amt := math.NewIntFromUint64(msg.AmountUzbr)
	// 1. Hard Turnstile invariant per asset: total_unshielded + amount <= total_shielded.
	newUnshielded := ps.TotalUnshieldedUzbr.Add(amt)
	if newUnshielded.GT(ps.TotalShieldedUzbr) {
		return nil, types.ErrTurnstileViolation
	}
	if m.LivePoolBalanceForDenom(ctx, denom).Amount.LT(amt) {
		return nil, types.ErrTurnstileViolation
	}

	// 2. Per-asset rolling-window outflow circuit breaker.
	h := sdk.UnwrapSDKContext(ctx).BlockHeight()
	if ps.WindowStartHeight == 0 || uint64(h-ps.WindowStartHeight) >= assetCfg.OutflowWindowBlocks {
		ps.WindowStartHeight = h
		ps.WindowUnshieldedUzbr = math.ZeroInt()
	}
	newWindow := ps.WindowUnshieldedUzbr.Add(amt)
	if newWindow.GT(assetCfg.MaxOutflowPerWindow) {
		return nil, types.ErrOutflowLimitReached
	}

	// 3. Verify asset-specific Merkle root, nullifier freshness, and Winterfell STARK proof.
	if err := m.verifySpendCommon(ctx, denom, msg.MerkleRoot, msg.Nullifier, msg.CmOut1, msg.CmOut2, msg.AmountUzbr, msg.StarkProof); err != nil {
		return nil, err
	}
	if err := m.Nullifiers.Set(ctx, collections.Join(denom, msg.Nullifier)); err != nil {
		return nil, err
	}

	idx1, _, err := m.AppendCommitment(ctx, denom, &ps, msg.CmOut1)
	if err != nil {
		return nil, err
	}
	idx2, newRoot, err := m.AppendCommitment(ctx, denom, &ps, msg.CmOut2)
	if err != nil {
		return nil, err
	}
	ps.TotalUnshieldedUzbr = newUnshielded
	ps.WindowUnshieldedUzbr = newWindow
	if err := m.PoolStates.Set(ctx, denom, ps); err != nil {
		return nil, err
	}

	if err := m.Notes.Set(ctx, collections.Join(denom, idx1), types.EncryptedNote{
		LeafIndex: idx1, Commitment: msg.CmOut1, EncryptedMemo: msg.ChangeEncryptedMemo_1, WrappedKey: msg.ChangeWrappedKey_1, CreatedAtHeight: h, Denom: denom,
	}); err != nil {
		return nil, err
	}
	if err := m.Notes.Set(ctx, collections.Join(denom, idx2), types.EncryptedNote{
		LeafIndex: idx2, Commitment: msg.CmOut2, EncryptedMemo: msg.ChangeEncryptedMemo_2, WrappedKey: msg.ChangeWrappedKey_2, CreatedAtHeight: h, Denom: denom,
	}); err != nil {
		return nil, err
	}

	coins := sdk.NewCoins(sdk.NewCoin(denom, amt))
	if err := m.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, recipientAddr, coins); err != nil {
		return nil, err
	}

	m.emitEvent(ctx, "confidential_unshield",
		sdk.NewAttribute("denom", denom),
		sdk.NewAttribute("recipient", msg.Recipient),
		sdk.NewAttribute("amount_uzbr", amt.String()),
		sdk.NewAttribute("nullifier", hexStr(msg.Nullifier)),
		sdk.NewAttribute("merkle_root", hexStr(newRoot)),
	)
	return &types.MsgUnshieldResponse{
		LeafIndex_1: idx1,
		LeafIndex_2: idx2,
		MerkleRoot:  newRoot,
	}, nil
}

func (m msgServer) PausePool(ctx context.Context, msg *types.MsgPausePool) (*types.MsgPausePoolResponse, error) {
	if !m.IsGuardianOrAuthority(ctx, msg.Sender) {
		return nil, types.ErrUnauthorized
	}
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	var targets []string
	if msg.Denom == "" {
		for _, a := range params.EffectiveAssets() {
			targets = append(targets, a.Denom)
		}
	} else {
		if _, ok := params.GetAssetConfig(msg.Denom); !ok {
			return nil, types.ErrUnsupportedAsset.Wrapf("denom %q is not enabled", msg.Denom)
		}
		targets = []string{msg.Denom}
	}
	for _, d := range targets {
		ps, err := m.GetPoolStateForDenom(ctx, d)
		if err != nil {
			return nil, err
		}
		ps.Paused = true
		ps.PauseReason = msg.Reason
		if err := m.PoolStates.Set(ctx, d, ps); err != nil {
			return nil, err
		}
	}
	m.emitEvent(ctx, "confidential_paused",
		sdk.NewAttribute("denom", msg.Denom),
		sdk.NewAttribute("sender", msg.Sender),
		sdk.NewAttribute("reason", msg.Reason),
	)
	return &types.MsgPausePoolResponse{}, nil
}

func (m msgServer) UnpausePool(ctx context.Context, msg *types.MsgUnpausePool) (*types.MsgUnpausePoolResponse, error) {
	if msg.Authority != m.authority {
		return nil, types.ErrUnauthorized
	}
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	var targets []string
	if msg.Denom == "" {
		for _, a := range params.EffectiveAssets() {
			targets = append(targets, a.Denom)
		}
	} else {
		if _, ok := params.GetAssetConfig(msg.Denom); !ok {
			return nil, types.ErrUnsupportedAsset.Wrapf("denom %q is not enabled", msg.Denom)
		}
		targets = []string{msg.Denom}
	}
	for _, d := range targets {
		ps, err := m.GetPoolStateForDenom(ctx, d)
		if err != nil {
			return nil, err
		}
		ps.Paused = false
		ps.PauseReason = ""
		if err := m.PoolStates.Set(ctx, d, ps); err != nil {
			return nil, err
		}
	}
	m.emitEvent(ctx, "confidential_unpaused",
		sdk.NewAttribute("denom", msg.Denom),
		sdk.NewAttribute("authority", msg.Authority),
	)
	return &types.MsgUnpausePoolResponse{}, nil
}

func (m msgServer) verifySpendCommon(
	ctx context.Context,
	denom string,
	merkleRoot, nullifier, cmOut1, cmOut2 []byte,
	publicUnshield uint64,
	proof []byte,
) error {
	if len(merkleRoot) != starkverifier.DigestSize ||
		len(nullifier) != starkverifier.DigestSize ||
		len(cmOut1) != starkverifier.DigestSize ||
		len(cmOut2) != starkverifier.DigestSize {
		return types.ErrInvalidInput.Wrap("merkle_root, nullifier, cm_out1, cm_out2 must be 32 bytes")
	}
	okRoot, err := m.ValidRoots.Has(ctx, collections.Join(denom, merkleRoot))
	if err != nil {
		return err
	}
	if !okRoot {
		return types.ErrUnknownMerkleRoot
	}
	spent, err := m.Nullifiers.Has(ctx, collections.Join(denom, nullifier))
	if err != nil {
		return err
	}
	if spent {
		return types.ErrNullifierSpent
	}
	assetID := types.DeriveAssetID(denom)
	if err := starkverifier.VerifyTransferProof(merkleRoot, nullifier, cmOut1, cmOut2, publicUnshield, assetID, proof); err != nil {
		return types.ErrInvalidSTARKProof.Wrap(err.Error())
	}
	return nil
}
