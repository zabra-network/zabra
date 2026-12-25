package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/core/store"
	"cosmossdk.io/math"

	"github.com/cosmos/cosmos-sdk/codec"
	sdk "github.com/cosmos/cosmos-sdk/types"
	banktypes "github.com/cosmos/cosmos-sdk/x/bank/types"

	"github.com/zabra-network/zabra/chain/x/kya/types"
)

type AccountKeeper interface {
	GetAccount(ctx context.Context, addr sdk.AccAddress) sdk.AccountI
}

type BankKeeper interface {
	GetAllBalances(ctx context.Context, addr sdk.AccAddress) sdk.Coins
	SpendableCoins(ctx context.Context, addr sdk.AccAddress) sdk.Coins
	SendCoins(ctx context.Context, fromAddr, toAddr sdk.AccAddress, amt sdk.Coins) error
}

type Keeper struct {
	cdc           codec.BinaryCodec
	storeService  store.KVStoreService
	accountKeeper AccountKeeper
	bankKeeper    BankKeeper
	Schema        collections.Schema

	Params          collections.Item[types.Params]
	Principals      collections.Map[string, types.Principal]
	HandleIndex     collections.Map[string, string]
	Agents          collections.Map[string, types.Agent]
	PrincipalAgents collections.KeySet[collections.Pair[string, string]]
}

func NewKeeper(cdc codec.BinaryCodec, storeService store.KVStoreService, accountKeeper AccountKeeper, bankKeeper BankKeeper) Keeper {
	sb := collections.NewSchemaBuilder(storeService)
	k := Keeper{
		cdc:             cdc,
		storeService:    storeService,
		accountKeeper:   accountKeeper,
		bankKeeper:      bankKeeper,
		Params:          collections.NewItem(sb, types.ParamsKey, "params", codec.CollValue[types.Params](cdc)),
		Principals:      collections.NewMap(sb, types.PrincipalsKey, "principals", collections.StringKey, codec.CollValue[types.Principal](cdc)),
		HandleIndex:     collections.NewMap(sb, types.HandleIndexKey, "handle_index", collections.StringKey, collections.StringValue),
		Agents:          collections.NewMap(sb, types.AgentsKey, "agents", collections.StringKey, codec.CollValue[types.Agent](cdc)),
		PrincipalAgents: collections.NewKeySet(sb, types.PrincipalAgentsKey, "principal_agents", collections.PairKeyCodec(collections.StringKey, collections.StringKey)),
	}
	schema, err := sb.Build()
	if err != nil {
		panic(err)
	}
	k.Schema = schema
	return k
}

// AuthorizeAndRecordSpend checks whether agentAddr is a registered AI agent
// and enforces its uzbr spend caps. Kept for backward compatibility.
func (k Keeper) AuthorizeAndRecordSpend(ctx context.Context, agentAddr string, amount math.Int) (bool, error) {
	return k.AuthorizeAndRecordSpendDenom(ctx, agentAddr, "uzbr", amount)
}

