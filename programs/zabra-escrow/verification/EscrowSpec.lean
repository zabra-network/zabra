/-
  Zabra L1 — Lean 4 Formal Specification & Machine-Checked Proofs
  Mirrors: `programs/zabra-escrow/core/src/lib.rs` (zabra-escrow-core)

  All theorems below are complete with zero `sorry` placeholders and depend
  only on Lean 4's core standard library (`omega` / `simp` / `cases`).
-/

namespace Zabra.Escrow

abbrev BPS_BASE : Nat := 10000
abbrev MAX_FEE_BPS : Nat := 500

/-- Models the injective 256-bit canonical `AccountId([u8; 32])` identifier. -/
abbrev AccountId := Nat

structure FeeParams where
  settlementFeeBps : Nat
  stakerShareBps   : Nat
  treasuryShareBps : Nat
  burnShareBps     : Nat
deriving Repr, DecidableEq

def FeeParams.valid (p : FeeParams) : Bool :=
  p.settlementFeeBps ≤ MAX_FEE_BPS &&
  p.stakerShareBps + p.treasuryShareBps + p.burnShareBps == BPS_BASE

structure FeeSplit where
  netRecipient : Nat
  fee          : Nat
  staker       : Nat
  treasury     : Nat
  burn         : Nat
deriving Repr, DecidableEq

inductive EscrowStatus where
  | Open
  | Released
  | Refunded
deriving Repr, DecidableEq

structure EscrowState where
  payer      : AccountId
  recipient  : AccountId
  arbiter    : Option AccountId
  amountUzbr : Nat
  status     : EscrowStatus
  feeParams  : FeeParams
deriving Repr, DecidableEq

structure TxContext where
  sender : AccountId
deriving Repr, DecidableEq

inductive EscrowMsg where
  | Release
  | Refund
deriving Repr, DecidableEq

inductive Effect where
  | PayRecipient (amount : Nat)
  | PayStakers   (amount : Nat)
  | PayTreasury  (amount : Nat)
  | Burn         (amount : Nat)
  | RefundPayer  (amount : Nat)
deriving Repr, DecidableEq

inductive EscrowError where
  | InvalidAmount
  | InvalidFeeParams
  | NotOpen
  | Unauthorized
deriving Repr, DecidableEq

def computeFeeSplit (amount : Nat) (p : FeeParams) : Except EscrowError FeeSplit :=
  if _h1 : p.settlementFeeBps ≤ MAX_FEE_BPS ∧ p.stakerShareBps + p.treasuryShareBps + p.burnShareBps = BPS_BASE then
    if _h2 : amount = 0 then
      .error .InvalidAmount
    else
      let fee := (amount * p.settlementFeeBps) / BPS_BASE
      let net := amount - fee
      let staker := (fee * p.stakerShareBps) / BPS_BASE
      let treasury := (fee * p.treasuryShareBps) / BPS_BASE
      let burn := fee - staker - treasury
      .ok { netRecipient := net, fee := fee, staker := staker, treasury := treasury, burn := burn }
  else
    .error .InvalidFeeParams

def isArbiter (arbiter : Option AccountId) (sender : AccountId) : Bool :=
  match arbiter with
  | some a => sender == a
  | none   => false

def transition (s : EscrowState) (ctx : TxContext) (msg : EscrowMsg) :
    Except EscrowError (EscrowState × List Effect) :=
  if s.status ≠ .Open then
    .error .NotOpen
  else
    match msg with
    | .Release =>
      if ctx.sender ≠ s.payer ∧ isArbiter s.arbiter ctx.sender = false then
        .error .Unauthorized
      else
        match computeFeeSplit s.amountUzbr s.feeParams with
        | .error e => .error e
        | .ok sp =>
          .ok ({ s with status := .Released },
               [.PayRecipient sp.netRecipient, .PayStakers sp.staker, .PayTreasury sp.treasury, .Burn sp.burn])
    | .Refund =>
      if ctx.sender ≠ s.recipient ∧ isArbiter s.arbiter ctx.sender = false then
        .error .Unauthorized
      else
        .ok ({ s with status := .Refunded }, [.RefundPayer s.amountUzbr])

