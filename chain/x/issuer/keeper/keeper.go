package keeper

import (
	"context"
	"errors"

	"cosmossdk.io/collections"
	"cosmossdk.io/core/store"

	"github.com/cosmos/cosmos-sdk/codec"
	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

type Keeper struct {
	cdc          codec.BinaryCodec
	storeService store.KVStoreService
	authority    string
	bankKeeper   types.BankKeeper
	Schema       collections.Schema

	Params         collections.Item[types.Params]
	Assets         collections.Map[string, types.IssuedAsset]
	FrozenAccounts collections.Map[collections.Pair[string, string], types.FrozenAccount]
}

func NewKeeper(
	cdc codec.BinaryCodec,
	storeService store.KVStoreService,
	authority string,
	bankKeeper types.BankKeeper,
) Keeper {
	sb := collections.NewSchemaBuilder(storeService)
	k := Keeper{
		cdc:            cdc,
		storeService:   storeService,
		authority:      authority,
		bankKeeper:     bankKeeper,
		Params:         collections.NewItem(sb, types.ParamsKey, "params", codec.CollValue[types.Params](cdc)),
		Assets:         collections.NewMap(sb, types.AssetsKey, "assets", collections.StringKey, codec.CollValue[types.IssuedAsset](cdc)),
		FrozenAccounts: collections.NewMap(sb, types.FrozenAccountsKey, "frozen_accounts", collections.PairKeyCodec(collections.StringKey, collections.StringKey), codec.CollValue[types.FrozenAccount](cdc)),
	}
	schema, err := sb.Build()
	if err != nil {
		panic(err)
	}
	k.Schema = schema
	return k
}

func (k Keeper) GetAuthority() string { return k.authority }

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

func (k Keeper) IsRegistrarOrAuthority(ctx context.Context, addr string) bool {
	if addr == k.authority {
		return true
	}
	params, err := k.GetParams(ctx)
	if err != nil {
		return false
	}
	if params.PermissionlessRegister {
		return true
	}
	for _, r := range params.Registrars {
		if r == addr {
			return true
		}
	}
	return false
}

func (k Keeper) IsFrozen(ctx context.Context, denom, addr string) (bool, error) {
	return k.FrozenAccounts.Has(ctx, collections.Join(denom, addr))
}

// SendRestrictionFn enforces regulated stablecoin pause and per-denom freeze
// compliance across ALL x/bank transfers without ever affecting native `uzbr`
// or unregistered denominations.
func (k Keeper) SendRestrictionFn(ctx context.Context, fromAddr, toAddr sdk.AccAddress, amt sdk.Coins) (sdk.AccAddress, error) {
	fromStr := fromAddr.String()
	toStr := toAddr.String()
	for _, coin := range amt {
		if coin.Denom == types.ProtectedNativeDenom {
			continue
		}
		asset, err := k.Assets.Get(ctx, coin.Denom)
		if err != nil {
			if errors.Is(err, collections.ErrNotFound) {
				continue
			}
			return nil, err
		}
		if asset.Paused {
			return nil, types.ErrAssetPaused.Wrapf("denom %s is paused", coin.Denom)
		}
		if asset.FreezeEnabled {
			if frozen, err := k.IsFrozen(ctx, coin.Denom, fromStr); err != nil {
				return nil, err
			} else if frozen {
				return nil, types.ErrAccountFrozen.Wrapf("sender %s is frozen for %s", fromStr, coin.Denom)
			}
			if frozen, err := k.IsFrozen(ctx, coin.Denom, toStr); err != nil {
				return nil, err
			} else if frozen {
				return nil, types.ErrAccountFrozen.Wrapf("recipient %s is frozen for %s", toStr, coin.Denom)
			}
		}
	}
	return toAddr, nil
}
