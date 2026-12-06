/-
Model of `escapeHtml` and `HTML_ENTITIES` (src/security.ts).

`escapeUnit` is the per-code-unit replacement the regex `/[&<>"']/g` performs;
`escape` is the whole-string result. The theorems show the output is inert in
an HTML text node or quoted attribute and that escaping loses no information.
-/
namespace WebuiVerify.Escape

/-- One code unit through `HTML_ENTITIES`: `&`, `<`, `>`, `"`, `'` become entities. -/
def escapeUnit (c : Nat) : List Nat :=
  if c = 38 then [38, 97, 109, 112, 59]
  else if c = 60 then [38, 108, 116, 59]
  else if c = 62 then [38, 103, 116, 59]
  else if c = 34 then [38, 113, 117, 111, 116, 59]
  else if c = 39 then [38, 35, 51, 57, 59]
  else [c]

/-- `escapeHtml` over a string of code units. -/
def escape : List Nat → List Nat
  | [] => []
  | c :: cs => escapeUnit c ++ escape cs

theorem escapeUnit_cases (c : Nat) :
    (c = 38 ∧ escapeUnit c = [38, 97, 109, 112, 59]) ∨
    (c = 60 ∧ escapeUnit c = [38, 108, 116, 59]) ∨
    (c = 62 ∧ escapeUnit c = [38, 103, 116, 59]) ∨
    (c = 34 ∧ escapeUnit c = [38, 113, 117, 111, 116, 59]) ∨
    (c = 39 ∧ escapeUnit c = [38, 35, 51, 57, 59]) ∨
    (c ≠ 38 ∧ c ≠ 60 ∧ c ≠ 62 ∧ c ≠ 34 ∧ c ≠ 39 ∧ escapeUnit c = [c]) := by
  by_cases h1 : c = 38
  · subst h1; decide
  by_cases h2 : c = 60
  · subst h2; decide
  by_cases h3 : c = 62
  · subst h3; decide
  by_cases h4 : c = 34
  · subst h4; decide
  by_cases h5 : c = 39
  · subst h5; decide
  simp [escapeUnit, h1, h2, h3, h4, h5]

/-- No replacement emits `<`, `>`, `"`, or `'`. -/
theorem escapeUnit_safe (c x : Nat) (h : x ∈ escapeUnit c) :
    x ≠ 60 ∧ x ≠ 62 ∧ x ≠ 34 ∧ x ≠ 39 := by
  rcases escapeUnit_cases c with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, h60, h62, h34, h39, e⟩
  · rw [e] at h; revert x; decide
  · rw [e] at h; revert x; decide
  · rw [e] at h; revert x; decide
  · rw [e] at h; revert x; decide
  · rw [e] at h; revert x; decide
  · rw [e] at h
    simp at h
    subst h
    exact ⟨h60, h62, h34, h39⟩

/-- The escaped string contains none of `<`, `>`, `"`, `'`: it cannot open or close a tag or leave a quoted attribute. -/
theorem escape_safe : ∀ (s : List Nat) (x : Nat), x ∈ escape s → x ≠ 60 ∧ x ≠ 62 ∧ x ≠ 34 ∧ x ≠ 39
  | [], x, h => by simp [escape] at h
  | c :: cs, x, h => by
      simp only [escape, List.mem_append] at h
      rcases h with h | h
      · exact escapeUnit_safe c x h
      · exact escape_safe cs x h

/-- A title cannot terminate its `<title>` element: no `<` survives. -/
theorem escape_no_lt (s : List Nat) : ¬ (60 ∈ escape s) :=
  fun h => (escape_safe s 60 h).1 rfl

/-- The token cannot leave its `content="…"` attribute: no `"` survives. -/
theorem escape_no_quote (s : List Nat) : ¬ (34 ∈ escape s) :=
  fun h => (escape_safe s 34 h).2.2.1 rfl

theorem escapeUnit_ne_nil (c : Nat) : escapeUnit c ≠ [] := by
  rcases escapeUnit_cases c with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, _, _, _, _, e⟩ <;>
    rw [e] <;> simp

