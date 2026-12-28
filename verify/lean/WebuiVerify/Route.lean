import WebuiVerify.Digits
import WebuiVerify.Host

/-
Model of `parseIndex`, `resolvePath`, and `classifyRoute` (src/route.ts).

The server answers from a closed set of routes. These theorems show that a URL
can only select one of seven fixed paths or `/__mdx__/<i>.js` for a canonical
decimal `i` below the number of compiled modules: there is no path from a
request URL to the filesystem.
-/
namespace WebuiVerify.Route

open WebuiVerify.Digits
open WebuiVerify.Host (stripPrefix stripSuffix stripPrefix_some stripSuffix_some stripPrefix_append stripSuffix_append)

inductive Method where
  | get | head | post | other
  deriving DecidableEq, Repr

inductive Route where
  | shell | client | ui | runtime
  | mdx (index : Nat)
  | app | signal | live | methodNotAllowed | notFound
  deriving DecidableEq, Repr

/-- `/`. -/
def pShell : List Nat := [47]
/-- `/__client__.js`. -/
def pClient : List Nat := [47, 95, 95, 99, 108, 105, 101, 110, 116, 95, 95, 46, 106, 115]
/-- `/__sw_ui__.js`. -/
def pUi : List Nat := [47, 95, 95, 115, 119, 95, 117, 105, 95, 95, 46, 106, 115]
/-- `/__sw_runtime__.js`. -/
def pRuntime : List Nat := [47, 95, 95, 115, 119, 95, 114, 117, 110, 116, 105, 109, 101, 95, 95, 46, 106, 115]
/-- `/__signal__`. -/
def pSignal : List Nat := [47, 95, 95, 115, 105, 103, 110, 97, 108, 95, 95]
/-- `/__live__`. -/
def pLive : List Nat := [47, 95, 95, 108, 105, 118, 101, 95, 95]
/-- `/__app__.js`. -/
def pApp : List Nat := [47, 95, 95, 97, 112, 112, 95, 95, 46, 106, 115]
/-- `/__mdx__/`. -/
def mdxPrefix : List Nat := [47, 95, 95, 109, 100, 120, 95, 95, 47]
/-- `.js`. -/
def mdxSuffix : List Nat := [46, 106, 115]

/-- `parseIndex`: 1 to 6 ASCII digits, no leading zero unless the string is `0`. -/
def parseIndex (s : List Nat) : Option Nat :=
  if s.length = 0 ∨ 6 < s.length then none
  else if 1 < s.length ∧ s.head? = some 48 then none
  else digitsValue s 0

theorem parseIndex_some (s : List Nat) (i : Nat) (h : parseIndex s = some i) :
    1 ≤ s.length ∧ s.length ≤ 6 ∧ digitsValue s 0 = some i := by
  unfold parseIndex at h
  by_cases h1 : s.length = 0 ∨ 6 < s.length
  · rw [ite_eq_left h1] at h
    cases h
  rw [ite_eq_right h1] at h
  by_cases h2 : 1 < s.length ∧ s.head? = some 48
  · rw [ite_eq_left h2] at h
    cases h
  rw [ite_eq_right h2] at h
  exact ⟨by omega, by omega, h⟩

/-- An accepted index is below 10^6, far inside float64's exact-integer range. -/
theorem parseIndex_lt (s : List Nat) (i : Nat) (h : parseIndex s = some i) : i < 1000000 := by
  obtain ⟨_, hlen, hd⟩ := parseIndex_some s i h
  have hb := digitsValue_bound s 0 i hd
  have hp : 10 ^ s.length ≤ 10 ^ 6 := Nat.pow_le_pow_right (by decide) hlen
  have e : (10 : Nat) ^ 6 = 1000000 := by decide
  simp at hb
  omega

/-- The index text is digits only: it holds no `.`, `/`, `%`, or sign. -/
theorem parseIndex_digits (s : List Nat) (i : Nat) (h : parseIndex s = some i) :
    ∀ c, c ∈ s → isDigit c = true :=
  digitsValue_all_digits s 0 i (parseIndex_some s i h).2.2

/-- A leading zero is refused, so each index has exactly one URL. -/
theorem parseIndex_no_leading_zero (c : Nat) (cs : List Nat) : parseIndex (48 :: c :: cs) = none := by
  unfold parseIndex
  by_cases h1 : (48 :: c :: cs).length = 0 ∨ 6 < (48 :: c :: cs).length
  · rw [ite_eq_left h1]
  · rw [ite_eq_right h1, ite_eq_left (by simp)]

theorem parseIndex_empty : parseIndex [] = none := by decide

