/-
Model of `tokensEqual` (src/security.ts): the session-token comparison.

`ctAcc` is the loop `diff |= a.charCodeAt(i) ^ b.charCodeAt(i)`. It runs over
every position regardless of where the first difference is; the theorems show
the final `diff === 0` test is nevertheless exact.
-/
namespace WebuiVerify.Token

theorem xor_eq_zero_iff (a b : Nat) : a ^^^ b = 0 ↔ a = b := by
  constructor
  · intro h
    apply Nat.eq_of_testBit_eq
    intro i
    have := congrArg (·.testBit i) h
    simpa using this
  · intro h
    rw [h]
    exact Nat.xor_self b

/-- The accumulator after the loop, starting from `acc`. -/
def ctAcc : Nat → List Nat → List Nat → Nat
  | acc, a :: as, b :: bs => ctAcc (acc ||| (a ^^^ b)) as bs
  | acc, _, _ => acc

/-- `tokensEqual`: a length check, then the full-length accumulator loop. -/
def tokensEqual (a b : List Nat) : Bool :=
  if a.length = b.length then decide (ctAcc 0 a b = 0) else false

theorem ctAcc_eq_zero_iff : ∀ (a b : List Nat) (acc : Nat), a.length = b.length →
    (ctAcc acc a b = 0 ↔ acc = 0 ∧ a = b)
  | [], [], acc, _ => by simp [ctAcc]
  | [], _ :: _, _, h => by simp at h
  | _ :: _, [], _, h => by simp at h
  | x :: as, y :: bs, acc, h => by
      have hl : as.length = bs.length := by simpa using h
      show ctAcc (acc ||| (x ^^^ y)) as bs = 0 ↔ acc = 0 ∧ x :: as = y :: bs
      rw [ctAcc_eq_zero_iff as bs _ hl, Nat.or_eq_zero_iff, xor_eq_zero_iff]
      constructor
      · rintro ⟨⟨h1, h2⟩, h3⟩
        exact ⟨h1, by rw [h2, h3]⟩
      · rintro ⟨h1, h2⟩
        injection h2 with h2 h3
        exact ⟨⟨h1, h2⟩, h3⟩

/-- The comparison accepts exactly the identical token. -/
theorem tokensEqual_iff (a b : List Nat) : tokensEqual a b = true ↔ a = b := by
  unfold tokensEqual
  by_cases hl : a.length = b.length
  · simp [hl, ctAcc_eq_zero_iff a b 0 hl]
  · have hne : a ≠ b := fun h => hl (by rw [h])
    simp [hl, hne]

/-- Any difference, at any position, is rejected. -/
theorem tokensEqual_false_of_ne (a b : List Nat) (h : a ≠ b) : tokensEqual a b = false := by
  cases hte : tokensEqual a b with
  | false => rfl
  | true => exact absurd ((tokensEqual_iff a b).mp hte) h

theorem tokensEqual_refl (a : List Nat) : tokensEqual a a = true :=
  (tokensEqual_iff a a).mpr rfl

/-- With 16-bit code units the accumulator stays below 2^16, so JavaScript's int32 `|` and `^` never truncate it. -/
theorem ctAcc_lt : ∀ (a b : List Nat) (acc : Nat), acc < 2 ^ 16 →
    (∀ x, x ∈ a → x < 2 ^ 16) → (∀ y, y ∈ b → y < 2 ^ 16) → ctAcc acc a b < 2 ^ 16
  | [], _, acc, h, _, _ => by simpa [ctAcc] using h
  | _ :: _, [], acc, h, _, _ => by simpa [ctAcc] using h
  | x :: as, y :: bs, acc, h, ha, hb => by
      show ctAcc (acc ||| (x ^^^ y)) as bs < 2 ^ 16
      have hx := ha x (by simp)
      have hy := hb y (by simp)
      exact ctAcc_lt as bs _ (Nat.or_lt_two_pow h (Nat.xor_lt_two_pow hx hy))
        (fun z hz => ha z (by simp [hz])) (fun z hz => hb z (by simp [hz]))

theorem tokensEqual_prefix_example : tokensEqual [97, 98, 99] [97, 98] = false := by decide

theorem tokensEqual_last_unit_example : tokensEqual [97, 98, 99] [97, 98, 100] = false := by decide

/-- Units that differ only above bit 8 (`a` vs U+0161) are still distinguished. -/
theorem tokensEqual_high_bits_example : tokensEqual [97] [353] = false := by decide

/-- Accumulation over equal-length prefixes composes with the remaining suffix. -/
theorem ctAcc_append (a b as bs : List Nat) (acc : Nat) (h : a.length = b.length) :
    ctAcc acc (a ++ as) (b ++ bs) = ctAcc (ctAcc acc a b) as bs := by
  induction a generalizing b acc with
  | nil =>
      cases b with
      | nil => rfl
      | cons y bs => simp at h
  | cons x as ih =>
      cases b with
      | nil => simp at h
      | cons y bs =>
          have htail : as.length = bs.length := by simpa using h
          simpa [ctAcc] using ih bs (acc ||| (x ^^^ y)) htail

/-- Token equality is symmetric. -/
theorem tokensEqual_symm (a b : List Nat) : tokensEqual a b = tokensEqual b a := by
  by_cases h : a = b
  · subst b
    rfl
  · have hab : tokensEqual a b = false := tokensEqual_false_of_ne a b h
    have hba : tokensEqual b a = false := tokensEqual_false_of_ne b a (Ne.symm h)
    rw [hab, hba]

end WebuiVerify.Token
