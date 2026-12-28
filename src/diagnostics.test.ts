import { describe, expect, it } from 'vitest'
import { renderEvents, startServer, type ServerDiagnostic } from './index.ts'
import { createDiagnostics } from './diagnostics.ts'
import { createSignalQueue } from './signals.ts'
import { buildRequest, rawRequest } from '../test/raw.ts'

const options = { stdin: '# private-heading', host: '127.0.0.1', port: 0 }

describe('local diagnostics', () => {
  it('reports only route labels, bounded outcomes and numeric measurements', async () => {
    const records: ServerDiagnostic[] = []
    const server = await startServer({ ...options, onDiagnostic: record => records.push(record) })
    const { url, port, token } = server
    try {
      await rawRequest(port, buildRequest({ method: 'GET', path: '/', headers: { host: 'private.invalid' } }))
      await fetch(url + '/private-path?private-query')
      await fetch(url + '/__live__?t=private-value')
      await fetch(url + '/__live__?t=' + token)
      for (const [origin, body] of [
        ['http://private.invalid', '{}'],
        [url, 'private-invalid-json'],
        [url, '{"name":"private-name","payload":"private-text"}'],
      ] as const)
        await fetch(url + '/__signal__', { method: 'POST', headers: { origin, 'x-smithers-token': token }, body })
    } finally {
      await server.stop()
    }
    const spans = records.filter(r => r.event === 'request')
    expect(spans.map(r => [r.id, r.route, r.status, r.reason])).toEqual([
      [1, 'unrouted', 403, 'bad_host'],
      [2, 'not_found', 404, 'not found'],
      [3, 'live', 403, 'bad_token'],
      [4, 'live', 426, 'upgrade required'],
      [5, 'signal', 403, 'bad_origin'],
      [6, 'signal', 400, 'invalid json'],
      [7, 'signal', 200, undefined],
    ])
    for (const span of spans) expect(span.durationMs).toBeGreaterThanOrEqual(0)
    expect(records.at(-1)).toMatchObject({
      event: 'stopped', requests: 7, clientErrors: 6, serverErrors: 0, accepted: 1, dropped: 0, peakQueued: 1,
    })
    expect(JSON.stringify(records)).not.toContain(token)
    expect(JSON.stringify(records)).not.toContain('private')
    expect(server.drainSignals()).toEqual([{ name: 'private-name', payload: 'private-text' }])
  })

  it('counts connections and reports upgrades without the live query', async () => {
    const records: ServerDiagnostic[] = []
    const server = await startServer({ ...options, onDiagnostic: record => records.push(record) })
    const url = server.url.replace('http', 'ws') + '/__live__?t=' + server.token
    const sockets = [new WebSocket(url), new WebSocket(url)]
    try {
      await Promise.all(sockets.map(ws => new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve())
        ws.addEventListener('error', reject)
      })))
      for (const ws of sockets) ws.close()
      await server.closed
    } finally {
      await server.stop()
    }
    expect(records.filter(r => r.event === 'socket')).toEqual([
      { event: 'socket', action: 'open', live: 1 },
      { event: 'socket', action: 'open', live: 2 },
      { event: 'socket', action: 'close', live: 1 },
      { event: 'socket', action: 'close', live: 0 },
    ])
    expect(records.filter(r => r.event === 'request').map(r => r.status)).toEqual([101, 101])
    expect(JSON.stringify(records)).not.toContain(server.token)
  })

  it('isolates concurrent sessions and reports shutdown only once', async () => {
    const a: ServerDiagnostic[] = []
    const b: ServerDiagnostic[] = []
    const one = await startServer({ ...options, onDiagnostic: record => a.push(record) })
    const two = await startServer({ ...options, onDiagnostic: record => b.push(record) })
    try {
      await Promise.all([fetch(one.url), fetch(two.url + '/nope')])
    } finally {
      await Promise.all([one.stop(), one.stop(), two.stop()])
    }
    expect(a).toEqual([
      expect.objectContaining({ event: 'request', id: 1, status: 200 }),
      expect.objectContaining({ event: 'stopped', requests: 1, clientErrors: 0 }),
    ])
    expect(b).toEqual([
      expect.objectContaining({ event: 'request', id: 1, status: 404 }),
      expect.objectContaining({ event: 'stopped', requests: 1, clientErrors: 1 }),
    ])
  })

  it('reports unexpected handler failures without intercepting or exposing the exception', async () => {
    const records: ServerDiagnostic[] = []
    const diagnostics = createDiagnostics(record => records.push(record), createSignalQueue())
    const error = new Error('private details')
    await expect(diagnostics.request(async () => { throw error })).rejects.toBe(error)
    diagnostics.stop()
    expect(records).toEqual([
      expect.objectContaining({ event: 'request', status: 500, reason: 'internal error' }),
      expect.objectContaining({ event: 'stopped', requests: 1, serverErrors: 1, clientErrors: 0 }),
    ])
    expect(JSON.stringify(records)).not.toContain(error.message)
  })

  it('keeps diagnostics separate from the render stream and ignores failing observers', async () => {
    const abort = new AbortController()
    const records: ServerDiagnostic[] = []
    const events = []
    for await (const e of renderEvents({
      ...options, open: false, abort: abort.signal,
      onDiagnostic(record) {
        records.push(record)
        if (record.event === 'request' && record.id === 1) throw new Error('subscriber failed')
        return Promise.reject(new Error('async subscriber failed'))
      },
    })) {
      events.push(e)
      if (e.event !== 'served') continue
      const html = await (await fetch(e.url)).text()
      const token = /name="smithers-token" content="([0-9a-f]+)"/.exec(html)![1]!
      const reply = await fetch(e.url + '/__signal__', {
        method: 'POST', headers: { 'x-smithers-token': token }, body: '{"name":"save"}',
      })
      expect(reply.status).toBe(200)
      abort.abort()
    }
    expect(events.map(e => e.event)).toEqual(['served', 'signal', 'closed'])
    expect(records.map(r => r.event)).toEqual(['request', 'request', 'stopped'])
    expect(records.at(-1)).toMatchObject({ accepted: 1, requests: 2 })
  })
})
