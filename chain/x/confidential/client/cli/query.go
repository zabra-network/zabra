package cli

import (
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"

	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

func GetQueryCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Query confidential pool state, Merkle paths, notes & supply audit",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		cmdQueryParams(),
		cmdQueryAudit(),
		cmdQueryAllAudits(),
		cmdQueryMerklePath(),
		cmdQueryNullifier(),
		cmdQueryNote(),
	)
	return cmd
}

func cmdQueryParams() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "params",
		Short: "Query x/confidential parameters",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Params(cmd.Context(), &types.QueryParamsRequest{})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryAudit() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "audit",
		Short: "Query whole-network supply conservation and shielded pool Turnstile audit status for a denom",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Audit(cmd.Context(), &types.QueryAuditRequest{Denom: denom})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom to audit (e.g. uzbr, uusdc)")
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryAllAudits() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "audits",
		Short: "Query audit status for ALL isolated confidential asset pools",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.AllAudits(cmd.Context(), &types.QueryAllAuditsRequest{})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryMerklePath() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "merkle-path [leaf-index]",
		Short: "Query the 16-level Merkle authentication path for a shielded note",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			idx, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid leaf-index: %w", err)
			}
			denom, _ := cmd.Flags().GetString("denom")
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.MerklePath(cmd.Context(), &types.QueryMerklePathRequest{LeafIndex: idx, Denom: denom})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom of the shielded pool")
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryNullifier() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "nullifier [nullifier-hex]",
		Short: "Check whether a confidential note nullifier has been spent",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Nullifier(cmd.Context(), &types.QueryNullifierRequest{NullifierHex: args[0], Denom: denom})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom of the shielded pool")
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryNote() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "note [leaf-index]",
		Short: "Query an encrypted note commitment and memo by leaf index",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			idx, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid leaf-index: %w", err)
			}
			denom, _ := cmd.Flags().GetString("denom")
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Note(cmd.Context(), &types.QueryNoteRequest{LeafIndex: idx, Denom: denom})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom of the shielded pool")
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}
