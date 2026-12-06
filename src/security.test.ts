import { describe, it, expect } from 'vitest'
import {
  LIMITS,
  HTML_ENTITIES,
  asciiLower,
  createToken,
  displayHost,
  escapeHtml,
  isAllowedHost,
  isAllowedOrigin,
  isBracketedIpv6,
  isDottedDigits,
  isRebindSafeName,
  isValidBindHost,
  normalizeSignalName,
  parseWindowSize,
  tokensEqual,
} from './security.ts'

describe('escapeHtml', () => {
  it('rewrites each of the five special characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })

  it('leaves ordinary text unchanged', () => {
    expect(escapeHtml('Refactor plan — phase 1')).toBe('Refactor plan — phase 1')
  })

  it('neutralizes a title that tries to close the element', () => {
    const out = escapeHtml('</title><script>alert(1)</script>')
    expect(out).not.toMatch(/[<>"']/)
    expect(out).toBe('&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('double-escapes existing entities instead of trusting them', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;')
  })

  it('keeps lone surrogates and astral characters intact', () => {
    expect(escapeHtml('\ud800<\u{1f600}')).toBe('\ud800&lt;\u{1f600}')
  })

  it('has an entity for every character its pattern matches', () => {
    expect(Object.keys(HTML_ENTITIES).sort()).toEqual(['"', '&', "'", '<', '>'])
  })
})

describe('createToken / tokensEqual', () => {
  it('creates a lowercase hex token of twice tokenBytes characters', () => {
    expect(createToken()).toMatch(new RegExp(`^[0-9a-f]{${LIMITS.tokenBytes * 2}}$`))
  })

  it('creates a different token each call', () => {
    const seen = new Set(Array.from({ length: 64 }, () => createToken()))
    expect(seen.size).toBe(64)
  })

  it('accepts only an identical string', () => {
    const t = createToken()
    expect(tokensEqual(t, t)).toBe(true)
    expect(tokensEqual(t, `${t.slice(0, -1)}${t.endsWith('0') ? '1' : '0'}`)).toBe(false)
    expect(tokensEqual(t, t.slice(0, -1))).toBe(false)
    expect(tokensEqual(t, `${t}0`)).toBe(false)
    expect(tokensEqual('', '')).toBe(true)
    expect(tokensEqual('', t)).toBe(false)
  })

  it('distinguishes code units that differ only above bit 8', () => {
    expect(tokensEqual('a', 'š')).toBe(false)
  })
})

describe('host name classification', () => {
  it('asciiLower touches only A-Z', () => {
    expect(asciiLower('LocalHost:80')).toBe('localhost:80')
    expect(asciiLower('Kİ')).toBe('Kİ')
  })

  it('isDottedDigits accepts IPv4 shapes only', () => {
    expect(isDottedDigits('127.0.0.1')).toBe(true)
    expect(isDottedDigits('')).toBe(false)
    expect(isDottedDigits('127.0.0.1.evil.com')).toBe(false)
    expect(isDottedDigits('1e3')).toBe(false)
  })

  it('isBracketedIpv6 accepts bracketed hex/colon/dot only', () => {
    expect(isBracketedIpv6('[::1]')).toBe(true)
    expect(isBracketedIpv6('[::ffff:127.0.0.1]')).toBe(true)
    expect(isBracketedIpv6('[]')).toBe(false)
    expect(isBracketedIpv6('::1')).toBe(false)
    expect(isBracketedIpv6('[evil.com]')).toBe(false)
    expect(isBracketedIpv6('[::1]x')).toBe(false)
  })

  it('isRebindSafeName rejects DNS names', () => {
    expect(isRebindSafeName('localhost')).toBe(true)
    expect(isRebindSafeName('10.0.0.5')).toBe(true)
    expect(isRebindSafeName('[::1]')).toBe(true)
    expect(isRebindSafeName('evil.com')).toBe(false)
    expect(isRebindSafeName('localhost.evil.com')).toBe(false)
    expect(isRebindSafeName('127.0.0.1.nip.io')).toBe(false)
  })
})

describe('displayHost / isValidBindHost', () => {
  it('maps wildcards to loopback and brackets IPv6', () => {
    expect(displayHost('0.0.0.0')).toBe('127.0.0.1')
    expect(displayHost('::')).toBe('[::1]')
    expect(displayHost('::1')).toBe('[::1]')
    expect(displayHost('127.0.0.1')).toBe('127.0.0.1')
    expect(displayHost('localhost')).toBe('localhost')
  })

  it('yields a URL that parses for every bind host form', () => {
    for (const host of ['0.0.0.0', '::', '::1', '127.0.0.1', 'localhost', 'fe80::1'])
      expect(new URL(`http://${displayHost(host)}:8080`).port).toBe('8080')
  })

  it('rejects hosts with shell or URL metacharacters', () => {
    expect(isValidBindHost('127.0.0.1')).toBe(true)
    expect(isValidBindHost('::1')).toBe(true)
    expect(isValidBindHost('my-host_1.local')).toBe(true)
    for (const bad of ['', 'a b', 'a&calc', 'a/b', 'a@b', '[::1]', 'a"b', 'a\nb', 'x'.repeat(254)])
      expect(isValidBindHost(bad)).toBe(false)
  })
})

describe('isAllowedHost', () => {
  it('accepts loopback names on the bound port', () => {
    expect(isAllowedHost('127.0.0.1:4000', '127.0.0.1', 4000)).toBe(true)
    expect(isAllowedHost('localhost:4000', '127.0.0.1', 4000)).toBe(true)
    expect(isAllowedHost('LOCALHOST:4000', '127.0.0.1', 4000)).toBe(true)
    expect(isAllowedHost('[::1]:4000', '::1', 4000)).toBe(true)
  })

  it('rejects a missing header, a wrong port, and a missing port', () => {
    expect(isAllowedHost(null, '127.0.0.1', 4000)).toBe(false)
    expect(isAllowedHost('127.0.0.1:4001', '127.0.0.1', 4000)).toBe(false)
    expect(isAllowedHost('127.0.0.1', '127.0.0.1', 4000)).toBe(false)
    expect(isAllowedHost('', '127.0.0.1', 4000)).toBe(false)
  })

  it('rejects DNS-rebinding hosts', () => {
    expect(isAllowedHost('evil.com:4000', '127.0.0.1', 4000)).toBe(false)
    expect(isAllowedHost('localhost.evil.com:4000', '127.0.0.1', 4000)).toBe(false)
    expect(isAllowedHost('127.0.0.1.evil.com:4000', '0.0.0.0', 4000)).toBe(false)
    expect(isAllowedHost('evil.com:4000:4000', '127.0.0.1', 4000)).toBe(false)
  })

  it('accepts the configured bind host name and LAN IP literals', () => {
    expect(isAllowedHost('devbox.local:4000', 'devbox.local', 4000)).toBe(true)
    expect(isAllowedHost('other.local:4000', 'devbox.local', 4000)).toBe(false)
    expect(isAllowedHost('192.168.1.20:4000', '0.0.0.0', 4000)).toBe(true)
  })

  it('accepts a portless header only on port 80', () => {
    expect(isAllowedHost('localhost', '127.0.0.1', 80)).toBe(true)
    expect(isAllowedHost('localhost:80', '127.0.0.1', 80)).toBe(true)
    expect(isAllowedHost('evil.com', '127.0.0.1', 80)).toBe(false)
  })
})

describe('isAllowedOrigin', () => {
  it('accepts an absent Origin (non-browser client)', () => {
    expect(isAllowedOrigin(null, '127.0.0.1:4000')).toBe(true)
  })

  it('accepts only http://<Host>', () => {
    expect(isAllowedOrigin('http://127.0.0.1:4000', '127.0.0.1:4000')).toBe(true)
    expect(isAllowedOrigin('HTTP://LOCALHOST:4000', 'localhost:4000')).toBe(true)
    expect(isAllowedOrigin('https://127.0.0.1:4000', '127.0.0.1:4000')).toBe(false)
    expect(isAllowedOrigin('http://evil.com', '127.0.0.1:4000')).toBe(false)
    expect(isAllowedOrigin('http://localhost:4000', '127.0.0.1:4000')).toBe(false)
    expect(isAllowedOrigin('null', '127.0.0.1:4000')).toBe(false)
    expect(isAllowedOrigin('http://127.0.0.1:4000', null)).toBe(false)
  })
})

describe('parseWindowSize', () => {
  it('parses WxH within bounds', () => {
    expect(parseWindowSize('1100x800')).toEqual({ w: 1100, h: 800 })
    expect(parseWindowSize(`${LIMITS.windowMin}x${LIMITS.windowMax}`)).toEqual({
      w: LIMITS.windowMin,
      h: LIMITS.windowMax,
    })
  })

  it('rejects malformed and out-of-range sizes', () => {
    for (const bad of ['', 'x', '1100', '1100x', 'x800', '1100x800x600', '1100X800', '-100x800', '1e3x800'])
      expect(parseWindowSize(bad)).toBeNull()
    for (const bad of ['99x800', '800x99', '16385x800', '800x99999', '100000x800', ' 800x600', '800x600 '])
      expect(parseWindowSize(bad)).toBeNull()
    expect(parseWindowSize('800x600 --remote-debugging-port=9222')).toBeNull()
  })
})

describe('normalizeSignalName', () => {
  it('keeps strings, defaults missing names, stringifies the rest', () => {
    expect(normalizeSignalName('approve')).toBe('approve')
    expect(normalizeSignalName(undefined)).toBe('unknown')
    expect(normalizeSignalName(null)).toBe('unknown')
    expect(normalizeSignalName(7)).toBe('7')
    expect(normalizeSignalName({})).toBe('[object Object]')
    expect(normalizeSignalName('')).toBe('')
  })

  it('truncates to signalNameLength', () => {
    expect(normalizeSignalName('a'.repeat(LIMITS.signalNameLength + 50))).toHaveLength(LIMITS.signalNameLength)
    expect(normalizeSignalName('a'.repeat(LIMITS.signalNameLength))).toHaveLength(LIMITS.signalNameLength)
  })
})
