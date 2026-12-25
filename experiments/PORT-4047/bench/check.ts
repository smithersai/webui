/** Drive the original and both candidates through the same review in Chromium, and print what the reader and the agent get. */
import { startServer } from '../../../src/server.ts'
import type { Renderer } from '../lib/document.ts'
import { startReview, type ReviewEvent } from '../lib/server.ts'
import { launch, serveCdn, type Page } from './pages.ts'

const root = new URL('../../../', import.meta.url).pathname
const here = new URL('../', import.meta.url).pathname
const one = await Bun.file(`${here}demo/plan-1.mdx`).text()
const two = await Bun.file(`${here}demo/plan-2.mdx`).text()
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : undefined
const axe = await Bun.file(Bun.resolveSync('axe-core/axe.min.js', here)).text()
const browser = await launch()
const rows: [string, string, unknown, unknown][] = []
/** Record a result next to the one this experiment claims. Any difference fails the run. */
const expectRow = (name: string, arm: string, got: unknown, want: unknown) => rows.push([name, arm, got, want])

const view = { viewport: { width: 1100, height: 800 } }
const h1 = (p: Page) => p.locator('h1').first().textContent({ timeout: 2000 }).catch(() => null)
const rollback = (p: Page) => p.locator('.sw-block', { hasText: 'Turn the flag off' })

async function violations(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: axe })
  return page.evaluate<string[]>(`axe.run().then((r) => r.violations.map((v) => v.id))`)
}

// The original, as published in src/.
{
  for (const mode of ['blocked', 'local'] as const) {
    const server = await startServer({ stdin: one, host: '127.0.0.1', port: 0 })
    const page = await browser.newPage(view)
    await serveCdn(page, mode)
    await page.goto(server.url)
    expectRow(mode === 'blocked' ? 'plan readable with no internet' : 'plan readable with internet', 'original',
      (await h1(page)) !== null, mode !== 'blocked')
    if (mode === 'local') {
      expectRow('accessibility violations', 'original (stand-in CSS)', (await violations(page)).join(), '')
      let ended = false
      void server.closed.then(() => (ended = true))
      await page.reload()
      await Bun.sleep(300)
      expectRow('session survives a page reload', 'original', !ended, false)
    }
    await page.close()
    await server.stop()
  }
  const bad = await startServer({ stdin: '# Goal\n\nKeep p95 <200ms.\n', host: '127.0.0.1', port: 0 }).then(() => true, () => false)
  expectRow('"p95 <200ms" in the text still opens', 'original', bad, false)

  // The invocation from SKILL.md, twice, as an agent sends a plan and then a new version.
  const log = `${process.env.TMPDIR ?? '/tmp'}/smithers-${process.pid}.log`
  const children = []
  const urls: string[] = []
  for (const source of [one, two]) {
    children.push(Bun.spawn(['sh', '-c', `exec bun ${root}src/bin.ts render --no-open --format jsonl > ${log} 2>&1`], { stdin: new Blob([source]) }))
    let url: string | undefined
    while (!url || urls.includes(url)) {
      await Bun.sleep(50)
      url = /"url":"([^"]+)"/.exec(await Bun.file(log).text())?.[1]
    }
    urls.push(url)
  }
  const old = await browser.newPage(view)
  await serveCdn(old, 'local')
  await old.goto(urls[0]!)
  await old.locator('button', { hasText: 'Approve plan' }).click()
  await Bun.sleep(300)
  const text = await Bun.file(log).text()
  const approval = /\{[^\n]*"approve"[^\n]*/.exec(text)?.[0] ?? ''
  console.log('original, approval of version 1 as the agent sees it after sending version 2:\n ', approval)
  expectRow('an approval of the old version reaches the agent as an approval', 'original', approval !== '', true)
  expectRow('an approval names the version approved', 'original', /digest|revision/.test(approval), false)
  for (const child of children) child.kill('SIGTERM')
  await Promise.all(children.map((c) => c.exited))
  await old.close()
}

