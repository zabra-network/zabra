package keeper_test

import (
	"context"
	"testing"

	"cosmossdk.io/math"
	"github.com/cosmos/cosmos-sdk/codec"
	cdctypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/stretchr/testify/require"

	"github.com/zabra-network/zabra/chain/x/issuer/keeper"
	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

type mockBank struct {
	balances map[string]map[string]math.Int
	supply   map[string]math.Int
}

func newMockBank() *mockBank {
	return &mockBank{
		balances: map[string]map[string]math.Int{},
		supply:   map[string]math.Int{},
	}
}

func (m *mockBank) bal(addr, denom string) math.Int {
	if m.balances[addr] == nil {
		return math.ZeroInt()
	}
	v, ok := m.balances[addr][denom]
	if !ok {
		return math.ZeroInt()
	}
	return v
}

func (m *mockBank) setBal(addr, denom string, v math.Int) {
	if m.balances[addr] == nil {
		m.balances[addr] = map[string]math.Int{}
	}
	m.balances[addr][denom] = v
}

func (m *mockBank) GetSupply(_ context.Context, denom string) sdk.Coin {
	v, ok := m.supply[denom]
	if !ok {
		return sdk.NewCoin(denom, math.ZeroInt())
	}
	return sdk.NewCoin(denom, v)
}

func (m *mockBank) MintCoins(_ context.Context, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.setBal("mod:"+mod, c.Denom, m.bal("mod:"+mod, c.Denom).Add(c.Amount))
		s, ok := m.supply[c.Denom]
		if !ok {
			s = math.ZeroInt()
		}
		m.supply[c.Denom] = s.Add(c.Amount)
	}
	return nil
}

func (m *mockBank) BurnCoins(_ context.Context, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.setBal("mod:"+mod, c.Denom, m.bal("mod:"+mod, c.Denom).Sub(c.Amount))
		m.supply[c.Denom] = m.supply[c.Denom].Sub(c.Amount)
	}
	return nil
}

func (m *mockBank) SendCoinsFromModuleToAccount(_ context.Context, mod string, rcpt sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		m.setBal("mod:"+mod, c.Denom, m.bal("mod:"+mod, c.Denom).Sub(c.Amount))
		m.setBal(rcpt.String(), c.Denom, m.bal(rcpt.String(), c.Denom).Add(c.Amount))
	}
	return nil
}

func (m *mockBank) SendCoinsFromAccountToModule(_ context.Context, sender sdk.AccAddress, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.setBal(sender.String(), c.Denom, m.bal(sender.String(), c.Denom).Sub(c.Amount))
		m.setBal("mod:"+mod, c.Denom, m.bal("mod:"+mod, c.Denom).Add(c.Amount))
	}
	return nil
}

