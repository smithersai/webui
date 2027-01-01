/** A top-level piece of an MDX document: `src` is the exact source text of the piece. */
export type Piece = { kind: 'esm' | 'jsx' | 'expression' | 'fence' | 'list' | 'text'; src: string }

const isSpace = (c: string) => c === ' ' || c === '\t'

function lineEnd(s: string, i: number): number {
  const e = s.indexOf('\n', i)
  return e < 0 ? s.length : e + 1
}

function isBlank(s: string, i: number, end: number): boolean {
  for (; i < end; i += 1) if (!isSpace(s[i]!) && s[i] !== '\n' && s[i] !== '\r') return false
  return true
}

/** Index just past the string literal that opens at `i`, or -1. */
function skipString(s: string, i: number): number {
  const q = s[i]!
  for (i += 1; i < s.length; i += 1) {
    if (s[i] === '\\') i += 1
    else if (s[i] === q) return i + 1
    else if (q === '`' && s[i] === '$' && s[i + 1] === '{') {
      i = skipCode(s, i + 1) - 1
      if (i < 0) return -1
    } else if (q !== '`' && s[i] === '\n') return -1
  }
  return -1
}

/** Index just past the bracket that closes the one at `i`, or -1. Skips strings and comments. */
function skipCode(s: string, i: number): number {
  let depth = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === '"' || c === "'" || c === '`') {
      const j = skipString(s, i)
      // An apostrophe in JSX text inside code is not a string. Treat it as text.
      i = j < 0 ? i + 1 : j
      continue
    }
    if (c === '/' && s[i + 1] === '/') {
      i = lineEnd(s, i)
      continue
    }
    if (c === '/' && s[i + 1] === '*') {
      const j = s.indexOf('*/', i + 2)
      if (j < 0) return -1
      i = j + 2
      continue
    }
    if (c === '{' || c === '(' || c === '[') depth += 1
    if (c === '}' || c === ')' || c === ']') {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return -1
}

const nameStart = /[A-Za-z_$]/
const nameChar = /[\w$.:-]/

/** Index just past the tag that opens at `i`, plus its effect on nesting depth, or `undefined` for non-tags. */
function skipTag(s: string, i: number): { end: number; depth: number } | undefined {
  let j = i + 1
  const closing = s[j] === '/'
  if (closing) j += 1
  if (s[j] !== '>' && !nameStart.test(s[j] ?? '')) return undefined
  while (j < s.length && nameChar.test(s[j]!)) j += 1
  while (j < s.length) {
    const c = s[j]!
    if (c === '>') return { end: j + 1, depth: closing ? -1 : s[j - 1] === '/' ? 0 : 1 }
    if (c === '{') j = skipCode(s, j)
    else if (c === '"' || c === "'") {
      j = s.indexOf(c, j + 1)
      if (j >= 0) j += 1
    } else if (c === '<') return undefined
    else j += 1
    if (j < 0) return undefined
  }
  return undefined
}

function fenceAt(s: string, i: number): { char: string; run: number } | undefined {
  const char = s[i]
  if (char !== '`' && char !== '~') return undefined
  let run = 0
  while (s[i + run] === char) run += 1
  return run >= 3 ? { char, run } : undefined
}

/** Index just past the fenced block whose fence starts at `i` (end of input when unclosed). */
function skipFence(s: string, i: number): number {
  const open = fenceAt(s, i)!
  i = lineEnd(s, i)
  while (i < s.length) {
    const end = lineEnd(s, i)
    let j = i
    while (isSpace(s[j] ?? '')) j += 1
    const f = fenceAt(s, j)
    if (f && f.char === open.char && f.run >= open.run && isBlank(s, j + f.run, end)) return end
    i = end
  }
  return s.length
}

/** Index just past the JSX element that opens at `i`, or -1 when it never closes. */
function skipElement(s: string, i: number): number {
  let depth = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === '<') {
      const tag = skipTag(s, i)
      if (tag) {
        depth += tag.depth
        i = tag.end
        if (depth <= 0) return i
        continue
      }
    } else if (c === '{') {
      const j = skipCode(s, i)
      if (j < 0) return -1
      i = j
      continue
    } else if (c === '`') {
      const f = fenceAt(s, i)
      if (f) {
        i = skipFence(s, i)
        continue
      }
      let run = 1
      while (s[i + run] === '`') run += 1
      const close = s.indexOf('`'.repeat(run), i + run)
      i = close < 0 ? i + run : close + run
      continue
    }
    i += 1
  }
  return -1
}

const listMarker = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|\r?\n|$)/
const footnoteOrDefinition = /^\[\^?[^\]\n]+\]:/

/**
 * Split an MDX document into its top-level pieces, in one pass.
 *
 * Joining every `src` gives the input back, byte for byte. A piece may hold
 * more than one Markdown block (a paragraph stuck to a table, for example),
 * but never less than one. `test/scan.test.ts` checks that against the
 * reference MDX parser.
 */
