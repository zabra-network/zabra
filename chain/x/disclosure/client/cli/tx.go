package cli

import (
	"encoding/hex"
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Compliant privacy & voluntary selective-disclosure transactions",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdCommitEnvelope(),
		cmdGrantDisclosure(),
		cmdRevokeDisclosure(),
	)
	return cmd
}

func cmdCommitEnvelope() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "commit-envelope [counterparty] [payload-hash] [ciphertext-uri]",
		Short: "Commit a post-quantum encrypted payload hash without storing PII on-chain",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgCommitEnvelope{
				Owner:         clientCtx.GetFromAddress().String(),
				Counterparty:  args[0],
				PayloadHash:   args[1],
				CiphertextUri: args[2],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdGrantDisclosure() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "grant [record-id] [grantee] [wrapped-key-hex] [scope]",
		Short: "Voluntarily grant an auditor or regulator viewing access to a committed record",
		Args:  cobra.ExactArgs(4),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			recordID, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid record-id: %w", err)
			}
			wrappedKey, err := hex.DecodeString(args[2])
			if err != nil {
				return fmt.Errorf("invalid wrapped-key-hex: %w", err)
			}
			expiresStr, _ := cmd.Flags().GetString("expires-at-height")
			var expiresAt int64
			if expiresStr != "" {
				expiresAt, err = strconv.ParseInt(expiresStr, 10, 64)
				if err != nil {
					return fmt.Errorf("invalid expires-at-height: %w", err)
				}
			}
			msg := &types.MsgGrantDisclosure{
				Owner:           clientCtx.GetFromAddress().String(),
				RecordId:        recordID,
				Grantee:         args[1],
				WrappedKey:      wrappedKey,
				Scope:           args[3],
				ExpiresAtHeight: expiresAt,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("expires-at-height", "0", "Block height when viewing grant expires (0 = no expiry)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRevokeDisclosure() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "revoke [record-id] [grantee]",
		Short: "Revoke a previously issued voluntary disclosure grant",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			recordID, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid record-id: %w", err)
			}
			msg := &types.MsgRevokeDisclosure{
				Owner:    clientCtx.GetFromAddress().String(),
				RecordId: recordID,
				Grantee:  args[1],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