/-- `0`, `7`, `999999` parse; `1000000`, `00`, `-1` do not. -/
theorem parseIndex_examples :
    parseIndex [48] = some 0 ∧ parseIndex [55] = some 7 ∧
    parseIndex [57, 57, 57, 57, 57, 57] = some 999999 ∧
    parseIndex [49, 48, 48, 48, 48, 48, 48] = none ∧
    parseIndex [48, 48] = none ∧ parseIndex [45, 49] = none := by decide

/-- The fixed paths. `app` exists only when a layout was built. -/
def staticRoute (p : List Nat) (a : Bool) : Option Route :=
  if p = pShell then some .shell
  else if p = pClient then some .client
  else if p = pUi then some .ui
  else if p = pRuntime then some .runtime
  else if p = pSignal then some .signal
  else if p = pLive then some .live
  else if p = pApp then some (if a = true then .app else .notFound)
  else none

/-- `/__mdx__/<index>.js` for an index below `n`. -/
def mdxRoute (p : List Nat) (n : Nat) : Route :=
  match stripPrefix mdxPrefix p with
  | none => .notFound
  | some rest =>
    match stripSuffix mdxSuffix rest with
    | none => .notFound
    | some mid =>
      match parseIndex mid with
      | none => .notFound
      | some i => if i < n then .mdx i else .notFound

/-- `resolvePath`. -/
def resolvePath (p : List Nat) (n : Nat) (a : Bool) : Route :=
  match staticRoute p a with
  | some r => r
  | none => mdxRoute p n

/-- `classifyRoute`: resolve the path, then gate on the method. -/
def classify (m : Method) (p : List Nat) (n : Nat) (a : Bool) : Route :=
  match resolvePath p n a with
  | .notFound => .notFound
  | .signal => if m = .post then .signal else .methodNotAllowed
  | .live => if m = .get then .live else .methodNotAllowed
  | r => if m = .get ∨ m = .head then r else .methodNotAllowed

theorem staticRoute_cases (p : List Nat) (a : Bool) (r : Route) (h : staticRoute p a = some r) :
    (p = pShell ∧ r = .shell) ∨
    (p = pClient ∧ r = .client) ∨
    (p = pUi ∧ r = .ui) ∨
    (p = pRuntime ∧ r = .runtime) ∨
    (p = pSignal ∧ r = .signal) ∨
    (p = pLive ∧ r = .live) ∨
    (p = pApp ∧ r = (if a = true then .app else .notFound)) := by
  unfold staticRoute at h
  by_cases h0 : p = pShell
  · rw [ite_eq_left h0] at h
    injection h with h
    subst h
    simp [h0]
  rw [ite_eq_right h0] at h
  by_cases h1 : p = pClient
  · rw [ite_eq_left h1] at h
    injection h with h
    subst h
    simp [h1]
  rw [ite_eq_right h1] at h
  by_cases h2 : p = pUi
  · rw [ite_eq_left h2] at h
    injection h with h
    subst h
    simp [h2]
  rw [ite_eq_right h2] at h
  by_cases h3 : p = pRuntime
  · rw [ite_eq_left h3] at h
    injection h with h
    subst h
    simp [h3]
  rw [ite_eq_right h3] at h
  by_cases h4 : p = pSignal
  · rw [ite_eq_left h4] at h
    injection h with h
    subst h
    simp [h4]
  rw [ite_eq_right h4] at h
  by_cases h5 : p = pLive
  · rw [ite_eq_left h5] at h
    injection h with h
    subst h
    simp [h5]
  rw [ite_eq_right h5] at h
  by_cases h6 : p = pApp
  · rw [ite_eq_left h6] at h
    injection h with h
    subst h
    simp [h6]
  rw [ite_eq_right h6] at h
  cases h

theorem mdxRoute_mdx (p : List Nat) (n i : Nat) (h : mdxRoute p n = .mdx i) :
    i < n ∧ ∃ mid, p = mdxPrefix ++ (mid ++ mdxSuffix) ∧ parseIndex mid = some i := by
  cases h1 : stripPrefix mdxPrefix p with
  | none => simp [mdxRoute, h1] at h
  | some rest =>
    cases h2 : stripSuffix mdxSuffix rest with
    | none => simp [mdxRoute, h1, h2] at h
    | some mid =>
      cases h3 : parseIndex mid with
      | none => simp [mdxRoute, h1, h2, h3] at h
      | some j =>
        by_cases hlt : j < n
        · simp [mdxRoute, h1, h2, h3, hlt] at h
          subst h
          refine ⟨hlt, mid, ?_, h3⟩
          rw [stripPrefix_some _ _ _ h1, stripSuffix_some _ _ _ h2]
        · simp [mdxRoute, h1, h2, h3, hlt] at h

