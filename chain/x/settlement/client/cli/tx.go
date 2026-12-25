package cli

import (
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"cosmossdk.io/math"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Confidential-receipt settlement & escrow transactions",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdSettle(),
		cmdCreateEscrow(),
		cmdReleaseEscrow(),
		cmdRefundEscrow(),
		cmdRegisterBuilder(),
		cmdUpdateBuilder(),
	)
	return cmd
}

func cmdSettle() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "settle [recipient] [amount-uzbr]",
		Short: "Settle a payment (enforces x/kya caps for agents, splits 0.5% protocol fee)",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amount, ok := math.NewIntFromString(args[1])
			if !ok {
				return fmt.Errorf("invalid amount-uzbr: %s", args[1])
			}
			receiptHash, _ := cmd.Flags().GetString("receipt-hash")
			denom, _ := cmd.Flags().GetString("denom")
			builderID, _ := cmd.Flags().GetString("builder-id")
			discStr, _ := cmd.Flags().GetString("disclosure-record-id")
			var discID uint64
			if discStr != "" {
				discID, err = strconv.ParseUint(discStr, 10, 64)
				if err != nil {
					return fmt.Errorf("invalid disclosure-record-id: %w", err)
				}
			}
			msg := &types.MsgSettle{
				Payer:              clientCtx.GetFromAddress().String(),
				Recipient:          args[0],
				AmountUzbr:         amount,
				ReceiptHash:        receiptHash,
				DisclosureRecordId: discID,
				Denom:              denom,
				BuilderId:          builderID,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", types.DefaultFeeDenom, "Whitelisted settlement denom (e.g. uzbr, uusdc)")
	cmd.Flags().String("receipt-hash", "", "SHA-256 commitment hash of the off-chain encrypted receipt")
	cmd.Flags().String("disclosure-record-id", "0", "Optional x/disclosure record ID")
	cmd.Flags().String("builder-id", "", "Optional lowercase builder attribution ID ([a-z0-9._-]{1,64})")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdCreateEscrow() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "create-escrow [recipient] [arbiter] [amount-uzbr]",
		Short: "Lock funds in a conditional SLA escrow",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amount, ok := math.NewIntFromString(args[2])
			if !ok {
				return fmt.Errorf("invalid amount-uzbr: %s", args[2])
			}
			receiptHash, _ := cmd.Flags().GetString("receipt-hash")
			denom, _ := cmd.Flags().GetString("denom")
			builderID, _ := cmd.Flags().GetString("builder-id")
			discStr, _ := cmd.Flags().GetString("disclosure-record-id")
			var discID uint64
			if discStr != "" {
				discID, err = strconv.ParseUint(discStr, 10, 64)
				if err != nil {
					return fmt.Errorf("invalid disclosure-record-id: %w", err)
				}
			}
			msg := &types.MsgCreateEscrow{
				Payer:              clientCtx.GetFromAddress().String(),
				Recipient:          args[0],
				Arbiter:            args[1],
				AmountUzbr:         amount,
				ReceiptHash:        receiptHash,
				DisclosureRecordId: discID,
				Denom:              denom,
				BuilderId:          builderID,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", types.DefaultFeeDenom, "Whitelisted escrow denom (e.g. uzbr, uusdc)")
	cmd.Flags().String("receipt-hash", "", "SHA-256 commitment hash of the SLA envelope")
	cmd.Flags().String("disclosure-record-id", "0", "Optional x/disclosure record ID")
	cmd.Flags().String("builder-id", "", "Optional lowercase builder attribution ID ([a-z0-9._-]{1,64})")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdReleaseEscrow() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "release-escrow [escrow-id]",
		Short: "Release an escrow to the recipient (splits protocol settlement fee)",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid escrow-id: %w", err)
			}
			msg := &types.MsgReleaseEscrow{
				Sender:   clientCtx.GetFromAddress().String(),
				EscrowId: id,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRefundEscrow() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "refund-escrow [escrow-id]",
		Short: "Refund an open escrow back to the payer",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid escrow-id: %w", err)
			}
			msg := &types.MsgRefundEscrow{
				Sender:   clientCtx.GetFromAddress().String(),
				EscrowId: id,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRegisterBuilder() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "register-builder [builder-id]",
		Short: "Register a builder_id and payout address for perpetual payment residuals",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			payout, _ := cmd.Flags().GetString("payout-address")
			meta, _ := cmd.Flags().GetString("metadata-uri")
			msg := &types.MsgRegisterBuilder{
				Owner:         clientCtx.GetFromAddress().String(),
				BuilderId:     args[0],
				PayoutAddress: payout,
				MetadataUri:   meta,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("payout-address", "", "Payout address for payment residuals (defaults to signer)")
	cmd.Flags().String("metadata-uri", "", "Optional URI describing the builder app")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdUpdateBuilder() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "update-builder [builder-id]",
		Short: "Update payout address, owner, metadata, or active flag for a registered builder_id",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			newOwner, _ := cmd.Flags().GetString("new-owner")
			payout, _ := cmd.Flags().GetString("payout-address")
			meta, _ := cmd.Flags().GetString("metadata-uri")
			active, _ := cmd.Flags().GetBool("active")
			msg := &types.MsgUpdateBuilder{
				Owner:         clientCtx.GetFromAddress().String(),
				BuilderId:     args[0],
				NewOwner:      newOwner,
				PayoutAddress: payout,
				MetadataUri:   meta,
				Active:        active,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("new-owner", "", "Optional new owner address")
	cmd.Flags().String("payout-address", "", "Optional new payout address")
	cmd.Flags().String("metadata-uri", "", "Optional new metadata URI")
	cmd.Flags().Bool("active", true, "Whether payment residuals are active for this builder_id")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
