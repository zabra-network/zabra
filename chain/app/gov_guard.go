package app

import (
	"fmt"
	"time"

	"cosmossdk.io/errors"
	"cosmossdk.io/math"
	sdk "github.com/cosmos/cosmos-sdk/types"
	sdkerrors "github.com/cosmos/cosmos-sdk/types/errors"
	"github.com/cosmos/cosmos-sdk/x/authz"
	govv1 "github.com/cosmos/cosmos-sdk/x/gov/types/v1"
	minttypes "github.com/cosmos/cosmos-sdk/x/mint/types"
	upgradetypes "github.com/cosmos/cosmos-sdk/x/upgrade/types"

	issuertypes "github.com/zabra-network/zabra/chain/x/issuer/types"
)

const maxAuthzUnwrapDepth = 4

// GovGuardConfig defines constitutional safety bounds enforced on governance
// proposals at transaction admission time (before entering the voting queue).
type GovGuardConfig struct {
	MinQuorum              math.LegacyDec
	MaxQuorum              math.LegacyDec
	MinThreshold           math.LegacyDec
	MinExpeditedThreshold  math.LegacyDec
	MinVetoThreshold       math.LegacyDec
	MaxVetoThreshold       math.LegacyDec
	MinVotingPeriod        time.Duration
	MinDepositUzbr         math.Int
	MaxInflationCap        math.LegacyDec
	MaxInflationRateChange math.LegacyDec
	MinUpgradeDelayBlocks  int64
}

// DefaultGovGuardConfig returns Zabra's constitutional protective bounds.
func DefaultGovGuardConfig() GovGuardConfig {
	return GovGuardConfig{
		MinQuorum:              math.LegacyMustNewDecFromStr("0.25"),
		MaxQuorum:              math.LegacyMustNewDecFromStr("0.67"),
		MinThreshold:           math.LegacyMustNewDecFromStr("0.50"),
		MinExpeditedThreshold:  math.LegacyMustNewDecFromStr("0.667"),
		MinVetoThreshold:       math.LegacyMustNewDecFromStr("0.20"),
		MaxVetoThreshold:       math.LegacyMustNewDecFromStr("0.334"),
		MinVotingPeriod:        60 * time.Second,
		MinDepositUzbr:         math.NewInt(1_000_000), // 1 ZBR constitutional floor
		MaxInflationCap:        math.LegacyMustNewDecFromStr("0.10"),
		MaxInflationRateChange: math.LegacyMustNewDecFromStr("0.13"),
		MinUpgradeDelayBlocks:  10,
	}
}

// GovernanceGuardDecorator rejects unsafe governance proposals — including
// those nested inside authz.MsgExec — before they can enter the voting queue.
type GovernanceGuardDecorator struct {
	cfg GovGuardConfig
}

func NewGovernanceGuardDecorator(cfg GovGuardConfig) GovernanceGuardDecorator {
	return GovernanceGuardDecorator{cfg: cfg}
}

func (d GovernanceGuardDecorator) AnteHandle(ctx sdk.Context, tx sdk.Tx, simulate bool, next sdk.AnteHandler) (sdk.Context, error) {
	if err := d.checkMsgs(ctx, tx.GetMsgs(), 0); err != nil {
		return ctx, err
	}
	return next(ctx, tx, simulate)
}

