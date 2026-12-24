/-!
  Zabra L1 — Verified Constant-Product AMM Spec (Lean 4)

  Proves 4 zero-`sorry` theorems mirroring `programs/zabra-amm/core/src/lib.rs`:
  1. `swap_preserves_k_invariant`
  2. `swap_output_strictly_bounded`
  3. `remove_liquidity_conserves_solvency`
  4. `protocol_fee_never_exceeds_input`
-/

namespace Zabra.Amm

def bpsBase : Nat := 10000

structure SwapResult where
  amountOut     : Nat
  protocolFee   : Nat
  netIn         : Nat
  newReserveIn  : Nat
  newReserveOut : Nat
deriving Repr, DecidableEq

def computeSwap (reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut : Nat) :
    Option SwapResult :=
  if reserveIn = 0 ∨ reserveOut = 0 ∨ amountIn = 0 then none
  else if lpFeeBps > 100 ∨ protocolFeeBps > 50 then none
  else
    let protocolFee := (amountIn * protocolFeeBps) / bpsBase
    let netIn := amountIn - protocolFee
    let effectiveIn := (netIn * (bpsBase - lpFeeBps)) / bpsBase
    if netIn = 0 ∨ effectiveIn = 0 then none
    else
      let denom := reserveIn + effectiveIn
      let amountOut := (reserveOut * effectiveIn) / denom
      if amountOut = 0 ∨ amountOut ≥ reserveOut ∨ amountOut < minOut then none
      else
        some {
          amountOut     := amountOut
          protocolFee   := protocolFee
          netIn         := netIn
          newReserveIn  := reserveIn + netIn
          newReserveOut := reserveOut - amountOut
        }

def removeLiquidity (reserveA reserveB totalShares shares : Nat) :
    Option (Nat × Nat × Nat) :=
  if reserveA = 0 ∨ reserveB = 0 ∨ totalShares = 0 then none
  else if shares = 0 ∨ shares > totalShares then none
  else
    let outA := (shares * reserveA) / totalShares
    let outB := (shares * reserveB) / totalShares
    some (outA, outB, totalShares - shares)

/-- Helper unfolding `computeSwap = some res` cleanly without nested `dsimp` pitfalls. -/
private theorem computeSwap_some_spec
    {reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut : Nat} {res : SwapResult}
    (hres : computeSwap reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut = some res) :
    protocolFeeBps ≤ 50 ∧
    lpFeeBps ≤ 100 ∧
    let protocolFee := (amountIn * protocolFeeBps) / bpsBase
    let netIn := amountIn - protocolFee
    let effIn := (netIn * (bpsBase - lpFeeBps)) / bpsBase
    let out := (reserveOut * effIn) / (reserveIn + effIn)
    0 < out ∧ out < reserveOut ∧ out ≥ minOut ∧
    res = {
      amountOut     := out
      protocolFee   := protocolFee
      netIn         := netIn
      newReserveIn  := reserveIn + netIn
      newReserveOut := reserveOut - out
    } := by
  unfold computeSwap at hres
  by_cases h1 : reserveIn = 0 ∨ reserveOut = 0 ∨ amountIn = 0
  · simp [h1] at hres
  by_cases h2 : lpFeeBps > 100 ∨ protocolFeeBps > 50
  · simp [h1, h2] at hres
  simp only [h1, h2, ite_false] at hres
  let protocolFee := (amountIn * protocolFeeBps) / bpsBase
  let netIn := amountIn - protocolFee
  let effIn := (netIn * (bpsBase - lpFeeBps)) / bpsBase
  let out := (reserveOut * effIn) / (reserveIn + effIn)
  change (if netIn = 0 ∨ effIn = 0 then none
          else if out = 0 ∨ out ≥ reserveOut ∨ out < minOut then none
          else some {
            amountOut     := out
            protocolFee   := protocolFee
            netIn         := netIn
            newReserveIn  := reserveIn + netIn
            newReserveOut := reserveOut - out
          }) = some res at hres
  by_cases h3 : netIn = 0 ∨ effIn = 0
  · simp [h3] at hres
  simp only [h3, ite_false] at hres
  by_cases h4 : out = 0 ∨ out ≥ reserveOut ∨ out < minOut
  · simp [h4] at hres
  simp only [h4, ite_false, Option.some.injEq] at hres
  refine ⟨by omega, by omega, ?_, ?_, ?_, hres.symm⟩
  · change 0 < out; omega
  · change out < reserveOut; omega
  · change out ≥ minOut; omega

