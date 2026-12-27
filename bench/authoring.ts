#!/usr/bin/env bun
/** Offline authoring workloads. Run with bun bench/authoring.ts [--quick]. */
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { extractTitle } from '../src/bundle.ts'
import { Badge, Button, Card } from '../src/runtime/ui/index.ts'
import { createSignalQueue } from '../src/signals.ts'
import { documentPage } from '../test/document.ts'
import type { Bench } from './run.ts'

const prefix = '~~~md\n# Example\n~~~\n'.repeat(2048)
const title = '# Proposed changes'
const rows = Array.from({ length: 100 }, (_, i) => i)
const checklist = rows.map((i) => '- [' + (i % 2 ? 'x' : ' ') + '] Step ' + i).join('\n')
const Page = await documentPage(checklist)
const clicks = rows.map((payload) => ({ name: 'select', payload }))
const expected = rows.map((i) => 'Step ' + i + 'Review').join('')

type Work = Pick<Bench, 'name' | 'batch'> & { op: () => string; valid: (output: string) => boolean }
const workloads: Work[] = [
  {
    name: 'title-before-examples',
    batch: 256,
    op: scan(title + '\n' + prefix),
    valid: (s) => s === 'Proposed changes',
  },
  {
    name: 'title-after-examples',
    batch: 4,
    op: scan(prefix + title),
    valid: (s) => s === 'Proposed changes',
  },
  {
    name: 'checklist-ssr',
    batch: 2,
    op: () => render(h(Page)),
    valid: (s) => s.match(/type="checkbox"/g)?.length === rows.length &&
      s.match(/checked=""/g)?.length === 50 && s.includes('Step 99'),
  },
  {
    name: 'review-cards-ssr',
    batch: 2,
    op: () => render(h('main', null, rows.map((i) =>
      h(Card, { key: i }, h(Badge, null, 'Step ', i), h(Button, { disabled: i % 2 === 0 }, 'Review')),
    ))),
    valid: (s) => s.replace(/<[^>]+>/g, '') === expected && s.match(/ disabled=""/g)?.length === 50,
  },
  {
    name: 'decision-burst',
    batch: 64,
    op: () => {
      const queue = createSignalQueue(80)
      for (const click of clicks) queue.push(click)
      return queue.dropped() + ':' + queue.drain().map((event) => event.payload).join(',')
    },
    valid: (s) => s === '20:' + rows.slice(0, 80).join(','),
  },
]

function scan(source: string) {
  return () => extractTitle(source) ?? ''
}

function sample({ name, batch, op, valid }: Work) {
  const results = new Array<string>(batch)
  const start = Bun.nanoseconds()
  for (let i = 0; i < batch; i++) results[i] = op()
  const elapsed = Bun.nanoseconds() - start
  for (const output of results) if (!valid(output)) throw new Error(name + ' parity failed')
  return elapsed / batch
}

const quick = process.argv.includes('--quick')
const timings = workloads.map(() => [] as number[])
for (let round = -2; round < (quick ? 5 : 40); round++) {
  for (const [i, work] of workloads.entries()) {
    const ns = sample(work)
    if (round >= 0) timings[i]!.push(ns)
  }
}
for (const [i, { name }] of workloads.entries()) {
  const times = timings[i]!.sort((a, b) => a - b)
  const percentile = (p: number) => Math.round(times[Math.ceil(p * times.length) - 1]!)
  console.log({ name, samples: times.length, medianNs: percentile(0.5), p95Ns: percentile(0.95) })
}
