package keeper_test

import (
	"context"
	"strings"
	"testing"

	"cosmossdk.io/math"
	"github.com/cosmos/cosmos-sdk/codec"
	cdctypes "github.com/cosmos/cosmos-sdk/codec/types"
	"github.com/cosmos/cosmos-sdk/runtime"
	storetypes "github.com/cosmos/cosmos-sdk/store/v2/types"
	"github.com/cosmos/cosmos-sdk/testutil"
	sdk "github.com/cosmos/cosmos-sdk/types"
	authtypes "github.com/cosmos/cosmos-sdk/x/auth/types"
	"github.com/stretchr/testify/require"

	"github.com/zabra-network/zabra/chain/x/settlement/keeper"
	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

type mockBank struct {
	balances map[string]map[string]math.Int
	burned   map[string]math.Int
}

func newMockBank() *mockBank {
	return &mockBank{
		balances: map[string]map[string]math.Int{},
		burned:   map[string]math.Int{},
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

func (m *mockBank) add(addr, denom string, amt math.Int) {
	if m.balances[addr] == nil {
		m.balances[addr] = map[string]math.Int{}
	}
	m.balances[addr][denom] = m.bal(addr, denom).Add(amt)
}

func (m *mockBank) sub(addr, denom string, amt math.Int) {
	m.add(addr, denom, amt.Neg())
}

func (m *mockBank) SendCoins(_ context.Context, from, to sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		m.sub(from.String(), c.Denom, c.Amount)
		m.add(to.String(), c.Denom, c.Amount)
	}
	return nil
}

func (m *mockBank) SendCoinsFromAccountToModule(_ context.Context, sender sdk.AccAddress, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.sub(sender.String(), c.Denom, c.Amount)
		m.add("mod:"+mod, c.Denom, c.Amount)
	}
	return nil
}

func (m *mockBank) SendCoinsFromModuleToAccount(_ context.Context, mod string, rcpt sdk.AccAddress, amt sdk.Coins) error {
	for _, c := range amt {
		m.sub("mod:"+mod, c.Denom, c.Amount)
		m.add(rcpt.String(), c.Denom, c.Amount)
	}
	return nil
}

func (m *mockBank) SendCoinsFromModuleToModule(_ context.Context, fromMod, toMod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.sub("mod:"+fromMod, c.Denom, c.Amount)
		m.add("mod:"+toMod, c.Denom, c.Amount)
	}
	return nil
}

func (m *mockBank) burnedAmt(denom string) math.Int {
	v, ok := m.burned[denom]
	if !ok {
		return math.ZeroInt()
	}
	return v
}

func (m *mockBank) BurnCoins(_ context.Context, mod string, amt sdk.Coins) error {
	for _, c := range amt {
		m.sub("mod:"+mod, c.Denom, c.Amount)
		m.burned[c.Denom] = m.burnedAmt(c.Denom).Add(c.Amount)
	}
	return nil
}

type mockKYA struct {
	isAgent bool
	err     error
	denoms  []string
}

func (m *mockKYA) AuthorizeAndRecordSpendDenom(_ context.Context, _ string, denom string, _ math.Int) (bool, error) {
	m.denoms = append(m.denoms, denom)
	return m.isAgent, m.err
}

type mockDisc struct{ exists bool }

func (m mockDisc) HasRecord(_ context.Context, _ uint64) (bool, error) {
	return m.exists, nil
}

