/-
Model of `createSignalQueue` (src/signals.ts): the bounded FIFO between the
`/__signal__` handler and the `render` event stream.

The state also carries two ghost logs, `accepted` and `delivered`, so the
theorems can say what the implementation promises: nothing accepted is lost,
duplicated, or reordered, and the buffer never exceeds its capacity.
-/
namespace WebuiVerify.SignalQueue

structure State where
  items : List Nat
  refused : Nat
  /-- Ghost: every signal `push` returned `true` for, in order. -/
  accepted : List Nat
  /-- Ghost: every signal returned by `shift` or `drain`, in order. -/
  delivered : List Nat
  /-- Ghost: number of `push` calls. -/
  pushes : Nat
  deriving DecidableEq, Repr

inductive Op where
  | push (x : Nat)
  | shift
  | drain
  deriving DecidableEq, Repr

def empty : State := ⟨[], 0, [], [], 0⟩

/-- `push`: refuse, leaving the buffer untouched, when it is full. -/
def push (cap : Nat) (s : State) (x : Nat) : State :=
  if cap ≤ s.items.length then { s with refused := s.refused + 1, pushes := s.pushes + 1 }
  else { s with items := s.items ++ [x], accepted := s.accepted ++ [x], pushes := s.pushes + 1 }

/-- `shift`: remove the oldest signal, if any. -/
def shift (s : State) : State :=
  match s.items with
  | [] => s
  | x :: rest => { s with items := rest, delivered := s.delivered ++ [x] }

/-- `drain`: remove everything, oldest first. -/
def drain (s : State) : State :=
  { s with items := [], delivered := s.delivered ++ s.items }

def step (cap : Nat) (s : State) : Op → State
  | .push x => push cap s x
  | .shift => shift s
  | .drain => drain s

def run (cap : Nat) (s : State) (ops : List Op) : State := ops.foldl (step cap) s

/-- No loss, no duplication, FIFO order; bounded buffer; exact refusal accounting. -/
def Good (cap : Nat) (s : State) : Prop :=
  s.accepted = s.delivered ++ s.items ∧ s.items.length ≤ cap ∧ s.pushes = s.accepted.length + s.refused

theorem good_empty (cap : Nat) : Good cap empty := by
  simp [Good, empty]

theorem good_push (cap : Nat) (s : State) (x : Nat) (h : Good cap s) : Good cap (push cap s x) := by
  obtain ⟨h1, h2, h3⟩ := h
  unfold push
  by_cases hc : cap ≤ s.items.length
  · rw [ite_eq_left hc]
    refine ⟨h1, h2, ?_⟩
    simp
    omega
  · rw [ite_eq_right hc]
    refine ⟨?_, ?_, ?_⟩
    · simp [h1, List.append_assoc]
    · simp
      omega
    · simp
      omega

theorem good_shift (cap : Nat) (s : State) (h : Good cap s) : Good cap (shift s) := by
  obtain ⟨h1, h2, h3⟩ := h
  unfold shift
  cases hi : s.items with
  | nil => exact ⟨by rw [h1, hi], by rw [hi]; simp, h3⟩
  | cons x rest =>
    rw [hi] at h1 h2
    refine ⟨?_, ?_, h3⟩
    · simp [h1, List.append_assoc]
    · simp at h2 ⊢
      omega

theorem good_drain (cap : Nat) (s : State) (h : Good cap s) : Good cap (drain s) := by
  obtain ⟨h1, h2, h3⟩ := h
  exact ⟨by simp [drain, h1], by simp [drain], h3⟩

theorem good_step (cap : Nat) (s : State) (op : Op) (h : Good cap s) : Good cap (step cap s op) := by
  cases op with
  | push x => exact good_push cap s x h
  | shift => exact good_shift cap s h
  | drain => exact good_drain cap s h

theorem good_run (cap : Nat) : ∀ (ops : List Op) (s : State), Good cap s → Good cap (run cap s ops)
  | [], _, h => h
  | op :: ops, s, h => good_run cap ops (step cap s op) (good_step cap s op h)

/-- After any sequence of operations, the accepted signals are exactly the delivered ones followed by the buffered ones. -/
theorem no_loss (cap : Nat) (ops : List Op) :
    (run cap empty ops).accepted = (run cap empty ops).delivered ++ (run cap empty ops).items :=
  (good_run cap ops empty (good_empty cap)).1

/-- The buffer never holds more than `cap` signals. -/
theorem bounded (cap : Nat) (ops : List Op) : (run cap empty ops).items.length ≤ cap :=
  (good_run cap ops empty (good_empty cap)).2.1

/-- Every push is either accepted or counted as refused. -/
theorem accounting (cap : Nat) (ops : List Op) :
    (run cap empty ops).pushes = (run cap empty ops).accepted.length + (run cap empty ops).refused :=
  (good_run cap ops empty (good_empty cap)).2.2

/-- A final `drain` delivers every accepted signal: this is the flush `render` performs before `closed`. -/
theorem drain_delivers_all (cap : Nat) (ops : List Op) :
    (drain (run cap empty ops)).delivered = (run cap empty ops).accepted ∧
    (drain (run cap empty ops)).items = [] := by
  have h := no_loss cap ops
  exact ⟨by simp [drain, h], by simp [drain]⟩

