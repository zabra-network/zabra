package main

import (
	"errors"

	cmtcfg "github.com/cometbft/cometbft/config"
	dbm "github.com/cosmos/cosmos-db"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/spf13/cast"
	"github.com/spf13/cobra"
	"github.com/spf13/viper"

	"cosmossdk.io/log/v2"
	confixcmd "cosmossdk.io/tools/confix/cmd"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/debug"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/keys"
	"github.com/cosmos/cosmos-sdk/client/pruning"
	"github.com/cosmos/cosmos-sdk/client/rpc"
	"github.com/cosmos/cosmos-sdk/client/snapshot"
	"github.com/cosmos/cosmos-sdk/server"
	serverconfig "github.com/cosmos/cosmos-sdk/server/config"
	servertypes "github.com/cosmos/cosmos-sdk/server/types"
	sdk "github.com/cosmos/cosmos-sdk/types"
	"github.com/cosmos/cosmos-sdk/types/module"
	authcmd "github.com/cosmos/cosmos-sdk/x/auth/client/cli"
	genutilcli "github.com/cosmos/cosmos-sdk/x/genutil/client/cli"

	"github.com/CosmWasm/wasmd/x/wasm"
	wasmcli "github.com/CosmWasm/wasmd/x/wasm/client/cli"
	wasmkeeper "github.com/CosmWasm/wasmd/x/wasm/keeper"
	wasmtypes "github.com/CosmWasm/wasmd/x/wasm/types"

	"github.com/zabra-network/zabra/chain/app"
	disccli "github.com/zabra-network/zabra/chain/x/disclosure/client/cli"
	kyacli "github.com/zabra-network/zabra/chain/x/kya/client/cli"
	settlementcli "github.com/zabra-network/zabra/chain/x/settlement/client/cli"
	verifiercli "github.com/zabra-network/zabra/chain/x/verifier/client/cli"
)

func initCometBFTConfig() *cmtcfg.Config {
	cfg := cmtcfg.DefaultConfig()
	return cfg
}

func initAppConfig() (string, any) {
	type CustomAppConfig struct {
		serverconfig.Config
		Wasm wasmtypes.NodeConfig `mapstructure:"wasm"`
	}

	srvCfg := serverconfig.DefaultConfig()
	srvCfg.MinGasPrices = "0uzbr"
	// Best-in-class throughput + low-maintenance defaults:
	srvCfg.BlockExecutor = serverconfig.BlockExecutorBlockSTM
	srvCfg.BlockSTMWorkers = 16
	srvCfg.BlockSTMPreEstimate = true
	srvCfg.Pruning = "custom"
	srvCfg.PruningKeepRecent = "362880"
	srvCfg.PruningInterval = "100"

	customAppConfig := CustomAppConfig{
		Config: *srvCfg,
		Wasm:   wasmtypes.DefaultNodeConfig(),
	}
	customAppTemplate := serverconfig.DefaultConfigTemplate + wasmtypes.DefaultConfigTemplate()
	return customAppTemplate, customAppConfig
}

func initRootCmd(
	rootCmd *cobra.Command,
	txConfig client.TxConfig,
	basicManager module.BasicManager,
) {
	cfg := sdk.GetConfig()
	cfg.Seal()

	initCmd := genutilcli.InitCmd(basicManager, app.DefaultNodeHome)
	if f := initCmd.Flags().Lookup(genutilcli.FlagConsensusKeyAlgo); f != nil {
		f.DefValue = "ml_dsa_65"
		_ = f.Value.Set("ml_dsa_65")
	}

	keysCmd := keys.Commands()
	for _, sub := range keysCmd.Commands() {
		if f := sub.Flags().Lookup(flags.FlagKeyType); f != nil {
			f.DefValue = "ml_dsa_65"
			_ = f.Value.Set("ml_dsa_65")
		}
	}

	rootCmd.AddCommand(
		initCmd,
		debug.Cmd(),
		confixcmd.ConfigCommand(),
		pruning.Cmd(newApp, app.DefaultNodeHome),
		snapshot.Cmd(newApp),
		server.StatusCommand(),
		genesisCommand(txConfig, basicManager),
		queryCommand(),
		txCommand(),
		keysCmd,
	)

	server.AddCommands(rootCmd, app.DefaultNodeHome, newApp, appExport, addModuleInitFlags)
	wasmcli.ExtendUnsafeResetAllCmd(rootCmd)
}

