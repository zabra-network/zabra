package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/math"

	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/kya/types"
)

type msgServer struct {
	k Keeper
}

func NewMsgServerImpl(k Keeper) types.MsgServer {
	return &msgServer{k: k}
}

var _ types.MsgServer = msgServer{}

func (ms msgServer) RegisterPrincipal(ctx context.Context, msg *types.MsgRegisterPrincipal) (*types.MsgRegisterPrincipalResponse, error) {
	if _, err := sdk.AccAddressFromBech32(msg.Creator); err != nil {
		return nil, err
	}
	if err := types.ValidateHandle(msg.Handle); err != nil {
		return nil, err
	}
	if err := types.ValidateKEMPubKey(msg.KemPubKey); err != nil {
		return nil, err
	}

	exists, err := ms.k.Principals.Has(ctx, msg.Creator)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, types.ErrPrincipalExists.Wrapf("address %s already registered", msg.Creator)
	}

	handleTaken, err := ms.k.HandleIndex.Has(ctx, msg.Handle)
	if err != nil {
		return nil, err
	}
	if handleTaken {
		return nil, types.ErrHandleTaken.Wrapf("handle %q is already taken", msg.Handle)
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	principal := types.Principal{
		Address:               msg.Creator,
		Handle:                msg.Handle,
		AttestationCommitment: msg.AttestationCommitment,
		KemPubKey:             msg.KemPubKey,
		MetadataUri:           msg.MetadataUri,
		CreatedAtHeight:       sdkCtx.BlockHeight(),
	}

	if err := ms.k.Principals.Set(ctx, msg.Creator, principal); err != nil {
		return nil, err
	}
	if err := ms.k.HandleIndex.Set(ctx, msg.Handle, msg.Creator); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"kya_register_principal",
			sdk.NewAttribute("address", msg.Creator),
			sdk.NewAttribute("handle", msg.Handle),
		),
	)
	return &types.MsgRegisterPrincipalResponse{Principal: principal}, nil
}