// AuthorizeAndRecordSpendDenom checks whether agentAddr is a registered AI agent.
// If not registered, returns (false, nil) so regular human/principal accounts
// settle directly. If registered, enforces active status, expiry, per-tx cap,
// and rolling daily spend limit for the specified denom atomically:
//   - If an explicit entry exists in `agent.DenomLimits` for `denom`, it is enforced.
//   - Otherwise, if `denom == "uzbr"`, the legacy `MaxPerTxUzbr`/`DailySpendLimitUzbr` caps apply.
//   - Otherwise, returns ErrDenomNotAuthorized so USD/stablecoin agents cannot spend unapproved assets.
func (k Keeper) AuthorizeAndRecordSpendDenom(ctx context.Context, agentAddr string, denom string, amount math.Int) (bool, error) {
	agent, err := k.Agents.Get(ctx, agentAddr)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return false, nil
		}
		return false, err
	}

	sdkCtx := sdk.UnwrapSDKContext(ctx)
	height := sdkCtx.BlockHeight()

	if !agent.Active {
		return true, types.ErrAgentInactive.Wrapf("agent %s has been revoked", agentAddr)
	}
	if agent.ExpiresAtHeight > 0 && height > agent.ExpiresAtHeight {
		return true, types.ErrAgentExpired.Wrapf("agent %s expired at height %d (current %d)", agentAddr, agent.ExpiresAtHeight, height)
	}

	params, err := k.GetParams(ctx)
	if err != nil {
		return true, err
	}

	// Check explicit per-denom limit first.
	for i := range agent.DenomLimits {
		dl := &agent.DenomLimits[i]
		if dl.Denom != denom {
			continue
		}
		if amount.GT(dl.MaxPerTx) {
			return true, types.ErrAgentPerTxCapExceeded.Wrapf("requested %s %s > max_per_tx %s %s", amount, denom, dl.MaxPerTx, denom)
		}
		if dl.WindowStartHeight == 0 || height-dl.WindowStartHeight >= params.SpendWindowBlocks {
			dl.WindowStartHeight = height
			dl.SpentInWindow = math.ZeroInt()
		}
		newSpent := dl.SpentInWindow.Add(amount)
		if newSpent.GT(dl.DailySpendLimit) {
			return true, types.ErrAgentDailyCapExceeded.Wrapf("cumulative %s %s > daily_limit %s %s", newSpent, denom, dl.DailySpendLimit, denom)
		}
		dl.SpentInWindow = newSpent
		if err := k.Agents.Set(ctx, agentAddr, agent); err != nil {
			return true, err
		}
		return true, nil
	}

	if denom != "uzbr" {
		return true, types.ErrDenomNotAuthorized.Wrapf("agent %s has no spend limit configured for %s", agentAddr, denom)
	}

	if amount.GT(agent.MaxPerTxUzbr) {
		return true, types.ErrAgentPerTxCapExceeded.Wrapf("requested %s uzbr > max_per_tx %s uzbr", amount, agent.MaxPerTxUzbr)
	}
	if agent.WindowStartHeight == 0 || height-agent.WindowStartHeight >= params.SpendWindowBlocks {
		agent.WindowStartHeight = height
		agent.SpentInWindowUzbr = math.ZeroInt()
	}

	newSpent := agent.SpentInWindowUzbr.Add(amount)
	if newSpent.GT(agent.DailySpendLimitUzbr) {
		return true, types.ErrAgentDailyCapExceeded.Wrapf("cumulative %s uzbr > daily_limit %s uzbr", newSpent, agent.DailySpendLimitUzbr)
	}

	agent.SpentInWindowUzbr = newSpent
	if err := k.Agents.Set(ctx, agentAddr, agent); err != nil {
		return true, err
	}
	return true, nil
}

func (k Keeper) GetParams(ctx context.Context) (types.Params, error) {
	p, err := k.Params.Get(ctx)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return types.DefaultParams(), nil
		}
		return types.Params{}, err
	}
	return p, nil
}

// SendRestrictionFn enforces KYA agent active status (revocation kill switch),
// expiry, denom authorization, per-tx caps, and rolling daily limits across ALL
// outbound x/bank transfers (MsgSend, MsgMultiSend, MsgShield, Wasm funds, IBC, etc.).
// Normal human/principal accounts return immediately with zero mutation.
func (k Keeper) SendRestrictionFn(feeCollectorAddr sdk.AccAddress) banktypes.SendRestrictionFn {
	return func(ctx context.Context, fromAddr, toAddr sdk.AccAddress, amt sdk.Coins) (sdk.AccAddress, error) {
		if types.IsSpendAlreadyAuthorized(ctx) {
			return toAddr, nil
		}
		if len(feeCollectorAddr) > 0 && toAddr.Equals(feeCollectorAddr) {
			return toAddr, nil
		}
		fromStr := fromAddr.String()
		agent, err := k.Agents.Get(ctx, fromStr)
		if err != nil {
			if errors.Is(err, collections.ErrNotFound) {
				return toAddr, nil
			}
			return nil, err
		}
		// Always permit returning funds directly to the owning principal, even
		// after revocation, expiry, or above spend caps / in unconfigured denoms.
		if toAddr.String() == agent.Principal {
			return toAddr, nil
		}
		for _, coin := range amt {
			if _, err := k.AuthorizeAndRecordSpendDenom(ctx, fromStr, coin.Denom, coin.Amount); err != nil {
				return nil, err
			}
		}
		return toAddr, nil
	}
}
