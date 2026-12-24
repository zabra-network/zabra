package types

import (
	"fmt"

	sdk "github.com/cosmos/cosmos-sdk/types"
)

func DefaultParams() Params {
	return Params{
		PermissionlessRegister: false,
		Registrars:             []string{},
	}
}

func (p Params) Validate() error {
	seen := make(map[string]bool, len(p.Registrars))
	for _, r := range p.Registrars {
		if _, err := sdk.AccAddressFromBech32(r); err != nil {
			return fmt.Errorf("invalid registrar address %q: %w", r, err)
		}
		if seen[r] {
			return fmt.Errorf("duplicate registrar address %q", r)
		}
		seen[r] = true
	}
	return nil
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		Params:         DefaultParams(),
		Assets:         []IssuedAsset{},
		FrozenAccounts: []FrozenAccount{},
	}
}

func (gs GenesisState) Validate() error {
	if err := gs.Params.Validate(); err != nil {
		return err
	}
	seen := make(map[string]bool, len(gs.Assets))
	for _, a := range gs.Assets {
		if a.Denom == ProtectedNativeDenom {
			return ErrProtectedDenom
		}
		if err := sdk.ValidateDenom(a.Denom); err != nil {
			return fmt.Errorf("invalid issued denom %q: %w", a.Denom, err)
		}
		if seen[a.Denom] {
			return ErrAssetExists.Wrapf("duplicate denom %s", a.Denom)
		}
		seen[a.Denom] = true
		if a.SupplyCap.IsNegative() {
			return fmt.Errorf("asset %q supply_cap cannot be negative", a.Denom)
		}
	}
	return nil
}
