package keeper

import (
	"context"
	"errors"
	"fmt"

	"cosmossdk.io/collections"
	"cosmossdk.io/math"

	sdk "github.com/cosmos/cosmos-sdk/types"

	kyatypes "github.com/zabra-network/zabra/chain/x/kya/types"
	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

type msgServer struct {
	k Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{k: k}
}

var _ types.MsgServer = msgServer{}

func (ms msgServer) Settle(ctx context.Context, msg *types.MsgSettle) (*types.MsgSettleResponse, error) {
	payerAddr, err := sdk.AccAddressFromBech32(msg.Payer)
	if err != nil {
		return nil, err
	}
	recipientAddr, err := sdk.AccAddressFromBech32(msg.Recipient)
	if err != nil {
		return nil, err
	}
	if !msg.AmountUzbr.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	if err := types.ValidateBuilderID(msg.BuilderId); err != nil {
		return nil, err
	}

	if msg.DisclosureRecordId > 0 && ms.k.discChecker != nil {
		ok, err := ms.k.discChecker.HasRecord(ctx, msg.DisclosureRecordId)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, types.ErrDisclosureMissing.Wrapf("record %d", msg.DisclosureRecordId)
		}
	}

	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	denom := msg.Denom
	if denom == "" {
		denom = params.FeeDenom
	}
	if !params.IsAllowedDenom(denom) {
		return nil, types.ErrDenomNotAllowed.Wrapf("denom %q is not whitelisted for settlement", denom)
	}

	agentBacked := false
	if ms.k.kyaKeeper != nil {
		agentBacked, err = ms.k.kyaKeeper.AuthorizeAndRecordSpendDenom(ctx, msg.Payer, denom, msg.AmountUzbr)
		if err != nil {
			return nil, err
		}
	}

	netRecipient, fee, staker, treasury, burnSlice := params.ComputeFeeSplit(msg.AmountUzbr)

	bankCtx := ctx
	if agentBacked {
		bankCtx = kyatypes.WithSpendAlreadyAuthorized(ctx)
	}
	if netRecipient.IsPositive() {
		if err := ms.k.bankKeeper.SendCoins(bankCtx, payerAddr, recipientAddr, sdk.NewCoins(sdk.NewCoin(denom, netRecipient))); err != nil {
			return nil, err
		}
	}
	burned := math.ZeroInt()
	buyback := math.ZeroInt()
	if fee.IsPositive() {
		if err := ms.k.bankKeeper.SendCoinsFromAccountToModule(bankCtx, payerAddr, types.ModuleName, sdk.NewCoins(sdk.NewCoin(denom, fee))); err != nil {
			return nil, err
		}
		burned, buyback, err = ms.k.routeFeeSplit(ctx, denom, params.FeeDenom, staker, treasury, burnSlice)
		if err != nil {
			return nil, err
		}
	}

	rec, err := ms.k.recordReceipt(ctx, denom, params.FeeDenom, msg.Payer, msg.Recipient, msg.AmountUzbr, fee, staker, treasury, burned, buyback, msg.ReceiptHash, msg.DisclosureRecordId, agentBacked, msg.BuilderId)
	if err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"settlement_settled",
			sdk.NewAttribute("receipt_id", fmt.Sprintf("%d", rec.Id)),
			sdk.NewAttribute("denom", denom),
			sdk.NewAttribute("payer", msg.Payer),
			sdk.NewAttribute("recipient", msg.Recipient),
			sdk.NewAttribute("amount_uzbr", msg.AmountUzbr.String()),
			sdk.NewAttribute("fee_uzbr", fee.String()),
			sdk.NewAttribute("burned_uzbr", burned.String()),
			sdk.NewAttribute("buyback_routed", buyback.String()),
			sdk.NewAttribute("agent_backed", fmt.Sprintf("%t", agentBacked)),
			sdk.NewAttribute("builder_id", msg.BuilderId),
		),
	)
	return &types.MsgSettleResponse{ReceiptId: rec.Id, Receipt: rec}, nil
}

func (ms msgServer) CreateEscrow(ctx context.Context, msg *types.MsgCreateEscrow) (*types.MsgCreateEscrowResponse, error) {
	payerAddr, err := sdk.AccAddressFromBech32(msg.Payer)
	if err != nil {
		return nil, err
	}
	if _, err := sdk.AccAddressFromBech32(msg.Recipient); err != nil {
		return nil, err
	}
	if msg.Arbiter != "" {
		if _, err := sdk.AccAddressFromBech32(msg.Arbiter); err != nil {
			return nil, err
		}
	}
	if !msg.AmountUzbr.IsPositive() {
		return nil, types.ErrInvalidAmount
	}
	if err := types.ValidateBuilderID(msg.BuilderId); err != nil {
		return nil, err
	}

	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	denom := msg.Denom
	if denom == "" {
		denom = params.FeeDenom
	}
	if !params.IsAllowedDenom(denom) {
		return nil, types.ErrDenomNotAllowed.Wrapf("denom %q is not whitelisted for escrow", denom)
	}

	escrowBankCtx := ctx
	if ms.k.kyaKeeper != nil {
		agentBacked, err := ms.k.kyaKeeper.AuthorizeAndRecordSpendDenom(ctx, msg.Payer, denom, msg.AmountUzbr)
		if err != nil {
			return nil, err
		}
		if agentBacked {
			escrowBankCtx = kyatypes.WithSpendAlreadyAuthorized(ctx)
		}
	}

	if err := ms.k.bankKeeper.SendCoinsFromAccountToModule(escrowBankCtx, payerAddr, types.ModuleName, sdk.NewCoins(sdk.NewCoin(denom, msg.AmountUzbr))); err != nil {
		return nil, err
	}

	seq, err := ms.k.NextEscrowID.Next(ctx)
	if err != nil {
		return nil, err
	}
	escrowID := seq + 1
	sdkCtx := sdk.UnwrapSDKContext(ctx)
	escrow := types.Escrow{
		Id:                 escrowID,
		Payer:              msg.Payer,
		Recipient:          msg.Recipient,
		Arbiter:            msg.Arbiter,
		AmountUzbr:         msg.AmountUzbr,
		ReceiptHash:        msg.ReceiptHash,
		DisclosureRecordId: msg.DisclosureRecordId,
		Status:             types.EscrowStatus_ESCROW_STATUS_OPEN,
		CreatedAtHeight:    sdkCtx.BlockHeight(),
		Denom:              denom,
		BuilderId:          msg.BuilderId,
	}
	if err := ms.k.Escrows.Set(ctx, escrowID, escrow); err != nil {
		return nil, err
	}
	return &types.MsgCreateEscrowResponse{EscrowId: escrowID, Escrow: escrow}, nil
}

