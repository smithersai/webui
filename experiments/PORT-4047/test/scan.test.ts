import { escapeMdx, splitPieces } from '../lib/scan.ts'
import { documents } from './corpus.ts'
import { randomDocument, random } from './generate.ts'
import { topLevel } from './reference.ts'

async function spans(source: string): Promise<string[]> {
  const cuts: number[] = []
  let at = 0
  for (const p of splitPieces(source)) cuts.push((at += p.src.length))
  return (await topLevel(source))
    .filter((n) => cuts.some((c) => c > n.start && c < n.end))
    .map((n) => source.slice(n.start, n.end))
}

test.each(Object.entries(documents))('splits %s without losing a byte or cutting a block', async (_, source) => {
  expect(splitPieces(source).map((p) => p.src).join('')).toBe(source)
  expect(await spans(source)).toEqual([])
})

test('splits 400 generated documents without losing a byte or cutting a block', async () => {
  const next = random(4047)
  for (let i = 0; i < 400; i += 1) {
    const source = randomDocument(next, 3 + (i % 12))
    expect(splitPieces(source).map((p) => p.src).join('')).toBe(source)
    expect(await spans(source)).toEqual([])
  }
})

test('negative control: a naive blank-line split does cut blocks', async () => {
  const source = documents.fences!
  const cut = source.indexOf('\n\n')
  const inside = (await topLevel(source)).some((n) => cut > n.start && cut < n.end)
  expect(inside).toBe(true)
})

test('returns to plain text when an element or expression never closes', () => {
  const source = '<Card>\n\nstill\n\n# Heading\n'
  expect(splitPieces(source).map((p) => p.src).join('')).toBe(source)
  expect(splitPieces(source).length).toBe(3)
})

test('escapes only outside code', () => {
  expect(escapeMdx('p95 <200ms `a<b` {x}\n\n```\n<{\n```\n')).toBe('p95 &lt;200ms `a<b` &#123;x}\n\n```\n<{\n```\n')
})
