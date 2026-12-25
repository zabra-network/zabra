package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/core/store"
	"cosmossdk.io/math"

	"github.com/cosmos/cosmos-sdk/codec"
	sdk "github.com/cosmos/cosmos-sdk/types"
	authtypes "github.com/cosmos/cosmos-sdk/x/auth/types"

	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

type BankKeeper interface {
	SendCoins(ctx context.Context, fromAddr, toAddr sdk.AccAddress, amt sdk.Coins) error
	SendCoinsFromAccountToModule(ctx context.Context, senderAddr sdk.AccAddress, recipientModule string, amt sdk.Coins) error
	SendCoinsFromModuleToAccount(ctx context.Context, senderModule string, recipientAddr sdk.AccAddress, amt sdk.Coins) error
	SendCoinsFromModuleToModule(ctx context.Context, senderModule, recipientModule string, amt sdk.Coins) error
	BurnCoins(ctx context.Context, moduleName string, amt sdk.Coins) error
}

type KYAKeeper interface {
	AuthorizeAndRecordSpendDenom(ctx context.Context, agentAddr string, denom string, amount math.Int) (bool, error)
}

type DisclosureChecker interface {
	HasRecord(ctx context.Context, recordID uint64) (bool, error)
}

type Keeper struct {
	cdc          codec.BinaryCodec
	storeService store.KVStoreService
	authority    string
	bankKeeper   BankKeeper
	kyaKeeper    KYAKeeper
	discChecker  DisclosureChecker
	Schema       collections.Schema

	Params        collections.Item[types.Params]
	NextReceiptID collections.Sequence
	NextEscrowID  collections.Sequence
	Receipts      collections.Map[uint64, types.Receipt]
	Escrows       collections.Map[uint64, types.Escrow]
	Stats         collections.Item[types.Stats]
	DenomStats    collections.Map[string, types.DenomStats]
	BuilderStats  collections.Map[collections.Pair[string, string], types.BuilderStats]
	Builders      collections.Map[string, types.Builder]
}

func NewKeeper(
	cdc codec.BinaryCodec,
	storeService store.KVStoreService,
	authority string,
	bankKeeper BankKeeper,
	kyaKeeper KYAKeeper,
	discChecker DisclosureChecker,
) Keeper {
	sb := collections.NewSchemaBuilder(storeService)
	k := Keeper{
		cdc:           cdc,
		storeService:  storeService,
		authority:     authority,
		bankKeeper:    bankKeeper,
		kyaKeeper:     kyaKeeper,
		discChecker:   discChecker,
		Params:        collections.NewItem(sb, types.ParamsKey, "params", codec.CollValue[types.Params](cdc)),
		NextReceiptID: collections.NewSequence(sb, types.NextReceiptIDKey, "next_receipt_id"),
		NextEscrowID:  collections.NewSequence(sb, types.NextEscrowIDKey, "next_escrow_id"),
		Receipts:      collections.NewMap(sb, types.ReceiptsKey, "receipts", collections.Uint64Key, codec.CollValue[types.Receipt](cdc)),
		Escrows:       collections.NewMap(sb, types.EscrowsKey, "escrows", collections.Uint64Key, codec.CollValue[types.Escrow](cdc)),
		Stats:         collections.NewItem(sb, types.StatsKey, "stats", codec.CollValue[types.Stats](cdc)),
		DenomStats:    collections.NewMap(sb, types.DenomStatsKey, "denom_stats", collections.StringKey, codec.CollValue[types.DenomStats](cdc)),
		BuilderStats:  collections.NewMap(sb, types.BuilderStatsKey, "builder_stats", collections.PairKeyCodec(collections.StringKey, collections.StringKey), codec.CollValue[types.BuilderStats](cdc)),
		Builders:      collections.NewMap(sb, types.BuildersKey, "builders", collections.StringKey, codec.CollValue[types.Builder](cdc)),
	}
	schema, err := sb.Build()
	if err != nil {
		panic(err)
	}
	k.Schema = schema
	return k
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

func (k Keeper) GetStats(ctx context.Context) (types.Stats, error) {
	s, err := k.Stats.Get(ctx)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return types.DefaultStats(), nil
		}
		return types.Stats{}, err
	}
	return s, nil
}

