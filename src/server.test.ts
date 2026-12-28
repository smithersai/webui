import { describe, it, expect, afterEach, vi } from 'vitest'
import { startServer, type ServerHandle } from './server.ts'
import type { ServerDiagnostic } from './diagnostics.ts'
import { LIMITS } from './security.ts'
import { buildRequest, rawRequest } from '../test/raw.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const live: ServerHandle[] = []
async function boot(opts: Partial<Parameters<typeof startServer>[0]> = {}) {
  const server = await startServer({ stdin: '# Plan\n\nbody', host: '127.0.0.1', port: 0, ...opts })
  live.push(server)
  return server
}
afterEach(async () => {
  for (const s of live.splice(0)) await s.stop()
})

const hostOf = (s: ServerHandle) => `127.0.0.1:${s.port}`
const get = (s: ServerHandle, path: string, headers: Record<string, string> = {}) =>
  rawRequest(s.port, buildRequest({ method: 'GET', path, headers: { host: hostOf(s), ...headers } }))
const post = (s: ServerHandle, body: string, headers: Record<string, string> = {}) =>
  rawRequest(
    s.port,
    buildRequest({
      method: 'POST',
      path: '/__signal__',
      headers: { host: hostOf(s), 'x-smithers-token': s.token, 'content-type': 'application/json', ...headers },
      body,
    }),
  )

