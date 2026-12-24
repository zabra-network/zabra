package cli

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/verifier/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "On-chain Zabra Program verification registry transactions",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdRegisterAttestation(),
		cmdCoSignAttestation(),
		cmdRevokeAttestation(),
	)
	return cmd
}

func parseTier(raw string) (types.VerificationTier, error) {
	switch strings.ToLower(raw) {
	case "standard", "tier0", "0":
		return types.VerificationTier_VERIFICATION_TIER_STANDARD, nil
	case "kani", "tier1", "1":
		return types.VerificationTier_VERIFICATION_TIER_KANI, nil
	case "lean4", "lean", "tier2", "2":
		return types.VerificationTier_VERIFICATION_TIER_LEAN4, nil
	default:
		return types.VerificationTier_VERIFICATION_TIER_UNSPECIFIED, fmt.Errorf("invalid tier %q (use standard|kani|lean4)", raw)
	}
}

func parseCategory(raw string) (types.ProgramCategory, error) {
	switch strings.ToLower(raw) {
	case "", "custom":
		return types.ProgramCategory_PROGRAM_CATEGORY_CUSTOM, nil
	case "escrow":
		return types.ProgramCategory_PROGRAM_CATEGORY_ESCROW, nil
	case "vault":
		return types.ProgramCategory_PROGRAM_CATEGORY_VAULT, nil
	case "token":
		return types.ProgramCategory_PROGRAM_CATEGORY_TOKEN, nil
	default:
		return types.ProgramCategory_PROGRAM_CATEGORY_CUSTOM, fmt.Errorf("invalid category %q (use custom|escrow|vault|token)", raw)
	}
}

func cmdRegisterAttestation() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "register-attestation [code-hash] [code-id] [tier] [lean-proof-hash] [invariants-csv]",
		Short: "Register a verification attestation (standard|kani|lean4) for a Wasm code hash",
		Args:  cobra.ExactArgs(5),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			codeID, err := strconv.ParseUint(args[1], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid code-id: %w", err)
			}
			tier, err := parseTier(args[2])
			if err != nil {
				return err
			}
			catRaw, _ := cmd.Flags().GetString("category")
			category, err := parseCategory(catRaw)
			if err != nil {
				return err
			}
			var invariants []string
			for _, part := range strings.Split(args[4], ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					invariants = append(invariants, trimmed)
				}
			}
			buildURI, _ := cmd.Flags().GetString("build-uri")
			msg := &types.MsgRegisterAttestation{
				Verifier:             clientCtx.GetFromAddress().String(),
				CodeHash:             args[0],
				CodeId:               codeID,
				Tier:                 tier,
				LeanProofHash:        args[3],
				Invariants:           invariants,
				ReproducibleBuildUri: buildURI,
				Category:             category,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("build-uri", "", "URI to reproducible build & proof artifacts")
	cmd.Flags().String("category", "custom", "Program category for mandatory invariant enforcement (custom|escrow|vault|token)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdCoSignAttestation() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "co-sign [code-hash] [lean-proof-hash]",
		Short: "Co-sign an existing verification attestation to satisfy verifier quorum",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgCoSignAttestation{
				Verifier:      clientCtx.GetFromAddress().String(),
				CodeHash:      args[0],
				LeanProofHash: args[1],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdRevokeAttestation() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "revoke-attestation [code-hash] [reason]",
		Short: "Revoke a previously registered verification attestation",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			msg := &types.MsgRevokeAttestation{
				Verifier: clientCtx.GetFromAddress().String(),
				CodeHash: args[0],
				Reason:   args[1],
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
