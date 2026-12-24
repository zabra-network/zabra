package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/tokenfactory/types"
)

type msgServer struct {
	Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{Keeper: k}
}

var _ types.MsgServer = msgServer{}

func (m msgServer) CreateDenom(ctx context.Context, msg *types.MsgCreateDenom) (*types.MsgCreateDenomResponse, error) {
	creatorAddr, err := sdk.AccAddressFromBech32(msg.Creator)
	if err != nil {
		return nil, err
	}
	params, err := m.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	if err := types.ValidateSubdenom(msg.Subdenom, params.MaxSubdenomLen); err != nil {
		return nil, err
	}
	if msg.MaxSupply.IsNegative() || msg.InitialSupply.IsNegative() {
		return nil, types.ErrInvalidAmount.Wrap("max_supply and initial_supply cannot be negative")
	}
	if msg.MaxSupply.IsPositive() && msg.InitialSupply.GT(msg.MaxSupply) {
		return nil, types.ErrSupplyCapExceeded.Wrapf("initial_supply %s exceeds max_supply %s", msg.InitialSupply, msg.MaxSupply)
	}

	fullDenom := types.GetTokenDenom(msg.Creator, msg.Subdenom)
	if err := types.ValidateFactoryDenom(fullDenom); err != nil {
		return nil, err
	}
	exists, err := m.Denoms.Has(ctx, fullDenom)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, types.ErrDenomExists.Wrap(fullDenom)
	}

	// Collect optional creation fee (routed to fee_recipient or FeeCollectorName).
	if params.DenomCreationFee.IsPositive() && params.FeeDenom != "" {
		feeCoins := sdk.NewCoins(sdk.NewCoin(params.FeeDenom, params.DenomCreationFee))
		if params.FeeRecipient != "" {
			recipAddr, err := sdk.AccAddressFromBech32(params.FeeRecipient)
			if err != nil {
				return nil, err
			}
			if err := m.bankKeeper.SendCoins(ctx, creatorAddr, recipAddr, feeCoins); err != nil {
				return nil, err
			}
		} else {
			if err := m.bankKeeper.SendCoinsFromAccountToModule(ctx, creatorAddr, m.feeCollector, feeCoins); err != nil {
				return nil, err
			}
		}
	}

	totalMinted := math.ZeroInt()
	if msg.InitialSupply.IsPositive() {
		mintCoins := sdk.NewCoins(sdk.NewCoin(fullDenom, msg.InitialSupply))
		if err := m.bankKeeper.MintCoins(ctx, types.ModuleName, mintCoins); err != nil {
			return nil, err
		}
		if err := m.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, creatorAddr, mintCoins); err != nil {
			return nil, err
		}
		totalMinted = msg.InitialSupply
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	td := types.TokenDenom{
		Denom:           fullDenom,
		Creator:         msg.Creator,
		Admin:           msg.Creator,
		Subdenom:        msg.Subdenom,
		Name:            msg.Name,
		Symbol:          msg.Symbol,
		Decimals:        msg.Decimals,
		Description:     msg.Description,
		MetadataUri:     msg.MetadataUri,
		MaxSupply:       msg.MaxSupply,
		TotalMinted:     totalMinted,
		TotalBurned:     math.ZeroInt(),
		CreatedAtHeight: sdkCtx.BlockHeight(),
	}
	if err := m.Denoms.Set(ctx, fullDenom, td); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent("tokenfactory_create_denom",
			sdk.NewAttribute("denom", fullDenom),
			sdk.NewAttribute("creator", msg.Creator),
			sdk.NewAttribute("symbol", msg.Symbol),
			sdk.NewAttribute("initial_supply", msg.InitialSupply.String()),
			sdk.NewAttribute("max_supply", msg.MaxSupply.String()),
		),
	)
	return &types.MsgCreateDenomResponse{TokenDenom: td}, nil
}

func (m msgServer) Mint(ctx context.Context, msg *types.MsgMint) (*types.MsgMintResponse, error) {
	if err := types.ValidateFactoryDenom(msg.Denom); err != nil {
		return nil, err
	}
	if !msg.Amount.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	recipAddr, err := sdk.AccAddressFromBech32(msg.Recipient)
	if err != nil {
		return nil, err
	}

	td, err := m.Denoms.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrDenomNotFound.Wrap(msg.Denom)
		}
		return nil, err
	}
	if td.Admin == "" {
		return nil, types.ErrAdminRenounced.Wrap(msg.Denom)
	}
	if msg.Sender != td.Admin {
		return nil, types.ErrUnauthorized.Wrapf("%s is not admin of %s", msg.Sender, msg.Denom)
	}

	newMinted := td.TotalMinted.Add(msg.Amount)
	if td.MaxSupply.IsPositive() && newMinted.GT(td.MaxSupply) {
		return nil, types.ErrSupplyCapExceeded.Wrapf("minting %s would exceed max_supply %s (minted %s)", msg.Amount, td.MaxSupply, td.TotalMinted)
	}

	coins := sdk.NewCoins(sdk.NewCoin(msg.Denom, msg.Amount))
	if err := m.bankKeeper.MintCoins(ctx, types.ModuleName, coins); err != nil {
		return nil, err
	}
	if err := m.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, recipAddr, coins); err != nil {
		return nil, err
	}

	td.TotalMinted = newMinted
	if err := m.Denoms.Set(ctx, msg.Denom, td); err != nil {
		return nil, err
	}

	sdk.UnwrapSDKContext(ctx).EventManager().EmitEvent(
		sdk.NewEvent("tokenfactory_mint",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("recipient", msg.Recipient),
			sdk.NewAttribute("amount", msg.Amount.String()),
		),
	)
	return &types.MsgMintResponse{TokenDenom: td}, nil
}