func (d GovernanceGuardDecorator) checkMsgs(ctx sdk.Context, msgs []sdk.Msg, depth int) error {
	if depth > maxAuthzUnwrapDepth {
		return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard: max authz nesting depth (%d) exceeded", maxAuthzUnwrapDepth)
	}
	for _, msg := range msgs {
		switch m := msg.(type) {
		case *authz.MsgExec:
			inner, err := m.GetMessages()
			if err != nil {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard: failed to unpack authz.MsgExec: %v", err)
			}
			if err := d.checkMsgs(ctx, inner, depth+1); err != nil {
				return err
			}
		case *govv1.MsgSubmitProposal:
			propMsgs, err := m.GetMsgs()
			if err != nil {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard: failed to unpack proposal messages: %v", err)
			}
			if err := d.checkProposalMsgs(ctx, propMsgs); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d GovernanceGuardDecorator) checkProposalMsgs(ctx sdk.Context, msgs []sdk.Msg) error {
	for _, msg := range msgs {
		switch m := msg.(type) {
		case *govv1.MsgUpdateParams:
			if err := d.validateGovParams(m.Params); err != nil {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard rejected gov.MsgUpdateParams: %v", err)
			}
		case *minttypes.MsgUpdateParams:
			if err := d.validateMintParams(m.Params); err != nil {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard rejected mint.MsgUpdateParams: %v", err)
			}
		case *upgradetypes.MsgSoftwareUpgrade:
			if ctx.BlockHeight() > 0 && m.Plan.Height < ctx.BlockHeight()+d.cfg.MinUpgradeDelayBlocks {
				return errors.Wrapf(
					sdkerrors.ErrInvalidRequest,
					"governance guard rejected upgrade %q: plan height %d violates minimum delay (%d blocks after height %d)",
					m.Plan.Name, m.Plan.Height, d.cfg.MinUpgradeDelayBlocks, ctx.BlockHeight(),
				)
			}
		case *issuertypes.MsgRegisterAsset:
			if m.Denom == issuertypes.ProtectedNativeDenom {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard rejected issuer.MsgRegisterAsset for protected native denom %q", m.Denom)
			}
		case *issuertypes.MsgMint:
			if m.Denom == issuertypes.ProtectedNativeDenom {
				return errors.Wrapf(sdkerrors.ErrInvalidRequest, "governance guard rejected issuer.MsgMint for protected native denom %q", m.Denom)
			}
		}
	}
	return nil
}

func (d GovernanceGuardDecorator) validateGovParams(p govv1.Params) error {
	quorum, err := math.LegacyNewDecFromStr(p.Quorum)
	if err != nil {
		return fmt.Errorf("invalid quorum %q: %w", p.Quorum, err)
	}
	if quorum.LT(d.cfg.MinQuorum) || quorum.GT(d.cfg.MaxQuorum) {
		return fmt.Errorf("quorum %s outside constitutional bounds [%s, %s]", quorum, d.cfg.MinQuorum, d.cfg.MaxQuorum)
	}

	threshold, err := math.LegacyNewDecFromStr(p.Threshold)
	if err != nil {
		return fmt.Errorf("invalid threshold %q: %w", p.Threshold, err)
	}
	if threshold.LT(d.cfg.MinThreshold) {
		return fmt.Errorf("threshold %s below constitutional floor %s", threshold, d.cfg.MinThreshold)
	}

	expThreshold, err := math.LegacyNewDecFromStr(p.ExpeditedThreshold)
	if err != nil {
		return fmt.Errorf("invalid expedited_threshold %q: %w", p.ExpeditedThreshold, err)
	}
	if expThreshold.LT(d.cfg.MinExpeditedThreshold) {
		return fmt.Errorf("expedited_threshold %s below constitutional floor %s", expThreshold, d.cfg.MinExpeditedThreshold)
	}

	veto, err := math.LegacyNewDecFromStr(p.VetoThreshold)
	if err != nil {
		return fmt.Errorf("invalid veto_threshold %q: %w", p.VetoThreshold, err)
	}
	if veto.LT(d.cfg.MinVetoThreshold) || veto.GT(d.cfg.MaxVetoThreshold) {
		return fmt.Errorf("veto_threshold %s outside constitutional bounds [%s, %s]", veto, d.cfg.MinVetoThreshold, d.cfg.MaxVetoThreshold)
	}

	if p.VotingPeriod == nil || *p.VotingPeriod < d.cfg.MinVotingPeriod {
		return fmt.Errorf("voting_period %v below constitutional floor %v", p.VotingPeriod, d.cfg.MinVotingPeriod)
	}

	minDepositCoins := sdk.NewCoins(p.MinDeposit...)
	if minDepositCoins.AmountOf(DefaultBondDenom).LT(d.cfg.MinDepositUzbr) {
		return fmt.Errorf("min_deposit %s below constitutional floor %s%s", minDepositCoins, d.cfg.MinDepositUzbr, DefaultBondDenom)
	}
	return nil
}

func (d GovernanceGuardDecorator) validateMintParams(p minttypes.Params) error {
	if p.MintDenom != DefaultBondDenom {
		return fmt.Errorf("mint_denom must remain %q, got %q", DefaultBondDenom, p.MintDenom)
	}
	if p.InflationMax.GT(d.cfg.MaxInflationCap) {
		return fmt.Errorf("inflation_max %s exceeds constitutional cap %s", p.InflationMax, d.cfg.MaxInflationCap)
	}
	if p.InflationRateChange.GT(d.cfg.MaxInflationRateChange) {
		return fmt.Errorf("inflation_rate_change %s exceeds constitutional cap %s", p.InflationRateChange, d.cfg.MaxInflationRateChange)
	}
	return nil
}
