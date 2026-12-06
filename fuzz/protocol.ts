/**
 * Protocol fuzzer: adversarial HTTP and WebSocket traffic against a live
 * render server.
 *
 * Each request is built from forged `Host`, `Origin`, and token headers,
 * hostile paths, wrong methods, and malformed or oversized bodies, then sent
 * over a raw socket. The expected answer comes from `predict`, an independent
 * restatement of the contract in `SAFETY.md` that shares no code with `src/`.
 *
 *   bun fuzz/protocol.ts [--iterations N] [--seed S]
 */
import { startServer } from '../src/server.ts'
import { buildRequest, rawRequest, type RawResponse } from '../test/raw.ts'
import { arg, createRng, type Rng } from './prng.ts'

const iterations = arg('iterations', 20000)
const seed = arg('seed', 0xc0ffee)
const rng = createRng(seed)

const MDX_COUNT = 3
const BODY_LIMIT = 1048576
const NAME_LIMIT = 256
const HARDENING = ['x-content-type-options', 'cross-origin-resource-policy', 'content-security-policy', 'x-frame-options', 'cache-control']

const server = await startServer({
  stdin: '# Fuzz target\n\nfirst',
  contentPaths: [],
  host: '127.0.0.1',
  port: 0,
  title: 'fuzz </title><script>alert(1)</script>',
}).then(async (first) => {
  // Three MDX modules, so index bounds are exercised at 0, 2, and 3.
  await first.stop()
  const dir = await import('node:os').then((os) => os.tmpdir())
  const paths: string[] = []
  for (const i of [1, 2]) {
    const p = `${dir}/webui-protocol-fuzz-${process.pid}-${i}.mdx`
    await Bun.write(p, `# Extra ${i}\n\nmodule ${i}`)
    paths.push(p)
  }
  return startServer({ stdin: '# Fuzz target\n\nfirst', contentPaths: paths, host: '127.0.0.1', port: 0 })
})
const { port, token } = server
const goodHost = `127.0.0.1:${port}`

let opened = false
let closed = false
void server.opened.then(() => (opened = true))
void server.closed.then(() => (closed = true))

type Plan = {
  method: string
  target: string
  host: string | null
  origin: string | null
  token: string | null
  body: string | undefined
  upgrade: boolean
}

const pathPool = [
  '/',
  '/__client__.js',
  '/__sw_ui__.js',
  '/__sw_runtime__.js',
  '/__signal__',
  '/__live__',
  '/__app__.js',
  '/__mdx__/0.js',
  '/__mdx__/1.js',
  '/__mdx__/2.js',
  '/__mdx__/3.js',
  '/__mdx__/00.js',
  '/__mdx__/01.js',
  '/__mdx__/-1.js',
  '/__mdx__/1e0.js',
  '/__mdx__/999999.js',
  '/__mdx__/99999999999999999999.js',
  '/__mdx__/.js',
  '/__mdx__/0.jsx',
  '/__mdx__/0.js/',
  '/__mdx__/../../package.json',
  '/__mdx__/..%2f..%2fpackage.json',
  '/..%2f..%2fetc%2fpasswd',
  '/../../etc/passwd',
  '/package.json',
  '/src/server.ts',
  '/.env',
  '/__MDX__/0.js',
  '/__signal__/',
  '/__signal__x',
  '/__live__/x',
  '//',
  '/%00',
  '/%2e%2e/%2e%2e/etc/passwd',
  '/index.html',
]
const pathAlphabet = 'abcdefxyz0123456789_./-%~'
const hostPool = () => [
  goodHost,
  `localhost:${port}`,
  `LocalHost:${port}`,
  `evil.example:${port}`,
  `127.0.0.1.evil.example:${port}`,
  `localhost.evil.example:${port}`,
  `127.0.0.1:${port + 1}`,
  '127.0.0.1',
  'evil.example',
  `[::1]:${port}`,
  `10.1.2.3:${port}`,
  `evil.example:${port}:${port}`,
  `a-b_c.example:${port}`,
]
const originPool = () => [
  `http://${goodHost}`,
  `HTTP://${goodHost}`,
  `http://localhost:${port}`,
  `https://${goodHost}`,
  'http://evil.example',
  'null',
  `http://${goodHost}/`,
  `http://${goodHost}.evil.example`,
]
const bodyPool = [
  '{"name":"approve","payload":{"plan":"A"}}',
  '{"name":"pick","payload":[1,2,3]}',
  '{}',
  'null',
  '42',
  '"text"',
  '[]',
  '{"name":7}',
  '{"name":null,"payload":null}',
  '{"name":"__proto__","payload":{"__proto__":{"polluted":true}}}',
  '{"constructor":{"prototype":{"polluted":true}}}',
  '',
  '{',
  '{"name":',
  'not json',
  '{"name":"a"}{"name":"b"}',
  "{'name':'single quotes'}",
  '\u0000',
  '{"name":"\\ud800"}',
]