func (ms msgServer) ReleaseEscrow(ctx context.Context, msg *types.MsgReleaseEscrow) (*types.MsgReleaseEscrowResponse, error) {
	escrow, err := ms.k.Escrows.Get(ctx, msg.EscrowId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrEscrowNotFound.Wrapf("escrow %d", msg.EscrowId)
		}
		return nil, err
	}
	if escrow.Status != types.EscrowStatus_ESCROW_STATUS_OPEN {
		return nil, types.ErrEscrowNotOpen
	}
	if msg.Sender != escrow.Payer && (escrow.Arbiter == "" || msg.Sender != escrow.Arbiter) {
		return nil, types.ErrUnauthorized.Wrap("only payer or arbiter can release escrow")
	}

	recipientAddr, err := sdk.AccAddressFromBech32(escrow.Recipient)
	if err != nil {
		return nil, err
	}
	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	denom := escrow.Denom
	if denom == "" {
		denom = params.FeeDenom
	}
	netRecipient, fee, staker, treasury, burnSlice := params.ComputeFeeSplit(escrow.AmountUzbr)

	if netRecipient.IsPositive() {
		if err := ms.k.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, recipientAddr, sdk.NewCoins(sdk.NewCoin(denom, netRecipient))); err != nil {
			return nil, err
		}
	}
	burned, buyback, err := ms.k.routeFeeSplit(ctx, denom, params.FeeDenom, staker, treasury, burnSlice)
	if err != nil {
		return nil, err
	}

	escrow.Status = types.EscrowStatus_ESCROW_STATUS_RELEASED
	if err := ms.k.Escrows.Set(ctx, escrow.Id, escrow); err != nil {
		return nil, err
	}
	rec, err := ms.k.recordReceipt(ctx, denom, params.FeeDenom, escrow.Payer, escrow.Recipient, escrow.AmountUzbr, fee, staker, treasury, burned, buyback, escrow.ReceiptHash, escrow.DisclosureRecordId, false, escrow.BuilderId)
	if err != nil {
		return nil, err
	}
	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"settlement_settled",
			sdk.NewAttribute("receipt_id", fmt.Sprintf("%d", rec.Id)),
			sdk.NewAttribute("denom", denom),
			sdk.NewAttribute("payer", escrow.Payer),
			sdk.NewAttribute("recipient", escrow.Recipient),
			sdk.NewAttribute("amount_uzbr", escrow.AmountUzbr.String()),
			sdk.NewAttribute("fee_uzbr", fee.String()),
			sdk.NewAttribute("burned_uzbr", burned.String()),
			sdk.NewAttribute("buyback_routed", buyback.String()),
			sdk.NewAttribute("agent_backed", "false"),
			sdk.NewAttribute("builder_id", escrow.BuilderId),
		),
	)
	return &types.MsgReleaseEscrowResponse{ReceiptId: rec.Id, Escrow: escrow}, nil
}

func (ms msgServer) RefundEscrow(ctx context.Context, msg *types.MsgRefundEscrow) (*types.MsgRefundEscrowResponse, error) {
	escrow, err := ms.k.Escrows.Get(ctx, msg.EscrowId)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrEscrowNotFound.Wrapf("escrow %d", msg.EscrowId)
		}
		return nil, err
	}
	if escrow.Status != types.EscrowStatus_ESCROW_STATUS_OPEN {
		return nil, types.ErrEscrowNotOpen
	}
	if msg.Sender != escrow.Recipient && (escrow.Arbiter == "" || msg.Sender != escrow.Arbiter) {
		return nil, types.ErrUnauthorized.Wrap("only recipient or arbiter can refund escrow")
	}

	payerAddr, err := sdk.AccAddressFromBech32(escrow.Payer)
	if err != nil {
		return nil, err
	}
	params, err := ms.k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	denom := escrow.Denom
	if denom == "" {
		denom = params.FeeDenom
	}
	if err := ms.k.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, payerAddr, sdk.NewCoins(sdk.NewCoin(denom, escrow.AmountUzbr))); err != nil {
		return nil, err
	}

	escrow.Status = types.EscrowStatus_ESCROW_STATUS_REFUNDED
	if err := ms.k.Escrows.Set(ctx, escrow.Id, escrow); err != nil {
		return nil, err
	}
	return &types.MsgRefundEscrowResponse{Escrow: escrow}, nil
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