func TestSettlementExactFeeSplitAndBurn(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_settle")).Ctx
	ctx = ctx.WithBlockHeight(7)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	payer := sdk.AccAddress([]byte("payer_settlement_001"))
	merchant := sdk.AccAddress([]byte("merch_settlement_002"))
	bank.add(payer.String(), "uzbr", math.NewInt(10_000_000))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov_authority", bank, &mockKYA{isAgent: true}, mockDisc{exists: true})
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	ms := keeper.NewMsgServerImpl(k)

	res, err := ms.Settle(ctx, &types.MsgSettle{
		Payer:              payer.String(),
		Recipient:          merchant.String(),
		AmountUzbr:         math.NewInt(4_000_000),
		ReceiptHash:        "sha256:receipt01",
		DisclosureRecordId: 1,
	})
	require.NoError(t, err)
	require.Equal(t, uint64(1), res.ReceiptId)
	require.True(t, res.Receipt.AgentBacked)
	require.Equal(t, "uzbr", res.Receipt.Denom)

	// 4,000,000 uzbr @ 50 bps (0.5%):
	//   merchant = 3,980,000 (99.50%)
	//   fee      =    20,000 ( 0.50%)
	//     staker   = 10,000 (50% of fee = 0.25%)
	//     treasury =  6,000 (30% of fee = 0.15%)
	//     burn     =  4,000 (20% of fee = 0.10%)
	require.Equal(t, math.NewInt(6_000_000), bank.bal(payer.String(), "uzbr"))
	require.Equal(t, math.NewInt(3_980_000), bank.bal(merchant.String(), "uzbr"))
	require.Equal(t, math.NewInt(10_000), bank.bal("mod:"+authtypes.FeeCollectorName, "uzbr"))
	require.Equal(t, math.NewInt(6_000), bank.bal("mod:"+types.TreasuryModuleName, "uzbr"))
	require.Equal(t, math.NewInt(4_000), bank.burned["uzbr"])
	require.Equal(t, math.ZeroInt(), bank.bal("mod:"+types.BuybackModuleName, "uzbr"))

	stats, err := k.GetStats(ctx)
	require.NoError(t, err)
	require.Equal(t, math.NewInt(4_000_000), stats.TotalVolumeUzbr)
	require.Equal(t, math.NewInt(20_000), stats.TotalFeesUzbr)
	require.Equal(t, math.NewInt(4_000), stats.TotalBurnedUzbr)
	require.Equal(t, uint64(1), stats.TotalReceipts)
}

func TestSettlementMultiDenomStablecoinRoutesToBuybackNeverBurns(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_settle_usdc")).Ctx
	ctx = ctx.WithBlockHeight(12)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	payer := sdk.AccAddress([]byte("payer_usdc_settle_01"))
	merchant := sdk.AccAddress([]byte("merch_usdc_settle_02"))
	arbiter := sdk.AccAddress([]byte("arbit_usdc_settle_03"))
	bank.add(payer.String(), "uusdc", math.NewInt(100_000_000))

	kyaMock := &mockKYA{isAgent: true}
	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov_authority", bank, kyaMock, mockDisc{exists: true})
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	ms := keeper.NewMsgServerImpl(k)

	// Unwhitelisted denom MUST fail.
	_, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(1_000_000), Denom: "ufoo",
	})
	require.ErrorIs(t, err, types.ErrDenomNotAllowed)

	// Settle $40 (40,000,000 uusdc) @ 0.50%:
	//   merchant = 39,800,000
	//   stakers  =    100,000 (FeeCollector in uusdc)
	//   treasury =     60,000 (protocol_treasury in uusdc)
	//   buyback  =     40,000 (zbr_buyback_pool in uusdc, ZERO burned!)
	res, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(40_000_000), Denom: "uusdc", ReceiptHash: "sha256:inv-usd",
	})
	require.NoError(t, err)
	require.Equal(t, "uusdc", res.Receipt.Denom)
	require.True(t, res.Receipt.BurnedUzbr.IsZero())
	require.Equal(t, math.NewInt(40_000), res.Receipt.BuybackRouted)

	require.Equal(t, math.NewInt(39_800_000), bank.bal(merchant.String(), "uusdc"))
	require.Equal(t, math.NewInt(100_000), bank.bal("mod:"+authtypes.FeeCollectorName, "uusdc"))
	require.Equal(t, math.NewInt(60_000), bank.bal("mod:"+types.TreasuryModuleName, "uusdc"))
	require.Equal(t, math.NewInt(40_000), bank.bal("mod:"+types.BuybackModuleName, "uusdc"))
	require.True(t, bank.burnedAmt("uusdc").IsZero(), "MUST NEVER burn stablecoins")

	// Legacy uzbr stats MUST remain untouched by uusdc volume.
	legacyStats, err := k.GetStats(ctx)
	require.NoError(t, err)
	require.True(t, legacyStats.TotalVolumeUzbr.IsZero())

	ds, err := k.GetDenomStats(ctx, "uusdc")
	require.NoError(t, err)
	require.Equal(t, math.NewInt(40_000_000), ds.TotalVolume)
	require.Equal(t, math.NewInt(200_000), ds.TotalFees)
	require.Equal(t, math.NewInt(100_000), ds.TotalStakerFees)
	require.Equal(t, math.NewInt(60_000), ds.TotalTreasuryFees)
	require.True(t, ds.TotalBurned.IsZero())
	require.Equal(t, math.NewInt(40_000), ds.TotalBuybackRouted)
	require.Equal(t, uint64(1), ds.TotalReceipts)

	// Stablecoin escrow release & refund.
	ce1, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uusdc",
	})
	require.NoError(t, err)
	require.Equal(t, "uusdc", ce1.Escrow.Denom)
	_, err = ms.ReleaseEscrow(ctx, &types.MsgReleaseEscrow{Sender: arbiter.String(), EscrowId: ce1.EscrowId})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(50_000), bank.bal("mod:"+types.BuybackModuleName, "uusdc"))
	require.True(t, bank.burnedAmt("uusdc").IsZero())

	ce2, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(20_000_000), Denom: "uusdc",
	})
	require.NoError(t, err)
	_, err = ms.RefundEscrow(ctx, &types.MsgRefundEscrow{Sender: arbiter.String(), EscrowId: ce2.EscrowId})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(50_000_000), bank.bal(payer.String(), "uusdc"))
}