func (k Keeper) GetDenomStats(ctx context.Context, denom string) (types.DenomStats, error) {
	ds, err := k.DenomStats.Get(ctx, denom)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return types.DefaultDenomStats(denom), nil
		}
		return types.DenomStats{}, err
	}
	return ds, nil
}

func (k Keeper) GetBuilderStats(ctx context.Context, builderID, denom string) (types.BuilderStats, error) {
	bs, err := k.BuilderStats.Get(ctx, collections.Join(builderID, denom))
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return types.DefaultBuilderStats(builderID, denom), nil
		}
		return types.BuilderStats{}, err
	}
	return bs, nil
}

// resolveBuilderPayout looks up an active registered builder_id and returns its
// payout address. Unregistered or inactive builder_ids return (nil, false, nil)
// so fees route cleanly via the standard staker/treasury/burn split.
func (k Keeper) resolveBuilderPayout(ctx context.Context, builderID string) (sdk.AccAddress, bool, error) {
	if builderID == "" {
		return nil, false, nil
	}
	b, err := k.Builders.Get(ctx, builderID)
	if err != nil {
		if errors.Is(err, collections.ErrNotFound) {
			return nil, false, nil
		}
		return nil, false, err
	}
	if !b.Active || b.PayoutAddress == "" {
		return nil, false, nil
	}
	addr, err := sdk.AccAddressFromBech32(b.PayoutAddress)
	if err != nil {
		return nil, false, err
	}
	return addr, true, nil
}

// routeFeeSplit distributes the settlement fee:
//   - builder slice -> registered active builder payout_address (perpetual payment residual)
//   - staker slice  -> FeeCollector (multi-denom real yield to ZBR stakers)
//   - treasury slice -> protocol_treasury (multi-denom real runway)
//   - burn slice:
//       * native uzbr (`nativeBurnDenom`): permanently burned via BurnCoins
//       * non-uzbr stablecoins: routed to zbr_buyback_pool (NEVER burned!)
func (k Keeper) routeFeeSplit(ctx context.Context, denom, nativeBurnDenom string, builderPayout sdk.AccAddress, builderFee, staker, treasury, burnSlice math.Int) (burned, buyback math.Int, err error) {
	burned = math.ZeroInt()
	buyback = math.ZeroInt()
	if builderFee.IsPositive() && len(builderPayout) > 0 {
		if err = k.bankKeeper.SendCoinsFromModuleToAccount(ctx, types.ModuleName, builderPayout, sdk.NewCoins(sdk.NewCoin(denom, builderFee))); err != nil {
			return burned, buyback, err
		}
	}
	if staker.IsPositive() {
		if err = k.bankKeeper.SendCoinsFromModuleToModule(ctx, types.ModuleName, authtypes.FeeCollectorName, sdk.NewCoins(sdk.NewCoin(denom, staker))); err != nil {
			return burned, buyback, err
		}
	}
	if treasury.IsPositive() {
		if err = k.bankKeeper.SendCoinsFromModuleToModule(ctx, types.ModuleName, types.TreasuryModuleName, sdk.NewCoins(sdk.NewCoin(denom, treasury))); err != nil {
			return burned, buyback, err
		}
	}
	if burnSlice.IsPositive() {
		if denom == nativeBurnDenom {
			if err = k.bankKeeper.BurnCoins(ctx, types.ModuleName, sdk.NewCoins(sdk.NewCoin(denom, burnSlice))); err != nil {
				return burned, buyback, err
			}
			burned = burnSlice
		} else {
			if err = k.bankKeeper.SendCoinsFromModuleToModule(ctx, types.ModuleName, types.BuybackModuleName, sdk.NewCoins(sdk.NewCoin(denom, burnSlice))); err != nil {
				return burned, buyback, err
			}
			buyback = burnSlice
		}
	}
	return burned, buyback, nil
}