func TestIssuerLifecycleCapPauseFreezeAndProtectsUzbr(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_issuer")).Ctx
	ctx = ctx.WithBlockHeight(5)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	gov := sdk.AccAddress([]byte("gov_authority_000001")).String()
	issuerAddr := sdk.AccAddress([]byte("licensed_issuer_0001"))
	alice := sdk.AccAddress([]byte("alice_holder_0000001"))
	bob := sdk.AccAddress([]byte("bob___holder_0000002"))
	randUser := sdk.AccAddress([]byte("random_user_00000003"))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), gov, bank)
	require.NoError(t, keeper.InitGenesis(ctx, k, *types.DefaultGenesis()))
	ms := keeper.NewMsgServerImpl(k)

	// 1. uzbr MUST be hard-rejected.
	_, err := ms.RegisterAsset(ctx, &types.MsgRegisterAsset{
		Authority: gov, Denom: "uzbr", Issuer: issuerAddr.String(), SupplyCap: math.NewInt(1_000_000),
	})
	require.ErrorIs(t, err, types.ErrProtectedDenom)

	// 2. Unauthorized registrar rejected.
	_, err = ms.RegisterAsset(ctx, &types.MsgRegisterAsset{
		Authority: randUser.String(), Denom: "uzusd", Issuer: issuerAddr.String(), SupplyCap: math.NewInt(100_000_000),
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// 3. Governance registers regulated USD stablecoin `uzusd` ($100 cap, freeze enabled).
	_, err = ms.RegisterAsset(ctx, &types.MsgRegisterAsset{
		Authority: gov, Denom: "uzusd", Issuer: issuerAddr.String(), Pauser: issuerAddr.String(),
		SupplyCap: math.NewInt(100_000_000), FreezeEnabled: true, MetadataUri: "https://zabra.com/reserves/uzusd",
	})
	require.NoError(t, err)

	// 4. Mint $50 to alice, reject over-cap $60.
	_, err = ms.Mint(ctx, &types.MsgMint{
		Issuer: issuerAddr.String(), Denom: "uzusd", Recipient: alice.String(), Amount: math.NewInt(50_000_000),
	})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(50_000_000), bank.bal(alice.String(), "uzusd"))
	_, err = ms.Mint(ctx, &types.MsgMint{
		Issuer: issuerAddr.String(), Denom: "uzusd", Recipient: alice.String(), Amount: math.NewInt(60_000_000),
	})
	require.ErrorIs(t, err, types.ErrSupplyCapExceeded)

	// 5. Freeze bob for uzusd -> uzusd transfer blocked, uzbr transfer allowed!
	_, err = ms.FreezeAccount(ctx, &types.MsgFreezeAccount{
		Sender: issuerAddr.String(), Denom: "uzusd", Address: bob.String(), Reason: "ofac-match",
	})
	require.NoError(t, err)
	_, err = k.SendRestrictionFn(ctx, alice, bob, sdk.NewCoins(sdk.NewInt64Coin("uzusd", 1_000_000)))
	require.ErrorIs(t, err, types.ErrAccountFrozen)
	_, err = k.SendRestrictionFn(ctx, alice, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 1_000_000)))
	require.NoError(t, err)

	// Unfreeze restores uzusd transfer.
	_, err = ms.UnfreezeAccount(ctx, &types.MsgUnfreezeAccount{
		Sender: issuerAddr.String(), Denom: "uzusd", Address: bob.String(),
	})
	require.NoError(t, err)
	_, err = k.SendRestrictionFn(ctx, alice, bob, sdk.NewCoins(sdk.NewInt64Coin("uzusd", 1_000_000)))
	require.NoError(t, err)

	// 6. Pause blocks uzusd mint & transfer, leaves uzbr unrestricted.
	_, err = ms.SetPaused(ctx, &types.MsgSetPaused{Sender: issuerAddr.String(), Denom: "uzusd", Paused: true})
	require.NoError(t, err)
	_, err = k.SendRestrictionFn(ctx, alice, bob, sdk.NewCoins(sdk.NewInt64Coin("uzusd", 1)))
	require.ErrorIs(t, err, types.ErrAssetPaused)
	_, err = k.SendRestrictionFn(ctx, alice, bob, sdk.NewCoins(sdk.NewInt64Coin("uzbr", 1)))
	require.NoError(t, err)
	_, err = ms.SetPaused(ctx, &types.MsgSetPaused{Sender: issuerAddr.String(), Denom: "uzusd", Paused: false})
	require.NoError(t, err)

	// 7. Non-confiscatory burn from issuer's own balance frees supply cap.
	bank.setBal(issuerAddr.String(), "uzusd", math.NewInt(10_000_000))
	_, err = ms.Burn(ctx, &types.MsgBurn{Issuer: issuerAddr.String(), Denom: "uzusd", Amount: math.NewInt(10_000_000)})
	require.NoError(t, err)
	asset, err := k.Assets.Get(ctx, "uzusd")
	require.NoError(t, err)
	require.Equal(t, math.NewInt(50_000_000), asset.TotalMinted)
	require.Equal(t, math.NewInt(10_000_000), asset.TotalBurned)

	// 8. Rotate issuer.
	_, err = ms.UpdateIssuer(ctx, &types.MsgUpdateIssuer{
		Issuer: issuerAddr.String(), Denom: "uzusd", NewIssuer: bob.String(), NewSupplyCap: math.NewInt(200_000_000),
	})
	require.NoError(t, err)
	_, err = ms.Mint(ctx, &types.MsgMint{
		Issuer: issuerAddr.String(), Denom: "uzusd", Recipient: alice.String(), Amount: math.NewInt(1),
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)
}
