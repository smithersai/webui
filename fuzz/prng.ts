/** A seeded pseudo-random source, so every fuzz run is reproducible from its seed. */
export type Rng = {
  /** Uniform integer in `[0, n)`. */
  int: (n: number) => number
  /** `true` with probability `p`. */
  chance: (p: number) => boolean
  /** A uniformly chosen element. */
  pick: <const item>(items: readonly item[]) => item
}

/** Create a mulberry32 generator from a 32-bit seed. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0
  function next(): number {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number) => Math.floor(next() * n)
  return {
    int,
    chance: (p) => next() < p,
    pick: (items) => items[int(items.length)]!,
  }
}

/** Read `--name value` from argv, or the fallback. */
export function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return fallback
  const n = Number(process.argv[i + 1])
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a non-negative number`)
  return n
}

/** Code units of a string. */
export const units = (s: string): number[] => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i))

/** String from code units, including lone surrogates. */
export function fromUnits(xs: readonly number[]): string {
  let out = ''
  for (const x of xs) out += String.fromCharCode(x)
  return out
}
