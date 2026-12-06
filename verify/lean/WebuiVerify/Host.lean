/-
Model of the `Host` / `Origin` gate (src/security.ts): `asciiLower`,
`isDottedDigits`, `isBracketedIpv6`, `isRebindSafeName`, `displayHost`,
`isAllowedHost`, `isAllowedOrigin`.

The property that matters: a browser tricked by DNS rebinding sends the
attacker's own domain name as `Host`. Such a name is never accepted, so the
attacker's page cannot read the shell (and with it the session token).
-/
namespace WebuiVerify.Host

/-- `c >= 65 && c <= 90 ? c + 32 : c`. -/
def lowerUnit (c : Nat) : Nat := if 65 ≤ c ∧ c ≤ 90 then c + 32 else c

def asciiLower : List Nat → List Nat
  | [] => []
  | c :: cs => lowerUnit c :: asciiLower cs

theorem lowerUnit_of_upper (c : Nat) (h : 65 ≤ c ∧ c ≤ 90) : lowerUnit c = c + 32 := by
  unfold lowerUnit
  exact ite_eq_left h

theorem lowerUnit_of_not_upper (c : Nat) (h : ¬ (65 ≤ c ∧ c ≤ 90)) : lowerUnit c = c := by
  unfold lowerUnit
  exact ite_eq_right h

/-- No lowercased unit is an ASCII capital. -/
theorem lowerUnit_not_upper (c : Nat) : ¬ (65 ≤ lowerUnit c ∧ lowerUnit c ≤ 90) := by
  by_cases h : 65 ≤ c ∧ c ≤ 90
  · rw [lowerUnit_of_upper c h]; omega
  · rw [lowerUnit_of_not_upper c h]; exact h

theorem lowerUnit_idem (c : Nat) : lowerUnit (lowerUnit c) = lowerUnit c :=
  lowerUnit_of_not_upper _ (lowerUnit_not_upper c)

theorem asciiLower_idem : ∀ (s : List Nat), asciiLower (asciiLower s) = asciiLower s
  | [] => rfl
  | c :: cs => by simp [asciiLower, lowerUnit_idem, asciiLower_idem cs]

theorem asciiLower_length : ∀ (s : List Nat), (asciiLower s).length = s.length
  | [] => rfl
  | c :: cs => by simp [asciiLower, asciiLower_length cs]

/-- A unit `isDottedDigits` accepts: an ASCII digit or `.`. -/
def dottedUnit (c : Nat) : Bool := decide ((48 ≤ c ∧ c ≤ 57) ∨ c = 46)

/-- A unit `isBracketedIpv6` accepts between the brackets: `0-9`, `a-f`, `:`, `.`. -/
def v6Unit (c : Nat) : Bool := decide ((48 ≤ c ∧ c ≤ 57) ∨ (97 ≤ c ∧ c ≤ 102) ∨ c = 58 ∨ c = 46)

def isDottedDigits (s : List Nat) : Bool :=
  match s with
  | [] => false
  | c :: cs => (c :: cs).all dottedUnit

def isBracketedIpv6 (s : List Nat) : Bool :=
  match s with
  | [] => false
  | c :: rest =>
    if c = 91 then
      if 2 ≤ rest.length then
        if rest.getLast? = some 93 then rest.dropLast.all v6Unit else false
      else false
    else false

/-- `localhost`. -/
def localhost : List Nat := [108, 111, 99, 97, 108, 104, 111, 115, 116]

def isRebindSafeName (n : List Nat) : Bool :=
  decide (n = localhost) || isDottedDigits n || isBracketedIpv6 n

theorem dottedUnit_not_letter (c : Nat) (h : dottedUnit c = true) :
    ¬ (65 ≤ c ∧ c ≤ 90) ∧ ¬ (97 ≤ c ∧ c ≤ 122) := by
  have h' : (48 ≤ c ∧ c ≤ 57) ∨ c = 46 := by simpa [dottedUnit] using h
  constructor <;> omega

theorem isDottedDigits_all (s : List Nat) (h : isDottedDigits s = true) :
    ∀ c, c ∈ s → dottedUnit c = true := by
  cases s with
  | nil => simp [isDottedDigits] at h
  | cons d ds =>
    intro c hc
    simp only [isDottedDigits] at h
    exact List.all_eq_true.mp h c hc

theorem isBracketedIpv6_head (s : List Nat) (h : isBracketedIpv6 s = true) : s.head? = some 91 := by
  cases s with
  | nil => simp [isBracketedIpv6] at h
  | cons c rest =>
    by_cases hc : c = 91
    · simp [hc]
    · simp [isBracketedIpv6, hc] at h

