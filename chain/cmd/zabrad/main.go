package main

import (
	"os"

	"cosmossdk.io/log/v2"

	svrcmd "github.com/cosmos/cosmos-sdk/server/cmd"

	"github.com/zabra-network/zabra/chain/app"
)

func main() {
	rootCmd := NewRootCmd()
	if err := svrcmd.Execute(rootCmd, "", app.DefaultNodeHome); err != nil {
		log.NewLogger(rootCmd.OutOrStderr()).Error("failure when running zabrad", "err", err)
		os.Exit(1)
	}
}
