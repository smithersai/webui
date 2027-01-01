/-
Model of `livenessStep` (src/liveness.ts): the window-liveness state machine
driven by `/__live__` WebSocket opens and closes.

`render` ends the session when `closed` latches, so these theorems are about
when that can happen: never before a window connected, never while one is
still connected, and always when the last one leaves.
-/
namespace WebuiVerify.Liveness

structure State where
  live : Nat
  ever : Bool
  closed : Bool
  deriving DecidableEq, Repr

inductive Event where
  | opn | cls
  deriving DecidableEq, Repr

/-- `initialLiveness`. -/
def init : State := ⟨0, false, false⟩

/-- `livenessStep`. Truncated subtraction is the `s.live > 0 ? s.live - 1 : 0` clamp. -/
def step (s : State) (e : Event) : State :=
  match e with
  | .opn => ⟨s.live + 1, true, s.closed⟩
  | .cls => ⟨s.live - 1, s.ever, s.closed || (s.ever && decide (s.live - 1 = 0))⟩

def run (s : State) (es : List Event) : State := es.foldl step s

/-- The invariant every reachable state satisfies. -/
def Inv (s : State) : Prop := (s.closed = true → s.ever = true) ∧ (s.ever = false → s.live = 0)

theorem inv_init : Inv init := by
  constructor <;> intro h <;> simp [init] at *

theorem inv_step (s : State) (e : Event) (h : Inv s) : Inv (step s e) := by
  obtain ⟨l, ev, cl⟩ := s
  obtain ⟨h1, h2⟩ := h
  cases e <;> cases ev <;> cases cl <;> simp_all [step, Inv]

theorem inv_run : ∀ (es : List Event) (s : State), Inv s → Inv (run s es)
  | [], _, h => h
  | e :: es, s, h => inv_run es (step s e) (inv_step s e h)

/-- Every state reachable from the initial one satisfies the invariant. -/
theorem inv_reachable (es : List Event) : Inv (run init es) := inv_run es init inv_init

/-- `closed` never resets. -/
theorem closed_step_mono (s : State) (e : Event) (h : s.closed = true) : (step s e).closed = true := by
  cases e <;> simp [step, h]

theorem closed_run_mono : ∀ (es : List Event) (s : State), s.closed = true → (run s es).closed = true
  | [], _, h => h
  | e :: es, s, h => closed_run_mono es (step s e) (closed_step_mono s e h)

/-- `ever` never resets. -/
theorem ever_step_mono (s : State) (e : Event) (h : s.ever = true) : (step s e).ever = true := by
  cases e <;> simp [step, h]

/-- `closed` first latches only on a close event, after a window had connected, when no window remains. -/
theorem closed_fires (s : State) (e : Event) (h0 : s.closed = false) (h1 : (step s e).closed = true) :
    e = .cls ∧ s.ever = true ∧ (step s e).live = 0 ∧ s.live ≤ 1 := by
  obtain ⟨l, ev, cl⟩ := s
  cases e
  · simp_all [step]
  · cases ev
    · simp_all [step]
    · simp_all [step]
      omega

/-- An open never ends the session. -/
theorem open_keeps_open (s : State) (h : s.closed = false) : (step s .opn).closed = false := by
  simp [step, h]

/-- A close with two or more windows connected does not end the session. -/
theorem close_with_others (s : State) (h : s.closed = false) (h2 : 2 ≤ s.live) :
    (step s .cls).closed = false := by
  obtain ⟨l, ev, cl⟩ := s
  have hl : ¬ (l - 1 = 0) := by simp at h2; omega
  simp_all [step]

/-- The last window leaving ends the session. -/
theorem last_window_closes (s : State) (h : s.ever = true) (h1 : s.live ≤ 1) :
    (step s .cls).closed = true := by
  obtain ⟨l, ev, cl⟩ := s
  have hl : l - 1 = 0 := by simp at h1; omega
  simp_all [step]

/-- A close before any window connected is ignored: the state does not change. -/
theorem close_before_open (s : State) (h : s.ever = false) (hi : Inv s) : step s .cls = s := by
  obtain ⟨l, ev, cl⟩ := s
  obtain ⟨h1, h2⟩ := hi
  cases cl <;> simp_all [step]

/-- Closes alone never end the session: `closed` requires that a window opened first. -/
theorem closes_only : ∀ (es : List Event), (∀ e, e ∈ es → e = .cls) → run init es = init
  | [], _ => rfl
  | e :: es, h => by
      have he : e = .cls := h e (by simp)
      have ih := closes_only es (fun x hx => h x (by simp [hx]))
      subst he
      show run (step init .cls) es = init
      have hs : step init .cls = init := by decide
      rw [hs]
      exact ih

/-- The number of `opn` events in a trace. -/
def opens : List Event → Nat
  | [] => 0
  | .opn :: es => opens es + 1
  | .cls :: es => opens es

theorem live_step_le (s : State) (e : Event) : (step s e).live ≤ s.live + 1 := by
  cases e <;> simp [step] <;> omega

/-- `live` never exceeds the number of windows that opened. -/
theorem live_le_opens : ∀ (es : List Event) (s : State), (run s es).live ≤ s.live + opens es
  | [], s => by simp [run, opens]
  | .opn :: es, s => by
      have ih := live_le_opens es (step s .opn)
      have hs : (step s .opn).live = s.live + 1 := by simp [step]
      show (run (step s .opn) es).live ≤ s.live + (opens es + 1)
      omega
  | .cls :: es, s => by
      have ih := live_le_opens es (step s .cls)
      have hs : (step s .cls).live ≤ s.live := by simp [step]
      show (run (step s .cls) es).live ≤ s.live + opens es
      omega

