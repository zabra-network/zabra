package types

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"
)

const (
	DefaultCreationFeeUzbr int64  = 1_000_000 // 1 ZBR
	DefaultFeeDenom        string = "uzbr"
	DefaultMaxSubdenomLen  uint32 = 32
)

var subdenomRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,31}$`)

// BankKeeper defines the minimal x/bank methods required by x/tokenfactory.
type BankKeeper interface {
	SendCoins(ctx context.Context, fromAddr, toAddr sdk.AccAddress, amt sdk.Coins) error
	SendCoinsFromAccountToModule(ctx context.Context, senderAddr sdk.AccAddress, recipientModule string, amt sdk.Coins) error
	SendCoinsFromModuleToAccount(ctx context.Context, senderModule string, recipientAddr sdk.AccAddress, amt sdk.Coins) error
	SendCoinsFromModuleToModule(ctx context.Context, senderModule, recipientModule string, amt sdk.Coins) error
	MintCoins(ctx context.Context, moduleName string, amt sdk.Coins) error
	BurnCoins(ctx context.Context, moduleName string, amt sdk.Coins) error
}

// GetTokenDenom returns the canonical native x/bank denom for a creator+subdenom.
func GetTokenDenom(creator, subdenom string) string {
	return fmt.Sprintf("%s/%s/%s", DenomPrefix, creator, subdenom)
}

// ValidateSubdenom checks length and character constraints.
func ValidateSubdenom(subdenom string, maxLen uint32) error {
	if maxLen == 0 {
		maxLen = DefaultMaxSubdenomLen
	}
	if uint32(len(subdenom)) > maxLen {
		return ErrInvalidSubdenom.Wrapf("subdenom length %d exceeds max %d", len(subdenom), maxLen)
	}
	if !subdenomRe.MatchString(subdenom) {
		return ErrInvalidSubdenom.Wrapf("subdenom %q must match ^[a-z0-9][a-z0-9._-]{1,31}$", subdenom)
	}
	return nil
}

// ValidateFactoryDenom verifies denom follows factory/<bech32>/<subdenom> and is not uzbr.
func ValidateFactoryDenom(denom string) error {
	if denom == ProtectedNativeDenom {
		return ErrProtectedDenom
	}
	parts := strings.Split(denom, "/")
	if len(parts) != 3 || parts[0] != DenomPrefix {
		return ErrInvalidDenom.Wrapf("got %q", denom)
	}
	if _, err := sdk.AccAddressFromBech32(parts[1]); err != nil {
		return ErrInvalidDenom.Wrapf("invalid creator address in denom %q: %v", denom, err)
	}
	if err := ValidateSubdenom(parts[2], DefaultMaxSubdenomLen); err != nil {
		return err
	}
	return sdk.ValidateDenom(denom)
}

func DefaultParams() Params {
	return Params{
		DenomCreationFee: math.NewInt(DefaultCreationFeeUzbr),
		FeeDenom:         DefaultFeeDenom,
		FeeRecipient:     "",
		MaxSubdenomLen:   DefaultMaxSubdenomLen,
	}
}

func (p Params) Validate() error {
	if p.DenomCreationFee.IsNegative() {
		return fmt.Errorf("denom_creation_fee cannot be negative")
	}
	if p.FeeDenom == "" {
		return fmt.Errorf("fee_denom cannot be empty")
	}
	if p.FeeRecipient != "" {
		if _, err := sdk.AccAddressFromBech32(p.FeeRecipient); err != nil {
			return fmt.Errorf("invalid fee_recipient %q: %w", p.FeeRecipient, err)
		}
	}
	if p.MaxSubdenomLen == 0 || p.MaxSubdenomLen > 32 {
		return fmt.Errorf("max_subdenom_len must be in [1, 32], got %d", p.MaxSubdenomLen)
	}
	return nil
}

func DefaultGenesis() *GenesisState {
	return &GenesisState{
		Params: DefaultParams(),
		Denoms: []TokenDenom{},
	}
}

func (gs GenesisState) Validate() error {
	if err := gs.Params.Validate(); err != nil {
		return err
	}
	seen := make(map[string]bool, len(gs.Denoms))
	for _, d := range gs.Denoms {
		if err := ValidateFactoryDenom(d.Denom); err != nil {
			return err
		}
		if seen[d.Denom] {
			return ErrDenomExists.Wrap(d.Denom)
		}
		seen[d.Denom] = true
		if d.MaxSupply.IsNegative() {
			return fmt.Errorf("denom %q max_supply cannot be negative", d.Denom)
		}
		if d.TotalMinted.IsNegative() || d.TotalBurned.IsNegative() {
			return fmt.Errorf("denom %q minted/burned totals cannot be negative", d.Denom)
		}
	}
	return nil
}
