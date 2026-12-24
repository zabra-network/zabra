package keeper

import (
	"context"
	"fmt"

	sdk "github.com/cosmos/cosmos-sdk/types"
)

// EndBlocker runs whole-network economic auditability checks at the end of
// every block for every isolated confidential asset pool:
//  1. Hard Turnstile solvency: bank_balance(confidential, denom) == total_shielded - total_unshielded
//  2. Per-block mint ceiling (when asset.TrackMintCap is true): positive global supply delta <= max_per_block_mint
//  3. Global supply conservation: genesis + cumulative_minted - cumulative_burned == live_supply
//
// Any violation marks ONLY the affected asset's audit state unhealthy, automatically
// pauses ONLY that asset's shielded pool (preserving asset isolation!), and emits a
// critical `confidential_audit_alert` event with the `denom` attribute.
func (k Keeper) EndBlocker(ctx context.Context) error {
	sdkCtx := sdk.UnwrapSDKContext(ctx)
	params, err := k.GetParams(ctx)
	if err != nil {
		return err
	}
	height := sdkCtx.BlockHeight()

	for _, asset := range params.EffectiveAssets() {
		d := asset.Denom
		ps, err := k.GetPoolStateForDenom(ctx, d)
		if err != nil {
			return err
		}
		sa, err := k.GetSupplyAuditForDenom(ctx, d)
		if err != nil {
			return err
		}

		liveSupply := k.LiveGlobalSupplyForDenom(ctx, d).Amount
		livePool := k.LivePoolBalanceForDenom(ctx, d).Amount

		if sa.LastAuditedHeight == 0 && sa.GenesisSupplyUzbr.IsZero() {
			sa.GenesisSupplyUzbr = liveSupply
			sa.LastSupplyUzbr = liveSupply
		} else {
			delta := liveSupply.Sub(sa.LastSupplyUzbr)
			if delta.IsPositive() {
				sa.CumulativeMintedUzbr = sa.CumulativeMintedUzbr.Add(delta)
				if asset.TrackMintCap && delta.GT(asset.MaxPerBlockMint) {
					sa.ConservationOk = false
					sa.LastAuditError = fmt.Sprintf("[%s] height %d mint delta %s exceeds cap %s", d, height, delta, asset.MaxPerBlockMint)
					ps.Paused = true
					ps.PauseReason = "circuit breaker: per-block mint cap exceeded"
				}
			} else if delta.IsNegative() {
				sa.CumulativeBurnedUzbr = sa.CumulativeBurnedUzbr.Add(delta.Abs())
			}
			sa.LastSupplyUzbr = liveSupply
		}

		expectedSupply := sa.GenesisSupplyUzbr.Add(sa.CumulativeMintedUzbr).Sub(sa.CumulativeBurnedUzbr)
		if !expectedSupply.Equal(liveSupply) {
			sa.ConservationOk = false
			sa.LastAuditError = fmt.Sprintf("[%s] supply conservation mismatch: expected %s, got %s", d, expectedSupply, liveSupply)
			ps.Paused = true
			ps.PauseReason = "circuit breaker: global supply conservation mismatch"
		}

		expectedPool := ps.TotalShieldedUzbr.Sub(ps.TotalUnshieldedUzbr)
		if ps.TotalUnshieldedUzbr.GT(ps.TotalShieldedUzbr) || !livePool.Equal(expectedPool) {
			sa.TurnstileOk = false
			sa.LastAuditError = fmt.Sprintf("[%s] turnstile mismatch: expected pool %s, live %s", d, expectedPool, livePool)
			ps.Paused = true
			ps.PauseReason = "circuit breaker: turnstile invariant mismatch"
		}

		sa.LastAuditedHeight = height
		if err := k.SupplyAudits.Set(ctx, d, sa); err != nil {
			return err
		}
		if err := k.PoolStates.Set(ctx, d, ps); err != nil {
			return err
		}
		if !sa.ConservationOk || !sa.TurnstileOk {
			k.emitEvent(ctx, "confidential_audit_alert",
				sdk.NewAttribute("denom", d),
				sdk.NewAttribute("height", fmt.Sprintf("%d", height)),
				sdk.NewAttribute("error", sa.LastAuditError),
			)
		}
	}
	return nil
}
