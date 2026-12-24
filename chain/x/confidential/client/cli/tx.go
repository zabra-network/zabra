package cli

import (
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/cosmos/cosmos-sdk/client"
	"github.com/cosmos/cosmos-sdk/client/flags"
	"github.com/cosmos/cosmos-sdk/client/tx"

	"github.com/zabra-network/zabra/chain/x/confidential/types"
)

func GetTxCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:                        types.ModuleName,
		Short:                      "Post-quantum STARK confidential transfers & pool audit controls",
		DisableFlagParsing:         true,
		SuggestionsMinimumDistance: 2,
		RunE:                       client.ValidateCmd,
	}
	cmd.AddCommand(
		cmdShield(),
		cmdTransfer(),
		cmdUnshield(),
		cmdPause(),
		cmdUnpause(),
	)
	return cmd
}

func decodeHex(label, raw string) ([]byte, error) {
	if raw == "" {
		return nil, nil
	}
	s := strings.TrimPrefix(strings.TrimPrefix(raw, "0x"), "0X")
	bz, err := hex.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("invalid hex for %s: %w", label, err)
	}
	return bz, nil
}

func cmdShield() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "shield [amount] [blinding-hex-16b] [owner-pk-hash-hex-32b]",
		Short: "Shield public tokens (uzbr, uusdc, ...) into an isolated post-quantum note pool",
		Args:  cobra.ExactArgs(3),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amount, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid amount: %w", err)
			}
			blinding, err := decodeHex("blinding", args[1])
			if err != nil {
				return err
			}
			pkHash, err := decodeHex("owner-pk-hash", args[2])
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			memoHex, _ := cmd.Flags().GetString("memo-hex")
			wkHex, _ := cmd.Flags().GetString("wrapped-key-hex")
			memo, err := decodeHex("memo", memoHex)
			if err != nil {
				return err
			}
			wk, err := decodeHex("wrapped-key", wkHex)
			if err != nil {
				return err
			}
			msg := &types.MsgShield{
				Sender:        clientCtx.GetFromAddress().String(),
				AmountUzbr:    amount,
				Blinding:      blinding,
				OwnerPkHash:   pkHash,
				EncryptedMemo: memo,
				WrappedKey:    wk,
				Denom:         denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom for the isolated shielded pool (e.g. uzbr, uusdc)")
	cmd.Flags().String("memo-hex", "", "Optional ML-KEM-768 encrypted note memo hex")
	cmd.Flags().String("wrapped-key-hex", "", "Optional 1,148-byte wrapped viewing key hex")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdTransfer() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "transfer [merkle-root-hex] [nullifier-hex] [cm-out1-hex] [cm-out2-hex] [stark-proof-hex]",
		Short: "Execute a private 1-to-2 confidential transfer verified by a Winterfell STARK",
		Args:  cobra.ExactArgs(5),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			root, err := decodeHex("merkle-root", args[0])
			if err != nil {
				return err
			}
			nf, err := decodeHex("nullifier", args[1])
			if err != nil {
				return err
			}
			out1, err := decodeHex("cm-out1", args[2])
			if err != nil {
				return err
			}
			out2, err := decodeHex("cm-out2", args[3])
			if err != nil {
				return err
			}
			proof, err := decodeHex("stark-proof", args[4])
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			m1Hex, _ := cmd.Flags().GetString("memo1-hex")
			wk1Hex, _ := cmd.Flags().GetString("wrapped-key1-hex")
			m2Hex, _ := cmd.Flags().GetString("memo2-hex")
			wk2Hex, _ := cmd.Flags().GetString("wrapped-key2-hex")
			m1, err := decodeHex("memo1", m1Hex)
			if err != nil {
				return err
			}
			wk1, err := decodeHex("wrapped-key1", wk1Hex)
			if err != nil {
				return err
			}
			m2, err := decodeHex("memo2", m2Hex)
			if err != nil {
				return err
			}
			wk2, err := decodeHex("wrapped-key2", wk2Hex)
			if err != nil {
				return err
			}

			msg := &types.MsgConfidentialTransfer{
				Sender:          clientCtx.GetFromAddress().String(),
				MerkleRoot:      root,
				Nullifier:       nf,
				CmOut1:          out1,
				CmOut2:          out2,
				StarkProof:      proof,
				EncryptedMemo_1: m1,
				WrappedKey_1:    wk1,
				EncryptedMemo_2: m2,
				WrappedKey_2:    wk2,
				Denom:           denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom for the isolated shielded pool (e.g. uzbr, uusdc)")
	cmd.Flags().String("memo1-hex", "", "Optional encrypted memo hex for output 1")
	cmd.Flags().String("wrapped-key1-hex", "", "Optional wrapped viewing key hex for output 1")
	cmd.Flags().String("memo2-hex", "", "Optional encrypted memo hex for output 2")
	cmd.Flags().String("wrapped-key2-hex", "", "Optional wrapped viewing key hex for output 2")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdUnshield() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "unshield [recipient] [amount] [merkle-root-hex] [nullifier-hex] [cm-out1-hex] [cm-out2-hex] [stark-proof-hex]",
		Short: "Unshield tokens back to a public account via a verified Winterfell STARK & Turnstile",
		Args:  cobra.ExactArgs(7),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			amount, err := strconv.ParseUint(args[1], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid amount: %w", err)
			}
			root, err := decodeHex("merkle-root", args[2])
			if err != nil {
				return err
			}
			nf, err := decodeHex("nullifier", args[3])
			if err != nil {
				return err
			}
			out1, err := decodeHex("cm-out1", args[4])
			if err != nil {
				return err
			}
			out2, err := decodeHex("cm-out2", args[5])
			if err != nil {
				return err
			}
			proof, err := decodeHex("stark-proof", args[6])
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			msg := &types.MsgUnshield{
				Sender:     clientCtx.GetFromAddress().String(),
				Recipient:  args[0],
				AmountUzbr: amount,
				MerkleRoot: root,
				Nullifier:  nf,
				CmOut1:     out1,
				CmOut2:     out2,
				StarkProof: proof,
				Denom:      denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", types.Denom, "Asset denom for the isolated shielded pool (e.g. uzbr, uusdc)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdPause() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "pause [reason]",
		Short: "Emergency-pause a specific asset pool (--denom) or all pools (guardian or authority only)",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			msg := &types.MsgPausePool{
				Sender: clientCtx.GetFromAddress().String(),
				Reason: args[0],
				Denom:  denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", "", "Optional asset denom to pause (empty = pause all pools)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}

func cmdUnpause() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "unpause",
		Short: "Unpause a specific asset pool (--denom) or all pools (authority only)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			clientCtx, err := client.GetClientTxContext(cmd)
			if err != nil {
				return err
			}
			denom, _ := cmd.Flags().GetString("denom")
			msg := &types.MsgUnpausePool{
				Authority: clientCtx.GetFromAddress().String(),
				Denom:     denom,
			}
			return tx.GenerateOrBroadcastTxCLI(clientCtx, cmd.Flags(), msg)
		},
	}
	cmd.Flags().String("denom", "", "Optional asset denom to unpause (empty = unpause all pools)")
	flags.AddTxFlagsToCmd(cmd)
	return cmd
}
