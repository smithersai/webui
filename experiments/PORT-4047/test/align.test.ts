import { align, type Block } from '../lib/align.ts'
import { createDocument } from '../lib/document.ts'
import { random, randomDocument } from './generate.ts'

const blocks = (...srcs: string[]) => srcs.map((src) => ({ src, hash: src }))
function chain(...revisions: string[][]) {
  let n = 0
  let prev: Block[] = []
  let removed: string[] = []
  for (const r of revisions) ({ blocks: prev, removed } = align(prev, blocks(...r), () => `b${(n += 1)}`))
  return { ids: prev.map((b) => b.id), status: prev.map((b) => b.status), removed }
}

const [a, b, c, d] = ['alpha one two three', 'beta four five six', 'gamma seven eight nine', 'delta ten eleven twelve'] as const

test('an insertion leaves every other block alone', () => {
  expect(chain([a, b, c], [a, d, b, c])).toEqual({ ids: ['b1', 'b4', 'b2', 'b3'], status: ['same', 'added', 'same', 'same'], removed: [] })
})

test('an edited block keeps its id', () => {
  expect(chain([a, b, c], [a, 'beta four five sixty', c])).toEqual({ ids: ['b1', 'b2', 'b3'], status: ['same', 'changed', 'same'], removed: [] })
})

test('a rewritten block is an addition and a removal', () => {
  expect(chain([a, b, c], [a, d, c])).toEqual({ ids: ['b1', 'b4', 'b3'], status: ['same', 'added', 'same'], removed: ['b2'] })
})

test('a moved block keeps its id', () => {
  expect(chain([a, b, c, d], [d, a, b, c])).toEqual({ ids: ['b4', 'b1', 'b2', 'b3'], status: ['same', 'same', 'same', 'same'], removed: [] })
})

test('repeated blocks stay distinct', () => {
  expect(chain([a, '---', b, '---'], [a, '---', c, '---', b, '---']).removed).toEqual([])
})

test('300 generated edits: ids are unique, and every old block is kept or reported removed', async () => {
  const next = random(5)
  for (let i = 0; i < 300; i += 1) {
    const doc = createDocument('hybrid')
    const first = await doc.revise(randomDocument(next, 8))
    const parts = randomDocument(next, 4).split('\n\n')
    const old = first.blocks.map((x) => x.src)
    old.splice(Math.floor(next() * old.length), Math.floor(next() * 3), ...parts.slice(1))
    const second = await doc.revise(`${parts[0]}\n\n${old.join('\n\n')}`)
    const ids = second.blocks.map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
    const known = new Set([...ids, ...second.removed])
    for (const x of first.blocks) expect(known.has(x.id)).toBe(true)
    for (const x of second.blocks)
      expect(x.status === 'same').toBe(first.blocks.some((y) => y.id === x.id && y.hash === x.hash))
  }
})
