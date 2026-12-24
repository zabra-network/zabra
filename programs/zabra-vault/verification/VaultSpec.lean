/-
  Zabra L1 — Lean 4 Formal Specification & Machine-Checked Proofs
  Mirrors: `programs/zabra-vault/core/src/lib.rs` (zabra-vault-core)

  All theorems below are complete with zero `sorry` placeholders and depend
  only on Lean 4's core standard library (`omega` / `simp` / `split`).
-/

namespace Zabra.Vault

/-- Models the injective 256-bit canonical `AccountId([u8; 32])` identifier. -/
abbrev AccountId := Nat

structure VaultState where
  owner                   : AccountId
  guardian                : AccountId
  balanceUzbr             : Nat
  maxOutflowPerWindowUzbr : Nat
  windowBlocks            : Nat
  windowStartHeight       : Nat
  withdrawnInWindowUzbr   : Nat
  paused                  : Bool
deriving Repr, DecidableEq

structure TxContext where
  sender      : AccountId
  blockHeight : Nat
deriving Repr, DecidableEq

inductive VaultMsg where
  | Deposit (amount : Nat)
  | Withdraw (amount : Nat)
  | Pause
  | Unpause
deriving Repr, DecidableEq

inductive VaultEffect where
  | SendToOwner (amount : Nat)
deriving Repr, DecidableEq

inductive VaultError where
  | Paused
  | Unauthorized
  | InvalidAmount
  | InsufficientBalance
  | RateLimitExceeded
deriving Repr, DecidableEq

def transition (s : VaultState) (ctx : TxContext) (msg : VaultMsg) :
    Except VaultError (VaultState × Option VaultEffect) :=
  match msg with
  | .Pause =>
    if ctx.sender ≠ s.owner ∧ ctx.sender ≠ s.guardian then
      .error .Unauthorized
    else
      .ok ({ s with paused := true }, none)
  | .Unpause =>
    if ctx.sender ≠ s.owner then
      .error .Unauthorized
    else
      .ok ({ s with paused := false }, none)
  | .Deposit amount =>
    if amount = 0 then
      .error .InvalidAmount
    else
      .ok ({ s with balanceUzbr := s.balanceUzbr + amount }, none)
  | .Withdraw amount =>
    if s.paused = true then
      .error .Paused
    else if ctx.sender ≠ s.owner then
      .error .Unauthorized
    else if amount = 0 then
      .error .InvalidAmount
    else if amount > s.balanceUzbr then
      .error .InsufficientBalance
    else
      let elapsed := ctx.blockHeight - s.windowStartHeight
      let reset := elapsed ≥ s.windowBlocks
      let winStart := if reset then ctx.blockHeight else s.windowStartHeight
      let prevWithdrawn := if reset then 0 else s.withdrawnInWindowUzbr
      let newWithdrawn := prevWithdrawn + amount
      if newWithdrawn > s.maxOutflowPerWindowUzbr then
        .error .RateLimitExceeded
      else
        .ok ({ s with
          balanceUzbr := s.balanceUzbr - amount,
          windowStartHeight := winStart,
          withdrawnInWindowUzbr := newWithdrawn
        }, some (.SendToOwner amount))

/-- Theorem 1: A paused vault deterministically rejects every withdrawal. -/
theorem paused_blocks_all_withdrawals
    (s : VaultState) (ctx : TxContext) (amount : Nat)
    (hpaused : s.paused = true) :
    transition s ctx (.Withdraw amount) = .error .Paused := by
  unfold transition
  simp [hpaused]

/-- Theorem 2: Non-owners can never withdraw from an active vault. -/
theorem only_owner_can_withdraw
    (s : VaultState) (ctx : TxContext) (amount : Nat)
    (hactive : s.paused = false)
    (hnot_owner : ctx.sender ≠ s.owner) :
    transition s ctx (.Withdraw amount) = .error .Unauthorized := by
  unfold transition
  simp [hactive, hnot_owner]

/-- Theorem 3: Every successful withdrawal keeps cumulative window outflow within cap. -/
theorem withdraw_respects_rate_limit
    (s s' : VaultState) (ctx : TxContext) (amount : Nat) (eff : Option VaultEffect)
    (hres : transition s ctx (.Withdraw amount) = .ok (s', eff)) :
    s'.withdrawnInWindowUzbr ≤ s'.maxOutflowPerWindowUzbr := by
  unfold transition at hres
  dsimp only at hres
  split at hres
  · cases hres
  · split at hres
    · cases hres
    · split at hres
      · cases hres
      · split at hres
        · cases hres
        · split at hres <;> split at hres <;> cases hres <;> dsimp only <;> omega

/-- Theorem 4: Every successful withdrawal preserves exact solvency (`balance' + amount = balance`). -/
theorem withdraw_preserves_solvency
    (s s' : VaultState) (ctx : TxContext) (amount : Nat) (eff : Option VaultEffect)
    (hres : transition s ctx (.Withdraw amount) = .ok (s', eff)) :
    s'.balanceUzbr + amount = s.balanceUzbr ∧ eff = some (.SendToOwner amount) := by
  unfold transition at hres
  dsimp only at hres
  split at hres
  · cases hres
  · split at hres
    · cases hres
    · split at hres
      · cases hres
      · split at hres
        · cases hres
        · split at hres <;> split at hres <;> cases hres <;> dsimp only <;> exact ⟨by omega, rfl⟩

end Zabra.Vault