func (ms msgServer) RegisterAgent(ctx context.Context, msg *types.MsgRegisterAgent) (*types.MsgRegisterAgentResponse, error) {
	if _, err := sdk.AccAddressFromBech32(msg.Principal); err != nil {
		return nil, err
	}
	agentAddr, err := sdk.AccAddressFromBech32(msg.AgentAddress)
	if err != nil {
		return nil, err
	}
	if msg.AgentAddress == msg.Principal {
		return nil, types.ErrAgentAccountInUse.Wrap("agent_address cannot equal principal")
	}
	if !msg.MaxPerTxUzbr.IsPositive() || !msg.DailySpendLimitUzbr.IsPositive() {
		return nil, types.ErrInvalidLimit.Wrap("max_per_tx_uzbr and daily_spend_limit_uzbr must be > 0")
	}
	if msg.MaxPerTxUzbr.GT(msg.DailySpendLimitUzbr) {
		return nil, types.ErrInvalidLimit.Wrap("max_per_tx_uzbr cannot exceed daily_spend_limit_uzbr")
	}

	hasPrincipal, err := ms.k.Principals.Has(ctx, msg.Principal)
	if err != nil {
		return nil, err
	}
	if !hasPrincipal {
		return nil, types.ErrPrincipalNotFound.Wrapf("principal %s must register before spawning agents", msg.Principal)
	}

	isPrincipal, err := ms.k.Principals.Has(ctx, msg.AgentAddress)
	if err != nil {
		return nil, err
	}
	if isPrincipal {
		return nil, types.ErrAgentAccountInUse.Wrap("agent_address cannot be a registered principal")
	}
	if ms.k.accountKeeper != nil && ms.k.accountKeeper.GetAccount(ctx, agentAddr) != nil {
		return nil, types.ErrAgentAccountInUse.Wrap("agent_address already exists on-chain; generate a fresh unused account before registering")
	}
	if ms.k.bankKeeper != nil && !ms.k.bankKeeper.GetAllBalances(ctx, agentAddr).IsZero() {
		return nil, types.ErrAgentAccountInUse.Wrap("agent_address must have zero balance before registering")
	}

	exists, err := ms.k.Agents.Has(ctx, msg.AgentAddress)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, types.ErrAgentExists.Wrapf("agent %s already registered", msg.AgentAddress)
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	if msg.ExpiresAtHeight > 0 && msg.ExpiresAtHeight <= sdkCtx.BlockHeight() {
		return nil, types.ErrAgentExpired.Wrap("expires_at_height must be in the future")
	}

	var denomLimits []types.DenomLimit
	if len(msg.DenomLimits) > 0 {
		seen := make(map[string]bool, len(msg.DenomLimits))
		denomLimits = make([]types.DenomLimit, 0, len(msg.DenomLimits))
		for _, dl := range msg.DenomLimits {
			if err := sdk.ValidateDenom(dl.Denom); err != nil {
				return nil, types.ErrInvalidLimit.Wrapf("invalid denom %q: %v", dl.Denom, err)
			}
			if seen[dl.Denom] {
				return nil, types.ErrInvalidLimit.Wrapf("duplicate denom limit %q", dl.Denom)
			}
			if !dl.MaxPerTx.IsPositive() || !dl.DailySpendLimit.IsPositive() {
				return nil, types.ErrInvalidLimit.Wrapf("denom %q max_per_tx and daily_spend_limit must be > 0", dl.Denom)
			}
			if dl.MaxPerTx.GT(dl.DailySpendLimit) {
				return nil, types.ErrInvalidLimit.Wrapf("denom %q max_per_tx cannot exceed daily_spend_limit", dl.Denom)
			}
			seen[dl.Denom] = true
			denomLimits = append(denomLimits, types.DenomLimit{
				Denom:             dl.Denom,
				MaxPerTx:          dl.MaxPerTx,
				DailySpendLimit:   dl.DailySpendLimit,
				SpentInWindow:     math.ZeroInt(),
				WindowStartHeight: sdkCtx.BlockHeight(),
			})
		}
	}

	agent := types.Agent{
		AgentAddress:            msg.AgentAddress,
		Principal:               msg.Principal,
		Label:                   msg.Label,
		MaxPerTxUzbr:            msg.MaxPerTxUzbr,
		DailySpendLimitUzbr:     msg.DailySpendLimitUzbr,
		SpentInWindowUzbr:       math.ZeroInt(),
		WindowStartHeight:       sdkCtx.BlockHeight(),
		ExpiresAtHeight:         msg.ExpiresAtHeight,
		Active:                  true,
		RequireVerifiedPrograms: msg.RequireVerifiedPrograms,
		DenomLimits:             denomLimits,
	}

	if err := ms.k.Agents.Set(ctx, msg.AgentAddress, agent); err != nil {
		return nil, err
	}
	if err := ms.k.PrincipalAgents.Set(ctx, collections.Join(msg.Principal, msg.AgentAddress)); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"kya_register_agent",
			sdk.NewAttribute("principal", msg.Principal),
			sdk.NewAttribute("agent", msg.AgentAddress),
			sdk.NewAttribute("max_per_tx_uzbr", msg.MaxPerTxUzbr.String()),
			sdk.NewAttribute("daily_spend_limit_uzbr", msg.DailySpendLimitUzbr.String()),
		),
	)
	return &types.MsgRegisterAgentResponse{Agent: agent}, nil
}

func (ms msgServer) RevokeAgent(ctx context.Context, msg *types.MsgRevokeAgent) (*types.MsgRevokeAgentResponse, error) {
	agent, err := ms.k.Agents.Get(ctx, msg.AgentAddress)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAgentNotFound.Wrapf("agent %s not found", msg.AgentAddress)
		}
		return nil, err
	}
	if agent.Principal != msg.Principal {
		return nil, types.ErrUnauthorized.Wrap("only owning principal can revoke agent")
	}

	agent.Active = false
	if err := ms.k.Agents.Set(ctx, msg.AgentAddress, agent); err != nil {
		return nil, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"kya_revoke_agent",
			sdk.NewAttribute("principal", msg.Principal),
			sdk.NewAttribute("agent", msg.AgentAddress),
		),
	)
	return &types.MsgRevokeAgentResponse{}, nil
}