theorem mdxRoute_cases (p : List Nat) (n : Nat) :
    mdxRoute p n = .notFound ∨ ∃ i, mdxRoute p n = .mdx i := by
  cases h1 : stripPrefix mdxPrefix p with
  | none => simp [mdxRoute, h1]
  | some rest =>
    cases h2 : stripSuffix mdxSuffix rest with
    | none => simp [mdxRoute, h1, h2]
    | some mid =>
      cases h3 : parseIndex mid with
      | none => simp [mdxRoute, h1, h2, h3]
      | some j =>
        by_cases hlt : j < n
        · simp [mdxRoute, h1, h2, h3, hlt]
        · simp [mdxRoute, h1, h2, h3, hlt]

/-- Completeness: the canonical URL of every compiled module is served. -/
theorem mdxRoute_complete (mid : List Nat) (n i : Nat) (hp : parseIndex mid = some i) (hlt : i < n) :
    mdxRoute (mdxPrefix ++ (mid ++ mdxSuffix)) n = .mdx i := by
  simp [mdxRoute, stripPrefix_append, stripSuffix_append, hp, hlt]

/-- An `mdx` route is served only for an index below the module count, from a canonical `/__mdx__/<digits>.js` path. -/
theorem resolvePath_mdx (p : List Nat) (n : Nat) (a : Bool) (i : Nat) (h : resolvePath p n a = .mdx i) :
    i < n ∧ ∃ mid, p = mdxPrefix ++ (mid ++ mdxSuffix) ∧ parseIndex mid = some i := by
  cases hs : staticRoute p a with
  | none =>
    simp [resolvePath, hs] at h
    exact mdxRoute_mdx p n i h
  | some r =>
    simp [resolvePath, hs] at h
    rcases staticRoute_cases p a r hs with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩
    all_goals (rw [e] at h)
    all_goals (first | cases h | (cases a <;> simp at h))

/-- With no compiled modules, no `mdx` route exists. -/
theorem resolvePath_no_modules (p : List Nat) (a : Bool) (i : Nat) : resolvePath p 0 a ≠ .mdx i :=
  fun h => Nat.not_lt_zero i (resolvePath_mdx p 0 a i h).1

/-- The layout route exists only when a layout was built, and only at `/__app__.js`. -/
theorem resolvePath_app (p : List Nat) (n : Nat) (a : Bool) (h : resolvePath p n a = .app) :
    a = true ∧ p = pApp := by
  cases hs : staticRoute p a with
  | none =>
    simp [resolvePath, hs] at h
    rcases mdxRoute_cases p n with e | ⟨i, e⟩ <;> (rw [e] at h; cases h)
  | some r =>
    simp [resolvePath, hs] at h
    rcases staticRoute_cases p a r hs with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨hp, e⟩
    all_goals (rw [e] at h)
    all_goals (first | cases h | (cases a <;> simp at h <;> exact ⟨rfl, hp⟩))

/-- `resolvePath` itself never answers `methodNotAllowed`: that verdict only comes from the method gate. -/
theorem resolvePath_ne_methodNotAllowed (p : List Nat) (n : Nat) (a : Bool) :
    resolvePath p n a ≠ .methodNotAllowed := by
  intro h
  cases hs : staticRoute p a with
  | none =>
    simp [resolvePath, hs] at h
    rcases mdxRoute_cases p n with e | ⟨i, e⟩ <;> (rw [e] at h; cases h)
  | some r =>
    simp [resolvePath, hs] at h
    rcases staticRoute_cases p a r hs with ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩ | ⟨_, e⟩
    all_goals (rw [e] at h)
    all_goals (first | cases h | (cases a <;> simp at h))

/--
Path confinement. Whatever is served was selected by one of seven fixed paths
or by `/__mdx__/<digits>.js` with a parsed index below `n`. No other request
path reaches content.
-/
theorem served_paths (p : List Nat) (n : Nat) (a : Bool) (h : resolvePath p n a ≠ .notFound) :
    p = pShell ∨ p = pClient ∨ p = pUi ∨ p = pRuntime ∨ p = pSignal ∨ p = pLive ∨ p = pApp ∨
    ∃ mid i, p = mdxPrefix ++ (mid ++ mdxSuffix) ∧ parseIndex mid = some i ∧ i < n := by
  cases hs : staticRoute p a with
  | none =>
    have hr : resolvePath p n a = mdxRoute p n := by simp [resolvePath, hs]
    rcases mdxRoute_cases p n with e | ⟨i, e⟩
    · exact absurd (hr.trans e) h
    · obtain ⟨hlt, mid, hp, hi⟩ := mdxRoute_mdx p n i e
      exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inr (Or.inr (Or.inr ⟨mid, i, hp, hi, hlt⟩))))))
  | some r =>
    rcases staticRoute_cases p a r hs with ⟨e, _⟩ | ⟨e, _⟩ | ⟨e, _⟩ | ⟨e, _⟩ | ⟨e, _⟩ | ⟨e, _⟩ | ⟨e, _⟩ <;>
      simp [e]