func TestEscrowReleaseAndRefund(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_escrow")).Ctx
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	payer := sdk.AccAddress([]byte("payer_escrow_0000001"))
	merchant := sdk.AccAddress([]byte("merch_escrow_0000002"))
	arbiter := sdk.AccAddress([]byte("arbit_escrow_0000003"))
	bank.add(payer.String(), "uzbr", math.NewInt(10_000_000))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov_authority", bank, nil, nil)
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	ms := keeper.NewMsgServerImpl(k)

	// Create and release escrow #1
	ce1, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(2_000_000),
	})
	require.NoError(t, err)
	_, err = ms.ReleaseEscrow(ctx, &types.MsgReleaseEscrow{Sender: arbiter.String(), EscrowId: ce1.EscrowId})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(1_990_000), bank.bal(merchant.String(), "uzbr"))
	require.Equal(t, math.NewInt(2_000), bank.burned["uzbr"])

	// Create and refund escrow #2
	ce2, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(3_000_000),
	})
	require.NoError(t, err)
	_, err = ms.RefundEscrow(ctx, &types.MsgRefundEscrow{Sender: arbiter.String(), EscrowId: ce2.EscrowId})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(8_000_000), bank.bal(payer.String(), "uzbr"))
}

func TestSettlementBuilderAttributionAndValidation(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_builder")).Ctx
	ctx = ctx.WithBlockHeight(20)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	payer := sdk.AccAddress([]byte("payer_builder_000001"))
	merchant := sdk.AccAddress([]byte("merch_builder_000002"))
	arbiter := sdk.AccAddress([]byte("arbit_builder_000003"))
	bank.add(payer.String(), "uzbr", math.NewInt(20_000_000))
	bank.add(payer.String(), "uusdc", math.NewInt(50_000_000))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov_authority", bank, nil, nil)
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	ms := keeper.NewMsgServerImpl(k)
	qs := keeper.NewQueryServerImpl(k)

	// Invalid builder_id values MUST fail on both Settle and CreateEscrow.
	for _, bad := range []string{"UPPER", "has space", strings.Repeat("a", 65)} {
		_, err := ms.Settle(ctx, &types.MsgSettle{
			Payer: payer.String(), Recipient: merchant.String(),
			AmountUzbr: math.NewInt(1_000_000), BuilderId: bad,
		})
		require.ErrorIs(t, err, types.ErrInvalidBuilderID, "Settle should reject %q", bad)

		_, err = ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
			Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
			AmountUzbr: math.NewInt(1_000_000), BuilderId: bad,
		})
		require.ErrorIs(t, err, types.ErrInvalidBuilderID, "CreateEscrow should reject %q", bad)
	}

	// Attributed uzbr settlement.
	res1, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(4_000_000), Denom: "uzbr", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.Equal(t, "acme-pay", res1.Receipt.BuilderId)

	// Attributed uusdc settlement.
	res2, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uusdc", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.Equal(t, "acme-pay", res2.Receipt.BuilderId)

	// Attributed uusdc escrow release.
	ce, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(6_000_000), Denom: "uusdc", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.Equal(t, "acme-pay", ce.Escrow.BuilderId)
	rel, err := ms.ReleaseEscrow(ctx, &types.MsgReleaseEscrow{Sender: arbiter.String(), EscrowId: ce.EscrowId})
	require.NoError(t, err)
	rec3, err := k.Receipts.Get(ctx, rel.ReceiptId)
	require.NoError(t, err)
	require.Equal(t, "acme-pay", rec3.BuilderId)

	// Unattributed settlement must NOT create an empty-key BuilderStats row.
	_, err = ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(2_000_000), Denom: "uzbr",
	})
	require.NoError(t, err)

	// QueryBuilderStats returns acme-pay's exact per-denom totals.
	qRes, err := qs.BuilderStats(ctx, &types.QueryBuilderStatsRequest{BuilderId: "acme-pay"})
	require.NoError(t, err)
	require.Len(t, qRes.Stats, 2)
	byDenom := map[string]types.BuilderStats{}
	for _, s := range qRes.Stats {
		byDenom[s.Denom] = s
	}
	require.Equal(t, math.NewInt(4_000_000), byDenom["uzbr"].TotalVolume)
	require.Equal(t, math.NewInt(20_000), byDenom["uzbr"].TotalFees)
	require.Equal(t, uint64(1), byDenom["uzbr"].TotalReceipts)
	require.Equal(t, math.NewInt(16_000_000), byDenom["uusdc"].TotalVolume)
	require.Equal(t, math.NewInt(80_000), byDenom["uusdc"].TotalFees)
	require.Equal(t, uint64(2), byDenom["uusdc"].TotalReceipts)

	allRes, err := qs.AllBuilderStats(ctx, &types.QueryAllBuilderStatsRequest{})
	require.NoError(t, err)
	require.Len(t, allRes.Stats, 2)

	// ExportGenesis / InitGenesis round-trip preserves BuilderStats.
	exported, err := keeper.ExportGenesis(ctx, k)
	require.NoError(t, err)
	require.Len(t, exported.BuilderStats, 2)

	storeKey2 := storetypes.NewKVStoreKey(types.StoreKey)
	ctx2 := testutil.DefaultContextWithDB(t, storeKey2, storetypes.NewTransientStoreKey("t_builder2")).Ctx
	k2 := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey2), "gov_authority", bank, nil, nil)
	require.NoError(t, keeper.InitGenesis(ctx2, k2, *exported))
	qs2 := keeper.NewQueryServerImpl(k2)
	allRes2, err := qs2.AllBuilderStats(ctx2, &types.QueryAllBuilderStatsRequest{})
	require.NoError(t, err)
	require.Equal(t, allRes.Stats, allRes2.Stats)
}

