/-!
  Zabra L1 — Verified Canonical NFT / Digital Object Spec (Lean 4)

  Proves 4 zero-`sorry` theorems:
  1. `mint_unique_and_bounded`
  2. `transfer_preserves_supply_and_requires_owner`
  3. `burn_decreases_supply_and_requires_owner`
  4. `mint_then_burn_roundtrip`
-/

namespace Zabra.Nft

structure CollectionState where
  minter       : Nat
  totalMinted  : Nat
  activeSupply : Nat
  maxSupply    : Nat -- 0 = uncapped
  mintLocked   : Bool
deriving Repr, DecidableEq

def mintNft (s : CollectionState) (sender : Nat) (existsToken : Bool) : Option CollectionState :=
  if sender ≠ s.minter then none
  else if s.mintLocked then none
  else if existsToken then none
  else if s.maxSupply > 0 ∧ s.totalMinted + 1 > s.maxSupply then none
  else some { s with totalMinted := s.totalMinted + 1, activeSupply := s.activeSupply + 1 }

def transferNft (sender owner recipient : Nat) : Option Nat :=
  if sender ≠ owner then none
  else if owner = recipient then none
  else some recipient

def burnNft (s : CollectionState) (sender owner : Nat) : Option CollectionState :=
  if sender ≠ owner then none
  else if s.activeSupply = 0 then none
  else some { s with activeSupply := s.activeSupply - 1 }

/-- Theorem 1: Mint requires minter, unlocked collection, unique ID, and respects maxSupply. -/
theorem mint_unique_and_bounded
    (s s' : CollectionState) (sender : Nat) (existsToken : Bool)
    (hres : mintNft s sender existsToken = some s') :
    sender = s.minter ∧
    s.mintLocked = false ∧
    existsToken = false ∧
    (s.maxSupply > 0 → s'.totalMinted ≤ s.maxSupply) ∧
    s'.activeSupply = s.activeSupply + 1 := by
  unfold mintNft at hres
  by_cases hm : sender ≠ s.minter
  · simp [hm] at hres
  · by_cases hl : s.mintLocked = true
    · simp [hm, hl] at hres
    · by_cases he : existsToken = true
      · simp [hm, hl, he] at hres
      · by_cases hc : s.maxSupply > 0 ∧ s.totalMinted + 1 > s.maxSupply
        · simp [hm, hl, he, hc] at hres
        · simp only [hm, hl, he, hc, ite_false, Option.some.injEq, Bool.false_eq_true] at hres
          subst hres
          refine ⟨Classical.not_not.mp hm, ?_, ?_, ?_, rfl⟩
          · cases h : s.mintLocked <;> simp_all
          · cases h : existsToken <;> simp_all
          · intro hpos
            dsimp only
            omega

/-- Theorem 2: Transfer strictly requires current owner and rejects self-transfer. -/
theorem transfer_preserves_supply_and_requires_owner
    (sender owner recipient newOwner : Nat)
    (hres : transferNft sender owner recipient = some newOwner) :
    sender = owner ∧ newOwner = recipient ∧ owner ≠ recipient := by
  unfold transferNft at hres
  by_cases ho : sender ≠ owner
  · simp [ho] at hres
  · by_cases hs : owner = recipient
    · simp [hs] at hres
    · simp only [ho, hs, ite_false, Option.some.injEq] at hres
      exact ⟨Classical.not_not.mp ho, hres.symm, hs⟩

/-- Theorem 3: Burn strictly requires current owner and decrements activeSupply by 1. -/
theorem burn_decreases_supply_and_requires_owner
    (s s' : CollectionState) (sender owner : Nat)
    (hres : burnNft s sender owner = some s') :
    sender = owner ∧ s'.activeSupply + 1 = s.activeSupply ∧ s'.totalMinted = s.totalMinted := by
  unfold burnNft at hres
  by_cases ho : sender ≠ owner
  · simp [ho] at hres
  · by_cases hz : s.activeSupply = 0
    · simp [ho, hz] at hres
    · simp only [ho, hz, ite_false, Option.some.injEq] at hres
      subst hres
      exact ⟨Classical.not_not.mp ho, by dsimp only; omega, rfl⟩

/-- Theorem 4: Mint followed by burn leaves activeSupply unchanged. -/
theorem mint_then_burn_roundtrip
    (s s1 s2 : CollectionState) (owner : Nat)
    (hm : mintNft s s.minter false = some s1)
    (hb : burnNft s1 owner owner = some s2) :
    s2.activeSupply = s.activeSupply := by
  have h1 := mint_unique_and_bounded s s1 s.minter false hm
  have h2 := burn_decreases_supply_and_requires_owner s1 s2 owner owner hb
  omega

end Zabra.Nft
