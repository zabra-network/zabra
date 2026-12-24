package cli

import (
	"fmt"
	"strconv"

	"cosmossdk.io/math"
	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/tokenfactory/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Zabra native permissionless token factory transactions",
		DisableFlagParsing:         false,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		CmdCreateDenom(),
		CmdMint(),
		CmdBurn(),
		CmdChangeAdmin(),
		CmdSetMetadata(),
	)
	return cmd
}

func CmdCreateDenom() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "create-denom [subdenom] [name] [symbol] [decimals] [max-supply] [initial-supply]",
		Short: "Create a native x/bank denom factory/<creator>/<subdenom>",
		Args:  cobra.ExactArgs(6),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			decimals, err := strconv.ParseUint(args[3], 10, 32)
			if err != nil {
				return fmt.Errorf("invalid decimals: %w", err)
			}
			maxSupply, ok := math.NewIntFromString(args[4])
			if !ok {
				return fmt.Errorf("invalid max-supply: %s", args[4])
			}
			initialSupply, ok := math.NewIntFromString(args[5])
			if !ok {
				return fmt.Errorf("invalid initial-supply: %s", args[5])
			}
			desc, _ := cmd.Flags().GetString("description")
			uri, _ := cmd.Flags().GetString("metadata-uri")
			msg := &types.MsgCreateDenom{
				Creator:       clientCtx.GetFromAddress().String(),
				Subdenom:      args[0],
				Name:          args[1],
				Symbol:        args[2],
				Decimals:      uint32(decimals),
				Description:   desc,
				MetadataUri:   uri,
				MaxSupply:     maxSupply,
				InitialSupply: initialSupply,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("description", "", "Optional token description")
	cmd.Flags().String("metadata-uri", "", "Optional off-chain JSON metadata URI")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func CmdMint() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "mint [denom] [recipient] [amount]",
		Short: "Mint tokens of a factory denom (admin only, bounded by max_supply)",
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
				Sender:    clientCtx.GetFromAddress().String(),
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

func CmdBurn() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "burn [denom] [amount]",
		Short: "Burn tokens from your own balance (strictly non-confiscatory)",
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
				Sender: clientCtx.GetFromAddress().String(),
				Denom:  args[0],
				Amount: amt,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func CmdChangeAdmin() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "change-admin [denom] [new-admin]",
		Short: "Transfer admin or pass empty string \"\" to permanently renounce minting",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgChangeAdmin{
				Sender:   clientCtx.GetFromAddress().String(),
				Denom:    args[0],
				NewAdmin: args[1],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func CmdSetMetadata() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "set-metadata [denom] [name] [symbol]",
		Short: "Update metadata of a factory denom (admin only)",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			desc, _ := cmd.Flags().GetString("description")
			uri, _ := cmd.Flags().GetString("metadata-uri")
			msg := &types.MsgSetMetadata{
				Sender:      clientCtx.GetFromAddress().String(),
				Denom:       args[0],
				Name:        args[1],
				Symbol:      args[2],
				Description: desc,
				MetadataUri: uri,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("description", "", "Updated description")
	cmd.Flags().String("metadata-uri", "", "Updated metadata URI")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