/-- Replacements are uniquely decodable: the first replacement of a string determines its first unit. -/
theorem escapeUnit_append_inj (c d : Nat) (xs ys : List Nat)
    (h : escapeUnit c ++ xs = escapeUnit d ++ ys) : c = d ∧ xs = ys := by
  rcases escapeUnit_cases c with ⟨hc, ec⟩ | ⟨hc, ec⟩ | ⟨hc, ec⟩ | ⟨hc, ec⟩ | ⟨hc, ec⟩ | ⟨c1, c2, c3, c4, c5, ec⟩ <;>
    rcases escapeUnit_cases d with ⟨hd, ed⟩ | ⟨hd, ed⟩ | ⟨hd, ed⟩ | ⟨hd, ed⟩ | ⟨hd, ed⟩ | ⟨d1, d2, d3, d4, d5, ed⟩ <;>
    rw [ec, ed] at h <;>
    simp at h <;>
    first
      | exact h
      | exact ⟨by omega, h⟩
      | (obtain ⟨h1, _⟩ := h; exfalso; omega)

/-- `escapeHtml` is injective: two different strings never escape to the same text. -/
theorem escape_injective : ∀ (s t : List Nat), escape s = escape t → s = t
  | [], [], _ => rfl
  | [], d :: ds, h => by
      simp only [escape] at h
      cases hd : escapeUnit d with
      | nil => exact absurd hd (escapeUnit_ne_nil d)
      | cons a as => rw [hd] at h; simp at h
  | c :: cs, [], h => by
      simp only [escape] at h
      cases hc : escapeUnit c with
      | nil => exact absurd hc (escapeUnit_ne_nil c)
      | cons a as => rw [hc] at h; simp at h
  | c :: cs, d :: ds, h => by
      simp only [escape] at h
      obtain ⟨hcd, hrest⟩ := escapeUnit_append_inj c d _ _ h
      rw [hcd, escape_injective cs ds hrest]

theorem escapeUnit_length (c : Nat) : 1 ≤ (escapeUnit c).length ∧ (escapeUnit c).length ≤ 6 := by
  rcases escapeUnit_cases c with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, _, _, _, _, e⟩ <;>
    rw [e] <;> simp

/-- Escaping grows a string by at most a factor of six and never shrinks it. -/
theorem escape_length : ∀ (s : List Nat), s.length ≤ (escape s).length ∧ (escape s).length ≤ 6 * s.length
  | [] => by simp [escape]
  | c :: cs => by
      have hu := escapeUnit_length c
      have ih := escape_length cs
      simp only [escape, List.length_append, List.length_cons]
      omega

theorem escape_append : ∀ (s t : List Nat), escape (s ++ t) = escape s ++ escape t
  | [], t => by simp [escape]
  | c :: cs, t => by simp [escape, escape_append cs t, List.append_assoc]

/-- Text with none of the five special units is returned unchanged. -/
theorem escape_clean : ∀ (s : List Nat),
    (∀ c, c ∈ s → c ≠ 38 ∧ c ≠ 60 ∧ c ≠ 62 ∧ c ≠ 34 ∧ c ≠ 39) → escape s = s
  | [], _ => rfl
  | c :: cs, h => by
      have hc := h c (by simp)
      have e : escapeUnit c = [c] := by
        rcases hc with ⟨h1, h2, h3, h4, h5⟩
        simp [escapeUnit, h1, h2, h3, h4, h5]
      have ih := escape_clean cs (fun x hx => h x (by simp [hx]))
      simp [escape, e, ih]

/-- `</title><script>` escapes to `&lt;/title&gt;&lt;script&gt;`. -/
theorem escape_example :
    escape [60, 47, 116, 105, 116, 108, 101, 62, 60, 115, 99, 114, 105, 112, 116, 62] =
      [38, 108, 116, 59, 47, 116, 105, 116, 108, 101, 38, 103, 116, 59,
       38, 108, 116, 59, 115, 99, 114, 105, 112, 116, 38, 103, 116, 59] := by decide

/-- An existing entity is escaped again, never trusted: `&lt;` becomes `&amp;lt;`. -/
theorem escape_double_example :
    escape [38, 108, 116, 59] = [38, 97, 109, 112, 59, 108, 116, 59] := by decide

end WebuiVerify.Escape
