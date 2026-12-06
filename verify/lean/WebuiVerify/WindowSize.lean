import WebuiVerify.Digits

/-
Model of `parseWindowSize` / `parseEdge` (src/security.ts).

The parsed edges are the only user-supplied values that reach the browser
command line (`--window-size=W,H`). An accepted size is two bounded integers,
so the flag is digits and one comma: nothing else can ride along.
-/
namespace WebuiVerify.WindowSize

open WebuiVerify.Digits

/-- `parseEdge`: 1 to 5 digits, value within 100..16384. -/
def parseEdge (s : List Nat) : Option Nat :=
  if s.length = 0 ∨ 5 < s.length then none
  else
    match digitsValue s 0 with
    | none => none
    | some n => if n < 100 ∨ 16384 < n then none else some n

/-- Split at the first `x` (120), as `indexOf('x')` + two `slice`s do. -/
def splitAtX : List Nat → Option (List Nat × List Nat)
  | [] => none
  | c :: cs =>
    if c = 120 then some ([], cs)
    else
      match splitAtX cs with
      | none => none
      | some (a, b) => some (c :: a, b)

/-- `parseWindowSize`. -/
def parseWindowSize (s : List Nat) : Option (Nat × Nat) :=
  match splitAtX s with
  | none => none
  | some (a, b) =>
    match parseEdge a with
    | none => none
    | some w =>
      match parseEdge b with
      | none => none
      | some h => some (w, h)

theorem parseEdge_some (s : List Nat) (n : Nat) (h : parseEdge s = some n) :
    digitsValue s 0 = some n ∧ 100 ≤ n ∧ n ≤ 16384 := by
  unfold parseEdge at h
  by_cases h1 : s.length = 0 ∨ 5 < s.length
  · rw [ite_eq_left h1] at h
    cases h
  rw [ite_eq_right h1] at h
  cases hd : digitsValue s 0 with
  | none => simp [hd] at h
  | some m =>
    by_cases h2 : m < 100 ∨ 16384 < m
    · simp [hd, h2] at h
    · simp [hd, h2] at h
      subst h
      exact ⟨rfl, by omega, by omega⟩

/-- An accepted edge is within the window limits. -/
theorem parseEdge_range (s : List Nat) (n : Nat) (h : parseEdge s = some n) : 100 ≤ n ∧ n ≤ 16384 :=
  (parseEdge_some s n h).2

/-- An accepted edge is digits only. -/
theorem parseEdge_digits (s : List Nat) (n : Nat) (h : parseEdge s = some n) :
    ∀ c, c ∈ s → isDigit c = true :=
  digitsValue_all_digits s 0 n (parseEdge_some s n h).1

theorem splitAtX_spec : ∀ (s a b : List Nat), splitAtX s = some (a, b) → s = a ++ 120 :: b
  | [], a, b, h => by simp [splitAtX] at h
  | c :: cs, a, b, h => by
      by_cases hc : c = 120
      · simp [splitAtX, hc] at h
        obtain ⟨ha, hb⟩ := h
        subst ha
        subst hb
        simp [hc]
      · cases hr : splitAtX cs with
        | none => simp [splitAtX, hc, hr] at h
        | some pr =>
          obtain ⟨a', b'⟩ := pr
          simp [splitAtX, hc, hr] at h
          obtain ⟨ha, hb⟩ := h
          subst ha
          subst hb
          have ih := splitAtX_spec cs a' b' hr
          exact congrArg (List.cons c) ih

theorem parseWindowSize_some (s : List Nat) (w h : Nat) (hp : parseWindowSize s = some (w, h)) :
    ∃ a b, s = a ++ 120 :: b ∧ parseEdge a = some w ∧ parseEdge b = some h := by
  cases hs : splitAtX s with
  | none => simp [parseWindowSize, hs] at hp
  | some pr =>
    obtain ⟨a, b⟩ := pr
    cases ha : parseEdge a with
    | none => simp [parseWindowSize, hs, ha] at hp
    | some w' =>
      cases hb : parseEdge b with
      | none => simp [parseWindowSize, hs, ha, hb] at hp
      | some h' =>
        simp [parseWindowSize, hs, ha, hb] at hp
        obtain ⟨hw, hh⟩ := hp
        subst hw
        subst hh
        exact ⟨a, b, splitAtX_spec s a b hs, ha, hb⟩

/-- Both edges of an accepted size are within 100..16384. -/
theorem parseWindowSize_range (s : List Nat) (w h : Nat) (hp : parseWindowSize s = some (w, h)) :
    100 ≤ w ∧ w ≤ 16384 ∧ 100 ≤ h ∧ h ≤ 16384 := by
  obtain ⟨a, b, _, ha, hb⟩ := parseWindowSize_some s w h hp
  have r1 := parseEdge_range a w ha
  have r2 := parseEdge_range b h hb
  exact ⟨r1.1, r1.2, r2.1, r2.2⟩

/-- An accepted size is digits around a single `x`: no space, comma, dash, or second flag. -/
theorem parseWindowSize_alphabet (s : List Nat) (w h : Nat) (hp : parseWindowSize s = some (w, h)) :
    ∀ c, c ∈ s → isDigit c = true ∨ c = 120 := by
  obtain ⟨a, b, hs, ha, hb⟩ := parseWindowSize_some s w h hp
  intro c hc
  rw [hs] at hc
  rcases List.mem_append.mp hc with hc | hc
  · exact Or.inl (parseEdge_digits a w ha c hc)
  · rcases List.mem_cons.mp hc with hc | hc
    · exact Or.inr hc
    · exact Or.inl (parseEdge_digits b h hb c hc)

/-- `1100x800` parses. -/
theorem parseWindowSize_example :
    parseWindowSize [49, 49, 48, 48, 120, 56, 48, 48] = some (1100, 800) := by decide

/-- `99x800`, `800x`, `800x600 ` (trailing space), and `800,600` are refused. -/
theorem parseWindowSize_reject_examples :
    parseWindowSize [57, 57, 120, 56, 48, 48] = none ∧
    parseWindowSize [56, 48, 48, 120] = none ∧
    parseWindowSize [56, 48, 48, 120, 54, 48, 48, 32] = none ∧
    parseWindowSize [56, 48, 48, 44, 54, 48, 48] = none := by decide

end WebuiVerify.WindowSize
