import { startServer } from '../../../src/server.ts'
import type { Renderer } from '../lib/document.ts'
import { buildAssets } from '../lib/assets.ts'
import { startReview } from '../lib/server.ts'
import { random, randomDocument } from '../test/generate.ts'
import { launch, probe, serveCdn, type Browser } from './pages.ts'

const root = new URL('../../../', import.meta.url).pathname
const here = new URL('../', import.meta.url).pathname
const rounds = Number(process.argv[process.argv.indexOf('--rounds') + 1]) || 15
const now = () => performance.timeOrigin + performance.now()

const arms = ['original', 'react', 'hybrid'] as const
type Arm = (typeof arms)[number]

const head = "import { Badge, Button, Card } from 'smithers-webui/ui'\nimport { signal } from 'smithers-webui/runtime'\n\n"
const tail = "\n<Card>\n  <Button onClick={() => signal('approve', {})}>Approve plan</Button>\n</Card>\n"

/** A plan of about `bytes`, whose title carries the revision number the probe looks for. */
function plan(bytes: number) {
  const next = random(bytes)
  let body = ''
  while (body.length < bytes) body += randomDocument(next, 40).replace(/^import.*\n\n/, '') + '\n'
  return (n: number) => `${head}# Plan mark${n}\n\n${body}${tail}`
}

async function open(browser: Browser, url: string, delay = 0) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await serveCdn(page, 'local', delay)
  await page.addInitScript(probe)
  await page.goto(url, { waitUntil: 'commit' })
  return page
}

const wait = async (page: Awaited<ReturnType<typeof open>>, key: string) => {
  await page.waitForFunction(`window.__at.${key}`, undefined, { timeout: 60_000 })
  return page.evaluate<number>(`window.__at.${key}`)
}

const at = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1]!
const show = (xs: number[]) => `${at(xs, 0.5).toFixed(0)} (${at(xs, 0.95).toFixed(0)})`

type Sample = { read: number[]; answer: number[]; revise: number[] }

/** One round of one arm: open the plan, then get a one-line edit in front of the reader. */
async function round(browser: Browser, arm: Arm, doc: (n: number) => string, out: Sample, edits: number) {
  const t0 = now()
  if (arm === 'original') {
    const start = (n: number) => startServer({ stdin: doc(n), host: '127.0.0.1', port: 0 })
    const server = await start(1)
    const page = await open(browser, server.url)
    out.read.push((await wait(page, 'mark1')) - t0)
    out.answer.push((await wait(page, 'answer')) - t0)
    for (let n = 2; n < 2 + edits; n += 1) {
      // Today a new version means a new server and a new window. The browser is already running here.
      const t = now()
      const again = await start(n)
      const other = await open(browser, again.url)
      out.revise.push((await wait(other, `mark${n}`)) - t)
      await other.close()
      await again.stop()
    }
    await page.close()
    await server.stop()
    return
  }
  const review = await startReview({ source: doc(1), renderer: arm as Renderer })
  const page = await open(browser, review.url)
  out.read.push((await wait(page, 'mark1')) - t0)
  await wait(page, 'answer')
  await page.waitForFunction(`'ready' in document.documentElement.dataset`)
  out.answer.push(now() - t0)
  await Bun.sleep(50)
  for (let n = 2; n < 2 + edits; n += 1) {
    const t = now()
    const receipt = await review.revise(doc(n))
    if (receipt.changed !== 1 || receipt.added !== 0 || receipt.removed !== 0) throw new Error(JSON.stringify(receipt))
    out.revise.push((await wait(page, `mark${n}`)) - t)
  }
  await page.close()
  await review.stop()
}

/** From starting the command to the plan on screen, with the browser already running. */
async function cold(browser: Browser, arm: Arm, source: string, delay = 0): Promise<number> {
  const argv = arm === 'original'
    ? ['bun', `${root}src/bin.ts`, 'render', '--no-open', '--format', 'jsonl']
    : ['bun', `${here}cli.ts`, 'open', '--renderer', arm, '--no-open']
  const t = now()
  const child = Bun.spawn(argv, { stdin: new Blob([source]), stdout: 'pipe', stderr: 'ignore' })
  const reader = child.stdout.getReader()
  let text = ''
  let url: string | undefined
  while (!url) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`no url: ${text}`)
    text += new TextDecoder().decode(value)
    url = /"url":"([^"]+)"/.exec(text)?.[1]
  }
  const page = await open(browser, url, delay)
  const ms = (await wait(page, 'mark1')) - t
  child.kill('SIGTERM')
  await child.exited
  await page.close()
  return ms
}

await buildAssets()
if (process.env.BUN_OPTIONS) console.log(`warning: BUN_OPTIONS=${process.env.BUN_OPTIONS}`)
const browser = await launch()
console.log(`Chromium ${browser.version()}, Bun ${Bun.version}, ${navigator.hardwareConcurrency} CPUs. Milliseconds: median (p95).`)
const results: Record<string, unknown> = {}
const sizes = [['2 KB', 2_000, rounds], ['64 KB', 64_000, rounds], ['512 KB', 512_000, Math.max(3, Math.ceil(rounds / 3))]] as const
for (const [name, bytes, n] of sizes) {
  const doc = plan(bytes)
  const samples = Object.fromEntries(arms.map((a) => [a, { read: [], answer: [], revise: [] } as Sample])) as Record<Arm, Sample>
  for (const arm of arms) await round(browser, arm, doc, { read: [], answer: [], revise: [] }, 1)
  for (let r = 0; r < n; r += 1)
    for (let k = 0; k < arms.length; k += 1) {
      const arm = arms[(r + k) % arms.length]!
      await round(browser, arm, doc, samples[arm], 3)
    }
  for (const arm of arms) {
    const s = samples[arm]
    console.log(`${name.padEnd(7)} ${arm.padEnd(9)} open to readable ${show(s.read).padEnd(12)} open to answerable ${show(s.answer).padEnd(12)} edit to visible ${show(s.revise)}   n=${s.read.length}/${s.revise.length}`)
  }
  results[name] = samples
}
const small = plan(2_000)(1)
const starts: Record<Arm, number[]> = { original: [], react: [], hybrid: [] }
const slowCdn: number[] = []
for (let r = 0; r < rounds; r += 1)
  for (let k = 0; k < arms.length; k += 1) {
    const arm = arms[(r + k) % arms.length]!
    starts[arm].push(await cold(browser, arm, small))
    if (arm === 'original') slowCdn.push(await cold(browser, arm, small, 50))
  }
for (const arm of arms) console.log(`cold    ${arm.padEnd(9)} command to readable ${show(starts[arm])}   n=${rounds}`)
console.log(`cold    original  command to readable ${show(slowCdn)}   n=${rounds}   (model: every CDN reply takes 50 ms)`)
results.cold = { ...starts, slowCdn }
await browser.close()
const json = process.argv.indexOf('--json')
if (json > 0) await Bun.write(process.argv[json + 1]!, JSON.stringify(results))