theorem rebindSafe_cases (n : List Nat) (h : isRebindSafeName n = true) :
    n = localhost ∨ isDottedDigits n = true ∨ isBracketedIpv6 n = true := by
  by_cases h1 : n = localhost
  · exact Or.inl h1
  · cases h2 : isDottedDigits n with
    | true => exact Or.inr (Or.inl rfl)
    | false =>
      cases h3 : isBracketedIpv6 n with
      | true => exact Or.inr (Or.inr rfl)
      | false => simp [isRebindSafeName, h1, h2, h3] at h

/-- A name that is not `localhost`, is not bracketed, and has any unit other than a digit or dot is not rebind-safe. -/
theorem dns_name_rejected (n : List Nat) (h1 : n ≠ localhost) (h2 : n.head? ≠ some 91)
    (c : Nat) (hc : c ∈ n) (h3 : dottedUnit c = false) : isRebindSafeName n = false := by
  cases h : isRebindSafeName n with
  | false => rfl
  | true =>
    rcases rebindSafe_cases n h with e | e | e
    · exact absurd e h1
    · have hd := isDottedDigits_all n e c hc
      rw [h3] at hd
      cases hd
    · exact absurd (isBracketedIpv6_head n e) h2

/-- Any DNS name containing an ASCII letter (every registrable domain) is not rebind-safe, unless it is `localhost`. -/
theorem letter_name_rejected (n : List Nat) (h1 : n ≠ localhost) (h2 : n.head? ≠ some 91)
    (c : Nat) (hc : c ∈ n) (hl : (65 ≤ c ∧ c ≤ 90) ∨ (97 ≤ c ∧ c ≤ 122)) :
    isRebindSafeName n = false := by
  apply dns_name_rejected n h1 h2 c hc
  cases hd : dottedUnit c with
  | false => rfl
  | true =>
    have := dottedUnit_not_letter c hd
    omega

theorem rebindSafe_localhost_example : isRebindSafeName localhost = true := by decide

/-- `127.0.0.1`. -/
theorem rebindSafe_ipv4_example : isRebindSafeName [49, 50, 55, 46, 48, 46, 48, 46, 49] = true := by decide

/-- `[::1]`. -/
theorem rebindSafe_ipv6_example : isRebindSafeName [91, 58, 58, 49, 93] = true := by decide

/-- `evil.com`. -/
theorem rebindSafe_dns_example : isRebindSafeName [101, 118, 105, 108, 46, 99, 111, 109] = false := by decide

/-- `127.0.0.1.nip.io`: an IP-looking prefix does not help a DNS name. -/
theorem rebindSafe_nip_example : isRebindSafeName [49, 50, 55, 46, 48, 46, 48, 46, 49, 46, 110, 105, 112, 46, 105, 111] = false := by decide

/-- `[evil]`: brackets do not smuggle a name through. -/
theorem rebindSafe_bracket_example : isRebindSafeName [91, 101, 118, 105, 108, 93] = false := by decide

def stripPrefix : List Nat → List Nat → Option (List Nat)
  | [], s => some s
  | _ :: _, [] => none
  | p :: ps, c :: cs => if p = c then stripPrefix ps cs else none

theorem stripPrefix_some : ∀ (p s r : List Nat), stripPrefix p s = some r → s = p ++ r
  | [], s, r, h => by
      simp [stripPrefix] at h
      subst h
      rfl
  | _ :: _, [], r, h => by simp [stripPrefix] at h
  | p :: ps, c :: cs, r, h => by
      by_cases hpc : p = c
      · subst hpc
        simp [stripPrefix] at h
        exact congrArg (List.cons p) (stripPrefix_some ps cs r h)
      · simp [stripPrefix, hpc] at h

theorem stripPrefix_append : ∀ (p r : List Nat), stripPrefix p (p ++ r) = some r
  | [], r => by simp [stripPrefix]
  | p :: ps, r => by simp [stripPrefix, stripPrefix_append ps r]

/-- `s.endsWith(suf) ? s.slice(0, s.length - suf.length) : none`. -/
def stripSuffix (suf s : List Nat) : Option (List Nat) :=
  match stripPrefix suf.reverse s.reverse with
  | none => none
  | some r => some r.reverse

