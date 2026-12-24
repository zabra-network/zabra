/-!
  Zabra L1 — Confidential Shielded Pool & Whole-Network Supply Audit Spec (Lean 4)

  Proves 5 zero-`sorry` protocol safety invariants enforced by `x/confidential`:
  1. `shield_preserves_turnstile`: Shielding public ZBR preserves `totalUnshielded <= totalShielded`.
  2. `unshield_never_violates_turnstile`: Every accepted unshield preserves `totalUnshielded <= totalShielded`.
  3. `nullifier_prevents_double_spend`: Spending a nullifier already recorded always fails.
  4. `outflow_circuit_breaker_and_pause_enforced`: Paused pool or over-window outflow always fails.
  5. `global_supply_conservation`: Valid per-block mint/burn steps preserve
     `genesis + cumulativeMinted = liveSupply + cumulativeBurned` and `mintDelta <= maxPerBlockMint`.
-/

namespace Zabra.Confidential

structure PoolState where
  totalShielded      : Nat
  totalUnshielded    : Nat
  windowUnshielded   : Nat
  windowLimit        : Nat
  windowStartHeight  : Nat
  windowLength       : Nat
  paused             : Bool
  spentNullifiers    : List Nat
deriving Repr, DecidableEq

structure SupplyAuditState where
  genesisSupply     : Nat
  cumulativeMinted  : Nat
  cumulativeBurned  : Nat
  liveSupply        : Nat
  maxPerBlockMint   : Nat
  conservationOk    : Bool
deriving Repr, DecidableEq

def TurnstileOk (s : PoolState) : Prop :=
  s.totalUnshielded ≤ s.totalShielded

def ConservationOk (a : SupplyAuditState) : Prop :=
  a.genesisSupply + a.cumulativeMinted = a.liveSupply + a.cumulativeBurned

def shield (s : PoolState) (amount : Nat) : Option PoolState :=
  if s.paused then none
  else if amount = 0 then none
  else some { s with totalShielded := s.totalShielded + amount }

def transfer (s : PoolState) (nullifier : Nat) : Option PoolState :=
  if s.paused then none
  else if s.spentNullifiers.contains nullifier then none
  else some { s with spentNullifiers := nullifier :: s.spentNullifiers }

def unshield (s : PoolState) (nullifier amount height : Nat) : Option PoolState :=
  if s.paused then none
  else if amount = 0 then none
  else if s.spentNullifiers.contains nullifier then none
  else if s.totalUnshielded + amount > s.totalShielded then none
  else
    let reset := height ≥ s.windowStartHeight + s.windowLength
    let base := if reset then 0 else s.windowUnshielded
    if base + amount > s.windowLimit then none
    else
      some { s with
        totalUnshielded   := s.totalUnshielded + amount
        windowUnshielded  := base + amount
        windowStartHeight := if reset then height else s.windowStartHeight
        spentNullifiers   := nullifier :: s.spentNullifiers }

def applyBlockSupplyDelta (a : SupplyAuditState) (minted burned : Nat) : Option SupplyAuditState :=
  if minted > a.maxPerBlockMint then none
  else if a.liveSupply + minted < burned then none
  else
    some { a with
      cumulativeMinted := a.cumulativeMinted + minted
      cumulativeBurned := a.cumulativeBurned + burned
      liveSupply       := a.liveSupply + minted - burned }

