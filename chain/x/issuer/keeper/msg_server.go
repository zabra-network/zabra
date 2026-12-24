package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

type msgServer struct {
	Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{Keeper: k}
}

var _ types.MsgServer = msgServer{}

func (m msgServer) RegisterAsset(ctx context.Context, msg *types.MsgRegisterAsset) (*types.MsgRegisterAssetResponse, error) {
	if msg.Denom == types.ProtectedNativeDenom {
		return nil, types.ErrProtectedDenom
	}
	if err := sdk.ValidateDenom(msg.Denom); err != nil {
		return nil, types.ErrInvalidAmount.Wrapf("invalid denom %q: %v", msg.Denom, err)
	}
	if !m.IsRegistrarOrAuthority(ctx, msg.Authority) {
		return nil, types.ErrUnauthorized.Wrapf("%s is not governance authority or an approved registrar", msg.Authority)
	}
	if _, err := sdk.AccAddressFromBech32(msg.Issuer); err != nil {
		return nil, err
	}
	pauser := msg.Pauser
	if pauser == "" {
		pauser = msg.Issuer
	}
	if _, err := sdk.AccAddressFromBech32(pauser); err != nil {
		return nil, err
	}
	if msg.SupplyCap.IsNegative() {
		return nil, types.ErrInvalidAmount.Wrap("supply_cap cannot be negative")
	}
	exists, err := m.Assets.Has(ctx, msg.Denom)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, types.ErrAssetExists.Wrapf("denom %s already registered", msg.Denom)
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	asset := types.IssuedAsset{
		Denom:           msg.Denom,
		Issuer:          msg.Issuer,
		Pauser:          pauser,
		SupplyCap:       msg.SupplyCap,
		TotalMinted:     math.ZeroInt(),
		TotalBurned:     math.ZeroInt(),
		Paused:          false,
		FreezeEnabled:   msg.FreezeEnabled,
		MetadataUri:     msg.MetadataUri,
		CreatedAtHeight: sdkCtx.BlockHeight(),
	}
	if err := m.Assets.Set(ctx, msg.Denom, asset); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent("issuer_register_asset",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("issuer", msg.Issuer),
			sdk.NewAttribute("supply_cap", msg.SupplyCap.String()),
		),
	)
	return &types.MsgRegisterAssetResponse{Asset: asset}, nil
}

func (m msgServer) Mint(ctx context.Context, msg *types.MsgMint) (*types.MsgMintResponse, error) {
	if msg.Denom == types.ProtectedNativeDenom {
		return nil, types.ErrProtectedDenom
	}
	if !msg.Amount.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if msg.Issuer != asset.Issuer {
		return nil, types.ErrUnauthorized.Wrap("only designated issuer can mint")
	}
	if asset.Paused {
		return nil, types.ErrAssetPaused.Wrapf("denom %s is paused", msg.Denom)
	}
	recipientAddr, err := sdk.AccAddressFromBech32(msg.Recipient)
	if err != nil {
		return nil, err
	}
	if asset.FreezeEnabled {
		if frozen, err := m.IsFrozen(ctx, msg.Denom, msg.Recipient); err != nil {
			return nil, err
		} else if frozen {
			return nil, types.ErrAccountFrozen.Wrapf("recipient %s is frozen for %s", msg.Recipient, msg.Denom)
		}
	}
	if asset.SupplyCap.IsPositive() {
		liveSupply := m.bankKeeper.GetSupply(ctx, msg.Denom).Amount
		if liveSupply.Add(msg.Amount).GT(asset.SupplyCap) {
			return nil, types.ErrSupplyCapExceeded.Wrapf("live %s + mint %s > cap %s", liveSupply, msg.Amount, asset.SupplyCap)
		}
	}

	coins := sdk.NewCoins(sdk.NewCoin(msg.Denom, msg.Amount))
	if err := m.bankKeeper.MintCoins(ctx, types.ModuleName, coins); err != nil {
		return nil, err
	}
	if err := m.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, recipientAddr, coins); err != nil {
		return nil, err
	}
	asset.TotalMinted = asset.TotalMinted.Add(msg.Amount)
	if err := m.Assets.Set(ctx, msg.Denom, asset); err != nil {
		return nil, err
	}

	sdk.UnwrapSDKContext(ctx).EventManager().EmitEvent(
		sdk.NewEvent("issuer_mint",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("recipient", msg.Recipient),
			sdk.NewAttribute("amount", msg.Amount.String()),
		),
	)
	return &types.MsgMintResponse{Asset: asset}, nil
}

