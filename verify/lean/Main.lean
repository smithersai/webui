import WebuiVerify

/-
Differential-fuzz oracle. Reads one query per line on stdin and answers on
stdout with the Lean model's result. `fuzz/differential.ts` sends the same
inputs to the TypeScript implementation and requires identical answers.

Every value is a decimal code unit or integer, space separated; `|` separates
groups. See `respond` for the query forms.
-/
open WebuiVerify

def nums (ts : List String) : List Nat := ts.filterMap String.toNat?

def splitBar : List String → List (List String)
  | [] => [[]]
  | t :: ts =>
    match splitBar ts with
    | [] => [[t]]
    | g :: gs => if t == "|" then [] :: g :: gs else (t :: g) :: gs

def showNums (xs : List Nat) : String := String.intercalate " " (xs.map toString)

def showBool (b : Bool) : String := if b then "1" else "0"

def showOptNat : Option Nat → String
  | none => "none"
  | some n => toString n

def optGroup : List String → Option (List Nat)
  | "0" :: _ => none
  | _ :: rest => some (nums rest)
  | [] => none

def showRoute : Route.Route → String
  | .shell => "shell"
  | .client => "client"
  | .ui => "ui"
  | .runtime => "runtime"
  | .mdx i => s!"mdx {i}"
  | .app => "app"
  | .signal => "signal"
  | .live => "live"
  | .methodNotAllowed => "method_not_allowed"
  | .notFound => "not_found"

def parseMethod : Nat → Route.Method
  | 0 => .get
  | 1 => .head
  | 2 => .post
  | _ => .other

def routeOfKind : Nat → Route.Route
  | 0 => .shell
  | 1 => .client
  | 2 => .ui
  | 3 => .runtime
  | 4 => .mdx 0
  | 5 => .app
  | 6 => .signal
  | 7 => .live
  | 8 => .methodNotAllowed
  | _ => .notFound

def showVerdict : Session.Verdict → String
  | .ok => "ok"
  | .badHost => "bad_host"
  | .badOrigin => "bad_origin"
  | .badToken => "bad_token"

def queueOps (cap : Nat) (ts : List String) : String :=
  let rec go (s : SignalQueue.State) (ts : List String) (out : List String) : List String :=
    match ts with
    | [] => (s!"size {s.items.length} refused {s.refused}" :: out).reverse
    | t :: rest =>
      if t == "s" then
        let r := match s.items with
          | [] => "none"
          | x :: _ => toString x
        go (SignalQueue.shift s) rest (r :: out)
      else if t == "d" then
        go (SignalQueue.drain s) rest (("[" ++ showNums s.items ++ "]") :: out)
      else
        let x := (t.toNat?).getD 0
        let s' := SignalQueue.push cap s x
        go s' rest (showBool (s'.accepted.length != s.accepted.length) :: out)
  String.intercalate ";" (go SignalQueue.empty ts [])

/-- A single queue projection of a two-queue schedule. Checkpoints
    record waiter identities and FIFO counters after one microtask turn. -/
def waiterOps (cap : Nat) (ts : List String) : String :=
  let rec go (s : Waiters.State) (ts : List String) (out : List String) : List String :=
    match ts with
    | [] => out.reverse
    | "c" :: rest =>
      let ids := "[" ++ showNums s.resolved ++ "][" ++ showNums s.pending ++ "]"
      go s rest ((s!"{s.queue.items.length}/{s.queue.refused}" ++ ids) :: out)
    | t :: rest =>
      let op : Waiters.Op := match t with
        | "w" => .wait
        | "s" => .shift
        | "d" => .drain
        | _ => .push ((t.toNat?).getD 0)
      go (Waiters.step cap s op) rest out
  String.intercalate ";" (go Waiters.empty ts [])

def respond (line : String) : String :=
  match line.splitOn " " with
  | "E" :: rest => showNums (Escape.escape (nums rest))
  | "T" :: rest =>
    match splitBar rest with
    | [a, b] => showBool (Token.tokensEqual (nums a) (nums b))
    | _ => "error"
  | "L" :: rest => showNums (Host.asciiLower (nums rest))
  | "S" :: rest => showBool (Host.isRebindSafeName (nums rest))
  | "D" :: rest => showNums (Host.displayHost (nums rest))
  | "H" :: p80 :: rest =>
    match splitBar rest with
    | [hdr, bind, suffix] =>
      showBool (Host.isAllowedHost (optGroup hdr) (nums bind) (nums suffix) (p80 == "1"))
    | _ => "error"
  | "O" :: rest =>
    match splitBar rest with
    | [o, h] => showBool (Host.isAllowedOrigin (optGroup o) (optGroup h))
    | _ => "error"
  | "I" :: rest => showOptNat (Route.parseIndex (nums rest))
  | "R" :: m :: count :: app :: rest =>
    showRoute (Route.classify (parseMethod ((m.toNat?).getD 3)) (nums rest) ((count.toNat?).getD 0) (app == "1"))
  | ["A", kind, h, o, t] =>
    showVerdict (Session.authorize (routeOfKind ((kind.toNat?).getD 9)) (h == "1") (o == "1") (t == "1"))
  | "V" :: rest =>
    let events := (nums rest).map (fun n => if n == 0 then Liveness.Event.opn else Liveness.Event.cls)
    let s := Liveness.run Liveness.init events
    s!"{s.live} {showBool s.ever} {showBool s.closed}"
  | "P" :: cap :: rest => waiterOps ((cap.toNat?).getD 0) rest
  | "Q" :: cap :: rest => queueOps ((cap.toNat?).getD 0) rest
  | "W" :: rest =>
    match WindowSize.parseWindowSize (nums rest) with
    | none => "none"
    | some (w, h) => s!"{w} {h}"
  | _ => "error"

partial def loop (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then
    return
  let clean := String.ofList (line.toList.filter (fun c => c != '\n' && c != '\r'))
  stdout.putStrLn (respond clean)
  loop stdin stdout

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  loop stdin stdout
  stdout.flush
