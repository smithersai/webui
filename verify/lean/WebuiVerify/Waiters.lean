import WebuiVerify.SignalQueue

namespace WebuiVerify.Waiters

/-- Registrations get consecutive IDs within a queue. Resolution is observed
    after the promise reactions for the current turn have run. -/
structure State where
  queue : SignalQueue.State
  nextId : Nat
  resolved : List Nat
  pending : List Nat

inductive Op where
  | wait
  | push (x : Nat)
  | shift
  | drain

def empty : State := ⟨SignalQueue.empty, 0, [], []⟩

def step (cap : Nat) (s : State) : Op → State
  | .wait =>
    if s.queue.items = [] then
      { s with nextId := s.nextId + 1, pending := s.pending ++ [s.nextId] }
    else
      { s with nextId := s.nextId + 1, resolved := s.resolved ++ [s.nextId] }
  | .push x =>
    let q := SignalQueue.push cap s.queue x
    if cap ≤ s.queue.items.length then { s with queue := q }
    else ⟨q, s.nextId, s.resolved ++ s.pending, []⟩
  | .shift => { s with queue := SignalQueue.shift s.queue }
  | .drain => { s with queue := SignalQueue.drain s.queue }

def run (cap : Nat) (s : State) (ops : List Op) := ops.foldl (step cap) s

def registrations : List Op → Nat
  | [] => 0
  | .wait :: rest => 1 + registrations rest
  | .push _ :: rest | .shift :: rest | .drain :: rest => registrations rest

def Good (s : State) : Prop :=
  s.resolved ++ s.pending = List.range s.nextId ∧ (s.queue.items ≠ [] → s.pending = [])

theorem good_step (cap : Nat) (s : State) (op : Op) (h : Good s) : Good (step cap s op) := by
  obtain ⟨ordered, ready⟩ := h
  cases op with
  | wait =>
    by_cases h : s.queue.items = []
    · simp [Good, step, h, List.range_succ, ← List.append_assoc, ordered]
    · have hp := ready h
      rw [hp, List.append_nil] at ordered
      simp [Good, step, h, hp, List.range_succ, ordered]
  | push x =>
    by_cases h : cap ≤ s.queue.items.length
    · simp only [step, ite_eq_left h]
      refine ⟨ordered, ?_⟩
      simpa only [SignalQueue.push, ite_eq_left h] using ready
    · simp [Good, step, h, ordered]
  | shift =>
    cases h : s.queue.items with
    | nil => simp [Good, step, SignalQueue.shift, h, ordered]
    | cons x xs =>
      have hp := ready (by simp [h])
      exact ⟨ordered, fun _ => hp⟩
  | drain => simp [Good, step, SignalQueue.drain, ordered]

theorem good_run (cap : Nat) : ∀ (ops : List Op) (s : State), Good s → Good (run cap s ops)
  | [], _, h => h
  | op :: rest, s, h => good_run cap rest (step cap s op) (good_step cap s op h)

theorem count_run (cap : Nat) (ops : List Op) (s : State) :
    (run cap s ops).nextId = s.nextId + registrations ops := by
  induction ops generalizing s with
  | nil => simp [run, registrations]
  | cons op rest ih =>
    change (run cap (step cap s op) rest).nextId = _
    rw [ih]
    cases op with
    | wait => simp only [step]; split <;> simp [registrations, Nat.add_assoc]
    | push x => simp only [step]; split <;> simp [registrations]
    | shift | drain => rfl

/-- No missing, repeated or reordered registrations, even after a drain.
    Pending IDs form a suffix and can exist only with an empty buffer. -/
theorem partition (cap : Nat) (ops : List Op) :
    let s := run cap empty ops
    s.resolved ++ s.pending = List.range (registrations ops) ∧
      (s.queue.items ≠ [] → s.pending = []) := by
  have h := good_run cap ops empty (by simp [Good, empty])
  unfold Good at h
  rw [count_run] at h
  simpa [empty] using h

theorem refusal_preserves_waiters (cap : Nat) (s : State) (x : Nat)
    (full : cap ≤ s.queue.items.length) :
    (step cap s (.push x)).resolved = s.resolved ∧
    (step cap s (.push x)).pending = s.pending := by
  simp [step, full]

theorem accepted_wakes_all (cap : Nat) (s : State) (x : Nat)
    (space : s.queue.items.length < cap) :
    (step cap s (.push x)).resolved = s.resolved ++ s.pending ∧
    (step cap s (.push x)).pending = [] := by
  simp [step, Nat.not_le.mpr space]

theorem rearm_example :
    let s := run 1 empty [.wait, .wait, .push 7, .wait, .drain, .wait]
    s.resolved = [0, 1, 2] ∧ s.pending = [3] := by decide

theorem refused_example :
    let s := run 0 empty [.wait, .push 7, .shift, .drain]
    s.resolved = [] ∧ s.pending = [0] ∧ s.queue.refused = 1 := by decide

end WebuiVerify.Waiters