export function splitPieces(s: string): Piece[] {
  const out: Piece[] = []
  let i = 0
  while (i < s.length) {
    const start = i
    while (i < s.length && isBlank(s, i, lineEnd(s, i))) i = lineEnd(s, i)
    if (i >= s.length) {
      const last = out.at(-1)
      if (last) last.src += s.slice(start)
      else out.push({ kind: 'text', src: s.slice(start) })
      break
    }
    let first = i
    while (isSpace(s[first] ?? '')) first += 1
    let kind: Piece['kind'] = 'text'
    const c = s[first]!
    const rest = s.slice(first, first + 12)

    let end = -1
    if (first === i && /^(?:import|export)\b/.test(rest)) {
      kind = 'esm'
      end = i
      do {
        // Statement by statement: balanced brackets may hold blank lines.
        const eol = lineEnd(s, end)
        let j = end
        while (j < eol && !'{(['.includes(s[j]!)) j = '"\'`'.includes(s[j]!) ? Math.max(skipString(s, j), j + 1) : j + 1
        end = j < eol ? skipCode(s, j) : Math.max(j, eol)
        if (end > 0 && s[end - 1] !== '\n' && isBlank(s, end, lineEnd(s, end))) end = lineEnd(s, end)
      } while (end > 0 && end < s.length && !isBlank(s, end, lineEnd(s, end)))
      if (end < 0) kind = 'text'
    } else if (c === '<') {
      end = skipElement(s, first)
      if (end > 0) {
        kind = 'jsx'
        end = paragraphEnd(s, end)
      }
    } else if (c === '{') {
      end = skipCode(s, first)
      if (end > 0) {
        kind = 'expression'
        end = paragraphEnd(s, end)
      }
    } else if (fenceAt(s, first)) {
      kind = 'fence'
      end = skipFence(s, first)
    } else if (listMarker.test(rest) || footnoteOrDefinition.test(s.slice(first, lineEnd(s, first)))) {
      kind = 'list'
      end = listEnd(s, i)
    } else if (/^#{1,6}(?:[ \t]|\r?\n|$)/.test(rest)) end = lineEnd(s, i)
    if (end < 0) end = paragraphEnd(s, i)
    out.push({ kind, src: s.slice(start, end) })
    i = end
  }
  return out
}

/** End of a paragraph-like run: the next blank line outside any inline element or expression. */
function paragraphEnd(s: string, i: number): number {
  if (i >= s.length || s[i - 1] === '\n') return i === 0 || !isBlank(s, i, lineEnd(s, i)) ? runEnd(s, i) : i
  return runEnd(s, i)
}

function runEnd(s: string, i: number): number {
  while (i < s.length) {
    const end = lineEnd(s, i)
    if (isBlank(s, i, end)) return i
    let first = i
    while (isSpace(s[first] ?? '')) first += 1
    if (fenceAt(s, first)) return first === i || i > 0 ? skipFence(s, first) : end
    i = end
  }
  return s.length
}

function listEnd(s: string, i: number): number {
  let blank = false
  while (i < s.length) {
    const end = lineEnd(s, i)
    if (isBlank(s, i, end)) blank = true
    else {
      let first = i
      while (isSpace(s[first] ?? '')) first += 1
      const inside = first > i || listMarker.test(s.slice(first, first + 12))
      if (blank && !inside) {
        // Give the blank lines back to the next piece.
        while (i > 0 && isBlank(s, s.lastIndexOf('\n', i - 2) + 1, i)) i = s.lastIndexOf('\n', i - 2) + 1
        return i
      }
      blank = false
      if (fenceAt(s, first)) {
        i = skipFence(s, first)
        continue
      }
      const marker = listMarker.exec(s.slice(first, first + 12))
      if (marker && fenceAt(s, first + marker[0].length)) {
        i = skipFence(s, first + marker[0].length)
        continue
      }
    }
    i = end
  }
  return s.length
}

/** Turn `<` and `{` outside code into entities, so text such as `p95 <200ms` is plain Markdown. */
export function escapeMdx(s: string): string {
  let out = ''
  let i = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === '`' || (c === '~' && fenceAt(s, i))) {
      const atLine = s.slice(s.lastIndexOf('\n', i - 1) + 1, i).trim() === ''
      let end: number
      if (atLine && fenceAt(s, i)) end = skipFence(s, i)
      else {
        let run = 1
        while (s[i + run] === c) run += 1
        const close = s.indexOf(c.repeat(run), i + run)
        end = close < 0 ? i + run : close + run
      }
      out += s.slice(i, end)
      i = end
      continue
    }
    out += c === '<' ? '&lt;' : c === '{' ? '&#123;' : c
    i += 1
  }
  return out
}