func addModuleInitFlags(startCmd *cobra.Command) {
	wasm.AddModuleInitFlags(startCmd)
}

func genesisCommand(txConfig client.TxConfig, basicManager module.BasicManager) *cobra.Command {
	return genutilcli.Commands(txConfig, basicManager, app.DefaultNodeHome)
}

func programQueryCmd() *cobra.Command {
	cmd := wasmcli.GetQueryCmd()
	cmd.Use = "program"
	cmd.Aliases = []string{"prog", "wasm"}
	cmd.Short = "Query commands for Zabra Programs (verifiable post-quantum Rust/Wasm contracts)"
	return cmd
}

func programTxCmd() *cobra.Command {
	cmd := wasmcli.GetTxCmd()
	cmd.Use = "program"
	cmd.Aliases = []string{"prog", "wasm"}
	cmd.Short = "Transaction commands for Zabra Programs (verifiable post-quantum Rust/Wasm contracts)"
	return cmd
}

func queryCommand() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        "query",
		Aliases:                    []string{"q"},
		Short:                      "Querying subcommands",
		DisableFlagParsing:         false,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		rpc.QueryEventForTxCmd(),
		server.QueryBlockCmd(),
		authcmd.QueryTxsByEventsCmd(),
		server.QueryBlocksCmd(),
		authcmd.QueryTxCmd(),
		server.QueryBlockResultsCmd(),
		programQueryCmd(),
		kyacli.GetQueryCmd(),
		disccli.GetQueryCmd(),
		settlementcli.GetQueryCmd(),
		verifiercli.GetQueryCmd(),
	)
	return cmd
}

func txCommand() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        "tx",
		Short:                      "Transactions subcommands",
		DisableFlagParsing:         false,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		authcmd.GetSignCommand(),
		authcmd.GetSignBatchCommand(),
		authcmd.GetMultiSignCommand(),
		authcmd.GetMultiSignBatchCmd(),
		authcmd.GetValidateSignaturesCommand(),
		authcmd.GetBroadcastCommand(),
		authcmd.GetEncodeCommand(),
		authcmd.GetDecodeCommand(),
		authcmd.GetSimulateCmd(),
		programTxCmd(),
		kyacli.GetTxCmd(),
		disccli.GetTxCmd(),
		settlementcli.GetTxCmd(),
		verifiercli.GetTxCmd(),
	)
	return cmd
}

func newApp(logger log.Logger, db dbm.DB, appOpts servertypes.AppOptions) servertypes.Application {
	baseappOptions := server.DefaultBaseappOptions(appOpts)
	var wasmOpts []wasmkeeper.Option
	if cast.ToBool(appOpts.Get("telemetry.enabled")) {
		wasmOpts = append(wasmOpts, wasmkeeper.WithVMCacheMetrics(prometheus.DefaultRegisterer))
	}
	return app.NewZabraApp(logger, db, true, appOpts, wasmOpts, baseappOptions...)
}

func appExport(
	logger log.Logger,
	db dbm.DB,
	height int64,
	forZeroHeight bool,
	jailAllowedAddrs []string,
	appOpts servertypes.AppOptions,
	modulesToExport []string,
) (servertypes.ExportedApp, error) {
	homePath, ok := appOpts.Get(flags.FlagHome).(string)
	if !ok || homePath == "" {
		return servertypes.ExportedApp{}, errors.New("application home is not set")
	}
	viperAppOpts, ok := appOpts.(*viper.Viper)
	if !ok {
		return servertypes.ExportedApp{}, errors.New("appOpts is not viper.Viper")
	}
	viperAppOpts.Set(server.FlagInvCheckPeriod, 1)
	zabraApp := app.NewZabraApp(logger, db, height == -1, viperAppOpts, nil)
	if height != -1 {
		if err := zabraApp.LoadHeight(height); err != nil {
			return servertypes.ExportedApp{}, err
		}
	}
	return zabraApp.ExportAppStateAndValidators(forZeroHeight, jailAllowedAddrs, modulesToExport)
}
