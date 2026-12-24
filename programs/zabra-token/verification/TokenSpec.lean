/-!
  Zabra L1 — Verified Fungible Token Spec (Lean 4)

  Proves 4 zero-`sorry` theorems (including mandatory `PROGRAM_CATEGORY_TOKEN`
  invariants required by `x/verifier`):
  1. `supply_conservation`
  2. `transfer_requires_authorization`
  3. `mint_requires_minter_and_respects_cap`
  4. `burn_decreases_supply_safely`
-/

namespace Zabra.Token

structure TokenMeta where
  minter      : Nat
  totalSupply : Nat
  maxSupply   : Nat
deriving Repr, DecidableEq

structure TransferInput where
  fromAddr    : Nat
  toAddr      : Nat
  fromBalance : Nat
  toBalance   : Nat
  amount      : Nat
deriving Repr, DecidableEq

def transfer (sender : Nat) (inp : TransferInput) : Option (Nat × Nat) :=
  if sender ≠ inp.fromAddr then none
  else if inp.amount = 0 then none
  else if inp.fromAddr = inp.toAddr then none
  else if inp.fromBalance < inp.amount then none
  else some (inp.fromBalance - inp.amount, inp.toBalance + inp.amount)

def mint (m : TokenMeta) (sender toBal amount : Nat) : Option (TokenMeta × Nat) :=
  if sender ≠ m.minter then none
  else if amount = 0 then none
  else if m.totalSupply + amount > m.maxSupply then none
  else some ({ m with totalSupply := m.totalSupply + amount }, toBal + amount)

def burn (m : TokenMeta) (sender owner ownerBal amount : Nat) : Option (TokenMeta × Nat) :=
  if sender ≠ owner then none
  else if amount = 0 then none
  else if ownerBal < amount then none
  else if m.totalSupply < amount then none
  else some ({ m with totalSupply := m.totalSupply - amount }, ownerBal - amount)

/-- Theorem 1 (Mandatory): Every accepted transfer strictly conserves token supply. -/
theorem supply_conservation
    (sender : Nat) (inp : TransferInput) (nf nt : Nat)
    (hres : transfer sender inp = some (nf, nt)) :
    nf + nt = inp.fromBalance + inp.toBalance := by
  unfold transfer at hres
  by_cases hauth : sender ≠ inp.fromAddr
  · simp [hauth] at hres
  · by_cases hz : inp.amount = 0
    · simp [hauth, hz] at hres
    · by_cases hself : inp.fromAddr = inp.toAddr
      · simp [hz, hself] at hres
      · by_cases hbal : inp.fromBalance < inp.amount
        · simp [hauth, hz, hself, hbal] at hres
        · simp only [hauth, hz, hself, hbal, ite_false, Option.some.injEq, Prod.mk.injEq] at hres
          rcases hres with ⟨rfl, rfl⟩
          omega

/-- Theorem 2 (Mandatory): Only the source account owner can transfer funds. -/
theorem transfer_requires_authorization
    (sender : Nat) (inp : TransferInput)
    (hunauth : sender ≠ inp.fromAddr) :
    transfer sender inp = none := by
  simp [transfer, hunauth]

/-- Theorem 3: Only the minter can mint, and total supply never exceeds maxSupply. -/
theorem mint_requires_minter_and_respects_cap
    (m m' : TokenMeta) (sender toBal amount toBal' : Nat) :
    (sender ≠ m.minter → mint m sender toBal amount = none) ∧
    (mint m sender toBal amount = some (m', toBal') → m'.totalSupply ≤ m.maxSupply) := by
  constructor
  · intro h
    simp [mint, h]
  · intro hres
    unfold mint at hres
    by_cases hauth : sender ≠ m.minter
    · simp [hauth] at hres
    · by_cases hz : amount = 0
      · simp [hauth, hz] at hres
      · by_cases hcap : m.totalSupply + amount > m.maxSupply
        · simp [hauth, hz, hcap] at hres
        · simp only [hauth, hz, hcap, ite_false, Option.some.injEq, Prod.mk.injEq] at hres
          rcases hres with ⟨rfl, _⟩
          dsimp only
          omega

/-- Theorem 4: Only the token owner can burn, reducing total supply and balance equally. -/
theorem burn_decreases_supply_safely
    (m m' : TokenMeta) (sender owner ownerBal amount ownerBal' : Nat)
    (hres : burn m sender owner ownerBal amount = some (m', ownerBal')) :
    sender = owner ∧
    m'.totalSupply + amount = m.totalSupply ∧
    ownerBal' + amount = ownerBal := by
  unfold burn at hres
  by_cases hauth : sender ≠ owner
  · simp [hauth] at hres
  · by_cases hz : amount = 0
    · simp [hauth, hz] at hres
    · by_cases hb : ownerBal < amount
      · simp [hauth, hz, hb] at hres
      · by_cases hs : m.totalSupply < amount
        · simp [hauth, hz, hb, hs] at hres
        · simp only [hauth, hz, hb, hs, ite_false, Option.some.injEq, Prod.mk.injEq] at hres
          rcases hres with ⟨rfl, rfl⟩
          dsimp only
          exact ⟨Classical.not_not.mp hauth, by omega, by omega⟩

end Zabra.Token
