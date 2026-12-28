import { afterEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import { connect } from 'node:net'
import { renderEvents } from './render.ts'
import type { RenderEvent } from './types.ts'
import { writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hasBun = typeof (globalThis as any).Bun !== 'undefined'

async function tokenOf(url: string): Promise<string> {
  const html = await (await fetch(url)).text()
  return /name="smithers-token" content="([0-9a-f]+)"/.exec(html)![1]!
}

const send = (url: string, token: string, name: string, payload?: unknown) =>
  fetch(`${url}/__signal__`, {
    method: 'POST',
    headers: { 'x-smithers-token': token },
    body: JSON.stringify({ name, payload }),
  })

describe.skipIf(!hasBun)('renderEvents (Bun integration)', () => {
  it('yields served first, then closed when timed out, in order', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-test-'))
    const mdx = join(dir, 'plan.mdx')
    await writeFile(mdx, '# test plan\n\nbody')

    const events = []
    for await (const e of renderEvents({
      content: [mdx],
      open: false,
      closeAfterMs: 200,
    })) {
      events.push(e)
    }

    expect(events[0]).toMatchObject({ event: 'served' })
    expect(events.at(-1)).toMatchObject({ event: 'closed', reason: 'timeout' })
    const url = (events[0] as any).url as string
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('omits opened event when open=false', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-test-'))
    const mdx = join(dir, 'plan.mdx')
    await writeFile(mdx, '# t\n')

    const events = []
    for await (const e of renderEvents({
      content: [mdx],
      open: false,
      closeAfterMs: 100,
    })) {
      events.push(e)
    }

    expect(events.find((e) => e.event === 'opened')).toBeUndefined()
    expect(events.find((e) => e.event === 'open_failed')).toBeUndefined()
  })

  it('renders stdin content without touching disk', async () => {
    const events: RenderEvent[] = []
    for await (const e of renderEvents({ stdin: '# piped\n', open: false, closeAfterMs: 50 })) events.push(e)
    expect(events.map((e) => e.event)).toEqual(['served', 'closed'])
  })

  // Control the session timer independently of how fast the host handles
  // loopback HTTP. Keep the server, requests and generator real.
  function timedRender(closeAfterMs: number) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const abort = new AbortController()
    const gen = renderEvents({ stdin: '# x\n', open: false, abort: abort.signal, closeAfterMs })
    onTestFinished(async () => {
      vi.useRealTimers()
      abort.abort()
      await gen.return(undefined)
    })
    return { gen, expire: () => vi.advanceTimersByTime(closeAfterMs) }
  }

  it('streams signals as they arrive, in order', async () => {
    const { gen, expire } = timedRender(400)
    const served = (await gen.next()).value as Extract<RenderEvent, { event: 'served' }>
    const token = await tokenOf(served.url)
    for (let i = 0; i < 5; i++) {
      expect((await send(served.url, token, 'pick', i)).status).toBe(200)
      expect((await gen.next()).value).toEqual({ event: 'signal', name: 'pick', payload: i })
    }
    expire()
    expect((await gen.next()).value).toEqual({ event: 'closed', reason: 'timeout' })
    expect((await gen.next()).done).toBe(true)
  })

  // Regression: a signal that arrived while the consumer was still handling an
  // earlier event lost the race against a session end that also happened in
  // that window, and was silently dropped. On the old loop this yields only
  // `closed` after the first signal.
  it('yields every accepted signal before closed, even when the close already fired', async () => {
    const { gen, expire } = timedRender(150)
    const served = (await gen.next()).value as Extract<RenderEvent, { event: 'served' }>
    const token = await tokenOf(served.url)

    expect((await send(served.url, token, 'approve', 0)).status).toBe(200)
    // The consumer now holds signal 0 and has not asked for the next event.
    expect((await gen.next()).value).toEqual({ event: 'signal', name: 'approve', payload: 0 })
    for (let i = 1; i < 5; i++) expect((await send(served.url, token, 'approve', i)).status).toBe(200)
    expire()

    const rest: RenderEvent[] = []
    for await (const e of gen) rest.push(e)
    expect(rest).toEqual([
      ...Array.from({ length: 4 }, (_, i) => ({ event: 'signal', name: 'approve', payload: i + 1 })),
      { event: 'closed', reason: 'timeout' },
    ])
  })

  it('closes with reason window when the last liveness socket disconnects', async () => {
    const events: RenderEvent[] = []
    for await (const e of renderEvents({ stdin: '# x\n', open: false, closeAfterMs: 5000 })) {
      events.push(e)
      if (e.event === 'served') {
        const token = await tokenOf(e.url)
        const ws = new WebSocket(`${e.url.replace('http', 'ws')}/__live__?t=${token}`)
        await new Promise((r) => ws.addEventListener('open', r))
        await send(e.url, token, 'approve', { plan: 'A' })
        ws.close()
      }
    }
    expect(events.map((e) => e.event)).toEqual(['served', 'signal', 'closed'])
    expect(events.at(-1)).toEqual({ event: 'closed', reason: 'window' })
  })

  it('closes with reason signal when aborted', async () => {
    const abort = new AbortController()
    const events: RenderEvent[] = []
    for await (const e of renderEvents({ stdin: '# x\n', open: false, abort: abort.signal })) {
      events.push(e)
      if (e.event === 'served') setTimeout(() => abort.abort(), 20)
    }
    expect(events.at(-1)).toEqual({ event: 'closed', reason: 'signal' })
  })

  it('closes immediately when the abort signal is already aborted', async () => {
    const events: RenderEvent[] = []
    for await (const e of renderEvents({ stdin: '# x\n', open: false, abort: AbortSignal.abort() })) events.push(e)
    expect(events.map((e) => e.event)).toEqual(['served', 'closed'])
  })

  it('reports open_failed when the browser binary cannot be spawned', async () => {
    const original = Bun.spawn
    ;(Bun as any).spawn = () => {
      throw new Error('ENOENT: browser missing')
    }
    try {
      const events: RenderEvent[] = []
      for await (const e of renderEvents({ stdin: '# x\n', closeAfterMs: 50 })) events.push(e)
      expect(events[1]).toEqual({ event: 'open_failed', error: 'ENOENT: browser missing' })
      expect(events.at(-1)).toEqual({ event: 'closed', reason: 'timeout' })
    } finally {
      ;(Bun as any).spawn = original
    }
  })

  it('reports opened with the resolved browser command', async () => {
    const original = Bun.spawn
    const calls: string[][] = []
    ;(Bun as any).spawn = (cmd: string[]) => {
      calls.push(cmd)
      return { unref() {} }
    }
    try {
      const events: RenderEvent[] = []
      for await (const e of renderEvents({ stdin: '# x\n', browser: 'default', closeAfterMs: 50 })) events.push(e)
      const served = events[0] as Extract<RenderEvent, { event: 'served' }>
      expect(events[1]).toMatchObject({ event: 'opened' })
      expect(calls).toHaveLength(1)
      expect(calls[0]!.at(-1)).toBe(served.url)
    } finally {
      ;(Bun as any).spawn = original
    }
  })

  // Regression: a consumer that stopped iterating left the server listening.
  it('stops the server when the consumer returns early', async () => {
    const gen = renderEvents({ stdin: '# x\n', open: false, closeAfterMs: 60_000 })
    const served = (await gen.next()).value as Extract<RenderEvent, { event: 'served' }>
    expect((await fetch(served.url)).status).toBe(200)
    await gen.return(undefined)
    await expect(fetch(served.url)).rejects.toThrow()
  })

  it('stops the server when the consumer breaks out mid-stream', async () => {
    let url = ''
    for await (const e of renderEvents({ stdin: '# x\n', open: false, closeAfterMs: 60_000 })) {
      if (e.event !== 'served') continue
      url = e.url
      await send(url, await tokenOf(url), 'approve')
      break
    }
    await expect(fetch(url)).rejects.toThrow()
  })

  it('removes its abort listener when the stream ends for another reason', async () => {
    const abort = new AbortController()
    let removed = 0
    const original = abort.signal.removeEventListener.bind(abort.signal)
    abort.signal.removeEventListener = (...args: Parameters<typeof original>) => {
      removed += 1
      return original(...args)
    }
    for await (const _ of renderEvents({ stdin: '# x\n', open: false, closeAfterMs: 30, abort: abort.signal })) void _
    expect(removed).toBe(1)
  })

  // Regression: when a signal and the end were both ready, the loop always
  // took the signal, so a page that kept signaling postponed shutdown forever.
  it('ends promptly on abort even while signals keep arriving', async () => {
    const abort = new AbortController()
    const events: RenderEvent[] = []
    let url = ''
    let token = ''
    let posted = 0
    const post = async () => {
      if (posted >= 40) return
      posted += 1
      await send(url, token, 'again', posted).catch(() => undefined)
    }
    for await (const e of renderEvents({ stdin: '# x\n', open: false, abort: abort.signal, closeAfterMs: 20_000 })) {
      events.push(e)
      if (e.event === 'served') {
        url = e.url
        token = await tokenOf(url)
        await post()
      }
      if (e.event === 'signal') {
        await post()
        abort.abort()
      }
    }
    expect(events.at(-1)).toEqual({ event: 'closed', reason: 'signal' })
    expect(events.filter((e) => e.event === 'signal').length).toBeLessThan(5)
  })

  it('rejects when there is no content', async () => {
    await expect(renderEvents({ open: false }).next()).rejects.toThrow(/No content provided/)
  })
})

/** Try a fresh TCP connection, so a pooled HTTP connection cannot mask the listener's state. */
const probe = (port: number) =>
  new Promise<string>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.on('connect', () => {
      socket.destroy()
      resolve('accepting')
    })
    socket.on('error', (err: Error & { code?: string | undefined }) => {
      socket.destroy()
      resolve(err.code ?? err.message)
    })
  })

