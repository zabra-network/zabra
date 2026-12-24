package keeper

import (
	"context"
	"encoding/hex"
	"fmt"

	"cosmossdk.io/collections"
	"cosmossdk.io/core/store"

	"github.com/cosmos/cosmos-sdk/codec"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/pkg/starkverifier"
	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

type Keeper struct {
	cdc           codec.BinaryCodec
	storeService  store.KVStoreService
	authority     string
	bankKeeper    types.BankKeeper
	accountKeeper types.AccountKeeper

	Schema       collections.Schema
	Params       collections.Item[types.Params]
	PoolStates   collections.Map[string, types.PoolState]
	SupplyAudits collections.Map[string, types.SupplyAuditState]
	MerkleNodes  collections.Map[collections.Pair[string, collections.Pair[uint64, uint64]], []byte]
	ValidRoots   collections.KeySet[collections.Pair[string, []byte]]
	Nullifiers   collections.KeySet[collections.Pair[string, []byte]]
	Notes        collections.Map[collections.Pair[string, uint64], types.EncryptedNote]
	RootRing     collections.Map[collections.Pair[string, uint64], []byte]
	RootSeq      collections.Map[string, uint64]
}

func NewKeeper(
	cdc codec.BinaryCodec,
	storeService store.KVStoreService,
	authority string,
	bankKeeper types.BankKeeper,
	accountKeeper types.AccountKeeper,
) Keeper {
	sb := collections.NewSchemaBuilder(storeService)
	k := Keeper{
		cdc:           cdc,
		storeService:  storeService,
		authority:     authority,
		bankKeeper:    bankKeeper,
		accountKeeper: accountKeeper,
		Params:        collections.NewItem(sb, types.ParamsKey, "params", codec.CollValue[types.Params](cdc)),
		PoolStates:    collections.NewMap(sb, types.PoolStateKey, "pool_states", collections.StringKey, codec.CollValue[types.PoolState](cdc)),
		SupplyAudits:  collections.NewMap(sb, types.SupplyAuditKey, "supply_audits", collections.StringKey, codec.CollValue[types.SupplyAuditState](cdc)),
		MerkleNodes: collections.NewMap(
			sb, types.MerkleNodesKey, "merkle_nodes",
			collections.PairKeyCodec(collections.StringKey, collections.PairKeyCodec(collections.Uint64Key, collections.Uint64Key)),
			collections.BytesValue,
		),
		ValidRoots: collections.NewKeySet(
			sb, types.ValidRootsKey, "valid_roots",
			collections.PairKeyCodec(collections.StringKey, collections.BytesKey),
		),
		Nullifiers: collections.NewKeySet(
			sb, types.NullifiersKey, "nullifiers",
			collections.PairKeyCodec(collections.StringKey, collections.BytesKey),
		),
		Notes: collections.NewMap(
			sb, types.NotesKey, "notes",
			collections.PairKeyCodec(collections.StringKey, collections.Uint64Key),
			codec.CollValue[types.EncryptedNote](cdc),
		),
		RootRing: collections.NewMap(
			sb, types.RootRingKey, "root_ring",
			collections.PairKeyCodec(collections.StringKey, collections.Uint64Key),
			collections.BytesValue,
		),
		RootSeq: collections.NewMap(sb, types.RootRingCountKey, "root_seq", collections.StringKey, collections.Uint64Value),
	}
	schema, err := sb.Build()
	if err != nil {
		panic(fmt.Sprintf("failed to build x/confidential schema: %v", err))
	}
	k.Schema = schema
	return k
}

func resolveDenom(d string) string {
	if d == "" {
		return types.Denom
	}
	return d
}

func (k Keeper) GetAuthority() string { return k.authority }

func (k Keeper) GetParams(ctx context.Context) (types.Params, error) {
	p, err := k.Params.Get(ctx)
	if err != nil {
		return types.DefaultParams(), nil
	}
	return p, nil
}

func (k Keeper) GetPoolStateForDenom(ctx context.Context, denom string) (types.PoolState, error) {
	d := resolveDenom(denom)
	ps, err := k.PoolStates.Get(ctx, d)
	if err != nil {
		emptyRoot, rerr := starkverifier.EmptyMerkleRoot()
		if rerr != nil {
			return types.PoolState{}, rerr
		}
		return types.DefaultPoolStateForDenom(d, emptyRoot), nil
	}
	if ps.Denom == "" {
		ps.Denom = d
	}
	if ps.AssetId == 0 {
		ps.AssetId = types.DeriveAssetID(d)
	}
	return ps, nil
}

func (k Keeper) GetPoolState(ctx context.Context) (types.PoolState, error) {
	return k.GetPoolStateForDenom(ctx, types.Denom)
}

func (k Keeper) GetSupplyAuditForDenom(ctx context.Context, denom string) (types.SupplyAuditState, error) {
	d := resolveDenom(denom)
	sa, err := k.SupplyAudits.Get(ctx, d)
	if err != nil {
		return types.DefaultSupplyAuditStateForDenom(d), nil
	}
	if sa.Denom == "" {
		sa.Denom = d
	}
	return sa, nil
}

func (k Keeper) GetSupplyAudit(ctx context.Context) (types.SupplyAuditState, error) {
	return k.GetSupplyAuditForDenom(ctx, types.Denom)
}

func (k Keeper) IsGuardianOrAuthority(ctx context.Context, addr string) bool {
	if addr == k.authority {
		return true
	}
	params, err := k.GetParams(ctx)
	if err != nil {
		return false
	}
	for _, g := range params.Guardians {
		if g == addr {
			return true
		}
	}
	return false
}

func (k Keeper) LivePoolBalanceForDenom(ctx context.Context, denom string) sdk.Coin {
	modAddr := k.accountKeeper.GetModuleAddress(types.ModuleName)
	return k.bankKeeper.GetBalance(ctx, modAddr, resolveDenom(denom))
}

func (k Keeper) LivePoolBalance(ctx context.Context) sdk.Coin {
	return k.LivePoolBalanceForDenom(ctx, types.Denom)
}

func (k Keeper) LiveGlobalSupplyForDenom(ctx context.Context, denom string) sdk.Coin {
	return k.bankKeeper.GetSupply(ctx, resolveDenom(denom))
}

func (k Keeper) LiveGlobalSupply(ctx context.Context) sdk.Coin {
	return k.LiveGlobalSupplyForDenom(ctx, types.Denom)
}

func InitGenesis(ctx context.Context, k Keeper, gs types.GenesisState) error {
	if err := gs.Validate(); err != nil {
		return err
	}
	if err := k.Params.Set(ctx, gs.Params); err != nil {
		return err
	}
	emptyRoot, err := starkverifier.EmptyMerkleRoot()
	if err != nil {
		return err
	}
	for _, asset := range gs.Params.EffectiveAssets() {
		d := asset.Denom
		ps := types.DefaultPoolStateForDenom(d, emptyRoot)
		if err := k.PoolStates.Set(ctx, d, ps); err != nil {
			return err
		}
		if err := k.recordValidRoot(ctx, d, emptyRoot); err != nil {
			return err
		}
		sa := types.DefaultSupplyAuditStateForDenom(d)
		liveSupply := k.LiveGlobalSupplyForDenom(ctx, d).Amount
		sa.GenesisSupplyUzbr = liveSupply
		sa.LastSupplyUzbr = liveSupply
		if err := k.SupplyAudits.Set(ctx, d, sa); err != nil {
			return err
		}
	}
	return nil
}

func ExportGenesis(ctx context.Context, k Keeper) (*types.GenesisState, error) {
	params, err := k.GetParams(ctx)
	if err != nil {
		return nil, err
	}
	return &types.GenesisState{Params: params}, nil
}

func (k Keeper) NullifierSpentForDenom(ctx context.Context, denom string, nf []byte) (bool, error) {
	return k.Nullifiers.Has(ctx, collections.Join(resolveDenom(denom), nf))
}

func (k Keeper) NullifierSpent(ctx context.Context, nf []byte) (bool, error) {
	return k.NullifierSpentForDenom(ctx, types.Denom, nf)
}

func (k Keeper) emitEvent(ctx context.Context, eventType string, attrs ...sdk.Attribute) {
	sdkCtx := sdk.UnwrapSDKContext(ctx)
	sdkCtx.EventManager().EmitEvent(sdk.NewEvent(eventType, attrs...))
}

func hexStr(bz []byte) string { return hex.EncodeToString(bz) }
