import { align, type Block } from './align.ts'
import { splitPieces } from './scan.ts'

/** How a revision is drawn: all of it by React, or HTML first with React only where a block needs it. */
export type Renderer = 'react' | 'hybrid'

/** One revision of a document, as the server holds it. */
export type Revision = {
  n: number
  digest: string
  title: string
  /** `born` and `since` are the revisions in which the block first appeared and last changed. */
  blocks: (Block & { key: string; html: string | null; drawn: string | undefined; born: number; since: number })[]
  removed: string[]
  repaired: string[]
  /** React module for what a page showing the previous revision lacks, or `null` when it lacks nothing. */
  patch: string | null
  /** React module for every block whose `html` is `null`, for a page that starts fresh. */
  full: () => Promise<string | null>
}

const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
const footnote = /^\[\^[^\]\n]+\]:/m
const importsOnly = /^\s*(?:import\b[^\n]*(?:\n|$))+\s*$/

/** Keeps a document's revisions and turns each new source into the next one. */
export function createDocument(renderer: Renderer) {
  let count = 0
  let current: Revision | undefined
  let lastShared = ''

  async function revise(source: string): Promise<Revision> {
    if (source.trim() === '') throw new Error('No content provided')
    const pieces = splitPieces(source.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, ''))
    const esm = pieces.filter((p) => p.kind === 'esm').map((p) => p.src.trim())
    const isRef = (src: string) => /^\s*\[(?!\^)[^\]\n]+\]:/.test(src)
    const refs = pieces.filter((p) => p.kind === 'list' && isRef(p.src)).map((p) => p.src.trim()).join('\n')
    const body = pieces
      .filter((p) => p.kind !== 'esm' && !(p.kind === 'list' && isRef(p.src)) && p.src.trim() !== '')
      .map((p) => {
        const src = p.src.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '')
        return { src, hash: sha(src) }
      })
    const diff = align(current?.blocks ?? [], body, () => `b${(count += 1)}`)

    // A new import does not change what an existing block draws. Any other shared code might.
    const shared = esm.filter((s) => !importsOnly.test(s)).join('\n')
    const n = (current?.n ?? 0) + 1
    const old = new Map(current?.blocks.map((b) => [b.id, b]))
    const blocks = diff.blocks.map((b) => ({
      ...b,
      born: old.get(b.id)?.born ?? n,
      since: b.status === 'same' ? old.get(b.id)!.since : n,
      key: sha(b.hash + (/[<{]/.test(b.src) ? shared : '') + (b.src.includes('[') ? refs : '')).slice(0, 16),
      html: null as string | null,
      drawn: undefined as string | undefined,
    }))
    const prelude = esm.join('\n\n')
    const repaired: string[] = []

    // Footnotes number across the whole document, so React draws those documents whole.
    const footnotes = body.some((b) => footnote.test(b.src))
    const { compileTolerant, drawBlocks } = await import('./render.ts')
    if (renderer === 'hybrid' && !footnotes) {
      const todo = blocks.filter((b) => {
        const before = old.get(b.id)
        if (before?.key !== b.key) return true
        b.html = before.html
        return false
      })
      const drawn = await drawBlocks(prelude, refs, todo)
      for (const b of todo) {
        const result = drawn.get(b.id)!
        b.html = result.html
        if (result.repaired) repaired.push(b.id)
      }
    }
    const context = [prelude, refs].filter(Boolean).join('\n\n')
    const scripted = blocks.filter((b) => b.html === null)
    async function compileFor(some: typeof blocks): Promise<string | null> {
      if (some.length === 0) return null
      const compiled = await compileTolerant(context, some.map((b) => ({ ...b, src: b.drawn ?? b.src })))
      for (const b of some) {
        const src = compiled.repaired.get(b.id)
        if (src === undefined) continue
        b.drawn = src
        repaired.push(b.id)
      }
      return compiled.js
    }
    // Blocks that share exports must come from one module, or they would each get their own copy.
    const together = shared !== '' || shared !== lastShared || footnotes
    const news = scripted.filter((b) => old.get(b.id)?.key !== b.key)
    const patch = await compileFor(together && (news.length > 0 || footnotes) ? scripted : news)
    let whole: Promise<string | null> | undefined = patch !== null && (together || !current) ? Promise.resolve(patch) : undefined
    lastShared = shared
    current = {
      n,
      digest: sha(source),
      title: current?.title ?? titleOf(body.map((b) => b.src)),
      blocks,
      removed: diff.removed,
      repaired,
      patch,
      full: () => (whole ??= compileFor(scripted)),
    }
    return current
  }

  return { revise, current: () => current }
}

function titleOf(sources: string[]): string {
  for (const src of sources) {
    const heading = /^# +([^\n]+)/.exec(src)
    if (heading) return heading[1]!.trim()
  }
  return 'smithers-webui'
}
