import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('./bin.ts', import.meta.url))

type Proc = ReturnType<typeof Bun.spawn>

function run(args: string[], stdin: string | null): Proc {
  return Bun.spawn(['bun', bin, ...args], {
    stdin: stdin === null ? 'ignore' : new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

/** Read stdout JSONL chunks until `done` says stop or the stream ends. */
async function readEvents(proc: Proc, done: (events: any[]) => boolean): Promise<any[]> {
  const events: any[] = []
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done: eof } = await reader.read()
    if (eof) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('{')) continue
      const parsed = JSON.parse(line)
      if (parsed.type !== undefined && parsed.type !== 'chunk') continue
      events.push(parsed.data ?? parsed)
      if (done(events)) {
        reader.releaseLock()
        return events
      }
    }
  }
  return events
}

describe('smithers-webui CLI', () => {
  it('prints help', async () => {
    const proc = run(['--help'], null)
    const out = await new Response(proc.stdout as ReadableStream).text()
    expect(await proc.exited).toBe(0)
    expect(out).toContain('render')
  })

  it('emits an error event when no MDX is provided', async () => {
    const proc = run(['render', '--no-open', '--format', 'jsonl'], '')
    const events = await readEvents(proc, () => false)
    await proc.exited
    expect(events.some((e) => e.event === 'error' && /No MDX content/.test(e.error))).toBe(true)
    expect(events.some((e) => e.event === 'served')).toBe(false)
  })

  it('renders piped MDX, relays a signal, and closes cleanly on SIGTERM', async () => {
    const proc = run(['render', '--no-open', '--format', 'jsonl'], '# CLI plan\n\nbody\n')
    const first = await readEvents(proc, (events) => events.some((e) => e.event === 'served'))
    const served = first.find((e) => e.event === 'served')
    expect(served.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const html = await (await fetch(served.url)).text()
    expect(html).toContain('<title>CLI plan</title>')
    const token = /name="smithers-token" content="([0-9a-f]+)"/.exec(html)![1]!
    const res = await fetch(`${served.url}/__signal__`, {
      method: 'POST',
      headers: { 'x-smithers-token': token },
      body: JSON.stringify({ name: 'approve', payload: { plan: 'A' } }),
    })
    expect(res.status).toBe(200)

    const second = await readEvents(proc, (events) => events.some((e) => e.event === 'signal'))
    expect(second.find((e) => e.event === 'signal')).toEqual({ event: 'signal', name: 'approve', payload: { plan: 'A' } })

    proc.kill('SIGTERM')
    const rest = await readEvents(proc, () => false)
    expect(rest.at(-1)).toEqual({ event: 'closed', reason: 'signal' })
    expect(await proc.exited).toBe(0)
  }, 20000)
})