for (const arm of ['react', 'hybrid'] as const satisfies Renderer[]) {
  const events: ReviewEvent[] = []
  const counter = `import { useState } from 'react'\n\nexport function Counter() {\n  const [n, set] = useState(0)\n  return <button onClick={() => set(n + 1)}>Tried {n}</button>\n}\n\n`
  const review = await startReview({ source: `${counter}${one}\n<Counter />\n`, renderer: arm, onEvent: (e) => events.push(e) })
  const page = await browser.newPage(view)
  await serveCdn(page, 'blocked')
  await page.goto(review.url)
  await page.waitForFunction(`'ready' in document.documentElement.dataset`)
  expectRow('plan readable with no internet', arm, await h1(page), 'Move sessions to Postgres')

  await page.locator('button', { hasText: 'Tried' }).click()
  await rollback(page).hover()
  await rollback(page).locator('.sw-add').click()
  await page.keyboard.type('Can Redis stay for a week?')
  const top = `document.activeElement.closest('.sw-block').getBoundingClientRect().top`
  const y = await page.evaluate<number>(top)
  // Chromium holds the reading position by itself. Safari does not, so check without that help.
  await page.evaluate(`document.documentElement.style.overflowAnchor = 'none'`)
  const receipt = await review.revise(`${counter}${two}\n<Counter />\n`)
  await page.waitForFunction(`document.querySelector('#sw-status').textContent.startsWith('Revision 2')`)
  expectRow('edits found (changed, added, removed)', arm, [receipt.changed, receipt.added, receipt.removed].join(), '3,2,0')
  expectRow('half-written note and focus kept', arm, await page.evaluate(`document.activeElement.value`), 'Can Redis stay for a week?')
  expectRow('the block being read moved by, px (browser scroll anchoring off)', arm, Math.round(Math.abs((await page.evaluate<number>(top)) - y)), 0)
  expectRow('state inside a component kept', arm, await page.locator('button', { hasText: 'Tried' }).innerText(), 'Tried 1')
  expectRow('table and list rows marked', arm,
    (await page.evaluate<string[]>(`[...document.querySelectorAll('[data-new]')].map((e) => e.textContent.replace(/\\s+/g, '').slice(0, 12))`)).join('|'),
    '3ReadfromPos|Runningboths')
  if (shots) await page.screenshot({ path: `${shots}/${arm}.png` })
  expectRow('accessibility violations', arm, (await violations(page)).join(), '')

  // The page changed under the pointer: that click must not count.
  await review.revise(`${counter}${two.replace('about $40', 'about $45')}\n<Counter />\n`)
  await page.waitForFunction(`document.querySelector('#sw-status').textContent.startsWith('Revision 3')`)
  await page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Approve plan').click()`)
  await Bun.sleep(100)
  expectRow('a click in the moment of a change sends nothing', arm, events.length, 0)
  await Bun.sleep(700)

  await page.reload()
  await page.waitForFunction(`'ready' in document.documentElement.dataset`)
  expectRow('half-written note kept across a reload', arm, await page.locator('textarea').inputValue(), 'Can Redis stay for a week?')
  await page.locator('button', { hasText: 'Send note' }).click()
  await page.locator('.sw-notes').first().textContent()
  await Bun.sleep(1700)
  expectRow('session survives a page reload', arm, events.map((e) => e.event).join(), 'note')

  await page.locator('button', { hasText: 'Approve plan' }).click()
  await Bun.sleep(200)
  const approval = events.at(-1)!
  console.log(`${arm}, approval as the agent sees it:\n `, JSON.stringify(approval))
  expectRow('an approval names the version approved', arm, 'digest' in approval && approval.digest === review.digest(), true)
  await page.close()

  // A page that never hears about the new version must not be able to approve it.
  const cut = await browser.newPage(view)
  await cut.routeWebSocket(/\/live/, (ws) => ws.connectToServer().onMessage(() => {}))
  await cut.goto(review.url)
  await cut.waitForFunction(`'ready' in document.documentElement.dataset`)
  await review.revise(`${counter}${one}\n<Counter />\n`)
  await cut.locator('button', { hasText: 'Approve plan' }).click()
  await Bun.sleep(200)
  expectRow('an approval of the old version reaches the agent as', arm, events.at(-1)!.event, 'stale_signal')
  expectRow('and the reader is told', arm, (await cut.locator('#sw-warning').innerText()).includes('was not sent'), true)
  await review.stop()
  await Bun.sleep(300)
  expectRow('the reader is told when the agent is gone', arm, (await cut.locator('#sw-warning').innerText()).startsWith('Disconnected'), true)
  await cut.close()
}
for (const arm of ['react', 'hybrid'] as const) {
  // Every way a page can come to show a revision must show the same thing.
  const texts = [one, `# A\n\nNote[^1] here.\n\n[^1]: The note.\n`, two, `import { useState } from 'react'\n\nexport const Flip = () => { const [on, set] = useState(false); return <button onClick={() => set(!on)}>{on ? 'on' : 'off'}</button> }\n\n# B\n\n<Flip />\n\n- x\n\n<Flip />\n`, `# Broken\n\n<Missing />\n\nin {region}\n\nafter\n`, one]
  const review = await startReview({ source: texts[0]!, renderer: arm })
  // A page that is offline for two revisions must mark the changes of both.
  const away = await browser.newPage(view)
  let drop = () => {}
  let refuse = false
  await away.routeWebSocket(/\/live/, (ws) => {
    if (refuse) return ws.close()
    ws.connectToServer()
    drop = () => ws.close()
  })
  await away.goto(review.url)
  await away.waitForFunction(`'ready' in document.documentElement.dataset`)
  await Bun.sleep(100)
  refuse = true
  drop()
  await review.revise(one.replace('4,100', '4,200'))
  await review.revise(one.replace('4,100', '4,200').replace('two minute', 'three minute'))
  refuse = false
  await away.waitForFunction(`document.querySelector('#sw-status').textContent.startsWith('Revision 3')`)
  expectRow('after missing 2 revisions, changes marked', arm, await away.evaluate(`document.querySelectorAll('[data-mark=changed]').length`), 2)
  await away.close()
  await review.revise(texts[0]!)
  const live = await browser.newPage(view)
  await live.goto(review.url)
  await live.waitForFunction(`'ready' in document.documentElement.dataset`)
  const read = `[...document.querySelectorAll('.sw-content, [data-footnotes]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim()).join(' / ')`
  const same: boolean[] = []
  for (const [i, text] of texts.entries()) {
    if (i > 0) {
      await review.revise(text)
      await live.waitForFunction(`'ready' in document.documentElement.dataset && document.querySelector('#sw-status').textContent.startsWith('Revision ${i + 4}')`)
    }
    const fresh = await browser.newPage(view)
    await fresh.goto(review.url)
    await fresh.waitForFunction(`'ready' in document.documentElement.dataset`)
    const [a, b] = [await live.evaluate<string>(read), await fresh.evaluate<string>(read)]
    if (a !== b) console.log(`${arm} revision ${i + 1}\n  updated: ${a}\n  fresh:   ${b}`)
    same.push(a === b && a.length > 0)
    if (i === 1) expectRow('changes marked when the page has to reload itself', arm, await live.evaluate(`document.querySelectorAll('[data-mark]:not([data-mark=""])').length > 0`), true)
    if (i === 1) expectRow('footnotes shown', arm, a.includes('The note.'), true)
    if (i === 4) expectRow('undefined names leave the rest readable', arm, a.includes('Broken') && a.includes('in {region}') && a.includes('after'), true)
    await fresh.close()
  }
  expectRow('an updated page equals a fresh one, for 6 revisions', arm, same.every(Boolean), true)
  await live.close()
  await review.stop()
}
await browser.close()

let failed = 0
for (const [name, arm, got, want] of rows) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failed += 1
  console.log(`${ok ? 'as claimed ' : 'NOT AS CLAIMED'} ${arm.padEnd(10)} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (claimed ${JSON.stringify(want)})`}`)
}
console.log(`${rows.length - failed} of ${rows.length} results as claimed`)
process.exit(failed === 0 ? 0 : 1)
