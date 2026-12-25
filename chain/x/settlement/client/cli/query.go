package cli

import (
	"fmt"
	"strconv"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"

	"github.com/zabra-network/zabra/chain/x/settlement/types"
)

func GetQueryCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Query commands for x/settlement",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}

	cmd.AddCommand(
		cmdQueryParams(),
		cmdQueryReceipt(),
		cmdQueryEscrow(),
		cmdQueryStats(),
		cmdQueryDenomStats(),
		cmdQueryBuilderStats(),
		cmdQueryBuilder(),
	)
	return cmd
}

func cmdQueryParams() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "params",
		Short: "Query settlement fee and split parameters",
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

func cmdQueryReceipt() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "receipt [receipt-id]",
		Short: "Query a settlement receipt",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid receipt-id: %w", err)
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Receipt(cmd.Context(), &types.QueryReceiptRequest{ReceiptId: id})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryEscrow() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "escrow [escrow-id]",
		Short: "Query an escrow record",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			id, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid escrow-id: %w", err)
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Escrow(cmd.Context(), &types.QueryEscrowRequest{EscrowId: id})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryStats() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "stats",
		Short: "Query cumulative settlement volume, fees, and burn statistics",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			res, err := qc.Stats(cmd.Context(), &types.QueryStatsRequest{})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryDenomStats() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "denom-stats [denom]",
		Short: "Query per-denom settlement stats (volume, staker yield, treasury, burn, buyback pool)",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			if len(args) == 0 {
				res, err := qc.AllDenomStats(cmd.Context(), &types.QueryAllDenomStatsRequest{})
				if err != nil {
					return err
				}
				return clientCtx.PrintProto(res)
			}
			res, err := qc.DenomStats(cmd.Context(), &types.QueryDenomStatsRequest{Denom: args[0]})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryBuilderStats() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "builder-stats [builder-id]",
		Short: "Query per-builder attributed settlement volume and fee stats",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			if len(args) == 0 {
				res, err := qc.AllBuilderStats(cmd.Context(), &types.QueryAllBuilderStatsRequest{})
				if err != nil {
					return err
				}
				return clientCtx.PrintProto(res)
			}
			res, err := qc.BuilderStats(cmd.Context(), &types.QueryBuilderStatsRequest{BuilderId: args[0]})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}

func cmdQueryBuilder() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "builder [builder-id]",
		Short: "Query registered payment-residual builder(s)",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientQueryContext(cmd)
			if err != nil {
				return err
			}
			qc := types.NewQueryClient(clientCtx)
			if len(args) == 0 {
				res, err := qc.AllBuilders(cmd.Context(), &types.QueryAllBuildersRequest{})
				if err != nil {
					return err
				}
				return clientCtx.PrintProto(res)
			}
			res, err := qc.Builder(cmd.Context(), &types.QueryBuilderRequest{BuilderId: args[0]})
			if err != nil {
				return err
			}
			return clientCtx.PrintProto(res)
		},
	}
	flags.AddQueryFlagsToCmd(cmd)
	return cmd
}
