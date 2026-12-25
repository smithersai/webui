import {
  LIMITS,
  createToken,
  displayHost,
  escapeHtml,
  isAllowedHost,
  isAllowedOrigin,
  isValidBindHost,
  normalizeSignalName,
  tokensEqual,
} from '../../../src/security.ts'
import { SW_RUNTIME_MODULE, SW_UI_MODULE } from '../../../src/shell.ts'
import { extraCss, loadAssets } from './assets.ts'
import { createDocument, type Renderer, type Revision } from './document.ts'

/** What the agent hears while a person reviews. */
export type ReviewEvent =
  | { event: 'note'; block: string; about: string; text: string; revision: number }
  | { event: 'signal'; name: string; payload: unknown; revision: number; digest: string; unseenChanges: number }
  | { event: 'stale_signal'; name: string; digest: string; current: string }
  | { event: 'closed'; reason: 'window' }

/** The agent's view of an accepted revision. */
export type Receipt = {
  event: 'revised'
  revision: number
  digest: string
  changed: number
  added: number
  removed: number
  unchanged: number
  repaired: number
}

type Note = { block: string; text: string; about: string; revision: number }

const JS = 'text/javascript; charset=utf-8'
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}
const REVISION_BYTES = 16 * 1024 * 1024
/** How long a page may be gone before the session ends. A reload takes far less. */
const GRACE_MS = 1500

const respond = (body: string, type = 'text/plain; charset=utf-8', status = 200) =>
  new Response(body, { status, headers: { 'content-type': type, ...HEADERS } })

/** JSON that is safe inside a `<script>` element. */
const inlineJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c')