function socket(s: ServerHandle, opts: { token?: string | undefined; headers?: Record<string, string> } = {}) {
  const query = opts.token === undefined ? '' : `?t=${opts.token}`
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/__live__${query}`, { headers: opts.headers ?? {} } as any)
  const outcome = new Promise<'open' | 'refused'>((resolve) => {
    ws.addEventListener('open', () => resolve('open'))
    ws.addEventListener('error', () => resolve('refused'))
    ws.addEventListener('close', () => resolve('refused'))
  })
  return { ws, outcome }
}

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms))

describe('startServer: content routes', () => {
  it('serves the shell with the title, the token, and hardening headers', async () => {
    const s = await boot()
    const res = await get(s, '/')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(res.body).toContain('<title>Plan</title>')
    expect(res.body).toContain(`<meta name="smithers-token" content="${s.token}" />`)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['cross-origin-resource-policy']).toBe('same-origin')
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'")
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('serves the client, ui, runtime, and compiled MDX modules as JavaScript', async () => {
    const s = await boot()
    for (const path of ['/__client__.js', '/__sw_ui__.js', '/__sw_runtime__.js', '/__mdx__/0.js']) {
      const res = await get(s, path)
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8')
    }
    expect((await get(s, '/__mdx__/0.js')).body).toContain('export default')
  })

  it('serves stdin first, then each content path, and nothing past the end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-server-'))
    const a = join(dir, 'a.mdx')
    await writeFile(a, '# From file\n\nfile-body-marker')
    const s = await boot({ stdin: '# From stdin\n\nstdin-body-marker', contentPaths: [a] })
    expect((await get(s, '/__mdx__/0.js')).body).toContain('stdin-body-marker')
    expect((await get(s, '/__mdx__/1.js')).body).toContain('file-body-marker')
    expect((await get(s, '/__mdx__/2.js')).status).toBe(404)
    expect((await get(s, '/')).body).toContain('<title>From stdin</title>')
  })

  it('prefers an explicit title and escapes it', async () => {
    const s = await boot({ title: '<img src=x onerror=alert(1)>' })
    const { body } = await get(s, '/')
    expect(body).toContain('<title>&lt;img src=x onerror=alert(1)&gt;</title>')
    expect(body).not.toContain('<img')
  })

  it('escapes a hostile heading taken from the MDX', async () => {
    const s = await boot({ stdin: '# `</title><script>alert(1)</script>`\n' })
    const { body } = await get(s, '/')
    expect(body).not.toContain('<script>alert(1)</script>')
    expect(body.match(/<\/title>/g)).toHaveLength(1)
  })

  it('answers 404 for unknown and filesystem-looking paths', async () => {
    const s = await boot()
    for (const path of ['/nope', '/package.json', '/../../etc/passwd', '/__mdx__/../../package.json', '/__app__.js'])
      expect((await get(s, path)).status).toBe(404)
  })

  it('answers 405 for a wrong method on a known route', async () => {
    const s = await boot()
    const res = await rawRequest(s.port, buildRequest({ method: 'DELETE', path: '/', headers: { host: hostOf(s) } }))
    expect(res.status).toBe(405)
    expect((await get(s, '/__signal__')).status).toBe(405)
  })

  it('keeps the plan example within its byte budget', async () => {
    const dir = join(import.meta.dirname, '../examples/plan')
    const s = await boot({ stdin: undefined, contentPaths: [join(dir, 'plan.mdx')], appPath: join(dir, 'App.tsx') })
    const paths = ['/', '/__client__.js', '/__mdx__/0.js', '/__sw_ui__.js', '/__sw_runtime__.js', '/__app__.js']
    const files = []
    let raw = 0
    let gzip = 0
    for (const path of paths) {
      const response = await fetch(s.url + path)
      expect(response.status, path).toBe(200)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const compressed = Bun.gzipSync(bytes).byteLength
      files.push({ path, raw: bytes.byteLength, gzip: compressed })
      raw += bytes.byteLength
      gzip += compressed
    }
    console.log(JSON.stringify({ example: 'plan', files, raw, gzip, excludes: ['esm.sh', 'cdn.tailwindcss.com'] }))
    const layout = await (await fetch(s.url + '/__app__.js')).text()
    expect(layout).toContain('react/jsx-runtime')
    expect(layout).not.toContain('jsx-dev-runtime')
    expect(files.find((file) => file.path === '/__app__.js')?.raw).toBeLessThanOrEqual(1400)
    expect(raw).toBeLessThanOrEqual(13000)
    expect(gzip).toBeLessThanOrEqual(4800)
  })

  it('bundles and serves an app layout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-app-'))
    const app = join(dir, 'App.tsx')
    await writeFile(app, 'export default function App() { return "layout-marker" }\n')
    const s = await boot({ appPath: app })
    const res = await get(s, '/__app__.js')
    expect(res.status).toBe(200)
    expect(res.body).toContain('layout-marker')
    expect((await get(s, '/__client__.js')).body).toContain("import App from '/__app__.js'")
  })
})

describe('startServer: app layout exports', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  })

  async function layout(files: Record<string, string>) {
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-layout-'))
    dirs.push(dir)
    await Promise.all(Object.entries(files).map(([name, source]) => writeFile(join(dir, name), source)))
    return join(dir, 'App.tsx')
  }

  const component = 'function App() { return "layout-marker" }\n'

  it.each<[string, Record<string, string>]>([
    ['a default declaration', { 'App.tsx': `export default ${component}` }],
    ['a local alias', { 'App.tsx': `${component}export { App as default }\n` }],
    [
      'a re-exported default',
      { 'App.tsx': "export { default } from './Layout.tsx'\n", 'Layout.tsx': `export default ${component}` },
    ],
    [
      'a re-exported alias',
      { 'App.tsx': "export { App as default } from './Layout.tsx'\n", 'Layout.tsx': `export ${component}` },
    ],
    [
      'a layout with a CSS side output',
      { 'App.tsx': `import './app.css'\nexport default ${component}`, 'app.css': '.app { color: red }\n' },
    ],
  ])('serves %s', async (_, files) => {
    const s = await boot({ appPath: await layout(files) })
    const { status, body } = await get(s, '/__app__.js')
    expect(status).toBe(200)
    expect(body).toContain('layout-marker')
    expect(body).toMatch(/export\s+default\b|export\s*\{[^}]*\bas default\b/)
  })

  it('applies bundled CSS from the layout module', async () => {
    const appPath = await layout({
      'App.tsx': `import './app.css'\nexport const document = 'local'\nexport default ${component}`,
      'app.css': '.layout-marker::before { content: "style-marker" }',
    })
    const s = await boot({ appPath })
    const { body } = await get(s, '/__app__.js')
    const append = vi.fn()
    vi.stubGlobal('document', { createElement: (tag: string) => ({ tag }), head: { append } })
    try {
      const url = 'data:text/javascript;base64,' + Buffer.from(body).toString('base64')
      const module = await import(/* @vite-ignore */ url)
      expect(module.default()).toBe('layout-marker')
      expect(module.document).toBe('local')
      expect(append).toHaveBeenCalledWith({ tag: 'style', textContent: expect.stringContaining('style-marker') })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects unserved asset outputs even alongside bundled CSS', async () => {
    const appPath = await layout({
      'App.tsx': "import './app.css'\nimport icon from './icon.png'\nexport default function App() { return icon }",
      'app.css': '.app { color: red }',
      'icon.png': 'asset fixture',
    })
    await expect(boot({ appPath })).rejects.toThrow(/icon.*\.png.*data URL/)
  })

  it('rejects a named-only layout and names the file, its exports, and the fix', async () => {
    const appPath = await layout({
      'App.tsx': `export ${component}export const hint = 'export default App'\n`,
    })
    const error = await boot({ appPath }).then(
      () => undefined,
      (e: Error) => e,
    )
    expect(error?.message).toContain(`${appPath} has no default export`)
    expect(error?.message).toMatch(/found: .*\bApp\b/)
    expect(error?.message).toContain('export default function App')
  })

  it('rejects a type-only default export', async () => {
    const appPath = await layout({ 'App.tsx': 'export default interface App { mdx: string }' })
    await expect(boot({ appPath })).rejects.toThrow(/default export/)
  })

  it('rejects a layout with no exports', async () => {
    await expect(boot({ appPath: await layout({ 'App.tsx': component }) })).rejects.toThrow(/found: none/)
  })

  it('rejects a re-export of a missing default', async () => {
    const appPath = await layout({
      'App.tsx': "export { default } from './Layout.tsx'\n",
      'Layout.tsx': `export ${component}`,
    })
    await expect(boot({ appPath })).rejects.toThrow(/default/)
  })

  it('does not execute the layout', async () => {
    const appPath = await layout({
      'App.tsx': `throw new Error('layout executed')\nexport default ${component}`,
    })
    const s = await boot({ appPath })
    expect((await get(s, '/__app__.js')).body).toContain('layout executed')
  })
})

describe('startServer: startup failures', () => {
  it('rejects when no content is given', async () => {
    await expect(startServer({ host: '127.0.0.1', port: 0 })).rejects.toThrow(/No content provided/)
  })

  it('rejects a host with shell metacharacters', async () => {
    await expect(startServer({ stdin: '# x', host: '127.0.0.1&calc', port: 0 })).rejects.toThrow(/Invalid host/)
  })

  it('rejects MDX that does not compile', async () => {
    await expect(startServer({ stdin: '<Unclosed', host: '127.0.0.1', port: 0 })).rejects.toThrow(
      /Unexpected end of file/,
    )
  })

  it('rejects a missing content file', async () => {
    await expect(
      startServer({ contentPaths: ['/nonexistent/plan.mdx'], host: '127.0.0.1', port: 0 }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('startServer: Host header (DNS rebinding)', () => {
  it('refuses every route for a foreign Host', async () => {
    const s = await boot()
    for (const path of ['/', '/__client__.js', '/__mdx__/0.js', '/nope']) {
      const res = await get(s, path, { host: `evil.example:${s.port}` })
      expect(res.status).toBe(403)
      expect(res.body).toBe('bad_host')
      expect(res.body).not.toContain(s.token)
    }
  })

  it('refuses a missing Host, a wrong port, and a suffix trick', async () => {
    const s = await boot()
    const noHost = await rawRequest(s.port, 'GET / HTTP/1.0\r\n\r\n')
    // An answer, not a dropped connection: `rawRequest` reports that as 0.
    expect([400, 403]).toContain(noHost.status)
    expect(noHost.body).not.toContain(s.token)
    expect((await get(s, '/', { host: `127.0.0.1:${s.port + 1}` })).status).toBe(403)
    expect((await get(s, '/', { host: `127.0.0.1.evil.example:${s.port}` })).status).toBe(403)
  })

  it('accepts localhost and mixed case', async () => {
    const s = await boot()
    expect((await get(s, '/', { host: `LocalHost:${s.port}` })).status).toBe(200)
  })
})

describe('startServer: /__signal__', () => {
  it('queues a signal posted with the token', async () => {
    const s = await boot()
    const res = await post(s, JSON.stringify({ name: 'approve', payload: { plan: 'A' } }))
    expect(res.status).toBe(200)
    expect(res.body).toBe('{"ok":true}')
    expect(s.drainSignals()).toEqual([{ name: 'approve', payload: { plan: 'A' } }])
  })

  it('refuses a cross-site forged signal: no token', async () => {
    const s = await boot()
    const res = await rawRequest(
      s.port,
      buildRequest({
        method: 'POST',
        path: '/__signal__',
        headers: { host: hostOf(s), 'content-type': 'text/plain' },
        body: JSON.stringify({ name: 'approve' }),
      }),
    )
    expect(res.status).toBe(403)
    expect(res.body).toBe('bad_token')
    expect(s.drainSignals()).toEqual([])
  })

  it('refuses a wrong or truncated token', async () => {
    const s = await boot()
    const flipped = `${s.token.slice(0, -1)}${s.token.endsWith('0') ? '1' : '0'}`
    for (const token of [flipped, s.token.slice(0, -1), `${s.token}0`, ''])
      expect((await post(s, '{"name":"approve"}', { 'x-smithers-token': token })).status).toBe(403)
    expect(s.drainSignals()).toEqual([])
  })

  it('refuses a cross-origin Origin even with the right token', async () => {
    const s = await boot()
    for (const origin of ['http://evil.example', 'null', `https://127.0.0.1:${s.port}`, `http://localhost:${s.port}`]) {
      const res = await post(s, '{"name":"approve"}', { origin })
      expect(res.status).toBe(403)
      expect(res.body).toBe('bad_origin')
    }
    expect(s.drainSignals()).toEqual([])
  })

  it('accepts the page origin', async () => {
    const s = await boot()
    expect((await post(s, '{"name":"ok"}', { origin: `http://127.0.0.1:${s.port}` })).status).toBe(200)
    expect(s.drainSignals()).toEqual([{ name: 'ok', payload: undefined }])
  })

  it('answers 400 for malformed JSON and stays up', async () => {
    const s = await boot()
    for (const body of ['', '{', 'not json', '{"name":', '\u0000'])
      expect((await post(s, body)).status).toBe(400)
    expect((await get(s, '/')).status).toBe(200)
    expect(s.drainSignals()).toEqual([])
  })

  it('coerces non-object bodies and odd names', async () => {
    const s = await boot()
    for (const body of ['null', '42', '"str"', '[]', '{}', '{"name":7}', '{"name":null}'])
      expect((await post(s, body)).status).toBe(200)
    expect(s.drainSignals().map((x) => x.name)).toEqual(['unknown', 'unknown', 'unknown', 'unknown', 'unknown', '7', 'unknown'])
  })

  it('truncates an oversized name', async () => {
    const s = await boot()
    await post(s, JSON.stringify({ name: 'n'.repeat(5000) }))
    expect(s.drainSignals()[0]!.name).toHaveLength(LIMITS.signalNameLength)
  })

  it('refuses a body over the limit', async () => {
    const s = await boot()
    const res = await post(s, JSON.stringify({ name: 'big', payload: 'x'.repeat(LIMITS.signalBodyBytes) }))
    expect(res.status).toBe(413)
    expect(s.drainSignals()).toEqual([])
    expect((await get(s, '/')).status).toBe(200)
  })

  it('answers 429 once the queue is full and loses no accepted signal', async () => {
    let last: ServerDiagnostic | undefined
    const s = await boot({ onDiagnostic: record => { last = record } })
    let accepted = 0
    for (let i = 0; i < LIMITS.signalQueue + 5; i++) {
      const res = await fetch(`${s.url}/__signal__`, {
        method: 'POST',
        headers: { 'x-smithers-token': s.token },
        body: JSON.stringify({ name: 'n', payload: i }),
      })
      if (res.status === 200) accepted += 1
      else expect(res.status).toBe(429)
    }
    expect(accepted).toBe(LIMITS.signalQueue)
    expect(last).toMatchObject({ event: 'request', route: 'signal', status: 429, reason: 'signal queue full' })
    expect(s.drainSignals().map((x) => x.payload)).toEqual(Array.from({ length: LIMITS.signalQueue }, (_, i) => i))
    await s.stop()
    expect(last).toMatchObject({
      event: 'stopped', requests: accepted + 5, accepted, peakQueued: accepted, dropped: 5, clientErrors: 5,
    })
  })

  it('delivers signals through the async iterator in order', async () => {
    const s = await boot()
    const it = s.signals[Symbol.asyncIterator]()
    const first = it.next()
    await post(s, '{"name":"a"}')
    await post(s, '{"name":"b"}')
    expect((await first).value).toEqual({ name: 'a', payload: undefined })
    expect((await it.next()).value).toEqual({ name: 'b', payload: undefined })
  })
})

