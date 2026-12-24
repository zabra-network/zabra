package keeper_test

import (
	"testing"

	"cosmossdk.io/math"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/cosmos/cosmos-sdk/codec"
	cdctypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	"github.com/stretchr/testify/require"

	"github.com/zabra-network/zabra/chain/pkg/pqprivacy"
	"github.com/zabra-network/zabra/chain/x/kya/keeper"
	"github.com/zabra-network/zabra/chain/x/kya/types"
)

func setupKYAKeeper(t *testing.T) (sdk.Context, keeper.Keeper) {
	t.Helper()
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_kya")).Ctx
	ctx = ctx.WithBlockHeight(10)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)
	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey))
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	return ctx, k
}

func TestKYARegisterAgentCapsAndRevoke(t *testing.T) {
	ctx, k := setupKYAKeeper(t)
	ms := keeper.NewMsgServerImpl(k)

	alice := sdk.AccAddress([]byte("alice_principal_0001")).String()
	bob := sdk.AccAddress([]byte("bob___principal_0002")).String()
	agent := sdk.AccAddress([]byte("agent_autonomous_001")).String()

	kemPub, _, err := pqprivacy.GenerateKEMKeyPair()
	require.NoError(t, err)

	// Register principal @alice
	_, err = ms.RegisterPrincipal(ctx, &types.MsgRegisterPrincipal{
		Creator:               alice,
		Handle:                "alice",
		AttestationCommitment: "sha256:0123456789abcdef0123456789abcdef",
		KemPubKey:             kemPub,
		MetadataUri:           "ipfs://alice",
	})
	require.NoError(t, err)

	// Duplicate handle rejected
	_, err = ms.RegisterPrincipal(ctx, &types.MsgRegisterPrincipal{
		Creator:               bob,
		Handle:                "alice",
		AttestationCommitment: "sha256:fedcba9876543210fedcba9876543210",
		KemPubKey:             kemPub,
	})
	require.ErrorIs(t, err, types.ErrHandleTaken)

	// Register AI agent with 5 ZBR per-tx cap and 10 ZBR daily cap
	_, err = ms.RegisterAgent(ctx, &types.MsgRegisterAgent{
		Principal:           alice,
		AgentAddress:        agent,
		Label:               "research-buyer-v1",
		MaxPerTxUzbr:        math.NewInt(5_000_000),
		DailySpendLimitUzbr: math.NewInt(10_000_000),
		ExpiresAtHeight:     100_000,
	})
	require.NoError(t, err)

	// Unregistered account returns (false, nil)
	isAgent, err := k.AuthorizeAndRecordSpend(ctx, bob, math.NewInt(100_000_000))
	require.NoError(t, err)
	require.False(t, isAgent)

	// Valid spend within cap succeeds
	isAgent, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(4_000_000))
	require.NoError(t, err)
	require.True(t, isAgent)

	// Over per-tx cap rejected
	_, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(6_000_000))
	require.ErrorIs(t, err, types.ErrAgentPerTxCapExceeded)

	// Second 4 ZBR spend succeeds (total 8 ZBR)
	_, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(4_000_000))
	require.NoError(t, err)

	// Third 3 ZBR spend exceeds 10 ZBR daily cap (8 + 3 = 11)
	_, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(3_000_000))
	require.ErrorIs(t, err, types.ErrAgentDailyCapExceeded)

	// Advance past spend window -> counter resets and succeeds
	ctx = ctx.WithBlockHeight(10 + types.DefaultSpendWindowBlocks)
	_, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(3_000_000))
	require.NoError(t, err)

	// Kill switch: unauthorized revoke fails
	_, err = ms.RevokeAgent(ctx, &types.MsgRevokeAgent{Principal: bob, AgentAddress: agent})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// Owner revoke succeeds and blocks future spend
	_, err = ms.RevokeAgent(ctx, &types.MsgRevokeAgent{Principal: alice, AgentAddress: agent})
	require.NoError(t, err)

	_, err = k.AuthorizeAndRecordSpend(ctx, agent, math.NewInt(1_000_000))
	require.ErrorIs(t, err, types.ErrAgentInactive)
}