/** Serve one document for review, and accept new revisions of it while the page is open. */
export async function startReview(options: {
  source: string
  renderer: Renderer
  host?: string | undefined
  port?: number | undefined
  onEvent?: ((e: ReviewEvent) => void) | undefined
}) {
  const host = options.host ?? '127.0.0.1'
  if (!isValidBindHost(host)) throw new Error(`Invalid host: ${JSON.stringify(host)}`)
  const emit = options.onEvent ?? (() => {})
  const doc = createDocument(options.renderer)
  const [assets, first, firstCss] = await Promise.all([
    loadAssets(),
    doc.revise(options.source),
    extraCss(options.source),
  ])
  let latest: Revision = first
  let css = firstCss
  // The page's token cannot revise the document, and the agent's cannot answer for the reader.
  const pageToken = createToken()
  const agentToken = createToken()
  const notes: Note[] = []
  const modules = new Map<string, string>()
  const names = new Map<string, string>()
  const sockets = new Set<Bun.ServerWebSocket<{ n: number }>>()
  let end: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function moduleUrl(js: string | null): string | null {
    if (!js) return null
    let url = names.get(js)
    if (!url) {
      url = `/m/${names.size}.js`
      names.set(js, url)
      modules.set(url, js)
    }
    return url
  }

  /** The page's state. `have` holds the block keys the page already shows, so their HTML is not sent again. */
  function stateFor(r: Revision, js: string | null, have?: Map<string, string>) {
    const whole = r.blocks.length > 0 && r.blocks.every((b) => b.html === null)
    return {
      n: r.n,
      digest: r.digest,
      whole,
      module: moduleUrl(js),
      notes,
      blocks: r.blocks.map((b) => ({
        id: b.id,
        born: b.born,
        since: b.since,
        ...(have && b.html !== null && have.get(b.id) !== b.key ? { html: b.html } : {}),
      })),
    }
  }

  async function shell(): Promise<string> {
    const latest = await settled()
    const state = stateFor(latest, await latest.full())
    const body = state.whole
      ? ''
      : latest.blocks
          .map((b) => `<section class="sw-block" id="${b.id}"><div class="sw-content">${b.html ?? ''}</div><aside class="sw-tools"></aside></section>`)
          .join('\n')
    const preload = state.module
      ? `<link rel="modulepreload" href="/react.js"><link rel="preload" as="script" crossorigin href="${state.module}">`
      : ''
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="smithers-token" content="${pageToken}">
<title>${escapeHtml(latest.title)}</title>
<script type="importmap">${assets.importMap}</script>
${preload}
<style>${assets.css}</style>
<style id="sw-extra">${css}</style>
</head>
<body class="antialiased">
<div id="root" style="height:auto">
<div class="prose sm-document" style="max-width:none">
<div id="sw-orphans" class="sw-column" hidden></div>
<main id="sw-doc" class="sw-column">
${body}
</main>
</div>
</div>
<div id="sw-foot">
<div id="sw-warning" role="alert" hidden></div>
<div id="sw-bar" hidden><span id="sw-status" role="status"></span><button id="sw-next" class="sw-button sw-button-secondary" type="button">Next change</button></div>
</div>
<script type="application/json" id="sw-state">${inlineJson(state)}</script>
<script type="module" src="/main.js"></script>
</body>
</html>`
  }

  const settled = async () => (await turn, latest)
  let turn: Promise<unknown> = Promise.resolve()
  /** Replace the document. Revisions apply one at a time, in the order they arrive. */
  function revise(source: string): Promise<Receipt> {
    const run = async (): Promise<Receipt> => {
      const before = latest
      const [r, extra] = await Promise.all([doc.revise(source), extraCss(source)])
      latest = r
      const have = new Map(before.blocks.map((b) => [b.id, b.key]))
      const message = JSON.stringify({ ...stateFor(r, r.patch, have), ...(extra !== css ? { css: extra } : {}) })
      css = extra
      for (const ws of sockets) ws.send(message)
      const count = (s: string) => r.blocks.filter((b) => b.status === s).length
      return {
        event: 'revised',
        revision: r.n,
        digest: r.digest,
        changed: count('changed'),
        added: count('added'),
        removed: r.removed.length,
        unchanged: count('same'),
        repaired: r.repaired.length,
      }
    }
    const result = turn.then(run)
    turn = result.catch(() => {})
    return result
  }

  async function readJson(req: Request): Promise<Record<string, unknown> | Response> {
    const raw = await req.arrayBuffer()
    if (raw.byteLength > LIMITS.signalBodyBytes) return respond('payload too large', undefined, 413)
    try {
      const v: unknown = JSON.parse(new TextDecoder().decode(raw))
      if (typeof v === 'object' && v !== null) return v as Record<string, unknown>
    } catch {}
    return respond('invalid json', undefined, 400)
  }

  async function onSignal(req: Request): Promise<Response> {
    const body = await readJson(req)
    if (body instanceof Response) return body
    const name = normalizeSignalName(body.name)
    const digest = typeof body.digest === 'string' ? body.digest.slice(0, 64) : ''
    if (digest !== latest.digest) {
      emit({ event: 'stale_signal', name, digest, current: latest.digest })
      return respond('stale', undefined, 409)
    }
    const unseenChanges = typeof body.unseenChanges === 'number' ? body.unseenChanges : 0
    emit({ event: 'signal', name, payload: body.payload, revision: latest.n, digest, unseenChanges })
    return respond('{"ok":true}', 'application/json')
  }

  async function onNote(req: Request): Promise<Response> {
    const body = await readJson(req)
    if (body instanceof Response) return body
    const { block, text, about, revision } = body
    if (typeof block !== 'string' || typeof text !== 'string' || text.trim() === '')
      return respond('invalid note', undefined, 400)
    if (notes.length >= LIMITS.signalQueue) return respond('too many notes', undefined, 429)
    const note = {
      block: block.slice(0, 32),
      text,
      about: typeof about === 'string' ? about.slice(0, 200) : '',
      revision: typeof revision === 'number' ? revision : latest.n,
    }
    notes.push(note)
    emit({ event: 'note', ...note })
    const message = JSON.stringify(stateFor(latest, null, new Map(latest.blocks.map((b) => [b.id, b.key]))))
    for (const ws of sockets) ws.send(message)
    return respond('{"ok":true}', 'application/json')
  }

  let port = options.port ?? 0
  const server = Bun.serve<{ n: number }>({
    hostname: host,
    port,
    maxRequestBodySize: REVISION_BYTES,
    async fetch(req, srv) {
      const hostHeader = req.headers.get('host')
      if (!isAllowedHost(hostHeader, host, port)) return respond('bad_host', undefined, 403)
      const url = new URL(req.url)
      const path = url.pathname
      if (req.method === 'GET') {
        if (path === '/') return respond(await shell(), 'text/html; charset=utf-8')
        if (path === '/main.js') return respond(assets.main, JS)
        if (path === '/react.js') return respond(assets.react, JS)
        if (path === '/ui.js') return respond(SW_UI_MODULE, JS)
        if (path === '/runtime.js') return respond(SW_RUNTIME_MODULE, JS)
        const module = modules.get(path)
        if (module !== undefined) return respond(module, JS)
      }
      if (!isAllowedOrigin(req.headers.get('origin'), hostHeader)) return respond('bad_origin', undefined, 403)
      const given = (path === '/live' ? url.searchParams.get('t') : req.headers.get('x-smithers-token')) ?? ''
      if (path === '/revise' && req.method === 'POST') {
        if (!tokensEqual(given, agentToken)) return respond('bad_token', undefined, 403)
        try {
          return respond(JSON.stringify(await revise(await req.text())), 'application/json')
        } catch (error) {
          return respond(error instanceof Error ? error.message : String(error), undefined, 422)
        }
      }
      const known = path === '/live' || (req.method === 'POST' && (path === '/signal' || path === '/note'))
      if (!known) return respond('not found', undefined, 404)
      if (!tokensEqual(given, pageToken)) return respond('bad_token', undefined, 403)
      if (path === '/signal') return onSignal(req)
      if (path === '/note') return onNote(req)
      const n = Number(url.searchParams.get('n'))
      return srv.upgrade(req, { data: { n } }) ? (undefined as unknown as Response) : respond('upgrade required', undefined, 426)
    },
    error: () => respond('internal error', undefined, 500),
    websocket: {
      open(ws) {
        clearTimeout(end)
        sockets.add(ws)
        // A page that missed revisions while disconnected gets the whole current one.
        const r = latest
        if (ws.data.n !== r.n) void r.full().then((js) => ws.send(JSON.stringify(stateFor(r, js, new Map()))))
      },
      message() {},
      close(ws) {
        sockets.delete(ws)
        if (sockets.size > 0 || closed) return
        end = setTimeout(() => {
          closed = true
          emit({ event: 'closed', reason: 'window' })
        }, GRACE_MS)
      },
    },
  })
  port = server.port ?? port

  return {
    url: `http://${displayHost(host)}:${port}`,
    agentToken,
    pageToken,
    digest: () => latest.digest,
    latest: () => latest,
    revise,
    stop: async () => {
      closed = true
      clearTimeout(end)
      await server.stop(true)
    },
  }
}
