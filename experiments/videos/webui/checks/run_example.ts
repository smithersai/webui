#!/usr/bin/env bun
/**
 * Runs the "Decision gate" example from SKILL.md end to end and records what happened.
 *
 *   bun run_example.ts <webui checkout with node_modules> <chrome binary> <profile dir> <out.json> [screenshot.png]
 *
 * The CLI, server, compiled MDX, session token, POST and WebSocket are the project's own.
 * With OFFLINE_CDN=1 the page's esm.sh imports are answered from the checkout's node_modules
 * and the Tailwind CDN script is replaced by an empty script, so the page is functional but
 * lacks Tailwind's utility styling. Nothing else is intercepted.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [repo, chrome, profile, outPath, shot] = process.argv.slice(2)
if (!repo || !chrome || !profile || !outPath) throw new Error('usage: run_example.ts <repo> <chrome> <profile> <out.json> [png]')
const offline = process.env.OFFLINE_CDN === '1'
const t0 = performance.now()
const ms = () => Math.round((performance.now() - t0) * 100) / 100

/** Take the heredoc body from SKILL.md so the example can never drift from the project. */
const skill = readFileSync(join(repo, 'SKILL.md'), 'utf8')
const section = skill.slice(skill.indexOf('### Decision gate with approve / reject'))
const start = section.indexOf("<< 'MDX' &\n") + "<< 'MDX' &\n".length
const mdx = section.slice(start, section.indexOf('\nMDX\n', start) + 1)