/-- A push is accepted exactly when the buffer has room. -/
theorem push_accepts_iff (cap : Nat) (s : State) (x : Nat) :
    (push cap s x).accepted = s.accepted ++ [x] ↔ s.items.length < cap := by
  unfold push
  by_cases hc : cap ≤ s.items.length
  · rw [ite_eq_left hc]
    simp
    omega
  · rw [ite_eq_right hc]
    simp
    omega

/-- A refused push changes neither the buffer nor the logs. -/
theorem push_refused (cap : Nat) (s : State) (x : Nat) (hc : cap ≤ s.items.length) :
    (push cap s x).items = s.items ∧ (push cap s x).accepted = s.accepted ∧
    (push cap s x).delivered = s.delivered ∧ (push cap s x).refused = s.refused + 1 := by
  unfold push
  rw [ite_eq_left hc]
  simp

/-- Capacity 2: the third push is refused, the first two are delivered in order. -/
theorem queue_example :
    let s := run 2 empty [.push 10, .push 20, .push 30, .shift, .drain]
    s.delivered = [10, 20] ∧ s.accepted = [10, 20] ∧ s.refused = 1 ∧ s.items = [] := by decide

/-- The server checks for stop after reading the body and before calling push. -/
def receive (stopped : Bool) (cap : Nat) (s : State) (x : Nat) : State :=
  if stopped then s else push cap s x

theorem late_body_ignored (cap : Nat) (s : State) (x : Nat) :
    receive true cap s x = s := by rfl

/-- After stop the reader takes buffered signals before returning none.
    Fuel bounds the number of reads, including the final EOF read. -/
def stoppedReads : Nat → State → List (Option Nat)
  | 0, _ => []
  | fuel + 1, s =>
      match s.items with
      | [] => [none]
      | x :: _ => some x :: stoppedReads fuel (shift s)

theorem stopped_reads_fifo (s : State) :
    stoppedReads (s.items.length + 1) s = s.items.map some ++ [none] := by
  generalize h : s.items = xs
  induction xs generalizing s with
  | nil => simp [stoppedReads, h]
  | cons x xs ih =>
    have tail : (shift s).items = xs := by simp [shift, h]
    simp [stoppedReads, h, ih (shift s) tail]

/-- The consumer may pause partway through a drained batch. Emitting the pending
    part before reading the stopped queue accounts for all accepted signals in order. -/
theorem stopped_reads_with_pending_batch {cap : Nat} {s : State} (h : Good cap s)
    (seen pending : List Nat) (hs : s.delivered = seen ++ pending) :
    seen.map some ++ pending.map some ++ stoppedReads (s.items.length + 1) s =
      s.accepted.map some ++ [none] := by
  rw [stopped_reads_fifo, h.1, hs]
  simp only [List.map_append, List.append_assoc]

/-- Every accepted signal that a consumer has not yet read precedes EOF. -/
theorem stopped_reads_complete (cap : Nat) (ops : List Op) :
    let s := run cap empty ops
    s.delivered.map some ++ stoppedReads (s.items.length + 1) s =
      s.accepted.map some ++ [none] := by
  have h := good_run cap ops empty (good_empty cap)
  simpa using stopped_reads_with_pending_batch h (run cap empty ops).delivered [] (by simp)

/-- Replaying in batches preserves both the queue and its delivery history. -/
theorem run_chunks (cap : Nat) (s : State) (xs ys : List Op) :
    run cap s (xs ++ ys) = run cap (run cap s xs) ys := by
  simp [run]

theorem drain_idempotent (s : State) : drain (drain s) = drain s := by
  simp [drain]

/-- A consumer that reads one signal before draining gets the same transcript. -/
theorem shift_then_drain (s : State) : drain (shift s) = drain s := by
  cases h : s.items with
  | nil => simp [shift, h]
  | cons x xs => simp [shift, h, drain]

/-- Whenever the queue has space, a producer and an active consumer can
    interleave in either order without changing any counter or item. -/
theorem commute_when_buffered (cap : Nat) (s : State) (x : Nat)
    (space : s.items.length < cap) (active : s.items ≠ []) :
    shift (push cap s x) = push cap (shift s) x := by
  cases h : s.items with
  | nil => contradiction
  | cons y ys =>
    rw [h, List.length_cons] at space
    have spare : ¬ cap ≤ ys.length + 1 := by omega
    have more : ¬ cap ≤ ys.length := by omega
    simp [push, shift, h, spare, more]

/-- At capacity the order matters. Shifting first prevents one refusal. -/
theorem full_interleaving (cap : Nat) (s : State) (x : Nat)
    (full : s.items.length = cap) (positive : 0 < cap) :
    (shift (push cap s x)).refused = (push cap (shift s) x).refused + 1 := by
  cases h : s.items with
  | nil => simp [h] at full; omega
  | cons y ys =>
    rw [h, List.length_cons] at full
    have more : ¬ cap ≤ ys.length := by omega
    have filled : cap ≤ ys.length + 1 := by omega
    simp [push, shift, h, more, filled]

end WebuiVerify.SignalQueue
