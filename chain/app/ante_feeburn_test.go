package app_test

import (
	"context"
	"testing"

	cmtproto "github.com/cometbft/cometbft/proto/tendermint/types"
	"cosmossdk.io/log/v2"
	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"
	authtypes "github.com/cosmos/cosmos-sdk/x/auth/types"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"

	"github.com/zabra-network/zabra/chain/app"
	settlementtypes "github.com/zabra-network/zabra/chain/x/settlement/types"
)

type mockBurnBank struct {
	moved  sdk.Coins
	burned sdk.Coins
}

func (m *mockBurnBank) SendCoinsFromModuleToModule(_ context.Context, from, to string, amt sdk.Coins) error {
	if from != authtypes.FeeCollectorName || to != settlementtypes.ModuleName {
		panic("unexpected module transfer")
	}
	m.moved = m.moved.Add(amt...)
	return nil
}

func (m *mockBurnBank) BurnCoins(_ context.Context, mod string, amt sdk.Coins) error {
	if mod != settlementtypes.ModuleName {
		panic("unexpected burn module")
	}
	m.burned = m.burned.Add(amt...)
	return nil
}

type mockSettlement struct {
	params   settlementtypes.Params
	recorded math.Int
}

func (m *mockSettlement) GetParams(_ context.Context) (settlementtypes.Params, error) {
	return m.params, nil
}

func (m *mockSettlement) RecordGasBurn(_ context.Context, burned math.Int) error {
	m.recorded = m.recorded.Add(burned)
	return nil
}

type mockFeeTx struct {
	fee sdk.Coins
}

func (m mockFeeTx) GetMsgs() []sdk.Msg                        { return nil }
func (m mockFeeTx) GetMsgsV2() ([]proto.Message, error)       { return nil, nil }
func (m mockFeeTx) GetGas() uint64                            { return 200000 }
func (m mockFeeTx) GetFee() sdk.Coins                         { return m.fee }
func (m mockFeeTx) FeePayer() []byte                          { return nil }
func (m mockFeeTx) FeeGranter() []byte                        { return nil }

func noopNext(ctx sdk.Context, _ sdk.Tx, _ bool) (sdk.Context, error) {
	return ctx, nil
}

func TestBaseFeeBurnDecorator(t *testing.T) {
	newCtx := func(isCheck bool) sdk.Context {
		return sdk.NewContext(nil, cmtproto.Header{Height: 1}, isCheck, log.NewNopLogger())
	}

	t.Run("burns 50% of uzbr fee in DeliverTx", func(t *testing.T) {
		bk := &mockBurnBank{}
		sk := &mockSettlement{params: settlementtypes.DefaultParams(), recorded: math.ZeroInt()}
		dec := app.NewBaseFeeBurnDecorator(bk, sk)

		_, err := dec.AnteHandle(newCtx(false), mockFeeTx{fee: sdk.NewCoins(sdk.NewInt64Coin("uzbr", 10_000))}, false, noopNext)
		require.NoError(t, err)
		require.Equal(t, math.NewInt(5_000), bk.moved.AmountOf("uzbr"))
		require.Equal(t, math.NewInt(5_000), bk.burned.AmountOf("uzbr"))
		require.Equal(t, math.NewInt(5_000), sk.recorded)
	})

	t.Run("zero fee is no-op", func(t *testing.T) {
		bk := &mockBurnBank{}
		sk := &mockSettlement{params: settlementtypes.DefaultParams(), recorded: math.ZeroInt()}
		dec := app.NewBaseFeeBurnDecorator(bk, sk)

		_, err := dec.AnteHandle(newCtx(false), mockFeeTx{fee: sdk.NewCoins(sdk.NewInt64Coin("uzbr", 0))}, false, noopNext)
		require.NoError(t, err)
		require.True(t, bk.burned.IsZero())
		require.True(t, sk.recorded.IsZero())
	})

	t.Run("governance base_fee_burn_bps=0 disables burn", func(t *testing.T) {
		p := settlementtypes.DefaultParams()
		p.BaseFeeBurnBps = 0
		bk := &mockBurnBank{}
		sk := &mockSettlement{params: p, recorded: math.ZeroInt()}
		dec := app.NewBaseFeeBurnDecorator(bk, sk)

		_, err := dec.AnteHandle(newCtx(false), mockFeeTx{fee: sdk.NewCoins(sdk.NewInt64Coin("uzbr", 10_000))}, false, noopNext)
		require.NoError(t, err)
		require.True(t, bk.burned.IsZero())
		require.True(t, sk.recorded.IsZero())
	})

	t.Run("non-uzbr fee denom untouched", func(t *testing.T) {
		bk := &mockBurnBank{}
		sk := &mockSettlement{params: settlementtypes.DefaultParams(), recorded: math.ZeroInt()}
		dec := app.NewBaseFeeBurnDecorator(bk, sk)

		_, err := dec.AnteHandle(newCtx(false), mockFeeTx{fee: sdk.NewCoins(sdk.NewInt64Coin("uusdc", 1_000))}, false, noopNext)
		require.NoError(t, err)
		require.True(t, bk.burned.IsZero())
		require.True(t, sk.recorded.IsZero())
	})

	t.Run("CheckTx burns in scratch store without polluting stats", func(t *testing.T) {
		bk := &mockBurnBank{}
		sk := &mockSettlement{params: settlementtypes.DefaultParams(), recorded: math.ZeroInt()}
		dec := app.NewBaseFeeBurnDecorator(bk, sk)

		_, err := dec.AnteHandle(newCtx(true), mockFeeTx{fee: sdk.NewCoins(sdk.NewInt64Coin("uzbr", 10_000))}, false, noopNext)
		require.NoError(t, err)
		require.Equal(t, math.NewInt(5_000), bk.burned.AmountOf("uzbr"))
		require.True(t, sk.recorded.IsZero())
	})
}
