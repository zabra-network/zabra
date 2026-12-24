package cli

import (
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"cosmossdk.io/math"
	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/issuer/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Native regulated stablecoin issuer & relayer transactions",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		cmdRegisterAsset(),
		cmdMint(),
		cmdBurn(),
		cmdSetPaused(),
		cmdFreeze(),
		cmdUnfreeze(),
	)
	return cmd
}

func cmdRegisterAsset() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "register-asset [denom] [issuer] [supply-cap]",
		Short: "Register a regulated native stablecoin denom (never uzbr)",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			capInt, ok := math.NewIntFromString(args[2])
			if !ok {
				return fmt.Errorf("invalid supply-cap: %s", args[2])
			}
			pauser, _ := cmd.Flags().GetString("pauser")
			freezeEnabled, _ := cmd.Flags().GetBool("freeze-enabled")
			metadataURI, _ := cmd.Flags().GetString("metadata-uri")
			msg := &types.MsgRegisterAsset{
				Authority:     clientCtx.GetFromAddress().String(),
				Denom:         args[0],
				Issuer:        args[1],
				Pauser:        pauser,
				SupplyCap:     capInt,
				FreezeEnabled: freezeEnabled,
				MetadataUri:   metadataURI,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("pauser", "", "Optional pauser/compliance address (defaults to issuer)")
	cmd.Flags().Bool("freeze-enabled", false, "Allow per-account freeze/unfreeze on this denom only")
	cmd.Flags().String("metadata-uri", "", "Optional issuer attestation/reserve metadata URI")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdMint() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "mint [denom] [recipient] [amount]",
		Short: "Mint a regulated native asset within its supply cap",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amt, ok := math.NewIntFromString(args[2])
			if !ok {
				return fmt.Errorf("invalid amount: %s", args[2])
			}
			msg := &types.MsgMint{
				Issuer:    clientCtx.GetFromAddress().String(),
				Denom:     args[0],
				Recipient: args[1],
				Amount:    amt,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdBurn() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "burn [denom] [amount]",
		Short: "Burn redeemed regulated tokens held in the issuer account",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amt, ok := math.NewIntFromString(args[1])
			if !ok {
				return fmt.Errorf("invalid amount: %s", args[1])
			}
			msg := &types.MsgBurn{
				Issuer: clientCtx.GetFromAddress().String(),
				Denom:  args[0],
				Amount: amt,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdSetPaused() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "set-paused [denom] [true|false]",
		Short: "Pause or unpause minting and transfers of a regulated asset",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			paused, err := strconv.ParseBool(args[1])
			if err != nil {
				return fmt.Errorf("invalid bool: %w", err)
			}
			msg := &types.MsgSetPaused{
				Sender: clientCtx.GetFromAddress().String(),
				Denom:  args[0],
				Paused: paused,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdFreeze() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "freeze [denom] [address] [reason]",
		Short: "Freeze an account for a specific regulated asset denom",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgFreezeAccount{
				Sender:  clientCtx.GetFromAddress().String(),
				Denom:   args[0],
				Address: args[1],
				Reason:  args[2],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdUnfreeze() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "unfreeze [denom] [address]",
		Short: "Unfreeze an account for a specific regulated asset denom",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgUnfreezeAccount{
				Sender:  clientCtx.GetFromAddress().String(),
				Denom:   args[0],
				Address: args[1],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