/-- The method never turns a missing path into anything else, nor a known path into `notFound`. -/
theorem classify_notFound_iff (m : Method) (p : List Nat) (n : Nat) (a : Bool) :
    classify m p n a = .notFound ↔ resolvePath p n a = .notFound := by
  unfold classify
  cases hr : resolvePath p n a <;> cases m <;> simp

/-- HEAD and GET select the same route except for the live stream.
    Both methods receive the same response for the POST-only signal route. -/
theorem classify_head_get_iff (p : List Nat) (n : Nat) (a : Bool) :
    classify .head p n a = classify .get p n a ↔ resolvePath p n a ≠ .live := by
  unfold classify
  cases hr : resolvePath p n a <;> simp

/-- `signal` is reachable only by POST. -/
theorem classify_signal (m : Method) (p : List Nat) (n : Nat) (a : Bool) :
    classify m p n a = .signal → m = .post ∧ resolvePath p n a = .signal := by
  unfold classify
  cases hr : resolvePath p n a <;> cases m <;> simp

/-- `live` is reachable only by GET. -/
theorem classify_live (m : Method) (p : List Nat) (n : Nat) (a : Bool) :
    classify m p n a = .live → m = .get ∧ resolvePath p n a = .live := by
  unfold classify
  cases hr : resolvePath p n a <;> cases m <;> simp

/-- Compiled MDX is served only to GET or HEAD, and only for an index below the module count. -/
theorem classify_mdx (m : Method) (p : List Nat) (n : Nat) (a : Bool) (i : Nat)
    (h : classify m p n a = .mdx i) : (m = .get ∨ m = .head) ∧ i < n := by
  have hr : resolvePath p n a = .mdx i ∧ (m = .get ∨ m = .head) := by
    revert h
    unfold classify
    cases hr : resolvePath p n a <;> cases m <;> simp
  exact ⟨hr.2, (resolvePath_mdx p n a i hr.1).1⟩

/-- The layout is served only to GET or HEAD, and only when one was built. -/
theorem classify_app (m : Method) (p : List Nat) (n : Nat) (a : Bool)
    (h : classify m p n a = .app) : (m = .get ∨ m = .head) ∧ a = true := by
  have hr : resolvePath p n a = .app ∧ (m = .get ∨ m = .head) := by
    revert h
    unfold classify
    cases hr : resolvePath p n a <;> cases m <;> simp
  exact ⟨hr.2, (resolvePath_app p n a hr.1).1⟩

/-- A POST can only ever reach `signal`: it never reads content. -/
theorem classify_post (p : List Nat) (n : Nat) (a : Bool) :
    classify .post p n a = .signal ∨ classify .post p n a = .methodNotAllowed ∨
    classify .post p n a = .notFound := by
  unfold classify
  cases hr : resolvePath p n a <;> simp

/-- An unrecognized method reaches nothing. -/
theorem classify_other (p : List Nat) (n : Nat) (a : Bool) :
    classify .other p n a = .methodNotAllowed ∨ classify .other p n a = .notFound := by
  unfold classify
  cases hr : resolvePath p n a <;> simp

/-- `GET /__mdx__/1.js` with two modules serves module 1; with one module it is not found. -/
theorem classify_mdx_example :
    classify .get (mdxPrefix ++ ([49] ++ mdxSuffix)) 2 false = .mdx 1 ∧
    classify .get (mdxPrefix ++ ([49] ++ mdxSuffix)) 1 false = .notFound := by decide

/-- `GET /__mdx__/../0.js` is not found. -/
theorem classify_traversal_example :
    classify .get (mdxPrefix ++ ([46, 46, 47, 48] ++ mdxSuffix)) 5 true = .notFound := by decide

/-- `GET /__signal__` is refused; `POST /__signal__` is the signal route; `POST /` is refused. -/
theorem classify_method_example :
    classify .get pSignal 1 false = .methodNotAllowed ∧ classify .post pSignal 1 false = .signal ∧
    classify .post pShell 1 false = .methodNotAllowed ∧ classify .head pShell 1 false = .shell := by decide

end WebuiVerify.Route