func TestSettlementPaymentResidualsAndBuilderRegistry(t *testing.T) {
	storeKey := storetypes.NewKVStoreKey(types.StoreKey)
	ctx := testutil.DefaultContextWithDB(t, storeKey, storetypes.NewTransientStoreKey("t_residuals")).Ctx
	ctx = ctx.WithBlockHeight(30)
	reg := cdctypes.NewInterfaceRegistry()
	types.RegisterInterfaces(reg)
	cdc := codec.NewProtoCodec(reg)

	bank := newMockBank()
	payer := sdk.AccAddress([]byte("payer_residual_00001"))
	merchant := sdk.AccAddress([]byte("merch_residual_00002"))
	arbiter := sdk.AccAddress([]byte("arbit_residual_00003"))
	owner := sdk.AccAddress([]byte("owner_residual_00004"))
	payout := sdk.AccAddress([]byte("payout_residual_0005"))
	newOwner := sdk.AccAddress([]byte("newown_residual_0006"))
	newPayout := sdk.AccAddress([]byte("newpay_residual_0007"))
	bank.add(payer.String(), "uusdc", math.NewInt(50_000_000))
	bank.add(payer.String(), "uzbr", math.NewInt(50_000_000))

	k := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey), "gov_authority", bank, nil, nil)
	require.NoError(t, k.Params.Set(ctx, types.DefaultParams()))
	ms := keeper.NewMsgServerImpl(k)
	qs := keeper.NewQueryServerImpl(k)

	// Register builder acme-pay with dedicated payout address.
	regRes, err := ms.RegisterBuilder(ctx, &types.MsgRegisterBuilder{
		Owner:         owner.String(),
		BuilderId:     "acme-pay",
		PayoutAddress: payout.String(),
		MetadataUri:   "https://acme.example/app",
	})
	require.NoError(t, err)
	require.True(t, regRes.Builder.Active)
	require.Equal(t, payout.String(), regRes.Builder.PayoutAddress)

	// Duplicate registration rejected.
	_, err = ms.RegisterBuilder(ctx, &types.MsgRegisterBuilder{
		Owner: owner.String(), BuilderId: "acme-pay",
	})
	require.ErrorIs(t, err, types.ErrBuilderExists)

	// Unauthorized update rejected.
	_, err = ms.UpdateBuilder(ctx, &types.MsgUpdateBuilder{
		Owner: merchant.String(), BuilderId: "acme-pay", Active: false,
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	// Settle $10 (10,000,000 uusdc) with registered builder_id:
	//   fee = 50,000 (0.50%), merchant = 9,950,000
	//   builder = 10,000 (20% of fee = 10 bps GMV)
	//   remaining = 40,000 -> stakers = 20,000, treasury = 12,000, buyback = 8,000, burned = 0
	s1, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uusdc", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(10_000), s1.Receipt.BuilderFee)
	require.Equal(t, math.NewInt(9_950_000), bank.bal(merchant.String(), "uusdc"))
	require.Equal(t, math.NewInt(10_000), bank.bal(payout.String(), "uusdc"))
	require.Equal(t, math.NewInt(20_000), bank.bal("mod:"+authtypes.FeeCollectorName, "uusdc"))
	require.Equal(t, math.NewInt(12_000), bank.bal("mod:"+types.TreasuryModuleName, "uusdc"))
	require.Equal(t, math.NewInt(8_000), bank.bal("mod:"+types.BuybackModuleName, "uusdc"))
	require.True(t, bank.burnedAmt("uusdc").IsZero())

	bsUsdc, err := k.GetBuilderStats(ctx, "acme-pay", "uusdc")
	require.NoError(t, err)
	require.Equal(t, math.NewInt(10_000), bsUsdc.TotalBuilderFees)

	// Escrow release in uzbr routes builder residual + burns remaining burn slice.
	ce, err := ms.CreateEscrow(ctx, &types.MsgCreateEscrow{
		Payer: payer.String(), Recipient: merchant.String(), Arbiter: arbiter.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uzbr", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	rel, err := ms.ReleaseEscrow(ctx, &types.MsgReleaseEscrow{Sender: arbiter.String(), EscrowId: ce.EscrowId})
	require.NoError(t, err)
	rec, err := k.Receipts.Get(ctx, rel.ReceiptId)
	require.NoError(t, err)
	require.Equal(t, math.NewInt(10_000), rec.BuilderFee)
	require.Equal(t, math.NewInt(10_000), bank.bal(payout.String(), "uzbr"))
	require.Equal(t, math.NewInt(20_000), bank.bal("mod:"+authtypes.FeeCollectorName, "uzbr"))
	require.Equal(t, math.NewInt(12_000), bank.bal("mod:"+types.TreasuryModuleName, "uzbr"))
	require.Equal(t, math.NewInt(8_000), bank.burnedAmt("uzbr"))

	// Deactivate builder -> settles route 0 to builder, full 50/30/20 split to protocol.
	_, err = ms.UpdateBuilder(ctx, &types.MsgUpdateBuilder{
		Owner: owner.String(), BuilderId: "acme-pay", Active: false,
	})
	require.NoError(t, err)
	s2, err := ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uusdc", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.True(t, s2.Receipt.BuilderFee.IsZero())
	require.Equal(t, math.NewInt(10_000), bank.bal(payout.String(), "uusdc"))
	require.Equal(t, math.NewInt(45_000), bank.bal("mod:"+authtypes.FeeCollectorName, "uusdc"))
	require.Equal(t, math.NewInt(27_000), bank.bal("mod:"+types.TreasuryModuleName, "uusdc"))
	require.Equal(t, math.NewInt(18_000), bank.bal("mod:"+types.BuybackModuleName, "uusdc"))

	// Transfer ownership, reactivate, and change payout address.
	_, err = ms.UpdateBuilder(ctx, &types.MsgUpdateBuilder{
		Owner: owner.String(), BuilderId: "acme-pay", NewOwner: newOwner.String(), PayoutAddress: newPayout.String(), Active: true,
	})
	require.NoError(t, err)
	_, err = ms.UpdateBuilder(ctx, &types.MsgUpdateBuilder{
		Owner: owner.String(), BuilderId: "acme-pay", Active: false,
	})
	require.ErrorIs(t, err, types.ErrUnauthorized)

	_, err = ms.Settle(ctx, &types.MsgSettle{
		Payer: payer.String(), Recipient: merchant.String(),
		AmountUzbr: math.NewInt(10_000_000), Denom: "uusdc", BuilderId: "acme-pay",
	})
	require.NoError(t, err)
	require.Equal(t, math.NewInt(10_000), bank.bal(newPayout.String(), "uusdc"))

	// Query + ExportGenesis / InitGenesis round-trip.
	qB, err := qs.Builder(ctx, &types.QueryBuilderRequest{BuilderId: "acme-pay"})
	require.NoError(t, err)
	require.Equal(t, newOwner.String(), qB.Builder.Owner)
	allB, err := qs.AllBuilders(ctx, &types.QueryAllBuildersRequest{})
	require.NoError(t, err)
	require.Len(t, allB.Builders, 1)

	exported, err := keeper.ExportGenesis(ctx, k)
	require.NoError(t, err)
	require.Len(t, exported.Builders, 1)
	storeKey2 := storetypes.NewKVStoreKey(types.StoreKey)
	ctx2 := testutil.DefaultContextWithDB(t, storeKey2, storetypes.NewTransientStoreKey("t_residuals2")).Ctx
	k2 := keeper.NewKeeper(cdc, runtime.NewKVStoreService(storeKey2), "gov_authority", bank, nil, nil)
	require.NoError(t, keeper.InitGenesis(ctx2, k2, *exported))
	qs2 := keeper.NewQueryServerImpl(k2)
	allB2, err := qs2.AllBuilders(ctx2, &types.QueryAllBuildersRequest{})
	require.NoError(t, err)
	require.Equal(t, allB.Builders, allB2.Builders)
}
