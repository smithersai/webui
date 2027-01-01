/** One block of one revision. `id` survives edits; `hash` names the exact source. */
export type Block = {
  id: string
  hash: string
  src: string
  status: 'same' | 'changed' | 'added'
}

/** The difference between two revisions, as ids. */
export type Diff = { blocks: Block[]; removed: string[] }

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0
  let hit = 0
  for (const w of a) if (b.has(w)) hit += 1
  return hit / Math.max(a.size, b.size)
}

/** Indices of a longest strictly increasing run of `xs`, as positions into `xs`. */
function increasing(xs: number[]): number[] {
  const tails: number[] = []
  const back: number[] = []
  xs.forEach((x, i) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (xs[tails[mid]!]! < x) lo = mid + 1
      else hi = mid
    }
    back[i] = lo > 0 ? tails[lo - 1]! : -1
    tails[lo] = i
  })
  const out: number[] = []
  for (let k = tails.at(-1) ?? -1; k >= 0; k = back[k]!) out.push(k)
  return out.reverse()
}

/** Largest number of similarity tests spent on one gap between unchanged blocks. */
const GAP_BUDGET = 40_000

/**
 * Match the pieces of a new revision to the blocks of the previous one.
 *
 * A block with identical source keeps its id wherever it moved to. Between
 * unchanged blocks, an old and a new block that share at least 40% of their
 * words are one edited block and keep the id too. Everything else is an
 * addition or a removal. Cost is near linear for ordinary edits.
 */
export function align(prev: Block[], next: { src: string; hash: string }[], newId: () => string): Diff {
  const match = new Array<number>(next.length).fill(-1)
  const used = new Uint8Array(prev.length)
  const take = (n: number, p: number) => {
    match[n] = p
    used[p] = 1
  }

  // Shared head and tail first: the common case is one small edit.
  let head = 0
  while (head < prev.length && head < next.length && prev[head]!.hash === next[head]!.hash) take(head, head++)
  let tail = 0
  while (
    tail < prev.length - head &&
    tail < next.length - head &&
    prev[prev.length - 1 - tail]!.hash === next[next.length - 1 - tail]!.hash
  ) {
    take(next.length - 1 - tail, prev.length - 1 - tail)
    tail += 1
  }

  const byHash = new Map<string, number[]>()
  for (let p = head; p < prev.length - tail; p += 1) {
    const list = byHash.get(prev[p]!.hash)
    if (list) list.push(p)
    else byHash.set(prev[p]!.hash, [p])
  }
  for (const list of byHash.values()) list.reverse()
  for (let n = head; n < next.length - tail; n += 1) {
    const p = byHash.get(next[n]!.hash)?.pop()
    if (p !== undefined) take(n, p)
  }

  // Unchanged blocks that kept their relative order bound the gaps where edits are looked for.
  const kept = match.flatMap((p, n) => (p >= 0 ? [n] : []))
  const anchors = increasing(kept.map((n) => match[n]!)).map((k) => kept[k]!)
  let fromN = 0
  let fromP = 0
  for (const n of [...anchors, next.length]) {
    const toP = n < next.length ? match[n]! : prev.length
    pairGap(fromN, n, fromP, toP)
    fromN = n + 1
    fromP = toP + 1
  }

  function pairGap(n0: number, n1: number, p0: number, p1: number) {
    const olds: { p: number; w: Set<string> }[] = []
    for (let p = p0; p < p1; p += 1) if (!used[p]) olds.push({ p, w: words(prev[p]!.src) })
    if (olds.length === 0) return
    let budget = GAP_BUDGET
    let from = 0
    for (let n = n0; n < n1 && from < olds.length && budget > 0; n += 1) {
      if (match[n]! >= 0) continue
      const w = words(next[n]!.src)
      let best = -1
      let score = 0.4
      for (let k = from; k < olds.length && budget > 0; k += 1, budget -= 1) {
        const sim = similarity(olds[k]!.w, w)
        if (sim >= score && (best < 0 || sim > score)) {
          best = k
          score = sim
        }
      }
      if (best < 0) continue
      take(n, olds[best]!.p)
      from = best + 1
    }
  }

  const blocks = next.map((b, n): Block => {
    const p = match[n]!
    if (p < 0) return { ...b, id: newId(), status: 'added' }
    return { ...b, id: prev[p]!.id, status: prev[p]!.hash === b.hash ? 'same' : 'changed' }
  })
  return { blocks, removed: prev.flatMap((b, p) => (used[p] ? [] : [b.id])) }
}
