import { connect } from 'node:net'

/** A parsed raw HTTP/1.1 response. */
export type RawResponse = { status: number; headers: Record<string, string>; body: string }

/**
 * Send raw bytes to a local port and parse the HTTP/1.1 response.
 *
 * Unlike `fetch`, this lets a test or fuzzer forge `Host`, `Origin`, and
 * malformed framing. Resolves with `status: 0` when the server closes the
 * connection without a parseable status line.
 */
export function rawRequest(port: number, payload: string | Uint8Array, host = '127.0.0.1'): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const socket = connect({ port, host })
    const timer = setTimeout(() => socket.destroy(), 5000)
    socket.on('connect', () => socket.write(payload))
    socket.on('data', (c: Buffer) => chunks.push(c))
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNRESET' || e.code === 'EPIPE') return
      clearTimeout(timer)
      reject(e)
    })
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(parseResponse(Buffer.concat(chunks).toString('latin1')))
    })
  })
}

/** Build a raw request with `Connection: close` and a correct `Content-Length`. */
export function buildRequest(opts: {
  method: string
  path: string
  headers?: Record<string, string> | undefined
  body?: string | undefined
}): string {
  const body = opts.body ?? ''
  const headers: Record<string, string> = { connection: 'close', ...opts.headers }
  if (opts.body !== undefined) headers['content-length'] = String(Buffer.byteLength(body))
  const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`)
  return `${opts.method} ${opts.path} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n${body}`
}

function parseResponse(text: string): RawResponse {
  const split = text.indexOf('\r\n\r\n')
  const head = split < 0 ? text : text.slice(0, split)
  const lines = head.split('\r\n')
  const match = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '')
  const headers: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { status: match ? Number(match[1]) : 0, headers, body: split < 0 ? '' : text.slice(split + 4) }
}
