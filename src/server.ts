import { createDiagnostics, type RequestTrace, type ServerDiagnostic } from './diagnostics.ts'
import { compileMdx, extractTitle } from './bundle.ts'
import { initialLiveness, livenessStep } from './liveness.ts'
import { authorize, classifyRoute } from './route.ts'
import {
  LIMITS, createToken, displayHost, isAllowedHost, isAllowedOrigin,
  isValidBindHost, normalizeSignalName, tokensEqual,
} from './security.ts'
import { renderClient, renderShell, SW_RUNTIME_MODULE, SW_UI_MODULE } from './shell.ts'
import { createSignalQueue, type Signal } from './signals.ts'
import { readFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'

/** A running render server, as returned by `startServer`. */
export type ServerHandle = {
  url: string
  port: number
  /** Session token the page must present to post signals or hold the liveness socket. */
  token: string
  /** Stop the server. Resolves once it's fully closed. */
  stop: () => Promise<void>
  /**
   * Iterators share one queue. Each signal goes to one reader. After stop(),
   * readers receive the remaining buffered signals in order and then finish.
   */
  signals: AsyncIterable<Signal>
  /** Remove and return signals that arrived but were not yet iterated. */
  drainSignals: () => Signal[]
  /** Resolves once at least one signal is buffered. */
  signalReady: () => Promise<void>
  /** Resolves when at least one client has connected. */
  opened: Promise<void>
  /** Resolves when the last client disconnects (window closed). */
  closed: Promise<void>
}

const JS = 'text/javascript; charset=utf-8'

/** Headers on every response: no sniffing, no cross-origin embedding or framing, no caching. */
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}

function respond(body: string, type: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': type, ...SECURITY_HEADERS } })
}

function refuse(reason: string, status: number): Response {
  return respond(reason, 'text/plain; charset=utf-8', status)
}

/**
 * Start a Bun HTTP server that:
 *   - Serves an HTML shell at `/`
 *   - Compiles + serves the user's MDX as ESM modules at `/__mdx__/<n>.js`
 *   - Serves the user's `App.tsx` (if any) at `/__app__.js`
 *   - Accepts POSTs at `/__signal__` from the page and emits them via the `signals` iterator
 *   - Tracks WebSocket-based liveness (`/__live__`) to know when the window has closed
 *
 * Content sources are concatenated in this order: `stdin` (if any), then each
 * file in `contentPaths`. The first non-empty source contributes the window title.
 *
 * Every request must carry an acceptable `Host` header (see `isAllowedHost`).
 * `/__signal__` and `/__live__` also require a same-origin `Origin` and the
 * per-session token embedded in the shell. See `SAFETY.md`.
 */
