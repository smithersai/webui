/**
 * MDX fuzzer: adversarial documents through `compileMdx`, `extractTitle`,
 * `renderShell`, and `startServer`.
 *
 * MDX is code by design, so the properties here are about the host process:
 * compilation either fails with an `Error` or yields a parseable ES module
 * with a default export; no document makes the title escape its element; a
 * document that fails to compile never leaves a listening server behind; and
 * title extraction stays linear.
 *
 *   bun fuzz/mdx.ts [--iterations N] [--seed S]
 */
import { compileMdx, extractTitle } from '../src/bundle.ts'
import { startServer } from '../src/server.ts'
import { renderShell } from '../src/shell.ts'
import { arg, createRng, type Rng } from './prng.ts'

const iterations = arg('iterations', 3000)
const seed = arg('seed', 0x3d7)
const rng = createRng(seed)
const transpiler = new Bun.Transpiler({ loader: 'js' })

const fragments = [
  '# Title\n',
  '# </title><script>alert(1)</script>\n',
  '# "><img src=x onerror=alert(1)>\n',
  "# it's & <b>bold</b>\n",
  '#\n',
  '#   \n',
  '## Sub\n',
  'plain paragraph\n\n',
  '| a | b |\n| - | - |\n| 1 | 2 |\n\n',
  '- [ ] task\n- [x] done\n\n',
  '~~strike~~ **bold** _em_ `code`\n\n',
  '```js\nconst x = "</script>"\n```\n\n',
  '<Card>inside</Card>\n\n',
  '<Badge variant="warn">x</Badge>\n\n',
  '<Unclosed>\n\n',
  '</Stray>\n\n',
  '<script>alert(1)</script>\n\n',
  '<div dangerouslySetInnerHTML={{ __html: "<img src=x onerror=alert(1)>" }} />\n\n',
  '{1 + 1}\n\n',
  '{(() => { throw new Error("boom") })()}\n\n',
  '{unclosed\n\n',
  '}\n\n',
  "import { Card } from 'smithers-webui/ui'\n\n",
  "import fs from 'node:fs'\n\n",
  'export const meta = { a: 1 }\n\n',
  'export default function Layout({ children }) { return children }\n\n',
  'import {\n\n',
  '<!-- html comment -->\n\n',
  '{/* jsx comment */}\n\n',
  '&amp; &lt; &#x3c; &notanentity;\n\n',
  '[link](javascript:alert(1))\n\n',
  '![img](x" onerror="alert(1))\n\n',
  '<a href="javascript:alert(1)">x</a>\n\n',
  '\u0000\u0001\ufffe\n\n',
  '\ud800 lone surrogate\n\n',
  '\u202e right-to-left override\n\n',
  '> quote\n> > nested\n\n',
  '1. one\n   1. nested\n\n',
  '---\n\n',
  '<>fragment</>\n\n',
  '<A.B c={d} {...e} />\n\n',
  '$$ x^2 $$\n\n',
  '\\{escaped\\}\n\n',
]

function document(r: Rng): string {
  let out = ''
  const n = 1 + r.int(12)
  for (let i = 0; i < n; i++) {
    let f = r.pick(fragments)
    if (r.chance(0.1)) f = f.slice(0, r.int(f.length + 1))
    if (r.chance(0.05)) f = f.repeat(1 + r.int(50))
    if (r.chance(0.05)) f = `${'<div>'.repeat(r.int(60))}${f}`
    out += f
  }
  return out
}

const failures: string[] = []
const fail = (why: string, src: string) => failures.push(`${why}\n    ${JSON.stringify(src.slice(0, 200))}`)

let compiled = 0
let rejected = 0
let titles = 0
let servers = 0

for (let i = 0; i < iterations; i++) {
  const src = document(rng)

  let js: string | null = null
  try {
    js = await compileMdx(src)
  } catch (err) {
    rejected += 1
    if (!(err instanceof Error) || err.message.length === 0) fail('compileMdx rejected with a non-Error', src)
  }
  if (js !== null) {
    compiled += 1
    if (!js.includes('export default')) fail('compiled module has no default export', src)
    try {
      transpiler.transformSync(js)
    } catch {
      fail('compiled module does not parse as JavaScript', src)
    }
  }

  const title = extractTitle(src)
  if (title !== null) {
    titles += 1
    if (title.length === 0 || title !== title.trim() || title.includes('\n')) fail('extractTitle returned a malformed title', src)
  }
  const html = renderShell({ title: title ?? 'smithers-webui', token: 'feedface' })
  const open = html.indexOf('<title>')
  const close = html.indexOf('</title>')
  if (open < 0 || close < open || html.indexOf('</title>', close + 1) >= 0) fail('title element is not unique', src)
  else if (/[<>"']/.test(html.slice(open + 7, close))) fail('title text contains a markup character', src)
  if (html.split('<script').length - 1 !== 3) fail('shell has an unexpected number of script tags', src)
  if (!html.includes('<meta name="smithers-token" content="feedface" />')) fail('token meta tag was disturbed', src)

  // Every tenth document also goes through server startup.
  if (i % 10 === 0 && src.length > 0) {
    servers += 1
    let handle: Awaited<ReturnType<typeof startServer>> | null = null
    try {
      handle = await startServer({ stdin: src, host: '127.0.0.1', port: 0 })
    } catch (err) {
      if (js !== null) fail(`startServer rejected a document that compiles: ${String(err).slice(0, 80)}`, src)
    }
    if (handle) {
      if (js === null) fail('startServer accepted a document that does not compile', src)
      const res = await fetch(`${handle.url}/`)
      const body = await res.text()
      if (res.status !== 200) fail(`shell status ${res.status}`, src)
      if (body.split('</title>').length - 1 !== 1) fail('served shell has a broken title element', src)
      const mod = await fetch(`${handle.url}/__mdx__/0.js`)
      if (mod.status !== 200 || (await mod.text()) !== js) fail('served module differs from compileMdx output', src)
      await handle.stop()
    }
  }
}

// Title extraction must stay linear: these inputs took minutes with the old pattern.
const hostile = [
  `# a${' '.repeat(2_000_000)}b`,
  `#${' '.repeat(2_000_000)}`,
  `#${'\n'.repeat(2_000_000)}x`,
  `${'# \n'.repeat(500_000)}# end`,
  `${'#'.repeat(2_000_000)} x`,
  `# ${'\t \u00a0'.repeat(600_000)}`,
]
const started = performance.now()
for (const h of hostile) extractTitle(h)
const elapsed = performance.now() - started
if (elapsed > 3000) failures.push(`extractTitle took ${elapsed.toFixed(0)} ms on ${hostile.length} hostile inputs`)

console.log(`  compiled ${compiled}, rejected ${rejected}, titles ${titles}, server startups ${servers}`)
console.log(`  extractTitle on ${hostile.length} hostile inputs: ${elapsed.toFixed(1)} ms`)
for (const f of failures.slice(0, 10)) console.error(`FAIL ${f}`)
console.log(`mdx: ${iterations + hostile.length} documents, ${failures.length} failures (seed ${seed})`)
process.exit(failures.length === 0 ? 0 : 1)