// Burn is strictly non-confiscatory: any holder may only burn from their own balance.
func (m msgServer) Burn(ctx context.Context, msg *types.MsgBurn) (*types.MsgBurnResponse, error) {
	if err := types.ValidateFactoryDenom(msg.Denom); err != nil {
		return nil, err
	}
	if !msg.Amount.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	senderAddr, err := sdk.AccAddressFromBech32(msg.Sender)
	if err != nil {
		return nil, err
	}

	td, err := m.Denoms.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrDenomNotFound.Wrap(msg.Denom)
		}
		return nil, err
	}

	coins := sdk.NewCoins(sdk.NewCoin(msg.Denom, msg.Amount))
	if err := m.bankKeeper.SendCoinsFromAccountToModule(ctx, senderAddr, types.ModuleName, coins); err != nil {
		return nil, err
	}
	if err := m.bankKeeper.BurnCoins(ctx, types.ModuleName, coins); err != nil {
		return nil, err
	}

	td.TotalBurned = td.TotalBurned.Add(msg.Amount)
	if err := m.Denoms.Set(ctx, msg.Denom, td); err != nil {
		return nil, err
	}

	sdk.UnwrapSDKContext(ctx).EventManager().EmitEvent(
		sdk.NewEvent("tokenfactory_burn",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("sender", msg.Sender),
			sdk.NewAttribute("amount", msg.Amount.String()),
		),
	)
	return &types.MsgBurnResponse{TokenDenom: td}, nil
}

func (m msgServer) ChangeAdmin(ctx context.Context, msg *types.MsgChangeAdmin) (*types.MsgChangeAdminResponse, error) {
	if err := types.ValidateFactoryDenom(msg.Denom); err != nil {
		return nil, err
	}
	if msg.NewAdmin != "" {
		if _, err := sdk.AccAddressFromBech32(msg.NewAdmin); err != nil {
			return nil, err
		}
	}

	td, err := m.Denoms.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrDenomNotFound.Wrap(msg.Denom)
		}
		return nil, err
	}
	if td.Admin == "" {
		return nil, types.ErrAdminRenounced.Wrap(msg.Denom)
	}
	if msg.Sender != td.Admin {
		return nil, types.ErrUnauthorized.Wrapf("%s is not admin of %s", msg.Sender, msg.Denom)
	}

	td.Admin = msg.NewAdmin
	if err := m.Denoms.Set(ctx, msg.Denom, td); err != nil {
		return nil, err
	}

	sdk.UnwrapSDKContext(ctx).EventManager().EmitEvent(
		sdk.NewEvent("tokenfactory_change_admin",
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("new_admin", msg.NewAdmin),
		),
	)
	return &types.MsgChangeAdminResponse{TokenDenom: td}, nil
}

func (m msgServer) SetMetadata(ctx context.Context, msg *types.MsgSetMetadata) (*types.MsgSetMetadataResponse, error) {
	if err := types.ValidateFactoryDenom(msg.Denom); err != nil {
		return nil, err
	}

	td, err := m.Denoms.Get(ctx, msg.Denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrDenomNotFound.Wrap(msg.Denom)
		}
		return nil, err
	}
	if td.Admin == "" {
		return nil, types.ErrAdminRenounced.Wrap(msg.Denom)
	}
	if msg.Sender != td.Admin {
		return nil, types.ErrUnauthorized.Wrapf("%s is not admin of %s", msg.Sender, msg.Denom)
	}

	if msg.Name != "" {
		td.Name = msg.Name
	}
	if msg.Symbol != "" {
		td.Symbol = msg.Symbol
	}
	td.Description = msg.Description
	td.MetadataUri = msg.MetadataUri
	if err := m.Denoms.Set(ctx, msg.Denom, td); err != nil {
		return nil, err
	}
	return &types.MsgSetMetadataResponse{TokenDenom: td}, nil
}