// Burn is strictly non-confiscatory: it only burns tokens held by the issuer's
// own account (e.g. after a user redeems stablecoins back to the issuer).
func (m msgServer) Burn(ctx context.Context, msg *types.MsgBurn) (*types.MsgBurnResponse, error) {
	if msg.Denom == types.ProtectedNativeDenom {
		return nil, types.ErrProtectedDenom
	}
	if !msg.Amount.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if msg.Issuer != asset.Issuer {
		return nil, types.ErrUnauthorized.Wrap("only designated issuer can burn")
	}
	if asset.Paused {
		return nil, types.ErrAssetPaused.Wrapf("denom %s is paused", msg.Denom)
	}
	issuerAddr, err := sdk.AccAddressFromBech32(msg.Issuer)
	if err != nil {
		return nil, err
	}

	coins := sdk.NewCoins(sdk.NewCoin(msg.Denom, msg.Amount))
	if err := m.bankKeeper.SendCoinsFromAccountToModule(ctx, issuerAddr, types.ModuleName, coins); err != nil {
		return nil, err
	}
	if err := m.bankKeeper.BurnCoins(ctx, types.ModuleName, coins); err != nil {
		return nil, err
	}
	asset.TotalBurned = asset.TotalBurned.Add(msg.Amount)
	if err := m.Assets.Set(ctx, msg.Denom, asset); err != nil {
		return nil, err
	}

	sdk.UnwrapSDKContext(ctx).EventManager().EmitEvent(
		sdk.NewEvent("issuer_burn",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("issuer", msg.Issuer),
			sdk.NewAttribute("amount", msg.Amount.String()),
		),
	)
	return &types.MsgBurnResponse{Asset: asset}, nil
}

func (m msgServer) SetPaused(ctx context.Context, msg *types.MsgSetPaused) (*types.MsgSetPausedResponse, error) {
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if msg.Sender != asset.Pauser && msg.Sender != asset.Issuer && msg.Sender != m.authority {
		return nil, types.ErrUnauthorized.Wrap("only pauser, issuer, or governance authority can pause/unpause")
	}
	asset.Paused = msg.Paused
	if err := m.Assets.Set(ctx, msg.Denom, asset); err != nil {
		return nil, err
	}
	return &types.MsgSetPausedResponse{Asset: asset}, nil
}

func (m msgServer) FreezeAccount(ctx context.Context, msg *types.MsgFreezeAccount) (*types.MsgFreezeAccountResponse, error) {
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if !asset.FreezeEnabled {
		return nil, types.ErrFreezeDisabled.Wrapf("denom %s does not allow account freezing", msg.Denom)
	}
	if msg.Sender != asset.Pauser && msg.Sender != asset.Issuer {
		return nil, types.ErrUnauthorized.Wrap("only pauser or issuer can freeze accounts")
	}
	if _, err := sdk.AccAddressFromBech32(msg.Address); err != nil {
		return nil, err
	}
	fa := types.FrozenAccount{
		Denom:          msg.Denom,
		Address:        msg.Address,
		Reason:         msg.Reason,
		FrozenAtHeight: sdk.UnwrapSDKContext(ctx).BlockHeight(),
	}
	if err := m.FrozenAccounts.Set(ctx, collections.Join(msg.Denom, msg.Address), fa); err != nil {
		return nil, err
	}
	return &types.MsgFreezeAccountResponse{Frozen: fa}, nil
}

func (m msgServer) UnfreezeAccount(ctx context.Context, msg *types.MsgUnfreezeAccount) (*types.MsgUnfreezeAccountResponse, error) {
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if msg.Sender != asset.Pauser && msg.Sender != asset.Issuer && msg.Sender != m.authority {
		return nil, types.ErrUnauthorized.Wrap("only pauser, issuer, or governance authority can unfreeze accounts")
	}
	if err := m.FrozenAccounts.Remove(ctx, collections.Join(msg.Denom, msg.Address)); err != nil {
		return nil, err
	}
	return &types.MsgUnfreezeAccountResponse{}, nil
}

func (m msgServer) UpdateIssuer(ctx context.Context, msg *types.MsgUpdateIssuer) (*types.MsgUpdateIssuerResponse, error) {
	asset, err := m.Assets.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAssetNotFound.Wrapf("denom %s", msg.Denom)
		}
		return nil, err
	}
	if msg.Issuer != asset.Issuer {
		return nil, types.ErrUnauthorized.Wrap("only current issuer can update issuer settings")
	}
	if msg.NewIssuer != "" {
		if _, err := sdk.AccAddressFromBech32(msg.NewIssuer); err != nil {
			return nil, err
		}
		asset.Issuer = msg.NewIssuer
	}
	if msg.NewPauser != "" {
		if _, err := sdk.AccAddressFromBech32(msg.NewPauser); err != nil {
			return nil, err
		}
		asset.Pauser = msg.NewPauser
	}
	if msg.NewSupplyCap.IsNegative() {
		return nil, types.ErrInvalidAmount.Wrap("new_supply_cap cannot be negative")
	}
	if !msg.NewSupplyCap.IsZero() {
		asset.SupplyCap = msg.NewSupplyCap
	}
	if err := m.Assets.Set(ctx, msg.Denom, asset); err != nil {
		return nil, err
	}
	return &types.MsgUpdateIssuerResponse{Asset: asset}, nil
}