export async function startServer(opts: {
  onDiagnostic?: ((record: ServerDiagnostic) => void) | undefined
  stdin?: string | undefined
  contentPaths?: string[] | undefined
  appPath?: string | undefined
  host: string
  port: number
  title?: string | undefined
}): Promise<ServerHandle> {
  if (typeof Bun === 'undefined') throw new Error('startServer requires Bun runtime')
  if (!isValidBindHost(opts.host)) throw new Error(`Invalid host: ${JSON.stringify(opts.host)}`)

  const sources: { source: string }[] = []
  if (opts.stdin) sources.push({ source: opts.stdin })
  for (const p of opts.contentPaths ?? []) sources.push({ source: await readFile(p, 'utf8') })
  if (sources.length === 0) throw new Error('No content provided — pipe MDX via stdin or pass --content')

  const compiled = await Promise.all(sources.map(async (s) => ({ ...s, js: await compileMdx(s.source) })))
  const primary = sources.find(({ source }) => source.trim().length > 0)
  const title = opts.title ?? (primary && extractTitle(primary.source)) ?? 'smithers-webui'

  const appJs = opts.appPath ? await buildApp(resolvePath(opts.appPath)) : null

  const token = createToken()
  const html = renderShell({ title, token })
  const clientJs = renderClient({ mdxCount: compiled.length, hasApp: appJs !== null })

  const queue = createSignalQueue()
  const diagnostics = opts.onDiagnostic && createDiagnostics(opts.onDiagnostic, queue)
  let stopped = false
  let readers: (() => void)[] = []

  // Iterator reads wake on data or shutdown. The public signalReady method
  // keeps its narrower promise of waiting for actual data.
  function wakeReaders() {
    // Admission is the only wake before shutdown. Sample depth before a reader can drain the queue.
    if (!stopped) diagnostics?.signal()
    const woken = readers
    readers = []
    for (const wake of woken) wake()
  }

  let openedResolve: () => void
  const opened = new Promise<void>((r) => (openedResolve = r))
  let closedResolve: () => void
  const closed = new Promise<void>((r) => (closedResolve = r))
  let liveness = initialLiveness
  let port = opts.port

  function onSocket(e: 'open' | 'close') {
    const prev = liveness
    liveness = livenessStep(prev, e)
    if (!prev.ever && liveness.ever) openedResolve()
    if (!prev.closed && liveness.closed) closedResolve()
  }

  async function receiveSignal(req: Request): Promise<Response> {
    const declared = Number(req.headers.get('content-length') ?? '0')
    if (!(declared <= LIMITS.signalBodyBytes)) return refuse('payload too large', 413)
    let body: unknown
    try {
      const raw = await req.arrayBuffer()
      if (raw.byteLength > LIMITS.signalBodyBytes) return refuse('payload too large', 413)
      body = JSON.parse(new TextDecoder().decode(raw))
    } catch {
      return refuse('invalid json', 400)
    }
    const fields = typeof body === 'object' && body !== null ? (body as { name?: unknown; payload?: unknown }) : {}
    // An in-flight body read may finish after iterators have reached EOF.
    if (stopped) return refuse('server stopped', 503)
    if (!queue.push({ name: normalizeSignalName(fields.name), payload: fields.payload }))
      return refuse('signal queue full', 429)
    wakeReaders()
    return respond('{"ok":true}', 'application/json')
  }

  function handle(req: Request, srv: Bun.Server<undefined>, trace?: RequestTrace) {
    const host = req.headers.get('host')
    const hostOk = isAllowedHost(host, opts.host, port)
    if (!hostOk) {
      if (trace) trace.denial = 'bad_host'
      return refuse('bad_host', 403)
    }

    const url = new URL(req.url)
    const route = classifyRoute(req.method, url.pathname, compiled.length, appJs !== null)
    if (trace) trace.route = route.kind
    const given = route.kind === 'live' ? url.searchParams.get('t') : req.headers.get('x-smithers-token')
    const verdict = authorize(
      route.kind,
      hostOk,
      isAllowedOrigin(req.headers.get('origin'), host),
      given !== null && tokensEqual(given, token),
    )
    if (verdict !== 'ok') {
      if (trace) trace.denial = verdict
      return refuse(verdict, 403)
    }

    if (route.kind === 'shell') return respond(html, 'text/html; charset=utf-8')
    if (route.kind === 'client') return respond(clientJs, JS)
    if (route.kind === 'ui') return respond(SW_UI_MODULE, JS)
    if (route.kind === 'runtime') return respond(SW_RUNTIME_MODULE, JS)
    if (route.kind === 'mdx') return respond(compiled[route.index]!.js, JS)
    if (route.kind === 'app') return respond(appJs!, JS)
    if (route.kind === 'signal') return receiveSignal(req)
    if (route.kind === 'live') {
      if (srv.upgrade(req)) return undefined
      return refuse('upgrade required', 426)
    }
    if (route.kind === 'method_not_allowed') return refuse('method not allowed', 405)
    return refuse('not found', 404)
  }

  const server = Bun.serve({
    hostname: opts.host,
    port: opts.port,
    maxRequestBodySize: LIMITS.signalBodyBytes,
    fetch(req, srv) {
      if (!diagnostics) return handle(req, srv)
      return diagnostics.request(trace => handle(req, srv, trace))
    },
    error() {
      return refuse('internal error', 500)
    },
    websocket: {
      open() {
        onSocket('open')
        diagnostics?.socket('open', liveness.live)
      },
      message() {
        // no-op — we just use ws as a liveness channel
      },
      close() {
        onSocket('close')
        diagnostics?.socket('close', liveness.live)
      },
    },
  })

  port = server.port ?? opts.port
  const url = `http://${displayHost(opts.host)}:${port}`

  const signals: AsyncIterable<Signal> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          for (;;) {
            const s = queue.shift()
            if (s) return { value: s, done: false as const }
            if (stopped) return { value: undefined, done: true as const }
            await new Promise<void>((resolve) => readers.push(resolve))
          }
        },
      }
    },
  }

  return {
    url,
    port,
    token,
    stop: async () => {
      await server.stop(true)
      if (stopped) return
      stopped = true
      wakeReaders()
      diagnostics?.stop()
    },
    signals,
    drainSignals: queue.drain,
    signalReady: queue.wait,
    opened,
    closed,
  }
}

/**
 * Bundle a `.tsx` entry point to a single browser ESM module.
 *
 * Externalizes `react`, `react-dom`, `react/jsx-runtime`, and the
 * `smithers-webui/*` paths — all of those resolve via the importmap in the
 * HTML shell. We only bundle the user's local imports.
 *
 * Rejects a layout without a default export, because the client mounts that
 * export. The check parses the compiled module and never executes it.
 */
async function buildApp(entryPath: string): Promise<string> {
  if (typeof Bun === 'undefined') throw new Error('buildApp requires Bun')
  const result = await Bun.build({
    entrypoints: [entryPath],
    target: 'browser',
    format: 'esm',
    external: [
      'react',
      'react/jsx-runtime',
      'react-dom',
      'react-dom/client',
      'smithers-webui',
      'smithers-webui/ui',
      'smithers-webui/runtime',
    ],
    jsx: { development: false },
    minify: { whitespace: true },
    sourcemap: 'none',
    // Preserve the bundler diagnostics for missing re-exports.
    throw: false,
  })
  if (!result.success) {
    const msg = result.logs.map((l) => String(l)).join('\n')
    throw new Error(`buildApp failed: ${msg}`)
  }
  // CSS and asset imports add outputs, so select the entry by kind.
  const out = result.outputs.find((o) => o.kind === 'entry-point' && o.path.endsWith('.js'))
  if (!out) throw new Error(`buildApp produced no JavaScript entry for ${entryPath}`)

  const js = await out.text()
  const { exports } = new Bun.Transpiler({ loader: 'js' }).scan(js)
  if (!exports.includes('default')) {
    const found = exports.length > 0 ? exports.join(', ') : 'none'
    throw new Error(
      `buildApp failed: ${entryPath} has no default export (found: ${found}). ` +
        'Export the layout component as default, for example `export default function App({ mdx }) { ... }`.',
    )
  }
  return js
}
