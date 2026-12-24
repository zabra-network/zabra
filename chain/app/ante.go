package app

import (
	"context"
	"errors"

	ibcante "github.com/cosmos/ibc-go/v11/modules/core/ante"
	"github.com/cosmos/ibc-go/v11/modules/core/keeper"

	corestoretypes "cosmossdk.io/core/store"
	"cosmossdk.io/math"

	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/cosmos/cosmos-sdk/x/auth/ante"
	authtypes "github.com/cosmos/cosmos-sdk/x/auth/types"

	wasmkeeper "github.com/CosmWasm/wasmd/x/wasm/keeper"
	wasmTypes "github.com/CosmWasm/wasmd/x/wasm/types"

	settlementtypes "github.com/zabra-network/zabra/chain/x/settlement/types"
)

// BurnBankKeeper defines the bank operations required to burn base gas fees.
type BurnBankKeeper interface {
	SendCoinsFromModuleToModule(ctx context.Context, senderModule, recipientModule string, amt sdk.Coins) error
	BurnCoins(ctx context.Context, moduleName string, amt sdk.Coins) error
}

// SettlementParamsKeeper reads governance-tunable burn params and records stats.
type SettlementParamsKeeper interface {
	GetParams(ctx context.Context) (settlementtypes.Params, error)
	RecordGasBurn(ctx context.Context, burned math.Int) error
}

// BaseFeeBurnDecorator implements an EIP-1559-style burn on base transaction gas
// fees paid in the settlement fee denom (`uzbr`). The burn share is governed by
// `x/settlement` params (`base_fee_burn_bps`, default 50%, hard cap 80%).
type BaseFeeBurnDecorator struct {
	bankKeeper       BurnBankKeeper
	settlementKeeper SettlementParamsKeeper
}

func NewBaseFeeBurnDecorator(bk BurnBankKeeper, sk SettlementParamsKeeper) BaseFeeBurnDecorator {
	return BaseFeeBurnDecorator{bankKeeper: bk, settlementKeeper: sk}
}

func (d BaseFeeBurnDecorator) AnteHandle(ctx sdk.Context, tx sdk.Tx, simulate bool, next sdk.AnteHandler) (sdk.Context, error) {
	feeTx, ok := tx.(sdk.FeeTx)
	if !ok || d.bankKeeper == nil || d.settlementKeeper == nil {
		return next(ctx, tx, simulate)
	}

	params, err := d.settlementKeeper.GetParams(ctx)
	if err != nil {
		return ctx, err
	}
	if params.BaseFeeBurnBps == 0 || params.FeeDenom == "" {
		return next(ctx, tx, simulate)
	}

	feeAmt := feeTx.GetFee().AmountOf(params.FeeDenom)
	if !feeAmt.IsPositive() {
		return next(ctx, tx, simulate)
	}

	burnAmt := feeAmt.Mul(math.NewInt(int64(params.BaseFeeBurnBps))).Quo(math.NewInt(10000))
	if !burnAmt.IsPositive() {
		return next(ctx, tx, simulate)
	}

	burnCoins := sdk.NewCoins(sdk.NewCoin(params.FeeDenom, burnAmt))
	if err := d.bankKeeper.SendCoinsFromModuleToModule(ctx, authtypes.FeeCollectorName, settlementtypes.ModuleName, burnCoins); err != nil {
		return ctx, err
	}
	if err := d.bankKeeper.BurnCoins(ctx, settlementtypes.ModuleName, burnCoins); err != nil {
		return ctx, err
	}

	if !ctx.IsCheckTx() && !ctx.IsReCheckTx() {
		if err := d.settlementKeeper.RecordGasBurn(ctx, burnAmt); err != nil {
			return ctx, err
		}
		ctx.EventManager().EmitEvent(
			sdk.NewEvent(
				"base_fee_burned",
				sdk.NewAttribute("amount_uzbr", burnAmt.String()),
				sdk.NewAttribute("burn_bps", math.NewInt(int64(params.BaseFeeBurnBps)).String()),
			),
		)
	}

	return next(ctx, tx, simulate)
}

// HandlerOptions extends the SDK's AnteHandler options with Wasm, IBC, and
// Zabra base-fee burn keepers.
type HandlerOptions struct {
	ante.HandlerOptions

	BurnBankKeeper        BurnBankKeeper
	SettlementKeeper      SettlementParamsKeeper
	GovGuardConfig        *GovGuardConfig
	IBCKeeper             *keeper.Keeper
	NodeConfig            *wasmTypes.NodeConfig
	WasmKeeper            *wasmkeeper.Keeper
	TXCounterStoreService corestoretypes.KVStoreService
}

// NewAnteHandler constructs the Zabra ante decorator chain.
func NewAnteHandler(options HandlerOptions) (sdk.AnteHandler, error) {
	if options.AccountKeeper == nil {
		return nil, errors.New("account keeper is required for ante builder")
	}
	if options.BankKeeper == nil {
		return nil, errors.New("bank keeper is required for ante builder")
	}
	if options.SignModeHandler == nil {
		return nil, errors.New("sign mode handler is required for ante builder")
	}
	if options.NodeConfig == nil {
		return nil, errors.New("wasm config is required for ante builder")
	}
	if options.TXCounterStoreService == nil {
		return nil, errors.New("wasm store service is required for ante builder")
	}

	govGuardCfg := DefaultGovGuardConfig()
	if options.GovGuardConfig != nil {
		govGuardCfg = *options.GovGuardConfig
	}

	anteDecorators := []sdk.AnteDecorator{
		ante.NewSetUpContextDecorator(),
		wasmkeeper.NewLimitSimulationGasDecorator(options.NodeConfig.SimulationGasLimit),
		wasmkeeper.NewCountTXDecorator(options.TXCounterStoreService),
		wasmkeeper.NewGasRegisterDecorator(options.WasmKeeper.GetGasRegister()),
		wasmkeeper.NewTxContractsDecorator(),
		ante.NewExtensionOptionsDecorator(options.ExtensionOptionChecker),
		ante.NewValidateBasicDecorator(),
		NewGovernanceGuardDecorator(govGuardCfg),
		ante.NewTxTimeoutHeightDecorator(),
		ante.NewValidateMemoDecorator(options.AccountKeeper),
		ante.NewConsumeGasForTxSizeDecorator(options.AccountKeeper),
		ante.NewDeductFeeDecorator(options.AccountKeeper, options.BankKeeper, options.FeegrantKeeper, options.TxFeeChecker),
		NewBaseFeeBurnDecorator(options.BurnBankKeeper, options.SettlementKeeper),
		NewPostQuantumOnlySigDecorator(options.AccountKeeper),
		ante.NewSetPubKeyDecorator(options.AccountKeeper),
		ante.NewValidateSigCountDecorator(options.AccountKeeper),
		ante.NewSigGasConsumeDecorator(options.AccountKeeper, options.SigGasConsumer),
		ante.NewSigVerificationDecorator(options.AccountKeeper, options.SignModeHandler),
		ante.NewIncrementSequenceDecorator(options.AccountKeeper),
		ibcante.NewRedundantRelayDecorator(options.IBCKeeper),
	}

	return sdk.ChainAnteDecorators(anteDecorators...), nil
}
