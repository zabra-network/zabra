package types

import (
	"fmt"

	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"
)

func DefaultAllowedDenoms() []string {
	return []string{DefaultFeeDenom, "uusdc"}
}

func DefaultParams() Params {
	return Params{
		SettlementFeeBps: DefaultFeeBps,
		StakerShareBps:   DefaultStakerShareBps,
		TreasuryShareBps: DefaultTreasuryShareBps,
		BurnShareBps:     DefaultBurnShareBps,
		FeeDenom:         DefaultFeeDenom,
		BaseFeeBurnBps:   DefaultBaseFeeBurnBps,
		AllowedDenoms:    DefaultAllowedDenoms(),
		BuilderShareBps:  DefaultBuilderShareBps,
	}
}

func (p Params) IsAllowedDenom(denom string) bool {
	if denom == "" {
		return false
	}
	if len(p.AllowedDenoms) == 0 {
		return denom == p.FeeDenom
	}
	for _, d := range p.AllowedDenoms {
		if d == denom {
			return true
		}
	}
	return false
}

func (p Params) Validate() error {
	if p.SettlementFeeBps > MaxFeeBps {
		return ErrInvalidParams.Wrapf("settlement_fee_bps %d exceeds hard cap %d", p.SettlementFeeBps, MaxFeeBps)
	}
	if p.StakerShareBps+p.TreasuryShareBps+p.BurnShareBps != 10000 {
		return ErrInvalidParams.Wrapf("fee share bps must sum to 10000, got %d", p.StakerShareBps+p.TreasuryShareBps+p.BurnShareBps)
	}
	if p.FeeDenom == "" {
		return ErrInvalidParams.Wrap("fee_denom cannot be empty")
	}
	if p.BaseFeeBurnBps > MaxBaseFeeBurnBps {
		return ErrInvalidParams.Wrapf("base_fee_burn_bps %d exceeds hard cap %d", p.BaseFeeBurnBps, MaxBaseFeeBurnBps)
	}
	if p.BuilderShareBps > MaxBuilderShareBps {
		return ErrInvalidParams.Wrapf("builder_share_bps %d exceeds hard cap %d", p.BuilderShareBps, MaxBuilderShareBps)
	}
	if len(p.AllowedDenoms) > 0 {
		seen := make(map[string]bool, len(p.AllowedDenoms))
		hasFeeDenom := false
		for _, d := range p.AllowedDenoms {
			if err := sdk.ValidateDenom(d); err != nil {
				return ErrInvalidParams.Wrapf("invalid allowed_denom %q: %v", d, err)
			}
			if seen[d] {
				return ErrInvalidParams.Wrapf("duplicate allowed_denom %q", d)
			}
			seen[d] = true
			if d == p.FeeDenom {
				hasFeeDenom = true
			}
		}
		if !hasFeeDenom {
			return ErrInvalidParams.Wrapf("allowed_denoms must include fee_denom %q", p.FeeDenom)
		}
	}
	return nil
}

// ComputeFeeSplit calculates the exact integer split conserving every base unit:
// netRecipient + staker + treasury + burn == amount.
func (p Params) ComputeFeeSplit(amount math.Int) (netRecipient, fee, staker, treasury, burn math.Int) {
	bpsBase := math.NewInt(10000)
	fee = amount.Mul(math.NewInt(int64(p.SettlementFeeBps))).Quo(bpsBase)
	netRecipient = amount.Sub(fee)
	staker = fee.Mul(math.NewInt(int64(p.StakerShareBps))).Quo(bpsBase)
	treasury = fee.Mul(math.NewInt(int64(p.TreasuryShareBps))).Quo(bpsBase)
	burn = fee.Sub(staker).Sub(treasury)
	return netRecipient, fee, staker, treasury, burn
}

// ComputeFeeSplitWithBuilder carves out the perpetual payment residual share for
// an active registered builder_id first, then splits the remaining fee among
// stakers, treasury, and burn/buyback. Strictly conserves every base unit:
// netRecipient + builderFee + staker + treasury + burn == amount.
func (p Params) ComputeFeeSplitWithBuilder(amount math.Int, hasRegisteredBuilder bool) (netRecipient, fee, builderFee, staker, treasury, burn math.Int) {
	bpsBase := math.NewInt(10000)
	fee = amount.Mul(math.NewInt(int64(p.SettlementFeeBps))).Quo(bpsBase)
	netRecipient = amount.Sub(fee)
	builderFee = math.ZeroInt()
	if hasRegisteredBuilder && p.BuilderShareBps > 0 {
		builderFee = fee.Mul(math.NewInt(int64(p.BuilderShareBps))).Quo(bpsBase)
	}
	remaining := fee.Sub(builderFee)
	staker = remaining.Mul(math.NewInt(int64(p.StakerShareBps))).Quo(bpsBase)
	treasury = remaining.Mul(math.NewInt(int64(p.TreasuryShareBps))).Quo(bpsBase)
	burn = remaining.Sub(staker).Sub(treasury)
	return netRecipient, fee, builderFee, staker, treasury, burn
}

func DefaultStats() Stats {
	return Stats{
		TotalVolumeUzbr: math.ZeroInt(),
		TotalFeesUzbr:   math.ZeroInt(),
		TotalBurnedUzbr: math.ZeroInt(),
		TotalReceipts:   0,
	}
}

func DefaultDenomStats(denom string) DenomStats {
	return DenomStats{
		Denom:              denom,
		TotalVolume:        math.ZeroInt(),
		TotalFees:          math.ZeroInt(),
		TotalStakerFees:    math.ZeroInt(),
		TotalTreasuryFees:  math.ZeroInt(),
		TotalBurned:        math.ZeroInt(),
		TotalBuybackRouted: math.ZeroInt(),
		TotalReceipts:      0,
	}
}

// ValidateBuilderID allows an empty builder_id (unattributed) or a lowercase
// identifier up to MaxBuilderIDLen bytes matching [a-z0-9._-].
func ValidateBuilderID(id string) error {
	if id == "" {
		return nil
	}
	if len(id) > MaxBuilderIDLen {
		return ErrInvalidBuilderID.Wrapf("length %d exceeds max %d", len(id), MaxBuilderIDLen)
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		ok := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-'
		if !ok {
			return ErrInvalidBuilderID.Wrapf("disallowed byte %q at index %d (allowed: a-z, 0-9, ., _, -)", c, i)
		}
	}
	return nil
}

func DefaultBuilderStats(builderID, denom string) BuilderStats {
	return BuilderStats{
		BuilderId:        builderID,
		Denom:            denom,
		TotalVolume:      math.ZeroInt(),
		TotalFees:        math.ZeroInt(),
		TotalReceipts:    0,
		TotalBuilderFees: math.ZeroInt(),
	}
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		Params:        DefaultParams(),
		NextReceiptId: 1,
		NextEscrowId:  1,
		Receipts:      []Receipt{},
		Escrows:       []Escrow{},
		Stats:         DefaultStats(),
		DenomStats:    []DenomStats{},
		BuilderStats:  []BuilderStats{},
		Builders:      []Builder{},
	}
}

func (gs GenesisState) Validate() error {
	if err := gs.Params.Validate(); err != nil {
		return err
	}
	if gs.NextReceiptId == 0 || gs.NextEscrowId == 0 {
		return fmt.Errorf("next_receipt_id and next_escrow_id must be >= 1")
	}
	return nil
}