/-- Theorem 1: Constant-product invariant `k_after >= k_before` holds on every swap. -/
theorem swap_preserves_k_invariant
    (reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut : Nat) (res : SwapResult)
    (hres : computeSwap reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut = some res) :
    res.newReserveIn * res.newReserveOut ≥ reserveIn * reserveOut := by
  obtain ⟨_, _, _, _, _, rfl⟩ := computeSwap_some_spec hres
  let protocolFee := (amountIn * protocolFeeBps) / bpsBase
  let netIn := amountIn - protocolFee
  let effIn := (netIn * (bpsBase - lpFeeBps)) / bpsBase
  let out := (reserveOut * effIn) / (reserveIn + effIn)
  change (reserveIn + netIn) * (reserveOut - out) ≥ reserveIn * reserveOut
  have heff_le_net : effIn ≤ netIn := by
    have h1 : netIn * (bpsBase - lpFeeBps) ≤ netIn * bpsBase :=
      Nat.mul_le_mul_left netIn (Nat.sub_le bpsBase lpFeeBps)
    have h2 : (netIn * (bpsBase - lpFeeBps)) / bpsBase ≤ (netIn * bpsBase) / bpsBase :=
      Nat.div_le_div_right h1
    rw [Nat.mul_div_cancel netIn (by decide : 0 < bpsBase)] at h2
    exact h2
  have hmul : out * (reserveIn + effIn) ≤ reserveOut * effIn :=
    Nat.div_mul_le_self (reserveOut * effIn) (reserveIn + effIn)
  have hstep1 : reserveIn * reserveOut ≤ (reserveIn + effIn) * (reserveOut - out) := by
    rw [Nat.mul_sub_left_distrib]
    have hexpand : (reserveIn + effIn) * reserveOut = reserveIn * reserveOut + reserveOut * effIn := by
      rw [Nat.add_mul, Nat.mul_comm effIn reserveOut]
    have hcomm : (reserveIn + effIn) * out = out * (reserveIn + effIn) := Nat.mul_comm _ _
    omega
  have hstep2 : (reserveIn + effIn) * (reserveOut - out) ≤ (reserveIn + netIn) * (reserveOut - out) :=
    Nat.mul_le_mul_right (reserveOut - out) (Nat.add_le_add_left heff_le_net reserveIn)
  exact Nat.le_trans hstep1 hstep2

/-- Theorem 2: Swap output is strictly positive, below reserveOut, and satisfies minOut. -/
theorem swap_output_strictly_bounded
    (reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut : Nat) (res : SwapResult)
    (hres : computeSwap reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut = some res) :
    0 < res.amountOut ∧ res.amountOut < reserveOut ∧ res.amountOut ≥ minOut := by
  obtain ⟨_, _, hpos, hlt, hmin, rfl⟩ := computeSwap_some_spec hres
  exact ⟨hpos, hlt, hmin⟩

/-- Theorem 3: Liquidity removal never drains more than pool reserves and conserves shares. -/
theorem remove_liquidity_conserves_solvency
    (reserveA reserveB totalShares shares outA outB newShares : Nat)
    (hres : removeLiquidity reserveA reserveB totalShares shares = some (outA, outB, newShares)) :
    outA ≤ reserveA ∧ outB ≤ reserveB ∧ newShares + shares = totalShares := by
  unfold removeLiquidity at hres
  by_cases h1 : reserveA = 0 ∨ reserveB = 0 ∨ totalShares = 0
  · simp [h1] at hres
  by_cases h2 : shares = 0 ∨ shares > totalShares
  · simp [h1, h2] at hres
  simp only [h1, h2, ite_false, Option.some.injEq, Prod.mk.injEq] at hres
  rcases hres with ⟨rfl, rfl, rfl⟩
  have hle : shares ≤ totalShares := by omega
  have hpos : 0 < totalShares := by omega
  refine ⟨?_, ?_, by omega⟩
  · have h1' : (shares * reserveA) / totalShares ≤ (totalShares * reserveA) / totalShares :=
      Nat.div_le_div_right (Nat.mul_le_mul_right reserveA hle)
    rw [Nat.mul_div_right reserveA hpos] at h1'
    exact h1'
  · have h1' : (shares * reserveB) / totalShares ≤ (totalShares * reserveB) / totalShares :=
      Nat.div_le_div_right (Nat.mul_le_mul_right reserveB hle)
    rw [Nat.mul_div_right reserveB hpos] at h1'
    exact h1'

/-- Theorem 4: Protocol fee never exceeds input amount and conserves `protocolFee + netIn = amountIn`. -/
theorem protocol_fee_never_exceeds_input
    (reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut : Nat) (res : SwapResult)
    (hres : computeSwap reserveIn reserveOut amountIn lpFeeBps protocolFeeBps minOut = some res) :
    res.protocolFee ≤ amountIn ∧ res.protocolFee + res.netIn = amountIn := by
  obtain ⟨hpf, _, _, _, _, rfl⟩ := computeSwap_some_spec hres
  have hle : (amountIn * protocolFeeBps) / bpsBase ≤ amountIn := by
    have h1 : amountIn * protocolFeeBps ≤ amountIn * bpsBase :=
      Nat.mul_le_mul_left amountIn (by unfold bpsBase; omega)
    have h2 : (amountIn * protocolFeeBps) / bpsBase ≤ (amountIn * bpsBase) / bpsBase :=
      Nat.div_le_div_right h1
    rw [Nat.mul_div_cancel amountIn (by decide : 0 < bpsBase)] at h2
    exact h2
  exact ⟨hle, by dsimp only; omega⟩

end Zabra.Amm
