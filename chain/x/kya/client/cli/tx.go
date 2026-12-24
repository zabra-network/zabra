package cli

import (
	"encoding/hex"
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"cosmossdk.io/math"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/kya/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Know Your Agent (KYA) and principal identity transactions",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdRegisterPrincipal(),
		cmdRegisterAgent(),
		cmdRevokeAgent(),
		cmdSetAgentDenomLimit(),
		cmdSweepAgent(),
	)
	return cmd
}

func cmdRegisterPrincipal() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "register-principal [handle] [attestation-commitment] [kem-pub-key-hex]",
		Short: "Bind your ML-DSA-65 account to a handle, attestation hash, and ML-KEM-768 key",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			kemBytes, err := hex.DecodeString(args[2])
			if err != nil {
				return fmt.Errorf("invalid kem-pub-key-hex: %w", err)
			}
			metadataURI, _ := cmd.Flags().GetString("metadata-uri")
			msg := &types.MsgRegisterPrincipal{
				Creator:               clientCtx.GetFromAddress().String(),
				Handle:                args[0],
				AttestationCommitment: args[1],
				KemPubKey:             kemBytes,
				MetadataUri:           metadataURI,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("metadata-uri", "", "Optional off-chain metadata URI")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRegisterAgent() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "register-agent [agent-address] [label] [max-per-tx-uzbr] [daily-spend-limit-uzbr]",
		Short: "Authorize an AI agent with protocol-enforced spend caps",
		Args:  cobra.ExactArgs(4),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			maxPerTx, ok := math.NewIntFromString(args[2])
			if !ok {
				return fmt.Errorf("invalid max-per-tx-uzbr: %s", args[2])
			}
			dailyLimit, ok := math.NewIntFromString(args[3])
			if !ok {
				return fmt.Errorf("invalid daily-spend-limit-uzbr: %s", args[3])
			}
			expiresStr, _ := cmd.Flags().GetString("expires-at-height")
			reqVerified, _ := cmd.Flags().GetBool("require-verified-programs")
			var expiresAt int64
			if expiresStr != "" {
				expiresAt, err = strconv.ParseInt(expiresStr, 10, 64)
				if err != nil {
					return fmt.Errorf("invalid expires-at-height: %w", err)
				}
			}
			msg := &types.MsgRegisterAgent{
				Principal:               clientCtx.GetFromAddress().String(),
				AgentAddress:            args[0],
				Label:                   args[1],
				MaxPerTxUzbr:            maxPerTx,
				DailySpendLimitUzbr:     dailyLimit,
				ExpiresAtHeight:         expiresAt,
				RequireVerifiedPrograms: reqVerified,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("expires-at-height", "0", "Block height when authorization expires (0 = no expiry)")
	cmd.Flags().Bool("require-verified-programs", false, "Restrict agent to Tier 1/2 verified Zabra Programs")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRevokeAgent() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "revoke-agent [agent-address]",
		Short: "Immediately revoke an authorized AI agent (kill switch)",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgRevokeAgent{
				Principal:    clientCtx.GetFromAddress().String(),
				AgentAddress: args[0],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdSetAgentDenomLimit() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "set-denom-limit [agent-address] [denom] [max-per-tx] [daily-spend-limit]",
		Short: "Set or update per-denom (e.g. uusdc) spend limits for an authorized AI agent",
		Args:  cobra.ExactArgs(4),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			maxPerTx, ok := math.NewIntFromString(args[2])
			if !ok {
				return fmt.Errorf("invalid max-per-tx: %s", args[2])
			}
			dailyLimit, ok := math.NewIntFromString(args[3])
			if !ok {
				return fmt.Errorf("invalid daily-spend-limit: %s", args[3])
			}
			msg := &types.MsgSetAgentDenomLimit{
				Principal:       clientCtx.GetFromAddress().String(),
				AgentAddress:    args[0],
				Denom:           args[1],
				MaxPerTx:        maxPerTx,
				DailySpendLimit: dailyLimit,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdSweepAgent() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "sweep-agent [agent-address]",
		Short: "Reclaim remaining spendable balances from a revoked or expired agent to its owner",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			msg := &types.MsgSweepAgent{
				Principal:    clientCtx.GetFromAddress().String(),
				AgentAddress: args[0],
				Denom:        denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", "", "Optional single denom to sweep (defaults to all spendable balances)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
