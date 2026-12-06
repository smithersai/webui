/**
 * Pure security primitives for the local render server.
 *
 * Every function here is total, synchronous, and free of I/O, so each one has a
 * Lean 4 model in `verify/lean/`, an SMT model in `verify/smt/`, and a
 * differential fuzz target in `fuzz/`. `verify/smt/model_pins.json` hashes the
 * source of each function: change one and the SMT suite fails until the models
 * are re-reviewed.
 */

/** Hard limits enforced on untrusted input. */
export const LIMITS = {
  /** Largest accepted `/__signal__` request body, in bytes. */
  signalBodyBytes: 1048576,
  /** Longest signal name kept; longer names are truncated. */
  signalNameLength: 256,
  /** Most signals buffered while the consumer is busy; further posts get 429. */
  signalQueue: 1024,
  /** Most decimal digits accepted in a `/__mdx__/<n>.js` index. */
  mdxIndexDigits: 6,
  /** Smallest accepted window edge, in pixels. */
  windowMin: 100,
  /** Largest accepted window edge, in pixels. */
  windowMax: 16384,
  /** Most decimal digits accepted per window edge. */
  windowDigits: 5,
  /** Random bytes in a session token (hex-encoded to twice this length). */
  tokenBytes: 32,
} as const

/** The characters `escapeHtml` rewrites, and the entity each becomes. */
export const HTML_ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
} as const

/**
 * Escape text for an HTML text node or a quoted attribute value.
 *
 * The output never contains `<`, `>`, `"`, or `'`, and every `&` in it starts
 * one of the five entities in `HTML_ENTITIES`.
 */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ENTITIES[c as keyof typeof HTML_ENTITIES])
}

/** Create a fresh session token: `LIMITS.tokenBytes` random bytes, hex-encoded. */
export function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LIMITS.tokenBytes))
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

/**
 * Compare two tokens without an early exit on the first differing character.
 *
 * Returns `true` exactly when the strings are equal.
 */
export function tokensEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Lowercase ASCII `A`–`Z` only; every other code unit is left unchanged. */
export function asciiLower(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    out += String.fromCharCode(c >= 65 && c <= 90 ? c + 32 : c)
  }
  return out
}

/** Whether `s` is non-empty and holds only ASCII digits and dots (an IPv4 literal shape). */
export function isDottedDigits(s: string): boolean {
  if (s.length === 0) return false
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (!((c >= 48 && c <= 57) || c === 46)) return false
  }
  return true
}

/** Whether `s` is `[` + one or more of `0-9 a-f : .` + `]` (a bracketed IPv6 literal shape). */
export function isBracketedIpv6(s: string): boolean {
  if (s.length < 3) return false
  if (s.charCodeAt(0) !== 91 || s.charCodeAt(s.length - 1) !== 93) return false
  for (let i = 1; i < s.length - 1; i++) {
    const c = s.charCodeAt(i)
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102) || c === 58 || c === 46)) return false
  }
  return true
}

/**
 * Whether a lowercased `Host` name can never be an attacker-controlled DNS name.
 *
 * `localhost` and IP literals qualify. A DNS-rebinding attack needs the browser
 * to send the attacker's own domain as `Host`, which this rejects.
 */
export function isRebindSafeName(name: string): boolean {
  if (name === 'localhost') return true
  if (isDottedDigits(name)) return true
  return isBracketedIpv6(name)
}

/** The host to print in a URL for a bind address: wildcards become loopback, IPv6 gets brackets. */
export function displayHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::') return '[::1]'
  if (host.includes(':')) return `[${host}]`
  return host
}

/** Whether `host` is safe to bind and to place in a browser command line. */
export function isValidBindHost(host: string): boolean {
  return /^[A-Za-z0-9.:_-]{1,253}$/.test(host)
}

/**
 * Whether a request's `Host` header is acceptable for a server bound to `bindHost:port`.
 *
 * The header must end in `:<port>` (or carry no port when `port` is 80), and
 * its name must be rebind-safe or equal the bind host.
 */
export function isAllowedHost(header: string | null, bindHost: string, port: number): boolean {
  if (header === null) return false
  const h = asciiLower(header)
  const suffix = `:${port}`
  let name: string
  if (h.endsWith(suffix)) name = h.slice(0, h.length - suffix.length)
  else if (port === 80) name = h
  else return false
  return isRebindSafeName(name) || name === asciiLower(displayHost(bindHost))
}

/**
 * Whether a request's `Origin` header is acceptable.
 *
 * Browsers attach `Origin` to every cross-origin POST and WebSocket handshake.
 * A present `Origin` must be exactly `http://<Host header>`; an absent one is
 * a non-browser client, which the session token still gates.
 */
export function isAllowedOrigin(origin: string | null, host: string | null): boolean {
  if (origin === null) return true
  if (host === null) return false
  return asciiLower(origin) === `http://${asciiLower(host)}`
}

/**
 * Parse a `WxH` window size.
 *
 * Returns `null` unless both edges are 1 to `LIMITS.windowDigits` ASCII digits
 * and fall within `LIMITS.windowMin`..`LIMITS.windowMax`.
 */
export function parseWindowSize(s: string): { w: number; h: number } | null {
  const x = s.indexOf('x')
  if (x < 0) return null
  const w = parseEdge(s.slice(0, x))
  const h = parseEdge(s.slice(x + 1))
  if (w === null || h === null) return null
  return { w, h }
}

function parseEdge(s: string): number | null {
  if (s.length === 0 || s.length > LIMITS.windowDigits) return null
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const d = s.charCodeAt(i) - 48
    if (d < 0 || d > 9) return null
    n = n * 10 + d
  }
  if (n < LIMITS.windowMin || n > LIMITS.windowMax) return null
  return n
}

/** Coerce an untrusted signal name to a string of at most `LIMITS.signalNameLength` code units. */
export function normalizeSignalName(v: unknown): string {
  const s = typeof v === 'string' ? v : v === undefined || v === null ? 'unknown' : String(v)
  return s.length > LIMITS.signalNameLength ? s.slice(0, LIMITS.signalNameLength) : s
}