describe('startServer: /__live__', () => {
  it('opens with the token, then closes when the last socket leaves', async () => {
    const s = await boot()
    let closed = false
    void s.closed.then(() => (closed = true))
    const a = socket(s, { token: s.token })
    const b = socket(s, { token: s.token })
    expect(await a.outcome).toBe('open')
    expect(await b.outcome).toBe('open')
    await s.opened
    a.ws.close()
    await settle()
    expect(closed).toBe(false)
    b.ws.close()
    await s.closed
    expect(closed).toBe(true)
  })

  it('refuses a socket without the token, so a foreign page cannot end the session', async () => {
    const s = await boot()
    let opened = false
    let closed = false
    void s.opened.then(() => (opened = true))
    void s.closed.then(() => (closed = true))
    for (const token of [undefined, '', 'wrong', s.token.slice(1)]) {
      const { ws, outcome } = socket(s, { token })
      expect(await outcome).toBe('refused')
      ws.close()
    }
    await settle()
    expect(opened).toBe(false)
    expect(closed).toBe(false)
  })

  it('refuses a cross-origin socket even with the token', async () => {
    const s = await boot()
    let opened = false
    void s.opened.then(() => (opened = true))
    const { ws, outcome } = socket(s, { token: s.token, headers: { origin: 'http://evil.example' } })
    expect(await outcome).toBe('refused')
    ws.close()
    await settle()
    expect(opened).toBe(false)
  })

  it('answers 426 to a plain GET with the token', async () => {
    const s = await boot()
    expect((await get(s, `/__live__?t=${s.token}`)).status).toBe(426)
  })
})