// RecordGasBurn adds burned base transaction gas fees to cumulative burn stats
// so `query settlement stats` reports combined settlement + gas burns.
func (k Keeper) RecordGasBurn(ctx context.Context, burned math.Int) error {
	if !burned.IsPositive() {
		return nil
	}
	stats, err := k.GetStats(ctx)
	if err != nil {
		return err
	}
	stats.TotalBurnedUzbr = stats.TotalBurnedUzbr.Add(burned)
	return k.Stats.Set(ctx, stats)
}

func (k Keeper) recordReceipt(
	ctx context.Context,
	denom, nativeBurnDenom string,
	payer, recipient string,
	amount, fee, builderFee, staker, treasury, burned, buyback math.Int,
	receiptHash string,
	disclosureID uint64,
	agentBacked bool,
	builderID string,
) (types.Receipt, error) {
	seq, err := k.NextReceiptID.Next(ctx)
	if err != nil {
		return types.Receipt{}, err
	}
	receiptID := seq + 1
	sdkCtx := sdk.UnwrapSDKContext(ctx)
	rec := types.Receipt{
		Id:                 receiptID,
		Payer:              payer,
		Recipient:          recipient,
		AmountUzbr:         amount,
		FeeUzbr:            fee,
		BurnedUzbr:         burned,
		ReceiptHash:        receiptHash,
		DisclosureRecordId: disclosureID,
		AgentBacked:        agentBacked,
		SettledAtHeight:    sdkCtx.BlockHeight(),
		Denom:              denom,
		BuybackRouted:      buyback,
		BuilderId:          builderID,
		BuilderFee:         builderFee,
	}
	if err := k.Receipts.Set(ctx, receiptID, rec); err != nil {
		return types.Receipt{}, err
	}

	// Update legacy uzbr Stats ONLY for native uzbr settlements so stablecoin
	// base units are never mixed into uzbr totals.
	if denom == nativeBurnDenom {
		stats, err := k.GetStats(ctx)
		if err != nil {
			return types.Receipt{}, err
		}
		stats.TotalVolumeUzbr = stats.TotalVolumeUzbr.Add(amount)
		stats.TotalFeesUzbr = stats.TotalFeesUzbr.Add(fee)
		stats.TotalBurnedUzbr = stats.TotalBurnedUzbr.Add(burned)
		stats.TotalReceipts++
		if err := k.Stats.Set(ctx, stats); err != nil {
			return types.Receipt{}, err
		}
	}

	// Always update per-denom commercial settlement stats.
	ds, err := k.GetDenomStats(ctx, denom)
	if err != nil {
		return types.Receipt{}, err
	}
	ds.TotalVolume = ds.TotalVolume.Add(amount)
	ds.TotalFees = ds.TotalFees.Add(fee)
	ds.TotalStakerFees = ds.TotalStakerFees.Add(staker)
	ds.TotalTreasuryFees = ds.TotalTreasuryFees.Add(treasury)
	ds.TotalBurned = ds.TotalBurned.Add(burned)
	ds.TotalBuybackRouted = ds.TotalBuybackRouted.Add(buyback)
	ds.TotalReceipts++
	if err := k.DenomStats.Set(ctx, denom, ds); err != nil {
		return types.Receipt{}, err
	}
	if builderID != "" {
		bs, err := k.GetBuilderStats(ctx, builderID, denom)
		if err != nil {
			return types.Receipt{}, err
		}
		bs.TotalVolume = bs.TotalVolume.Add(amount)
		bs.TotalFees = bs.TotalFees.Add(fee)
		bs.TotalReceipts++
		bs.TotalBuilderFees = bs.TotalBuilderFees.Add(builderFee)
		if err := k.BuilderStats.Set(ctx, collections.Join(builderID, denom), bs); err != nil {
			return types.Receipt{}, err
		}
	}
	return rec, nil
}