const cli = Bun.spawn(['bun', join(repo, 'src/bin.ts'), 'render', '--no-open', '--format', 'jsonl'], {
  stdin: new TextEncoder().encode(mdx), stdout: 'pipe', stderr: 'pipe',
})
const lines: { at: number; line: any }[] = []
const page: { at: number; method: string; path: string; status?: number; token?: boolean }[] = []
const problems: string[] = []
let wake = () => {}
let browser: ReturnType<typeof Bun.spawn> | undefined
process.on('exit', () => { cli.kill(); browser?.kill() })
const pump = (async () => {
  let buf = ''
  const dec = new TextDecoder()
  for await (const c of cli.stdout) {
    buf += dec.decode(c, { stream: true })
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const text = buf.slice(0, i)
      if (text.trim()) lines.push({ at: ms(), line: JSON.parse(text) })
      wake()
    }
  }
})()
async function until(fn: () => any, what: string, limit = 20000) {
  const end = performance.now() + limit
  for (;;) {
    const v = await fn()
    if (v) return v
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}; page errors: ${JSON.stringify(problems)}; requests: ${JSON.stringify(page)}`)
    await Promise.race([new Promise<void>((r) => (wake = r)), Bun.sleep(20)])
  }
}
const event = (name: string) => () => lines.find((l) => l.line.data?.event === name)
const served = await until(event('served'), 'served')
const url: string = served.line.data.url

// A request without the session token must be refused, and must not reach the event stream.
const probe = await fetch(url + '/__signal__', { method: 'POST', body: '{"name":"approve","payload":{}}' })
const refused = { status: probe.status, body: await probe.text() }

browser = Bun.spawn([chrome, '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
  '--disable-background-networking', '--disable-component-update', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--window-size=1100,800', 'about:blank'], { stdout: 'ignore', stderr: 'ignore' })
const portFile = join(profile, 'DevToolsActivePort')
const port = await until(async () => (await Bun.file(portFile).exists()) && (await Bun.file(portFile).text()).split('\n')[0], 'devtools')
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t: any) => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const waiting = new Map<number, (v: any) => void>()
const send = (method: string, params = {}) => new Promise<any>((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })

/** One shared React instance, plus thin ESM wrappers for each esm.sh URL. */
const names = (m: any) => Object.keys(m).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default')
async function local(spec: string) {
  const m = require(join(repo!, 'node_modules', spec))
  return `import '/__offline_react__.js'\nconst m = globalThis.__offline[${JSON.stringify(spec)}]\nexport default m\n` +
    names(m).map((n) => `export const ${n} = m.${n}`).join('\n')
}
let offlineBundle = ''
if (offline) {
  const entry = join(profile, '..', `offline-entry-${process.pid}.mjs`)
  const specs = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']
  writeFileSync(entry, specs.map((x, i) => `import * as m${i} from ${JSON.stringify(require.resolve(join(repo, 'node_modules', x)))}`).join('\n') +
    `\nglobalThis.__offline = {${specs.map((x, i) => `${JSON.stringify(x)}: m${i}.default ?? m${i}`).join(', ')}}`)
  const b = await Bun.build({ entrypoints: [entry], target: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } })
  offlineBundle = await b.outputs[0]!.text()
}
ws.onmessage = async (m) => {
  const d = JSON.parse(String(m.data))
  if (d.id) return waiting.get(d.id)?.(d.result ?? d)
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !d.params.entry.url?.endsWith('/favicon.ico')) problems.push(d.params.entry.text + ' ' + (d.params.entry.url ?? ''))
  if (d.method === 'Runtime.exceptionThrown') problems.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text)
  if (d.method === 'Network.requestWillBeSent') {
    const u = new URL(d.params.request.url)
    if (u.origin === url) page.push({ at: ms(), method: d.params.request.method, path: u.pathname })
  }
  if (d.method === 'Network.webSocketCreated') page.push({ at: ms(), method: 'WS', path: new URL(d.params.url).pathname })
  if (d.method === 'Network.responseReceived') {
    const p = page.find((x) => x.path === new URL(d.params.response.url).pathname && x.status === undefined)
    if (p) p.status = d.params.response.status
  }
  if (d.method === 'Network.webSocketHandshakeResponseReceived') page.find((x) => x.method === 'WS')!.status = d.params.response.status
  if (d.method === 'Fetch.requestPaused') {
    const u = new URL(d.params.request.url)
    let body = ''
    // The wrappers are served as esm.sh modules, so '/__offline_react__.js' resolves there too.
    if (u.pathname === '/__offline_react__.js') body = offlineBundle
    else if (u.host === 'esm.sh') body = await local(u.pathname.slice(1).replace('@19', ''))
    send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/javascript' }, { name: 'access-control-allow-origin', value: '*' }],
      body: Buffer.from(body).toString('base64') })
  }
}
await send('Log.enable'); await send('Network.enable'); await send('Runtime.enable'); await send('Page.enable')
if (offline) await send('Fetch.enable', { patterns: [{ urlPattern: 'https://esm.sh/*' }, { urlPattern: 'https://cdn.tailwindcss.com/*' }] })
const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value
await send('Page.navigate', { url })
const dom = await until(() => evaluate(`(() => { const b = [...document.querySelectorAll('button')]; return b.length === 2 && {
  title: document.title, h1: document.querySelector('h1').textContent,
  items: [...document.querySelectorAll('li')].map(e => e.textContent), buttons: b.map(e => e.textContent) } })()`), 'rendered page')
const renderedAt = ms()
await until(() => page.find((p) => p.method === 'WS' && p.status === 101), 'liveness socket')
if (shot) writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
const clickedAt = ms()
await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Run it').click()`)
await until(event('signal'), 'signal event')
await Bun.sleep(200)
const windowClosedAt = ms()
await send('Page.navigate', { url: 'about:blank' })
const closed = await until(event('closed'), 'closed event')
await pump
const exitCode = await cli.exited
browser.kill()

const data = lines.map((l) => l.line.data).filter((d) => d?.event)
const checks = {
  served_on_loopback: /^http:\/\/127\.0\.0\.1:\d+$/.test(url),
  heading_rendered: dom.h1 === 'Run the migration?',
  two_buttons: dom.buttons.join() === 'Cancel,Run it',
  forged_post_refused: refused.status === 403 && refused.body === 'bad_token',
  exactly_one_signal: data.filter((d) => d.event === 'signal').length === 1,
  signal_is_approve: data.find((d) => d.event === 'signal')?.name === 'approve',
  closed_by_window: closed.line.data.reason === 'window',
  exit_zero: exitCode === 0,
  no_page_errors: problems.length === 0,
}
writeFileSync(outPath, JSON.stringify({ bun: Bun.version, chrome: (await new Response(Bun.spawn([chrome, '--version']).stdout).text()).trim(),
  cdn: offline ? 'esm.sh answered from node_modules; Tailwind CDN script empty' : 'live', mdx, lines, refused, page, dom,
  times_ms: { rendered: renderedAt, clicked: clickedAt, window_closed: windowClosedAt }, exitCode, problems, checks }, null, 2) + '\n')
console.log(JSON.stringify(checks), JSON.stringify(data))
process.exit(Object.values(checks).every(Boolean) ? 0 : 1)