describe('startServer: handle', () => {
  it('reports a loopback URL for a wildcard bind', async () => {
    const s = await boot({ host: '0.0.0.0' })
    expect(s.url).toBe(`http://127.0.0.1:${s.port}`)
    expect((await get(s, '/')).status).toBe(200)
  })

  it('uses a fresh token per server', async () => {
    const a = await boot()
    const b = await boot()
    expect(a.token).not.toBe(b.token)
    expect((await post(a, '{"name":"x"}', { 'x-smithers-token': b.token })).status).toBe(403)
  })

  it('stops listening after stop()', async () => {
    const s = await boot()
    await s.stop()
    await expect(fetch(`${s.url}/`)).rejects.toThrow()
  })
})

describe('startServer: signals after stop()', () => {
  const end = { value: undefined, done: true }

  it('ends every pending next()', async () => {
    const s = await boot()
    const a = s.signals[Symbol.asyncIterator]()
    const b = s.signals[Symbol.asyncIterator]()
    const pending = [a.next(), b.next(), a.next()]
    await s.stop()
    expect(await Promise.all(pending)).toEqual([end, end, end])
  })

  it('ends calls made after stop, on existing and new iterators', async () => {
    const s = await boot()
    const it = s.signals[Symbol.asyncIterator]()
    await s.stop()
    expect(await it.next()).toEqual(end)
    expect(await it.next()).toEqual(end)
    expect(await s.signals[Symbol.asyncIterator]().next()).toEqual(end)
  })

  it('delivers accepted signals in order before ending', async () => {
    const s = await boot()
    for (const name of ['a', 'b', 'c'])
      expect((await post(s, JSON.stringify({ name }))).status).toBe(200)
    await s.stop()
    const names: string[] = []
    for await (const { name } of s.signals) names.push(name)
    expect(names).toEqual(['a', 'b', 'c'])
  })

  it('gives a signal to one reader and ends the other', async () => {
    const s = await boot()
    const first = s.signals[Symbol.asyncIterator]().next()
    const second = s.signals[Symbol.asyncIterator]().next()
    expect((await post(s, '{"name":"a"}')).status).toBe(200)
    expect(await first).toEqual({ value: { name: 'a', payload: undefined }, done: false })
    await s.stop()
    expect(await second).toEqual(end)
  })
})