func (ms msgServer) SetAgentDenomLimit(ctx context.Context, msg *types.MsgSetAgentDenomLimit) (*types.MsgSetAgentDenomLimitResponse, error) {
	if err := sdk.ValidateDenom(msg.Denom); err != nil {
		return nil, types.ErrInvalidLimit.Wrapf("invalid denom %q: %v", msg.Denom, err)
	}
	if !msg.MaxPerTx.IsPositive() || !msg.DailySpendLimit.IsPositive() {
		return nil, types.ErrInvalidLimit.Wrap("max_per_tx and daily_spend_limit must be > 0")
	}
	if msg.MaxPerTx.GT(msg.DailySpendLimit) {
		return nil, types.ErrInvalidLimit.Wrap("max_per_tx cannot exceed daily_spend_limit")
	}

	agent, err := ms.k.Agents.Get(ctx, msg.AgentAddress)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAgentNotFound.Wrapf("agent %s not found", msg.AgentAddress)
		}
		return nil, err
	}
	if agent.Principal != msg.Principal {
		return nil, types.ErrUnauthorized.Wrap("only owning principal can update agent denom limits")
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	updated := false
	for i := range agent.DenomLimits {
		if agent.DenomLimits[i].Denom == msg.Denom {
			agent.DenomLimits[i].MaxPerTx = msg.MaxPerTx
			agent.DenomLimits[i].DailySpendLimit = msg.DailySpendLimit
			updated = true
			break
		}
	}
	if !updated {
		agent.DenomLimits = append(agent.DenomLimits, types.DenomLimit{
			Denom:             msg.Denom,
			MaxPerTx:          msg.MaxPerTx,
			DailySpendLimit:   msg.DailySpendLimit,
			SpentInWindow:     math.ZeroInt(),
			WindowStartHeight: sdkCtx.BlockHeight(),
		})
	}

	if err := ms.k.Agents.Set(ctx, msg.AgentAddress, agent); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"kya_set_agent_denom_limit",
			sdk.NewAttribute("principal", msg.Principal),
			sdk.NewAttribute("agent", msg.AgentAddress),
			sdk.NewAttribute("denom", msg.Denom),
			sdk.NewAttribute("max_per_tx", msg.MaxPerTx.String()),
			sdk.NewAttribute("daily_spend_limit", msg.DailySpendLimit.String()),
		),
	)
	return &types.MsgSetAgentDenomLimitResponse{Agent: agent}, nil
}

func (ms msgServer) SweepAgent(ctx context.Context, msg *types.MsgSweepAgent) (*types.MsgSweepAgentResponse, error) {
	principalAddr, err := sdk.AccAddressFromBech32(msg.Principal)
	if err != nil {
		return nil, err
	}
	agentAddr, err := sdk.AccAddressFromBech32(msg.AgentAddress)
	if err != nil {
		return nil, err
	}
	if msg.Denom != "" {
		if err := sdk.ValidateDenom(msg.Denom); err != nil {
			return nil, types.ErrInvalidLimit.Wrapf("invalid denom %q: %v", msg.Denom, err)
		}
	}

	agent, err := ms.k.Agents.Get(ctx, msg.AgentAddress)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, types.ErrAgentNotFound.Wrapf("agent %s not found", msg.AgentAddress)
		}
		return nil, err
	}
	if agent.Principal != msg.Principal {
		return nil, types.ErrUnauthorized.Wrap("only owning principal can sweep agent")
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	expired := agent.ExpiresAtHeight > 0 && sdkCtx.BlockHeight() > agent.ExpiresAtHeight
	if agent.Active && !expired {
		return nil, types.ErrAgentStillActive.Wrapf("agent %s must be revoked or expired before sweeping", msg.AgentAddress)
	}
	if ms.k.bankKeeper == nil {
		return nil, errors.New("kya bank keeper is not configured")
	}

	spendable := ms.k.bankKeeper.SpendableCoins(ctx, agentAddr)
	var toSweep sdk.Coins
	if msg.Denom != "" {
		amt := spendable.AmountOf(msg.Denom)
		if !amt.IsPositive() {
			return nil, types.ErrNothingToSweep.Wrapf("agent %s has no spendable %s", msg.AgentAddress, msg.Denom)
		}
		toSweep = sdk.NewCoins(sdk.NewCoin(msg.Denom, amt))
	} else {
		if spendable.IsZero() {
			return nil, types.ErrNothingToSweep.Wrapf("agent %s has no spendable balance", msg.AgentAddress)
		}
		toSweep = spendable
	}

	if err := ms.k.bankKeeper.SendCoins(types.WithSpendAlreadyAuthorized(ctx), agentAddr, principalAddr, toSweep); err != nil {
		return nil, err
	}

	sdkCtx.EventManager().EmitEvent(
		sdk.NewEvent(
			"kya_sweep_agent",
			sdk.NewAttribute("principal", msg.Principal),
			sdk.NewAttribute("agent", msg.AgentAddress),
			sdk.NewAttribute("swept", toSweep.String()),
		),
	)
	return &types.MsgSweepAgentResponse{Swept: toSweep}, nil
}
