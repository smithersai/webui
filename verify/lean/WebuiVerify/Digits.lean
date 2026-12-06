/-
Decimal parsing shared by `parseIndex` (src/route.ts) and `parseEdge`
(src/security.ts). Strings are modelled as lists of UTF-16 code units (`Nat`),
which is exactly what `String.prototype.charCodeAt` exposes to the TypeScript.
-/
namespace WebuiVerify.Digits

/-- `d >= 0 && d <= 9` for `d = c - 48`: the code unit is an ASCII digit. -/
def isDigit (c : Nat) : Bool := decide (48 ≤ c ∧ c ≤ 57)

/-- The loop `n = n * 10 + d`, rejecting at the first non-digit. -/
def digitsValue : List Nat → Nat → Option Nat
  | [], acc => some acc
  | c :: cs, acc => if isDigit c = true then digitsValue cs (acc * 10 + (c - 48)) else none

theorem digitsValue_all_digits : ∀ (s : List Nat) (acc n : Nat),
    digitsValue s acc = some n → ∀ c, c ∈ s → isDigit c = true
  | [], _, _, _, c, hc => by simp at hc
  | d :: ds, acc, n, h, c, hc => by
      by_cases hd : isDigit d = true
      · simp [digitsValue, hd] at h
        rcases List.mem_cons.mp hc with rfl | hc
        · exact hd
        · exact digitsValue_all_digits ds _ n h c hc
      · simp [digitsValue, hd] at h

/-- The accumulated value is bounded by the digit count: no overflow, no precision loss. -/
theorem digitsValue_bound : ∀ (s : List Nat) (acc n : Nat),
    digitsValue s acc = some n → n < (acc + 1) * 10 ^ s.length
  | [], acc, n, h => by
      simp [digitsValue] at h
      simp
      omega
  | d :: ds, acc, n, h => by
      by_cases hd : isDigit d = true
      · simp [digitsValue, hd] at h
        have ih := digitsValue_bound ds _ n h
        have hd' : 48 ≤ d ∧ d ≤ 57 := by simpa [isDigit] using hd
        have step : acc * 10 + (d - 48) + 1 ≤ (acc + 1) * 10 := by omega
        have mono := Nat.mul_le_mul_right (10 ^ ds.length) step
        have e : (acc + 1) * 10 * 10 ^ ds.length = (acc + 1) * 10 ^ (d :: ds).length := by
          rw [List.length_cons, Nat.pow_succ, Nat.mul_assoc, Nat.mul_comm 10]
        calc n < (acc * 10 + (d - 48) + 1) * 10 ^ ds.length := ih
          _ ≤ (acc + 1) * 10 * 10 ^ ds.length := mono
          _ = (acc + 1) * 10 ^ (d :: ds).length := e
      · simp [digitsValue, hd] at h

/-- Parsing never yields less than the starting accumulator would allow: values are monotone in `acc`. -/
theorem digitsValue_ge : ∀ (s : List Nat) (acc n : Nat), digitsValue s acc = some n → acc ≤ n
  | [], acc, n, h => by
      simp [digitsValue] at h
      omega
  | d :: ds, acc, n, h => by
      by_cases hd : isDigit d = true
      · simp [digitsValue, hd] at h
        have ih := digitsValue_ge ds _ n h
        omega
      · simp [digitsValue, hd] at h

theorem digitsValue_example : digitsValue [49, 49, 48, 48] 0 = some 1100 := by decide

theorem digitsValue_rejects_example : digitsValue [49, 101, 51] 0 = none := by decide

end WebuiVerify.Digits
