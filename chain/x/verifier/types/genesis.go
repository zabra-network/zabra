package types

import (
	"fmt"

	"cosmossdk.io/math"
)

const DefaultQuorumThreshold uint32 = 1

func DefaultParams() Params {
	return Params{
		MinVerifierBondUzbr: math.ZeroInt(),
		QuorumThreshold:     DefaultQuorumThreshold,
		AuthorizedVerifiers: []string{},
	}
}

func (p Params) Validate() error {
	if p.MinVerifierBondUzbr.IsNegative() {
		return fmt.Errorf("min_verifier_bond_uzbr cannot be negative")
	}
	if p.QuorumThreshold == 0 {
		return fmt.Errorf("quorum_threshold must be >= 1")
	}
	return nil
}

func (p Params) IsVerifierAuthorized(addr string) bool {
	if len(p.AuthorizedVerifiers) == 0 {
		return true
	}
	for _, v := range p.AuthorizedVerifiers {
		if v == addr {
			return true
		}
	}
	return false
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		Params:       DefaultParams(),
		Attestations: []Attestation{},
	}
}

func (gs GenesisState) Validate() error {
	if err := gs.Params.Validate(); err != nil {
		return err
	}
	seen := make(map[string]bool, len(gs.Attestations))
	for _, a := range gs.Attestations {
		if seen[a.CodeHash] {
			return ErrAttestationExists.Wrap(a.CodeHash)
		}
		seen[a.CodeHash] = true
	}
	return nil
}