theorem stripSuffix_some (suf s r : List Nat) (h : stripSuffix suf s = some r) : s = r ++ suf := by
  cases hp : stripPrefix suf.reverse s.reverse with
  | none => simp [stripSuffix, hp] at h
  | some t =>
    simp [stripSuffix, hp] at h
    have h2 := congrArg List.reverse (stripPrefix_some _ _ _ hp)
    simp at h2
    subst h
    exact h2

theorem stripSuffix_append (suf r : List Nat) : stripSuffix suf (r ++ suf) = some r := by
  simp [stripSuffix, List.reverse_append, stripPrefix_append]

/-- The name part of a lowercased `Host` header: the header minus `:<port>`, or the whole header on port 80. -/
def hostName (h suffix : List Nat) (port80 : Bool) : Option (List Nat) :=
  match stripSuffix suffix h with
  | some name => some name
  | none => if port80 = true then some h else none

/--
`isAllowedHost`. `bindName` is `asciiLower (displayHost bindHost)` and `suffix`
is the code units of `":" + port`.
-/
def isAllowedHost (header : Option (List Nat)) (bindName suffix : List Nat) (port80 : Bool) : Bool :=
  match header with
  | none => false
  | some raw =>
    match hostName (asciiLower raw) suffix port80 with
    | none => false
    | some name => isRebindSafeName name || decide (name = bindName)

/-- A request with no `Host` header is refused. -/
theorem isAllowedHost_none (bindName suffix : List Nat) (port80 : Bool) :
    isAllowedHost none bindName suffix port80 = false := rfl

theorem isAllowedHost_sound (raw bindName suffix : List Nat) (port80 : Bool)
    (h : isAllowedHost (some raw) bindName suffix port80 = true) :
    ∃ name, hostName (asciiLower raw) suffix port80 = some name ∧
      (isRebindSafeName name = true ∨ name = bindName) := by
  cases hn : hostName (asciiLower raw) suffix port80 with
  | none => simp [isAllowedHost, hn] at h
  | some name =>
    simp [isAllowedHost, hn] at h
    exact ⟨name, rfl, h⟩

/-- Off port 80, an accepted header ends in `:<port>`: a request aimed at another port's origin is refused. -/
theorem isAllowedHost_port (raw bindName suffix : List Nat)
    (h : isAllowedHost (some raw) bindName suffix false = true) :
    ∃ name, asciiLower raw = name ++ suffix := by
  obtain ⟨name, hn, _⟩ := isAllowedHost_sound raw bindName suffix false h
  cases hs : stripSuffix suffix (asciiLower raw) with
  | none => simp [hostName, hs] at hn
  | some n => exact ⟨n, stripSuffix_some _ _ _ hs⟩

/--
DNS rebinding is refused. If the lowercased header is `name:<port>` and `name`
is an attacker-controlled DNS name (not `localhost`, not the bind host, not
bracketed, and containing a unit other than a digit or dot), the request is
rejected.
-/
theorem dns_rebinding_rejected (raw name bindName suffix : List Nat)
    (hraw : asciiLower raw = name ++ suffix) (h1 : name ≠ localhost) (h2 : name.head? ≠ some 91)
    (c : Nat) (hc : c ∈ name) (h3 : dottedUnit c = false) (h4 : name ≠ bindName) :
    isAllowedHost (some raw) bindName suffix false = false := by
  cases h : isAllowedHost (some raw) bindName suffix false with
  | false => rfl
  | true =>
    obtain ⟨n, hn, hsafe⟩ := isAllowedHost_sound raw bindName suffix false h
    have e : hostName (asciiLower raw) suffix false = some name := by
      simp [hostName, hraw, stripSuffix_append]
    rw [e] at hn
    injection hn with hn
    subst hn
    rcases hsafe with hs | hb
    · have hr := dns_name_rejected _ h1 h2 c hc h3
      rw [hr] at hs
      cases hs
    · exact absurd hb h4

/-- `evil.com:8080` against a server bound to `127.0.0.1:8080`. -/
theorem isAllowedHost_rebinding_example :
    isAllowedHost (some [101, 118, 105, 108, 46, 99, 111, 109, 58, 56, 48, 56, 48]) [49, 50, 55, 46, 48, 46, 48, 46, 49] [58, 56, 48, 56, 48] false = false := by decide

/-- `LocalHost:8080` against a server bound to `127.0.0.1:8080`. -/
theorem isAllowedHost_localhost_example :
    isAllowedHost (some [76, 111, 99, 97, 108, 72, 111, 115, 116, 58, 56, 48, 56, 48]) [49, 50, 55, 46, 48, 46, 48, 46, 49] [58, 56, 48, 56, 48] false = true := by decide