/-- Opens minus closes, without clamping unmatched closes. -/
def balance (es : List Event) : Int := 2 * (opens es : Int) - es.length

/-- Starting with windows already open adds one more candidate to the
    suffix bounds: the starting count plus the balance of the whole trace. -/
theorem live_bound (es : List Event) (s : State) (n : Nat) :
    (run s es).live ≤ n ↔ (s.live : Int) + balance es ≤ n ∧
      ∀ tail, tail <:+ es → balance tail ≤ n := by
  induction es generalizing s with
  | nil => simp [run, balance, opens]
  | cons e es ih =>
    change (run (step s e) es).live ≤ n ↔ _
    rw [ih]
    simp only [List.suffix_cons_iff, or_imp, forall_and, forall_eq]
    constructor
    · rintro ⟨h, tails⟩
      refine ⟨?_, ?_, tails⟩ <;> cases e <;>
        simp only [step, balance, opens, List.length_cons] at h ⊢ <;> omega
    · rintro ⟨h, _, tails⟩
      have whole := tails es (List.suffix_refl es)
      refine ⟨?_, tails⟩
      cases e <;> simp only [step, balance, opens, List.length_cons] at h whole ⊢ <;> omega

/-- The live count is exactly the largest suffix balance. The empty suffix
    contributes zero, even when there are more closes than opens. -/
theorem live_le_iff (es : List Event) (n : Nat) :
    (run init es).live ≤ n ↔ ∀ tail, tail <:+ es → balance tail ≤ n := by
  rw [live_bound]
  exact ⟨And.right, fun h => ⟨by simpa [init] using h es (List.suffix_refl es), h⟩⟩

/-- The ever flag records whether an open occurred before or during this trace. -/
theorem ever_iff (es : List Event) (s : State) :
    (run s es).ever = true ↔ s.ever = true ∨ .opn ∈ es := by
  induction es generalizing s with
  | nil => simp [run]
  | cons e es ih =>
    change (run (step s e) es).ever = true ↔ _
    rw [ih]
    cases e <;> simp [step]

/-- Once a window has opened, returning to zero implies closure. -/
theorem empty_after_open (es : List Event) (s : State)
    (h : s.ever = true → s.live = 0 → s.closed = true) :
    (run s es).ever = true → (run s es).live = 0 → (run s es).closed = true := by
  induction es generalizing s with
  | nil => exact h
  | cons e es ih =>
    apply ih (step s e)
    cases e <;> simp [step]
    intro he hl
    simp [he, hl]

/-- On reachable states the server's first closure notification requires
    exactly one live window before the close. A redundant close cannot fire it. -/
theorem first_close_iff (es : List Event) (e : Event) (h : (run init es).closed = false) :
    (step (run init es) e).closed = true ↔ e = .cls ∧ (run init es).live = 1 := by
  constructor
  · intro fires
    obtain ⟨event, he, _, bound⟩ := closed_fires _ e h fires
    have nonzero : (run init es).live ≠ 0 := by
      intro zero
      have hc := empty_after_open es init (by simp [init]) he zero
      simp [h] at hc
    exact ⟨event, by omega⟩
  · rintro ⟨rfl, one⟩
    refine last_window_closes _ ?_ (by omega)
    cases he : (run init es).ever with
    | true => rfl
    | false =>
      have zero := (inv_reachable es).2 he
      omega

/-- If closure occurred during this trace, some prefix ended with a
    previously occupied session empty, even if later events reopened it. -/
theorem closed_witness (es : List Event) (s : State) (start : s.closed = false)
    (finish : (run s es).closed = true) :
    ∃ pre, pre <+: es ∧ (run s pre).ever = true ∧ (run s pre).live = 0 := by
  induction es generalizing s with
  | nil => simp [run, start] at finish
  | cons e es ih =>
    cases h : (step s e).closed with
    | true =>
      obtain ⟨_, he, hl, _⟩ := closed_fires s e start h
      exact ⟨[e], List.prefix_append [e] es, ever_step_mono s e he, hl⟩
    | false =>
      obtain ⟨pre, ⟨rest, rfl⟩, he, hl⟩ := ih (step s e) h finish
      exact ⟨e :: pre, List.prefix_append (e :: pre) rest, he, hl⟩

/-- An event-only criterion for closure: some prefix contains an open
    and has no suffix with more opens than closes. -/
theorem closed_iff (es : List Event) :
    (run init es).closed = true ↔
      ∃ pre, pre <+: es ∧ .opn ∈ pre ∧ ∀ tail, tail <:+ pre → balance tail ≤ 0 := by
  constructor
  · intro h
    obtain ⟨pre, hp, he, hl⟩ := closed_witness es init rfl h
    refine ⟨pre, hp, by simpa [ever_iff, init] using he, ?_⟩
    simpa using (live_le_iff pre 0).mp (by omega)
  · rintro ⟨pre, ⟨rest, rfl⟩, he, tails⟩
    have hl := (live_le_iff pre 0).mpr (by simpa using tails)
    have hc := empty_after_open pre init (by simp [init]) ((ever_iff pre init).mpr (.inr he)) (by omega)
    simpa only [run, List.foldl_append] using closed_run_mono rest (run init pre) hc

/-- One window opens and closes: the session ends. -/
theorem single_window_example : run init [.opn, .cls] = ⟨0, true, true⟩ := by decide

/-- Two windows open, one closes: the session continues. -/
theorem two_windows_example : run init [.opn, .opn, .cls] = ⟨1, true, false⟩ := by decide

/-- A reload after the session ended does not un-end it. -/
theorem reopen_example : run init [.opn, .cls, .opn] = ⟨1, true, true⟩ := by decide

end WebuiVerify.Liveness
