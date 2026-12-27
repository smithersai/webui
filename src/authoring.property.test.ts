import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createRng } from '../fuzz/prng.ts'
import { documentPage, markup } from '../test/document.ts'
import { extractTitle } from './bundle.ts'
import { Badge, Button, Card } from './runtime/ui/index.ts'
import { createSignalQueue } from './signals.ts'

describe('seeded authoring properties', () => {
  it('inserting balanced examples before an outline preserves its title', () => {
    const rng = createRng(211)
    for (let run = 0; run < 100; run++) {
      const lines = []
      for (let i = 0; i <= rng.int(8); i++) {
        const char = rng.pick(['~', String.fromCharCode(96)])
        const width = 3 + rng.int(12)
        const indent = () => ' '.repeat(rng.int(4))
        lines.push(indent() + char.repeat(width) + 'md', '# Not the title', indent() + char.repeat(width + rng.int(3)))
      }
      const title = 'Report ' + run
      lines.push('# ' + title)
      expect(extractTitle(lines.join(rng.pick(['\n', '\r', '\r\n'])))).toBe(title)
    }
  })

  it('never takes a title from a still-open example', () => {
    const rng = createRng(312)
    for (let run = 0; run < 100; run++) {
      const width = 4 + rng.int(20)
      const fence = rng.pick(['~', String.fromCharCode(96)]).repeat(width)
      const partial = fence.slice(0, 3 + rng.int(width - 3))
      expect(extractTitle([fence, partial, '# Hidden', fence + ' more', '# Still hidden'].join('\n'))).toBeNull()
    }
  })

  it('adding later sections cannot change an established title', () => {
    const rng = createRng(408)
    for (let i = 0; i < 100; i++) {
      const title = rng.pick(['一 二', '⚙️ Setup', 'Part #3', 'Mixed\ttext']) + i
      const tail = Array.from({ length: rng.int(30) }, () => rng.pick(['# Later', '## Part', '~~~', '']))
      expect(extractTitle('#\t' + title + ' \n' + tail.join('\r\n'))).toBe(title)
    }
  })

  it('preserves the exact accepted click sequence under partial and full drains', () => {
    const rng = createRng(932)
    for (let run = 0; run < 40; run++) {
      const capacity = rng.int(16)
      const q = createSignalQueue(capacity)
      const accepted: number[] = []
      const received: unknown[] = []
      let attempts = 0
      for (let i = 0; i < 100; i++) {
        if (rng.chance(0.7)) {
          const fits = accepted.length - received.length < capacity
          expect(q.push({ name: 'click', payload: i })).toBe(fits)
          attempts++
          if (fits) accepted.push(i)
        } else if (rng.chance(0.7)) {
          const event = q.shift()
          if (event) received.push(event.payload)
        } else {
          received.push(...q.drain().map((s) => s.payload))
        }
        expect(q.size()).toBe(accepted.length - received.length)
      }
      received.push(...q.drain().map((s) => s.payload))
      expect(received).toEqual(accepted)
      expect(q.dropped()).toBe(attempts - accepted.length)
    }
  })

  it('keeps style variants independent of authored state and labels', () => {
    const rng = createRng(697)
    for (let run = 0; run < 60; run++) {
      const pressed = rng.chance(0.5)
      const props = { 'aria-pressed': pressed, disabled: rng.chance(0.4), children: 'Option ' + rng.int(100) }
      const outputs = (['primary', 'ghost', 'secondary'] as const).map((variant) =>
        render(h(Button, { variant, ...props })).replace(/ class="[^"]*"/, ''),
      )
      expect(new Set(outputs).size).toBe(1)
      expect(outputs[0]).toContain('aria-pressed="' + pressed + '"')
    }
  })

  it('keeps nested status counts and action labels in document order', () => {
    const rng = createRng(119)
    for (let run = 0; run < 30; run++) {
      const values = Array.from({ length: rng.int(15) }, () => rng.int(100))
      const nodes = values.map((n, key) => h(Button, { key }, 'Item ', key, ': ', h(Badge, null, n), '.'))
      const text = render(h(Card, null, nodes)).replace(/<[^>]+>/g, '')
      expect(text).toBe(values.map((n, i) => 'Item ' + i + ': ' + n + '.').join(''))
    }
  })

  it('renders a rectangular grid for ragged rows of arbitrary width', async () => {
    const rng = createRng(102)
    for (let run = 0; run < 10; run++) {
      const width = 2 + rng.int(6)
      const row = (n: number, word: string) => '| ' + Array(n).fill(word).join(' | ') + ' |'
      const rows = Array.from({ length: 6 }, () => row(1 + rng.int(10), 'x'))
      const html = await markup([row(width, 'A'), row(width, '---'), ...rows].join('\n'))
      const body = html.split('<tbody>')[1] ?? ''
      const rendered = body.match(/<tr>[\s\S]*?<\/tr>/g) ?? []
      expect(rendered).toHaveLength(rows.length)
      for (const tr of rendered) expect(tr.match(/<td>/g)).toHaveLength(width)
    }
  })

  it('does not retain previous props when a document is reused', async () => {
    const rng = createRng(21)
    const Page = await documentPage('# {props.title}\n\n<Badge>{props.count}</Badge>')
    const components = { Badge }
    for (let run = 0; run < 40; run++) {
      const title = 'Issue ' + rng.int(9999)
      const count = rng.int(30)
      const html = render(h(Page, { components, title, count }))
      expect(html.replace(/<[^>]+>/g, '')).toBe(title + '\n' + count)
    }
  })
})
