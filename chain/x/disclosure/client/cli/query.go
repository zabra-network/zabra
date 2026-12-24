package cli

import (
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"

	"github.com/zabra-network/zabra/chain/x/disclosure/types"
)

func GetQueryCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Query commands for x/disclosure (encrypted commitments & view-key grants)",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdQueryRecord(),
		cmdQueryGrant(),
		cmdQueryGrantsByGrantee(),
	)
	return cmd
}

func cmdQueryRecord() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "record [record-id]",
		Short: "Query a committed disclosure record",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid record-id: %w", err)
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Record(cmd.Context(), &types.QueryRecordRequest{RecordId: id})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryGrant() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "grant [record-id] [grantee]",
		Short: "Query a voluntary disclosure grant",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid record-id: %w", err)
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Grant(cmd.Context(), &types.QueryGrantRequest{RecordId: id, Grantee: args[1]})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryGrantsByGrantee() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "grants-by-grantee [grantee]",
		Short: "List all voluntary disclosure grants issued to an auditor/grantee",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.GrantsByGrantee(cmd.Context(), &types.QueryGrantsByGranteeRequest{Grantee: args[0]})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}