/-- `127.0.0.1:8081` against a server bound to `127.0.0.1:8080`: wrong port. -/
theorem isAllowedHost_wrong_port_example :
    isAllowedHost (some [49, 50, 55, 46, 48, 46, 48, 46, 49, 58, 56, 48, 56, 49]) [49, 50, 55, 46, 48, 46, 48, 46, 49] [58, 56, 48, 56, 48] false = false := by decide

/-- `0.0.0.0`. -/
def wildcard4 : List Nat := [48, 46, 48, 46, 48, 46, 48]
/-- `127.0.0.1`. -/
def loopback4 : List Nat := [49, 50, 55, 46, 48, 46, 48, 46, 49]
/-- `::`. -/
def wildcard6 : List Nat := [58, 58]
/-- `[::1]`. -/
def loopback6 : List Nat := [91, 58, 58, 49, 93]

/-- `displayHost`: wildcards become loopback, other IPv6 literals gain brackets. -/
def displayHost (h : List Nat) : List Nat :=
  if h = wildcard4 then loopback4
  else if h = wildcard6 then loopback6
  else if 58 ∈ h then 91 :: (h ++ [93])
  else h

theorem displayHost_wildcard4 : displayHost wildcard4 = loopback4 := by decide

theorem displayHost_wildcard6 : displayHost wildcard6 = loopback6 := by decide

theorem displayHost_v6 (h : List Nat) (h1 : h ≠ wildcard4) (h2 : h ≠ wildcard6) (h3 : 58 ∈ h) :
    displayHost h = 91 :: (h ++ [93]) := by
  unfold displayHost
  rw [ite_eq_right h1, ite_eq_right h2, ite_eq_left h3]

theorem displayHost_plain (h : List Nat) (h1 : h ≠ wildcard4) (h2 : h ≠ wildcard6) (h3 : ¬ 58 ∈ h) :
    displayHost h = h := by
  unfold displayHost
  rw [ite_eq_right h1, ite_eq_right h2, ite_eq_right h3]

/-- The printed URL never names a wildcard address, which a browser cannot open. -/
theorem displayHost_never_wildcard (h : List Nat) :
    displayHost h ≠ wildcard4 ∧ displayHost h ≠ wildcard6 := by
  by_cases h1 : h = wildcard4
  · rw [h1]; decide
  by_cases h2 : h = wildcard6
  · rw [h2]; decide
  by_cases h3 : 58 ∈ h
  · rw [displayHost_v6 h h1 h2 h3]
    constructor <;> (intro e; simp [wildcard4, wildcard6] at e)
  · rw [displayHost_plain h h1 h2 h3]
    exact ⟨h1, h2⟩

/-- `http://`. -/
def httpPrefix : List Nat := [104, 116, 116, 112, 58, 47, 47]

/-- `isAllowedOrigin`: absent is allowed; present must be `http://` + the `Host` header. -/
def isAllowedOrigin (origin host : Option (List Nat)) : Bool :=
  match origin with
  | none => true
  | some o =>
    match host with
    | none => false
    | some h => decide (asciiLower o = httpPrefix ++ asciiLower h)

theorem isAllowedOrigin_absent (host : Option (List Nat)) : isAllowedOrigin none host = true := rfl

/-- A present `Origin` is accepted only when it is the page's own origin. -/
theorem isAllowedOrigin_same_origin (o : List Nat) (host : Option (List Nat))
    (hh : isAllowedOrigin (some o) host = true) :
    ∃ h, host = some h ∧ asciiLower o = httpPrefix ++ asciiLower h := by
  cases host with
  | none => simp [isAllowedOrigin] at hh
  | some h =>
    simp [isAllowedOrigin] at hh
    exact ⟨h, rfl, hh⟩

/-- A cross-site `Origin` is refused. -/
theorem isAllowedOrigin_cross_site (o h : List Nat) (hne : asciiLower o ≠ httpPrefix ++ asciiLower h) :
    isAllowedOrigin (some o) (some h) = false := by
  simp [isAllowedOrigin, hne]

/-- `Origin: http://evil.com` with `Host: 127.0.0.1:8080`. -/
theorem isAllowedOrigin_example :
    isAllowedOrigin (some [104, 116, 116, 112, 58, 47, 47, 101, 118, 105, 108, 46, 99, 111, 109]) (some [49, 50, 55, 46, 48, 46, 48, 46, 49, 58, 56, 48, 56, 48]) = false := by decide

end WebuiVerify.Host
