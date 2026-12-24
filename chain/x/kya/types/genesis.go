package types

import (
	"fmt"
	"regexp"

	sdk "github.com/cosmos/cosmos-sdk/types"

	"github.com/zabra-network/zabra/chain/pkg/pqprivacy"
)

var handleRegex = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{2,23}$`)

func DefaultParams() Params {
	return Params{
		SpendWindowBlocks: DefaultSpendWindowBlocks,
	}
}

func (p Params) Validate() error {
	if p.SpendWindowBlocks <= 0 {
		return fmt.Errorf("spend_window_blocks must be > 0")
	}
	return nil
}

func ValidateHandle(handle string) error {
	if !handleRegex.MatchString(handle) {
		return ErrInvalidHandle.Wrapf("handle %q must match ^[a-z0-9][a-z0-9_-]{2,23}$", handle)
	}
	return nil
}

func ValidateKEMPubKey(bz []byte) error {
	if len(bz) != pqprivacy.MLKEM768PubKeySize {
		return ErrInvalidKEMPubKey.Wrapf("got %d bytes, want %d (NIST FIPS 203 ML-KEM-768)", len(bz), pqprivacy.MLKEM768PubKeySize)
	}
	return nil
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		Params:     DefaultParams(),
		Principals: []Principal{},
		Agents:     []Agent{},
	}
}

func (gs GenesisState) Validate() error {
	if err := gs.Params.Validate(); err != nil {
		return err
	}
	seenAddr := make(map[string]bool, len(gs.Principals))
	seenHandle := make(map[string]bool, len(gs.Principals))
	for _, p := range gs.Principals {
		if err := ValidateHandle(p.Handle); err != nil {
			return err
		}
		if len(p.KemPubKey) > 0 {
			if err := ValidateKEMPubKey(p.KemPubKey); err != nil {
				return err
			}
		}
		if seenAddr[p.Address] {
			return ErrPrincipalExists.Wrapf("duplicate principal %s", p.Address)
		}
		if seenHandle[p.Handle] {
			return ErrHandleTaken.Wrapf("duplicate handle %s", p.Handle)
		}
		seenAddr[p.Address] = true
		seenHandle[p.Handle] = true
	}
	seenAgent := make(map[string]bool, len(gs.Agents))
	for _, a := range gs.Agents {
		if seenAgent[a.AgentAddress] {
			return ErrAgentExists.Wrapf("duplicate agent %s", a.AgentAddress)
		}
		if a.MaxPerTxUzbr.IsNegative() || a.DailySpendLimitUzbr.IsNegative() {
			return ErrInvalidLimit.Wrap("agent spend limits cannot be negative")
		}
		seenDenom := make(map[string]bool, len(a.DenomLimits))
		for _, dl := range a.DenomLimits {
			if err := sdk.ValidateDenom(dl.Denom); err != nil {
				return ErrInvalidLimit.Wrapf("invalid denom %q: %v", dl.Denom, err)
			}
			if seenDenom[dl.Denom] {
				return ErrInvalidLimit.Wrapf("duplicate denom limit %q", dl.Denom)
			}
			if !dl.MaxPerTx.IsPositive() || !dl.DailySpendLimit.IsPositive() {
				return ErrInvalidLimit.Wrapf("denom %q limits must be > 0", dl.Denom)
			}
			if dl.MaxPerTx.GT(dl.DailySpendLimit) {
				return ErrInvalidLimit.Wrapf("denom %q max_per_tx cannot exceed daily_spend_limit", dl.Denom)
			}
			seenDenom[dl.Denom] = true
		}
		seenAgent[a.AgentAddress] = true
	}
	return nil
}