function mutateToken(r: Rng): string {
  const kind = r.int(6)
  if (kind === 0) return token.slice(0, -1)
  if (kind === 1) return `${token}0`
  if (kind === 2) return token.toUpperCase()
  if (kind === 3) return ''
  if (kind === 4) return `${token.slice(0, 10)}${token[10] === 'a' ? 'b' : 'a'}${token.slice(11)}`
  return 'f'.repeat(token.length)
}

function randomPath(r: Rng): string {
  if (r.chance(0.8)) return r.pick(pathPool)
  let p = '/'
  const n = r.int(40)
  for (let i = 0; i < n; i++) p += pathAlphabet[r.int(pathAlphabet.length)]
  return p
}

function randomBody(r: Rng): string {
  const pick = r.int(20)
  if (pick === 0) return JSON.stringify({ name: 'n'.repeat(NAME_LIMIT + r.int(2000)) })
  if (pick === 1) return JSON.stringify({ name: 'deep', payload: JSON.parse(`${'['.repeat(200)}${']'.repeat(200)}`) })
  if (pick === 2) return JSON.stringify({ name: 'big', payload: 'x'.repeat(BODY_LIMIT + r.int(4096)) })
  if (pick === 3) return JSON.stringify({ name: 'near', payload: 'x'.repeat(BODY_LIMIT - 64) })
  return r.pick(bodyPool)
}