describe.skipIf(!hasBun)('renderEvents with a paused consumer (Bun integration)', () => {
  const cleanups: (() => unknown)[] = []

  // Runs even when a test times out with a generator read still pending.
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  it('skips a pending browser launch when aborted at served', async () => {
    const abort = new AbortController()
    const gen = renderEvents({ stdin: '# Plan', abort: abort.signal })
    const spawn = vi.spyOn(Bun, 'spawn').mockImplementation(() => {
      throw new Error('unexpected browser launch')
    })
    try {
      expect((await gen.next()).value).toMatchObject({ event: 'served' })
      abort.abort()
      expect((await gen.next()).value).toEqual({ event: 'closed', reason: 'signal' })
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      spawn.mockRestore()
      await gen.return(undefined)
    }
  })

  const ends = [
    { end: 'abort', reason: 'signal' },
    { end: 'timeout', reason: 'timeout' },
    { end: 'window', reason: 'window' },
  ] as const
  const cases = (['served', 'signal'] as const).flatMap((pause) => ends.map((e) => ({ pause, ...e })))

  it.each(cases)(
    'stops listening on $end while paused at $pause, then delivers the backlog once',
    async ({ pause, end, reason }) => {
      const abort = new AbortController()
      const gen = renderEvents({
        stdin: '# x\n',
        open: false,
        abort: abort.signal,
        // Allow time for the loopback requests before testing timeout.
        closeAfterMs: end === 'timeout' ? 1_500 : undefined,
      })
      cleanups.push(async () => {
        abort.abort() // releases a pending read, so return() cannot hang behind it
        await gen.return(undefined)
      })

      const first = await gen.next()
      if (first.done || first.value.event !== 'served') throw new Error('expected served first')
      const { url, port } = first.value
      const token = await tokenOf(url)

      // Every case holds a live window. Stopping the server disconnects it,
      // which must not replace the original end reason with `window`.
      const ws = new WebSocket(`${url.replace('http', 'ws')}/__live__?t=${token}`)
      cleanups.push(() => ws.close())
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve())
        ws.addEventListener('error', () => reject(new Error('liveness socket failed')))
      })

      const post = async (i: number) => expect((await send(url, token, 'pick', i)).status).toBe(200)
      const signal = (i: number) => ({ event: 'signal', name: 'pick', payload: i })

      await post(0)
      await post(1)
      // Pausing at signal 0 leaves signal 1 in the generator's drained batch
      // and signals 2 to 4 in the server queue.
      if (pause === 'signal') expect(await gen.next()).toEqual({ done: false, value: signal(0) })
      for (let i = 2; i < 5; i++) await post(i)
      expect(await probe(port)).toBe('accepting')

      if (end === 'abort') abort.abort()
      if (end === 'window') ws.close()

      // No generator read happens between the end and this assertion.
      await vi.waitFor(async () => expect(await probe(port)).toBe('ECONNREFUSED'), {
        timeout: 5_000,
        interval: 50,
      })

      const rest: RenderEvent[] = []
      for await (const e of gen) rest.push(e)
      const pending = pause === 'served' ? [0, 1, 2, 3, 4] : [1, 2, 3, 4]
      expect(rest).toEqual([...pending.map(signal), { event: 'closed', reason }])
      expect(await gen.next()).toEqual({ done: true, value: undefined })
    },
    15_000,
  )
})