/-- Helper: integer fee never exceeds principal when `feeBps ≤ 10000`. -/
private theorem fee_le_amount (amount feeBps : Nat) (h : feeBps ≤ BPS_BASE) :
    (amount * feeBps) / BPS_BASE ≤ amount := by
  apply Nat.div_le_of_le_mul
  calc
    amount * feeBps ≤ amount * BPS_BASE := Nat.mul_le_mul_left amount h
    _ = BPS_BASE * amount := Nat.mul_comm amount BPS_BASE

/-- Helper: `a / k + b / k ≤ (a + b) / k` for `k > 0`. -/
private theorem div_add_div_le (a b k : Nat) (hk : 0 < k) :
    a / k + b / k ≤ (a + b) / k := by
  rw [Nat.le_div_iff_mul_le hk, Nat.add_mul]
  exact Nat.add_le_add (Nat.div_mul_le_self a k) (Nat.div_mul_le_self b k)

/-- Helper: `staker + treasury ≤ fee` when `stakerBps + treasuryBps ≤ 10000`. -/
private theorem shares_le_fee (fee stakerBps treasuryBps : Nat) (h : stakerBps + treasuryBps ≤ BPS_BASE) :
    (fee * stakerBps) / BPS_BASE + (fee * treasuryBps) / BPS_BASE ≤ fee := by
  have h1 := div_add_div_le (fee * stakerBps) (fee * treasuryBps) BPS_BASE (by decide)
  rw [← Nat.mul_add] at h1
  exact Nat.le_trans h1 (fee_le_amount fee (stakerBps + treasuryBps) h)

/--
  Theorem 1 (Value Conservation):
  For every valid `FeeParams` and every `amount > 0`, the exact integer split
  returned by `computeFeeSplit` strictly conserves every `uzbr`:
  `netRecipient + staker + treasury + burn = amount`.
-/
theorem fee_split_conserves_value
    (amount : Nat) (p : FeeParams) (sp : FeeSplit)
    (hres : computeFeeSplit amount p = .ok sp) :
    sp.netRecipient + sp.staker + sp.treasury + sp.burn = amount := by
  unfold computeFeeSplit at hres
  split at hres
  · rename_i hvalid
    split at hres
    · cases hres
    · cases hres
      have hfee_le : (amount * p.settlementFeeBps) / BPS_BASE ≤ amount :=
        fee_le_amount amount p.settlementFeeBps (by unfold MAX_FEE_BPS BPS_BASE at *; omega)
      have hsh_le :
          ((amount * p.settlementFeeBps) / BPS_BASE * p.stakerShareBps) / BPS_BASE +
          ((amount * p.settlementFeeBps) / BPS_BASE * p.treasuryShareBps) / BPS_BASE
          ≤ (amount * p.settlementFeeBps) / BPS_BASE :=
        shares_le_fee _ p.stakerShareBps p.treasuryShareBps (by omega)
      dsimp only
      omega
  · cases hres

/--
  Theorem 2 (Release Authorization):
  No caller other than `payer` or the designated `arbiter` can release funds.
-/
theorem release_requires_authorization
    (s : EscrowState) (ctx : TxContext)
    (hopen : s.status = .Open)
    (hnot_payer : ctx.sender ≠ s.payer)
    (hnot_arbiter : isArbiter s.arbiter ctx.sender = false) :
    transition s ctx .Release = .error .Unauthorized := by
  unfold transition
  simp [hopen, hnot_payer, hnot_arbiter]

/--
  Theorem 3 (Refund Authorization):
  No caller other than `recipient` or the designated `arbiter` can refund funds.
-/
theorem refund_requires_authorization
    (s : EscrowState) (ctx : TxContext)
    (hopen : s.status = .Open)
    (hnot_rcpt : ctx.sender ≠ s.recipient)
    (hnot_arbiter : isArbiter s.arbiter ctx.sender = false) :
    transition s ctx .Refund = .error .Unauthorized := by
  unfold transition
  simp [hopen, hnot_rcpt, hnot_arbiter]

/--
  Theorem 4 (Terminal State Immutability — No Double Payout or Refund):
  Once an escrow reaches `Released` or `Refunded`, every subsequent message
  is deterministically rejected with `EscrowError.NotOpen`.
-/
theorem terminal_states_immutable
    (s : EscrowState) (ctx : TxContext) (msg : EscrowMsg)
    (hterm : s.status = .Released ∨ s.status = .Refunded) :
    transition s ctx msg = .error .NotOpen := by
  unfold transition
  cases hterm with
  | inl h => simp [h]
  | inr h => simp [h]

end Zabra.Escrow