/-- Theorem 1: Shielding never violates the hard Turnstile cap. -/
theorem shield_preserves_turnstile
    (s s' : PoolState) (amount : Nat)
    (ht : TurnstileOk s)
    (hres : shield s amount = some s') :
    TurnstileOk s' := by
  unfold shield at hres
  by_cases hp : s.paused = true
  · simp [hp] at hres
  · by_cases hz : amount = 0
    · simp [hp, hz] at hres
    · simp [hp, hz] at hres
      cases hres
      unfold TurnstileOk at ht ⊢
      dsimp only
      omega

/-- Theorem 2: No accepted unshield can ever exceed cumulative shielded inflows. -/
theorem unshield_never_violates_turnstile
    (s s' : PoolState) (nf amount height : Nat)
    (hres : unshield s nf amount height = some s') :
    TurnstileOk s' := by
  unfold unshield at hres
  by_cases hp : s.paused = true
  · simp [hp] at hres
  · by_cases hz : amount = 0
    · simp [hp, hz] at hres
    · simp only [hp, hz, ite_false] at hres
      by_cases hnf : nf ∈ s.spentNullifiers
      · simp [hnf] at hres
      · simp only [show s.spentNullifiers.contains nf = false by simp [List.contains_eq_mem, hnf], Bool.false_eq_true, ite_false] at hres
        by_cases hturn : s.totalUnshielded + amount > s.totalShielded
        · simp [hturn] at hres
        · simp only [hturn, ite_false] at hres
          by_cases hcap : (if height ≥ s.windowStartHeight + s.windowLength then 0 else s.windowUnshielded) + amount > s.windowLimit
          · simp [hcap] at hres
          · simp only [hcap, ite_false, Option.some.injEq] at hres
            subst hres
            unfold TurnstileOk
            dsimp only
            omega

/-- Theorem 3: A spent nullifier can never be reused in a confidential transfer. -/
theorem nullifier_prevents_double_spend
    (s : PoolState) (nf : Nat)
    (hspent : s.spentNullifiers.contains nf = true) :
    transfer s nf = none := by
  unfold transfer
  by_cases hp : s.paused = true
  · simp [hp]
  · simp [hp, List.contains_iff_mem.mp hspent]

/-- Theorem 4: Pausing blocks every shield, transfer, and unshield; and within an
    active window, accepted unshields never exceed the rolling outflow cap. -/
theorem outflow_circuit_breaker_and_pause_enforced
    (s s' : PoolState) (nf amount height : Nat) :
    (s.paused = true → shield s amount = none ∧ transfer s nf = none ∧ unshield s nf amount height = none) ∧
    (unshield s nf amount height = some s' → s'.windowUnshielded ≤ s.windowLimit) := by
  constructor
  · intro hp
    exact ⟨by simp [shield, hp], by simp [transfer, hp], by simp [unshield, hp]⟩
  · intro hres
    unfold unshield at hres
    by_cases hp : s.paused = true
    · simp [hp] at hres
    · by_cases hz : amount = 0
      · simp [hp, hz] at hres
      · simp only [hp, hz, ite_false] at hres
        by_cases hnf : nf ∈ s.spentNullifiers
        · simp [hnf] at hres
        · simp only [show s.spentNullifiers.contains nf = false by simp [List.contains_eq_mem, hnf], Bool.false_eq_true, ite_false] at hres
          by_cases hturn : s.totalUnshielded + amount > s.totalShielded
          · simp [hturn] at hres
          · simp only [hturn, ite_false] at hres
            by_cases hcap : (if height ≥ s.windowStartHeight + s.windowLength then 0 else s.windowUnshielded) + amount > s.windowLimit
            · simp [hcap] at hres
            · simp only [hcap, ite_false, Option.some.injEq] at hres
              subst hres
              dsimp only
              omega

/-- Theorem 5: Every accepted block supply transition preserves global supply
    conservation and obeys the hard per-block mint ceiling. -/
theorem global_supply_conservation
    (a a' : SupplyAuditState) (minted burned : Nat)
    (hcons : ConservationOk a)
    (hres : applyBlockSupplyDelta a minted burned = some a') :
    ConservationOk a' ∧ minted ≤ a.maxPerBlockMint := by
  unfold applyBlockSupplyDelta at hres
  by_cases hmint : minted > a.maxPerBlockMint
  · simp [hmint] at hres
  · by_cases hnonneg : a.liveSupply + minted < burned
    · simp [hmint, hnonneg] at hres
    · simp only [hmint, hnonneg, ite_false] at hres
      cases hres
      constructor
      · unfold ConservationOk at hcons ⊢
        dsimp only
        omega
      · omega

abbrev MultiPoolState := Nat → PoolState

def updateAsset (m : MultiPoolState) (a : Nat) (ps : PoolState) : MultiPoolState :=
  fun x => if x = a then ps else m x

def multiShield (m : MultiPoolState) (a amount : Nat) : Option MultiPoolState :=
  match shield (m a) amount with
  | none => none
  | some ps' => some (updateAsset m a ps')

def multiTransfer (m : MultiPoolState) (a nf : Nat) : Option MultiPoolState :=
  match transfer (m a) nf with
  | none => none
  | some ps' => some (updateAsset m a ps')

def multiUnshield (m : MultiPoolState) (a nf amount height : Nat) : Option MultiPoolState :=
  match unshield (m a) nf amount height with
  | none => none
  | some ps' => some (updateAsset m a ps')

def multiPause (m : MultiPoolState) (a : Nat) : MultiPoolState :=
  updateAsset m a { m a with paused := true }

/-- Theorem 6: Multi-asset shielded pools are strictly isolated.
    Every operation (shield, transfer, unshield, or pause) on asset `a` leaves
    every other asset pool `b ≠ a` completely unchanged, and accepted shield /
    unshield transitions preserve `∀ x, TurnstileOk (m x)`. -/
theorem asset_pool_isolation
    (m m' : MultiPoolState) (a b nf amount height : Nat)
    (hne : b ≠ a)
    (hall : ∀ x, TurnstileOk (m x)) :
    (multiShield m a amount = some m' → m' b = m b ∧ ∀ x, TurnstileOk (m' x)) ∧
    (multiTransfer m a nf = some m' → m' b = m b) ∧
    (multiUnshield m a nf amount height = some m' → m' b = m b ∧ ∀ x, TurnstileOk (m' x)) ∧
    (multiPause m a b = m b) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro h
    unfold multiShield at h
    cases hs : shield (m a) amount with
    | none => simp [hs] at h
    | some ps' =>
      simp only [hs, Option.some.injEq] at h
      subst h
      refine ⟨by simp [updateAsset, hne], fun x => ?_⟩
      unfold updateAsset
      by_cases hx : x = a
      · subst hx
        simp only [ite_true]
        exact shield_preserves_turnstile (m x) ps' amount (hall x) hs
      · simp only [hx, ite_false]
        exact hall x
  · intro h
    unfold multiTransfer at h
    cases ht : transfer (m a) nf with
    | none => simp [ht] at h
    | some ps' =>
      simp only [ht, Option.some.injEq] at h
      subst h
      simp [updateAsset, hne]
  · intro h
    unfold multiUnshield at h
    cases hu : unshield (m a) nf amount height with
    | none => simp [hu] at h
    | some ps' =>
      simp only [hu, Option.some.injEq] at h
      subst h
      refine ⟨by simp [updateAsset, hne], fun x => ?_⟩
      unfold updateAsset
      by_cases hx : x = a
      · subst hx
        simp only [ite_true]
        exact unshield_never_violates_turnstile (m x) ps' nf amount height hu
      · simp only [hx, ite_false]
        exact hall x
  · simp [multiPause, updateAsset, hne]

end Zabra.Confidential
