import { createDocument } from '../lib/document.ts'
import { documents } from './corpus.ts'
import { random, randomDocument } from './generate.ts'
import { moduleHtml, normalize, referenceHtml } from './reference.ts'

async function hybridHtml(source: string) {
  const r = await createDocument('hybrid').revise(source)
  return { r, html: r.blocks.map((b) => b.html ?? '').join('\n') }
}

const scripted = ['exported']

test.each(Object.entries(documents).filter(([k]) => !scripted.includes(k)))(
  'hybrid draws %s exactly as MDX and React do',
  async (_, source) => {
    const { r, html } = await hybridHtml(source)
    expect(r.blocks.every((b) => b.html !== null)).toBe(true)
    expect(normalize(html)).toBe(normalize(await referenceHtml(source)))
  },
)

test.each(Object.entries(documents))('the React arm draws %s exactly as MDX and React do', async (_, source) => {
  const r = await createDocument('react').revise(source)
  expect(normalize(await moduleHtml((await r.full())!))).toBe(normalize(await referenceHtml(source)))
})

test('hybrid matches MDX and React on 300 generated documents', async () => {
  const next = random(11)
  for (let i = 0; i < 300; i += 1) {
    const source = randomDocument(next, 2 + (i % 10))
    expect(normalize((await hybridHtml(source)).html)).toBe(normalize(await referenceHtml(source)))
  }
})

test('negative control: the comparison notices a changed word, link, and alignment', async () => {
  const html = normalize(await referenceHtml(documents.links! + '\n' + documents.align!))
  expect(normalize(await referenceHtml(documents.links!.replace('spec]', 'speck]') + '\n' + documents.align!))).not.toBe(html)
  expect(normalize(await referenceHtml(documents.links!.replace('/spec', '/x') + '\n' + documents.align!))).not.toBe(html)
  expect(normalize(await referenceHtml(documents.links! + '\n' + documents.align!.replace('-:', '-')))).not.toBe(html)
})

test('leaves only the blocks that need script to React', async () => {
  const { r } = await hybridHtml(documents.exported!)
  expect(r.blocks.map((b) => b.html === null)).toEqual([false, true, false])
  expect(await moduleHtml((await r.full())!)).toContain('<strong>6</strong>')
})

test.each(['react', 'hybrid'] as const)('%s shows a document with text MDX rejects', async (renderer) => {
  const source = '# Goal\n\nKeep p95 <200ms for {region}.\n\nNext.\n'
  await expect(referenceHtml(source)).rejects.toThrow()
  const r = await createDocument(renderer).revise(source)
  const html = renderer === 'react' ? await moduleHtml((await r.full())!) : r.blocks.map((b) => b.html).join('')
  expect(html).toContain('Keep p95 &lt;200ms for {region}.')
  expect(r.repaired).toEqual([r.blocks[1]!.id])
})

test('keeps constant payloads and refuses to guess at computed ones', async () => {
  const head = "import { Button } from 'smithers-webui/ui'\nimport { signal } from 'smithers-webui/runtime'\n\n"
  const fixed = await hybridHtml(`${head}<Button onClick={() => signal('go', { n: -1, tags: ['a'] })}>Go</Button>\n`)
  expect(fixed.html).toContain('data-signal="{&quot;name&quot;:&quot;go&quot;,&quot;payload&quot;:{&quot;n&quot;:-1,&quot;tags&quot;:[&quot;a&quot;]}}"')
  const computed = await hybridHtml(`${head}<Button onClick={() => signal('go', { at: Date.now() })}>Go</Button>\n`)
  expect(computed.r.blocks[0]!.html).toBeNull()
})