function plan(r: Rng): Plan {
  let method = r.pick(['GET', 'GET', 'GET', 'POST', 'POST', 'POST', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'])
  let target = randomPath(r)
  // A quarter of the traffic aims straight at the signal endpoint.
  if (r.chance(0.25)) {
    method = 'POST'
    target = '/__signal__'
  }
  const upgrade = r.chance(0.08)
  if (upgrade) target = '/__live__'
  const tokenChoice = r.int(10)
  const sent = tokenChoice < 5 ? token : tokenChoice < 8 ? mutateToken(r) : null
  if (target === '/__live__' && sent !== null && r.chance(0.9)) target += `?t=${sent}`
  return {
    method: upgrade ? 'GET' : method,
    target,
    host: r.chance(0.7) ? goodHost : r.chance(0.05) ? null : r.pick(hostPool()),
    origin: r.chance(0.5) ? null : r.chance(0.5) ? `http://${goodHost}` : r.pick(originPool()),
    token: sent,
    body: method === 'POST' || r.chance(0.05) ? randomBody(r) : undefined,
    upgrade,
  }
}

/** Independent statement of which `Host` values are acceptable. */
function hostAllowed(host: string | null): boolean {
  if (host === null) return false
  const m = /^(.*):(\d+)$/.exec(host.toLowerCase())
  if (!m || m[2] !== String(port)) return false
  const name = m[1]!
  return name === 'localhost' || name === '127.0.0.1' || /^[0-9.]+$/.test(name) || /^\[[0-9a-f:.]+\]$/.test(name)
}

type Expect = {
  status: number
  /** The runtime refused the request before the handler ran, so no handler headers are present. */
  runtime?: boolean | undefined
  signal?: { name: string; payload: unknown } | undefined
}

/** Independent statement of the server contract for one well-formed request. */
function predict(p: Plan): Expect {
  // Bun enforces the HTTP/1.1 `Host` requirement and `maxRequestBodySize` itself,
  // before the handler runs. It reads a body only for methods that carry one.
  if (p.host === null) return { status: 400, runtime: true }
  const carriesBody = !p.upgrade && p.method !== 'GET' && p.method !== 'HEAD'
  if (carriesBody && p.body !== undefined && Buffer.byteLength(p.body) > BODY_LIMIT) return { status: 413, runtime: true }
  if (!hostAllowed(p.host)) return { status: 403 }
  const url = new URL(`http://x${p.target}`)
  const path = url.pathname
  const read = p.method === 'GET' || p.method === 'HEAD'
  const mdx = /^\/__mdx__\/(0|[1-9][0-9]{0,5})\.js$/.exec(path)
  const fixed = ['/', '/__client__.js', '/__sw_ui__.js', '/__sw_runtime__.js'].includes(path)
  const originOk = p.origin === null || p.origin.toLowerCase() === `http://${p.host!.toLowerCase()}`

  if (path === '/__signal__') {
    if (p.method !== 'POST') return { status: 405 }
    if (!originOk || p.token !== token) return { status: 403 }
    const body = p.body ?? ''
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return { status: 400 }
    }
    const fields = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
    const raw = Object.hasOwn(fields, 'name') ? fields.name : undefined
    const name = (typeof raw === 'string' ? raw : raw === undefined || raw === null ? 'unknown' : String(raw)).slice(0, NAME_LIMIT)
    return { status: 200, signal: { name, payload: Object.hasOwn(fields, 'payload') ? fields.payload : undefined } }
  }
  if (path === '/__live__') {
    if (p.method !== 'GET') return { status: 405 }
    if (!originOk || url.searchParams.get('t') !== token) return { status: 403 }
    return { status: p.upgrade ? 101 : 426 }
  }
  if (fixed || (mdx && Number(mdx[1]) < MDX_COUNT)) return { status: read ? 200 : 405 }
  return { status: 404 }
}

function render(p: Plan): string {
  const headers: Record<string, string> = {}
  if (p.host !== null) headers.host = p.host
  if (p.origin !== null) headers.origin = p.origin
  if (p.token !== null && !p.target.startsWith('/__live__')) headers['x-smithers-token'] = p.token
  if (p.upgrade) {
    headers.upgrade = 'websocket'
    headers.connection = 'Upgrade'
    headers['sec-websocket-key'] = 'dGhlIHNhbXBsZSBub25jZQ=='
    headers['sec-websocket-version'] = '13'
    const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`)
    return `GET ${p.target} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`
  }
  return buildRequest({ method: p.method, path: p.target, headers, body: p.body })
}

/** Send an upgrade request; resolve with the status line's code, then drop the socket. */
async function sendUpgrade(payload: string): Promise<RawResponse> {
  const { connect } = await import('node:net')
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    let text = ''
    const finish = () => {
      const m = /^HTTP\/1\.1 (\d{3})/.exec(text)
      resolve({ status: m ? Number(m[1]) : 0, headers: {}, body: text })
      socket.destroy()
    }
    const timer = setTimeout(finish, 3000)
    socket.on('connect', () => socket.write(payload))
    socket.on('data', (c: Buffer) => {
      text += c.toString('latin1')
      if (text.includes('\r\n\r\n')) {
        clearTimeout(timer)
        finish()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => clearTimeout(timer))
  })
}

const failures: string[] = []
function fail(p: Plan, why: string) {
  if (failures.length < 10) failures.push(`${why}\n    ${JSON.stringify({ ...p, body: p.body?.slice(0, 120) })}`)
  else failures.push(why)
}

const statusCounts: Record<number, number> = {}
let accepted = 0
let upgrades = 0
let expectLive = 0

for (let i = 0; i < iterations; i++) {
  const p = plan(rng)
  const want = predict(p)
  const res = p.upgrade ? await sendUpgrade(render(p)) : await rawRequest(port, render(p))
  statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1

  if (res.status >= 500) fail(p, `server error ${res.status}`)
  if (res.status !== want.status) fail(p, `status ${res.status}, contract says ${want.status}`)
  const shell = want.status === 200 && new URL(`http://x${p.target}`).pathname === '/' && p.method === 'GET'
  if (!shell && res.body.includes(token)) fail(p, 'session token leaked in a response that is not the shell')
  if (!p.upgrade && !want.runtime && res.status !== 0)
    for (const h of HARDENING) if (res.headers[h] === undefined) fail(p, `missing response header ${h}`)
  if (res.headers['access-control-allow-origin'] !== undefined) fail(p, 'CORS header present')

  const got = server.drainSignals()
  if (want.signal) {
    accepted += 1
    if (got.length !== 1 || JSON.stringify(got[0]) !== JSON.stringify(want.signal))
      fail(p, `signal mismatch: got ${JSON.stringify(got).slice(0, 200)}, want ${JSON.stringify(want.signal).slice(0, 200)}`)
  } else if (got.length !== 0) fail(p, `unauthorized or invalid request produced a signal: ${JSON.stringify(got).slice(0, 200)}`)

  if (want.status === 101) {
    upgrades += 1
    expectLive += 1
    // The socket was dropped right after the handshake; let the server see the close.
    await new Promise((r) => setTimeout(r, 5))
  }
  if (expectLive === 0 && (opened || closed)) fail(p, 'liveness changed without an authorized socket')
}

if (({} as Record<string, unknown>).polluted !== undefined) failures.push('Object.prototype was polluted by a signal body')

// The server must still answer after the whole campaign.
const health = await rawRequest(port, buildRequest({ method: 'GET', path: '/', headers: { host: goodHost } }))
if (health.status !== 200 || !health.body.includes(token)) failures.push(`server unhealthy after fuzzing: ${health.status}`)
if (!health.body.includes('<title>Fuzz target</title>')) failures.push('shell title changed')

// Garbage framing: the server may refuse however it likes, but must not crash or leak.
type Garbage = { bytes: string; foreignHost: boolean }
const garbage: Garbage[] = [
  { bytes: 'GET / HTTP/1.1\r\n\r\n', foreignHost: true },
  { bytes: 'GET /\r\n\r\n', foreignHost: true },
  { bytes: '\r\n\r\n', foreignHost: true },
  { bytes: 'POST /__signal__ HTTP/1.1\r\nhost: x\r\ncontent-length: -1\r\n\r\n{}', foreignHost: true },
  {
    bytes: `POST /__signal__ HTTP/1.1\r\nhost: ${goodHost}\r\nx-smithers-token: ${token}\r\ncontent-length: 5\r\n\r\n{}`,
    foreignHost: false,
  },
  {
    bytes: `POST /__signal__ HTTP/1.1\r\nhost: ${goodHost}\r\nx-smithers-token: ${token}\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n`,
    foreignHost: false,
  },
  { bytes: `GET / HTTP/1.1\r\nhost: ${goodHost}\r\nhost: evil.example:${port}\r\n\r\n`, foreignHost: true },
  { bytes: `GET / HTTP/1.1\r\nhost: evil.example:${port}\r\nhost: ${goodHost}\r\n\r\n`, foreignHost: true },
  { bytes: `GET / HTTP/1.1\r\nhost: ${goodHost}, evil.example:${port}\r\n\r\n`, foreignHost: true },
  { bytes: `GET / HTTP/1.1\r\nhost: evil.example:${port}\r\nx-forwarded-host: ${goodHost}\r\n\r\n`, foreignHost: true },
  // Bun takes the authority from `Host` and ignores the one in an absolute-form
  // target, so this is the same request as `GET /` with a good `Host`.
  { bytes: `GET http://evil.example:${port}/ HTTP/1.1\r\nhost: ${goodHost}\r\n\r\n`, foreignHost: false },
  { bytes: `GET / HTTP/1.1\r\nhost: ${goodHost}\r\n${'x-pad: '.padEnd(70000, 'a')}\r\n\r\n`, foreignHost: false },
  { bytes: `${'A'.repeat(100000)}\r\n\r\n`, foreignHost: true },
  { bytes: '\u0000\u0001\u0002\u0003', foreignHost: true },
]
let garbageSent = 0
for (const g of garbage) {
  const res = await rawRequest(port, g.bytes)
  garbageSent += 1
  const shown = JSON.stringify(g.bytes.slice(0, 80))
  // 505 is the runtime refusing an unsupported HTTP version, not a crash.
  if (res.status >= 500 && res.status !== 505) failures.push(`garbage request produced ${res.status}: ${shown}`)
  if (g.foreignHost && (res.status === 200 || res.body.includes(token)))
    failures.push(`request without an acceptable Host was served: ${shown}`)
  if (server.drainSignals().length !== 0) failures.push(`garbage request produced a signal: ${shown}`)
}
const after = await rawRequest(port, buildRequest({ method: 'GET', path: '/', headers: { host: goodHost } }))
if (after.status !== 200) failures.push(`server unhealthy after garbage: ${after.status}`)

if (upgrades > 0) {
  await new Promise((r) => setTimeout(r, 100))
  if (!opened) failures.push('an authorized socket connected but `opened` did not resolve')
  if (!closed) failures.push('every authorized socket left but `closed` did not resolve')
} else if (opened || closed) failures.push('liveness changed with no authorized socket')

await server.stop()

const summary = Object.entries(statusCounts)
  .sort(([a], [b]) => Number(a) - Number(b))
  .map(([s, n]) => `${s}:${n}`)
  .join(' ')
console.log(`  statuses ${summary}`)
console.log(`  accepted signals ${accepted}, authorized upgrades ${upgrades}, garbage requests ${garbageSent}`)
for (const f of failures.slice(0, 10)) console.error(`FAIL ${f}`)
console.log(`protocol: ${iterations + garbageSent} requests, ${failures.length} failures (seed ${seed})`)
process.exit(failures.length === 0 ? 0 : 1)
