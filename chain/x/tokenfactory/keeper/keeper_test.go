package keeper_test

import (
	"context"
	"fmt"
	"testing"

	"cosmossdk.io/math"
	"github.com/cosmos/cosmos-sdk/codec"
	codectypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/stretchr/testify/require"

	"github.com/zabra-network/zabra/chain/x/tokenfactory/keeper"
	"github.com/zabra-network/zabra/chain/x/tokenfactory/types"
)

type mockBank struct {
	balances map[string]map[string]math.Int
}

func newMockBank() *mockBank {
	return &mockBank{balances: make(map[string]map[string]math.Int)}
}

func (b *mockBank) amt(addr, denom string) math.Int {
	if b.balances[addr] == nil {
		return math.ZeroInt()
	}
	v, ok := b.balances[addr][denom]
	if !ok {
		return math.ZeroInt()
	}
	return v
}

func (b *mockBank) add(addr, denom string, n math.Int) {
	if b.balances[addr] == nil {
		b.balances[addr] = make(map[string]math.Int)
	}
	b.balances[addr][denom] = b.amt(addr, denom).Add(n)
}

func (b *mockBank) sub(addr, denom string, n math.Int) error {
	cur := b.amt(addr, denom)
	if cur.LT(n) {
		return fmt.Errorf("insufficient %s balance for %s: have %s need %s", denom, addr, cur, n)
	}
	b.balances[addr][denom] = cur.Sub(n)
	return nil
}

func (b *mockBank) SendCoins(_ context.Context, from, to sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		if err := b.sub(from.String(), c.Denom, c.Amount); err != nil {
			return err
		}
		b.add(to.String(), c.Denom, c.Amount)
	}
	return nil
}

func (b *mockBank) SendCoinsFromAccountToModule(_ context.Context, sender sdk.AccAddress, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		if err := b.sub(sender.String(), c.Denom, c.Amount); err != nil {
			return err
		}
		b.add(mod, c.Denom, c.Amount)
	}
	return nil
}

func (b *mockBank) SendCoinsFromModuleToAccount(_ context.Context, mod string, recip sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		if err := b.sub(mod, c.Denom, c.Amount); err != nil {
			return err
		}
		b.add(recip.String(), c.Denom, c.Amount)
	}
	return nil
}

func (b *mockBank) SendCoinsFromModuleToModule(_ context.Context, from, to string, amt sdk.Coins) error {
	for _, c := range amt {
		if err := b.sub(from, c.Denom, c.Amount); err != nil {
			return err
		}
		b.add(to, c.Denom, c.Amount)
	}
	return nil
}

func (b *mockBank) MintCoins(_ context.Context, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		b.add(mod, c.Denom, c.Amount)
	}
	return nil
}

func (b *mockBank) BurnCoins(_ context.Context, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		if err := b.sub(mod, c.Denom, c.Amount); err != nil {
			return err
		}
	}
	return nil
}

func setupTFKeeper(t *testing.T) (sdk.Context, keeper.Keeper, *mockBank) {
	t.Helper()
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	tkey := storetypes.NewTransientStoreKey("transient_test")
	ctx := testutil.DefaultContext(storeKey, tkey)

	ir := codectypes.NewInterfaceRegistry()
	types.RegisterInterfaces(ir)
	cdc := codec.NewProtoCodec(ir)

	bank := newMockBank()
	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov", "fee_collector", bank)
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	return ctx, k, bank
}

func TestTokenFactoryLifecycle(t *testing.T) {
	ctx, k, bank := setupTFKeeper(t)
	ms := keeper.NewMsgServerImpl(k)
	qs := keeper.NewQueryServerImpl(k)

	cfg := sdk.GetConfig()
	if cfg.GetBech32AccountAddrPrefix() != "zabra" {
		// Standard unit-test prefix (keep whatever package test configured).
	}
	creator := sdk.AccAddress([]byte("creator_address_0001")).String()
	bob := sdk.AccAddress([]byte("bob_address_00000002")).String()

	// Seed creator with 5 ZBR for creation fee
	bank.add(creator, "uzbr", math.NewInt(5_000_000))

	// Invalid subdenom rejected
	_, err := ms.CreateDenom(ctx, &types.MsgCreateDenom{
		Creator:       creator,
		Subdenom:      "BAD/DENOM",
		MaxSupply:     math.NewInt(1000),
		InitialSupply: math.ZeroInt(),
	})
	require.ErrorIs(t, err, types.ErrInvalidSubdenom)

	// Create valid denom with 1M cap and 500k initial supply
	createRes, err := ms.CreateDenom(ctx, &types.MsgCreateDenom{
		Creator:       creator,
		Subdenom:      "gold",
		Name:          "Zabra Gold",
		Symbol:        "GOLD",
		Decimals:      6,
		MaxSupply:     math.NewInt(1_000_000),
		InitialSupply: math.NewInt(500_000),
	})
	require.NoError(t, err)
	denom := createRes.TokenDenom.Denom
	require.Equal(t, types.GetTokenDenom(creator, "gold"), denom)
	require.Equal(t, math.NewInt(1_000_000), bank.amt("fee_collector", "uzbr"))
	require.Equal(t, math.NewInt(500_000), bank.amt(creator, denom))

	// Admin mints 200k to Bob
	_, err = ms.Mint(ctx, &types.MsgMint{Sender: creator, Denom: denom, Recipient: bob, Amount: math.NewInt(200_000)})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(200_000), bank.amt(bob, denom))

	// Over-cap mint (400k -> 1.1M > 1M) rejected
	_, err = ms.Mint(ctx, &types.MsgMint{Sender: creator, Denom: denom, Recipient: bob, Amount: math.NewInt(400_000)})
	require.ErrorIs(t, err, types.ErrSupplyCapExceeded)

	// Non-admin mint rejected
	_, err = ms.Mint(ctx, &types.MsgMint{Sender: bob, Denom: denom, Recipient: bob, Amount: math.NewInt(100)})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// Bob burns 50k of his own tokens
	_, err = ms.Burn(ctx, &types.MsgBurn{Sender: bob, Denom: denom, Amount: math.NewInt(50_000)})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(150_000), bank.amt(bob, denom))

	// Query confirms state
	qRes, err := qs.Denom(ctx, &types.QueryDenomRequest{Denom: denom})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(700_000), qRes.TokenDenom.TotalMinted)
	require.Equal(t, math.NewInt(50_000), qRes.TokenDenom.TotalBurned)

	// Renounce admin permanently (new_admin = "")
	_, err = ms.ChangeAdmin(ctx, &types.MsgChangeAdmin{Sender: creator, Denom: denom, NewAdmin: ""})
	require.NoError(t, err)

	// Subsequent mint rejected permanently
	_, err = ms.Mint(ctx, &types.MsgMint{Sender: creator, Denom: denom, Recipient: creator, Amount: math.NewInt(1)})
	require.ErrorIs(t, err, types.ErrAdminRenounced)
}