func TestKYAMultiDenomSpendLimits(t *testing.T) {
	ctx, k := setupKYAKeeper(t)
	ms := keeper.NewMsgServerImpl(k)

	alice := sdk.AccAddress([]byte("alice_usd_principal1")).String()
	bob := sdk.AccAddress([]byte("bob___usd_principal2")).String()
	agent := sdk.AccAddress([]byte("usd_agent_auton_0001")).String()

	kemPub, _, err := pqprivacy.GenerateKEMKeyPair()
	require.NoError(t, err)

	_, err = ms.RegisterPrincipal(ctx, &types.MsgRegisterPrincipal{
		Creator: alice, Handle: "aliceusd", AttestationCommitment: "sha256:usd", KemPubKey: kemPub,
	})
	require.NoError(t, err)
	_, err = ms.RegisterAgent(ctx, &types.MsgRegisterAgent{
		Principal: alice, AgentAddress: agent, Label: "usd-buyer",
		MaxPerTxUzbr: math.NewInt(5_000_000), DailySpendLimitUzbr: math.NewInt(10_000_000),
	})
	require.NoError(t, err)

	// Without explicit uusdc limit, agent MUST NOT spend uusdc.
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(1_000_000))
	require.ErrorIs(t, err, types.ErrDenomNotAuthorized)

	// Non-owning principal cannot configure limits.
	_, err = ms.SetAgentDenomLimit(ctx, &types.MsgSetAgentDenomLimit{
		Principal: bob, AgentAddress: agent, Denom: "uusdc",
		MaxPerTx: math.NewInt(50_000_000), DailySpendLimit: math.NewInt(100_000_000),
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// Owner sets $50/tx, $100/day uusdc cap.
	_, err = ms.SetAgentDenomLimit(ctx, &types.MsgSetAgentDenomLimit{
		Principal: alice, AgentAddress: agent, Denom: "uusdc",
		MaxPerTx: math.NewInt(50_000_000), DailySpendLimit: math.NewInt(100_000_000),
	})
	require.NoError(t, err)

	// $40 passes, $60 fails per-tx cap, second $40 passes ($80), $30 fails daily cap ($110).
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(40_000_000))
	require.NoError(t, err)
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(60_000_000))
	require.ErrorIs(t, err, types.ErrAgentPerTxCapExceeded)
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(40_000_000))
	require.NoError(t, err)
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(30_000_000))
	require.ErrorIs(t, err, types.ErrAgentDailyCapExceeded)

	// Rolling window reset frees uusdc budget again.
	ctx = ctx.WithBlockHeight(10 + types.DefaultSpendWindowBlocks)
	_, err = k.AuthorizeAndRecordSpendDenom(ctx, agent, "uusdc", math.NewInt(50_000_000))
	require.NoError(t, err)
}

func TestKYASendRestrictionEnforcesCapsAndRevocation(t *testing.T) {
	ctx, k := setupKYAKeeper(t)
	ms := keeper.NewMsgServerImpl(k)

	alice := sdk.AccAddress([]byte("alice_principal_0001"))
	bob := sdk.AccAddress([]byte("bob___principal_0002"))
	agent := sdk.AccAddress([]byte("agent_autonomous_001"))
	feeCollector := sdk.AccAddress([]byte("fee_collector_addr00"))
	restrict := k.SendRestrictionFn(feeCollector)

	kemPub, _, err := pqprivacy.GenerateKEMKeyPair()
	require.NoError(t, err)
	_, err = ms.RegisterPrincipal(ctx, &types.MsgRegisterPrincipal{
		Creator:               alice.String(),
		Handle:                "alice",
		AttestationCommitment: "sha256:0123456789abcdef0123456789abcdef",
		KemPubKey:             kemPub,
	})
	require.NoError(t, err)
	_, err = ms.RegisterAgent(ctx, &types.MsgRegisterAgent{
		Principal:           alice.String(),
		AgentAddress:        agent.String(),
		Label:               "bank-guarded",
		MaxPerTxUzbr:        math.NewInt(5_000_000),
		DailySpendLimitUzbr: math.NewInt(8_000_000),
		ExpiresAtHeight:     100_000,
	})
	require.NoError(t, err)

	// Non-agent accounts bypass limits completely.
	to, err := restrict(ctx, bob, alice, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 999_000_000)))
	require.NoError(t, err)
	require.Equal(t, alice, to)

	// Fee collector gas deduction is allowed.
	_, err = restrict(ctx, agent, feeCollector, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 50_000)))
	require.NoError(t, err)

	// Pre-authorized context (from x/settlement) is skipped to avoid double-counting.
	_, err = restrict(types.WithSpendAlreadyAuthorized(ctx), agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 5_000_000)))
	require.NoError(t, err)

	// Ordinary send within cap succeeds and records 4 ZBR.
	_, err = restrict(ctx, agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 4_000_000)))
	require.NoError(t, err)

	// Ordinary send over per-tx cap rejected.
	_, err = restrict(ctx, agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 6_000_000)))
	require.ErrorIs(t, err, types.ErrAgentPerTxCapExceeded)

	// Unconfigured non-uzbr denom rejected.
	_, err = restrict(ctx, agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uusdc", 1_000)))
	require.ErrorIs(t, err, types.ErrDenomNotAuthorized)

	// Second 5 ZBR ordinary send exceeds 8 ZBR daily cap.
	_, err = restrict(ctx, agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 5_000_000)))
	require.ErrorIs(t, err, types.ErrAgentDailyCapExceeded)

	// Revoke agent -> ALL ordinary sends immediately rejected.
	_, err = ms.RevokeAgent(ctx, &types.MsgRevokeAgent{Principal: alice.String(), AgentAddress: agent.String()})
	require.NoError(t, err)
	_, err = restrict(ctx, agent, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 1)))
	require.ErrorIs(t, err, types.ErrAgentInactive)
}
