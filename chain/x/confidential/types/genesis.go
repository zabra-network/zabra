package types

import (
	"fmt"

	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"
)

func DefaultSupportedAssets() []AssetConfig {
	return []AssetConfig{
		{
			Denom:               Denom,
			AssetId:             DeriveAssetID(Denom),
			MaxOutflowPerWindow: math.NewInt(50_000_000_000), // 50,000 ZBR per window
			OutflowWindowBlocks: 100,
			MaxPerBlockMint:     math.NewInt(50_000_000_000), // 50,000 ZBR hard per-block mint cap
			TrackMintCap:        true,
		},
		{
			Denom:               "uusdc",
			AssetId:             DeriveAssetID("uusdc"),
			MaxOutflowPerWindow: math.NewInt(50_000_000_000), // $50,000 USDC per window
			OutflowWindowBlocks: 100,
			MaxPerBlockMint:     math.ZeroInt(),
			TrackMintCap:        false, // External/IBC stablecoin supply is governed by issuer/bridge
		},
	}
}

func DefaultParams() Params {
	return Params{
		Enabled:                 true,
		MinSecurityBits:         96,
		MaxOutflowPerWindowUzbr: math.NewInt(50_000_000_000), // 50,000 ZBR per window
		OutflowWindowBlocks:     100,
		MaxPerBlockMintUzbr:     math.NewInt(50_000_000_000), // 50,000 ZBR hard per-block mint cap
		Guardians:               []string{},
		SupportedAssets:         DefaultSupportedAssets(),
	}
}

// EffectiveAssets returns SupportedAssets, or synthesizes a single legacy uzbr
// entry if SupportedAssets is empty (backward compatibility with old genesis JSON).
func (p Params) EffectiveAssets() []AssetConfig {
	if len(p.SupportedAssets) > 0 {
		return p.SupportedAssets
	}
	return []AssetConfig{
		{
			Denom:               Denom,
			AssetId:             DeriveAssetID(Denom),
			MaxOutflowPerWindow: p.MaxOutflowPerWindowUzbr,
			OutflowWindowBlocks: p.OutflowWindowBlocks,
			MaxPerBlockMint:     p.MaxPerBlockMintUzbr,
			TrackMintCap:        true,
		},
	}
}

func (p Params) GetAssetConfig(denom string) (AssetConfig, bool) {
	for _, a := range p.EffectiveAssets() {
		if a.Denom == denom {
			return a, true
		}
	}
	return AssetConfig{}, false
}

func DefaultPoolStateForDenom(denom string, emptyRoot []byte) PoolState {
	return PoolState{
		TotalShieldedUzbr:    math.ZeroInt(),
		TotalUnshieldedUzbr:  math.ZeroInt(),
		WindowUnshieldedUzbr: math.ZeroInt(),
		WindowStartHeight:    0,
		NextLeafIndex:        0,
		CurrentRoot:          emptyRoot,
		Paused:               false,
		PauseReason:          "",
		Denom:                denom,
		AssetId:              DeriveAssetID(denom),
	}
}

func DefaultPoolState(emptyRoot []byte) PoolState {
	return DefaultPoolStateForDenom(Denom, emptyRoot)
}

func DefaultSupplyAuditStateForDenom(denom string) SupplyAuditState {
	return SupplyAuditState{
		GenesisSupplyUzbr:    math.ZeroInt(),
		LastSupplyUzbr:       math.ZeroInt(),
		CumulativeMintedUzbr: math.ZeroInt(),
		CumulativeBurnedUzbr: math.ZeroInt(),
		LastAuditedHeight:    0,
		ConservationOk:       true,
		TurnstileOk:          true,
		LastAuditError:       "",
		Denom:                denom,
	}
}

func DefaultSupplyAuditState() SupplyAuditState {
	return DefaultSupplyAuditStateForDenom(Denom)
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{Params: DefaultParams()}
}

func (p Params) Validate() error {
	if p.MinSecurityBits < 96 {
		return fmt.Errorf("min_security_bits must be >= 96, got %d", p.MinSecurityBits)
	}
	if p.MaxOutflowPerWindowUzbr.IsNegative() {
		return fmt.Errorf("max_outflow_per_window_uzbr must be non-negative")
	}
	if p.OutflowWindowBlocks == 0 {
		return fmt.Errorf("outflow_window_blocks must be > 0")
	}
	if p.MaxPerBlockMintUzbr.IsNegative() {
		return fmt.Errorf("max_per_block_mint_uzbr must be non-negative")
	}
	seenDenoms := make(map[string]bool, len(p.SupportedAssets))
	seenIDs := make(map[uint64]string, len(p.SupportedAssets))
	for _, a := range p.SupportedAssets {
		if err := sdk.ValidateDenom(a.Denom); err != nil {
			return fmt.Errorf("invalid supported asset denom %q: %w", a.Denom, err)
		}
		if seenDenoms[a.Denom] {
			return fmt.Errorf("duplicate supported asset denom %q", a.Denom)
		}
		seenDenoms[a.Denom] = true
		expectedID := DeriveAssetID(a.Denom)
		if a.AssetId != 0 && a.AssetId != expectedID {
			return fmt.Errorf("asset %q asset_id %d does not match canonical %d", a.Denom, a.AssetId, expectedID)
		}
		if prev, exists := seenIDs[expectedID]; exists {
			return fmt.Errorf("asset_id collision between %q and %q", prev, a.Denom)
		}
		seenIDs[expectedID] = a.Denom
		if a.MaxOutflowPerWindow.IsNegative() {
			return fmt.Errorf("asset %q max_outflow_per_window must be non-negative", a.Denom)
		}
		if a.OutflowWindowBlocks == 0 {
			return fmt.Errorf("asset %q outflow_window_blocks must be > 0", a.Denom)
		}
		if a.MaxPerBlockMint.IsNegative() {
			return fmt.Errorf("asset %q max_per_block_mint must be non-negative", a.Denom)
		}
	}
	return nil
}

func (gs GenesisState) Validate() error {
	return gs.Params.Validate()
}
