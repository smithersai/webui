import WebuiVerify.Token
import WebuiVerify.Host
import WebuiVerify.Route

/-
Model of `authorize` (src/route.ts) and its composition with the `Host`,
`Origin`, and token checks as wired in `startServer` (src/server.ts).

The end-to-end statements: a signal reaches the agent, and a liveness socket
is counted, only for a request that presents the exact session token from the
page's own origin under an acceptable `Host`.
-/
namespace WebuiVerify.Session

open WebuiVerify.Route (Route)
open WebuiVerify.Host (isAllowedHost isAllowedOrigin asciiLower httpPrefix hostName isRebindSafeName)
open WebuiVerify.Token (tokensEqual tokensEqual_iff)

inductive Verdict where
  | ok | badHost | badOrigin | badToken
  deriving DecidableEq, Repr

/-- The routes that change server state. -/
def gated : Route → Bool
  | .signal => true
  | .live => true
  | _ => false

/-- `authorize`. -/
def authorize (r : Route) (hostOk originOk tokenOk : Bool) : Verdict :=
  if hostOk = false then .badHost
  else if gated r = false then .ok
  else if originOk = false then .badOrigin
  else if tokenOk = true then .ok
  else .badToken

/-- Nothing is served under an unacceptable `Host`. -/
theorem authorize_ok_host (r : Route) (h o t : Bool) (hv : authorize r h o t = .ok) : h = true := by
  cases h <;> simp_all [authorize]

/-- A state-changing route needs all three checks. -/
theorem authorize_ok_gated (r : Route) (h o t : Bool) (hg : gated r = true)
    (hv : authorize r h o t = .ok) : h = true ∧ o = true ∧ t = true := by
  cases h <;> cases o <;> cases t <;> simp_all [authorize]

/-- Content routes depend only on `Host`. -/
theorem authorize_ungated (r : Route) (o t : Bool) (hg : gated r = false) :
    authorize r true o t = .ok := by
  simp [authorize, hg]

/-- A bad `Host` is reported first, whatever else is wrong. -/
theorem authorize_bad_host (r : Route) (o t : Bool) : authorize r false o t = .badHost := by
  simp [authorize]

/-- A missing or wrong token on a state-changing route is refused. -/
theorem authorize_bad_token (r : Route) (hg : gated r = true) : authorize r true true false = .badToken := by
  simp [authorize, hg]

/-- A cross-site origin on a state-changing route is refused even with the right token. -/
theorem authorize_bad_origin (r : Route) (t : Bool) (hg : gated r = true) :
    authorize r true false t = .badOrigin := by
  simp [authorize, hg]

theorem gated_iff (r : Route) : gated r = true ↔ r = .signal ∨ r = .live := by
  cases r <;> simp [gated]

/-- The gate as `startServer` evaluates it for one request. -/
def gate (r : Route) (hostHeader origin : Option (List Nat)) (bindName suffix : List Nat)
    (port80 : Bool) (sent : Option (List Nat)) (token : List Nat) : Verdict :=
  authorize r (isAllowedHost hostHeader bindName suffix port80) (isAllowedOrigin origin hostHeader)
    (match sent with
     | none => false
     | some g => tokensEqual g token)

/--
A signal is accepted only from a request that carries the exact session token,
a `Host` header that passed the rebinding check, and either no `Origin` or the
page's own origin.
-/
theorem signal_requires_session (hostHeader origin : Option (List Nat)) (bindName suffix : List Nat)
    (port80 : Bool) (sent : Option (List Nat)) (token : List Nat)
    (h : gate .signal hostHeader origin bindName suffix port80 sent token = .ok) :
    sent = some token ∧
    isAllowedHost hostHeader bindName suffix port80 = true ∧
    isAllowedOrigin origin hostHeader = true := by
  unfold gate at h
  obtain ⟨hh, ho, ht⟩ := authorize_ok_gated .signal _ _ _ rfl h
  refine ⟨?_, hh, ho⟩
  cases sent with
  | none => simp at ht
  | some g =>
    simp at ht
    rw [(tokensEqual_iff g token).mp ht]

/-- The same holds for the liveness socket: a foreign page cannot open or end the session. -/
theorem live_requires_session (hostHeader origin : Option (List Nat)) (bindName suffix : List Nat)
    (port80 : Bool) (sent : Option (List Nat)) (token : List Nat)
    (h : gate .live hostHeader origin bindName suffix port80 sent token = .ok) :
    sent = some token ∧
    isAllowedHost hostHeader bindName suffix port80 = true ∧
    isAllowedOrigin origin hostHeader = true := by
  unfold gate at h
  obtain ⟨hh, ho, ht⟩ := authorize_ok_gated .live _ _ _ rfl h
  refine ⟨?_, hh, ho⟩
  cases sent with
  | none => simp at ht
  | some g =>
    simp at ht
    rw [(tokensEqual_iff g token).mp ht]

/-- Cross-site request forgery: a browser request from another origin never yields a signal, even with the token. -/
theorem csrf_refused (hostHeader o : List Nat) (bindName suffix : List Nat) (port80 : Bool)
    (sent : Option (List Nat)) (token : List Nat)
    (hne : asciiLower o ≠ httpPrefix ++ asciiLower hostHeader) :
    gate .signal (some hostHeader) (some o) bindName suffix port80 sent token ≠ .ok := by
  intro h
  obtain ⟨_, _, ho⟩ := signal_requires_session _ _ _ _ _ _ _ h
  rw [WebuiVerify.Host.isAllowedOrigin_cross_site o hostHeader hne] at ho
  cases ho

/-- A request without the token never yields a signal. -/
theorem tokenless_refused (hostHeader origin : Option (List Nat)) (bindName suffix : List Nat)
    (port80 : Bool) (token : List Nat) :
    gate .signal hostHeader origin bindName suffix port80 none token ≠ .ok := by
  intro h
  obtain ⟨hg, _, _⟩ := signal_requires_session _ _ _ _ _ _ _ h
  cases hg

/-- No route at all, including the shell that carries the token, is served without an acceptable `Host`. -/
theorem any_route_requires_host (r : Route) (hostHeader origin : Option (List Nat))
    (bindName suffix : List Nat) (port80 : Bool) (sent : Option (List Nat)) (token : List Nat)
    (h : gate r hostHeader origin bindName suffix port80 sent token = .ok) :
    isAllowedHost hostHeader bindName suffix port80 = true :=
  authorize_ok_host r _ _ _ h

/-- A forged `POST /__signal__` with `Host: 127.0.0.1:8080`, `Origin: http://evil.com`, and the right token is refused. -/
theorem gate_example :
    gate .signal (some [49, 50, 55, 46, 48, 46, 48, 46, 49, 58, 56, 48, 56, 48])
      (some [104, 116, 116, 112, 58, 47, 47, 101, 118, 105, 108, 46, 99, 111, 109])
      [49, 50, 55, 46, 48, 46, 48, 46, 49] [58, 56, 48, 56, 48] false (some [97, 98]) [97, 98] = .badOrigin := by
  decide

/-- The same request from the page itself, with no `Origin` mismatch, is accepted. -/
theorem gate_ok_example :
    gate .signal (some [49, 50, 55, 46, 48, 46, 48, 46, 49, 58, 56, 48, 56, 48])
      (some [104, 116, 116, 112, 58, 47, 47, 49, 50, 55, 46, 48, 46, 48, 46, 49, 58, 56, 48, 56, 48])
      [49, 50, 55, 46, 48, 46, 48, 46, 49] [58, 56, 48, 56, 48] false (some [97, 98]) [97, 98] = .ok := by
  decide

end WebuiVerify.Session
