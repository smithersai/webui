import { describe, it, expect, afterEach } from 'vitest'
import { constants } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('./bin.ts', import.meta.url))
const plan = fileURLToPath(new URL('../examples/plan/plan.mdx', import.meta.url))

type Proc = ReturnType<typeof Bun.spawn>

function run(args: string[], stdin: string | null): Proc {
  return Bun.spawn(['bun', bin, ...args], {
    stdin: stdin === null ? 'ignore' : new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

/** Read stdout JSONL chunks until `done` says stop or the stream ends. */
async function readEvents(proc: Proc, done: (events: any[]) => boolean, raw: string[] = []): Promise<any[]> {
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
      raw.push(line)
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
    const skill = await Bun.file(new URL('../SKILL.md', import.meta.url)).text()
    const documentedSignal = /^# (\{.*"event":"signal".*\})$/m.exec(skill)![1]!
    const raw: string[] = []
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

    const second = await readEvents(proc, (events) => events.some((e) => e.event === 'signal'), raw)
    const signal = second.find((e) => e.event === 'signal')
    expect(signal).toEqual({ event: 'signal', name: 'approve', payload: { plan: 'A' } })
    // An agent finds the user's choice by the text SKILL.md shows, so it must be the text printed.
    expect(raw.join('\n').split('\n')).toContain(documentedSignal)

    proc.kill('SIGTERM')
    const rest = await readEvents(proc, () => false)
    expect(rest.at(-1)).toEqual({ event: 'closed', reason: 'signal' })
    expect(await proc.exited).toBe(0)
  }, 20000)
})

/** Newline-delimited JSON-RPC messages from an MCP server's stdout. */
async function* messages(stdout: ReadableStream<Uint8Array>): AsyncGenerator<any, undefined> {
  const decoder = new TextDecoder()
  let buf = ''
  for await (const chunk of stdout as any) {
    const lines = (buf + decoder.decode(chunk, { stream: true })).split('\n')
    buf = lines.pop()!
    for (const line of lines) yield JSON.parse(line)
  }
}

const servers: { kill: (signal: 'SIGKILL') => void }[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.kill('SIGKILL')
})

/** Start `smithers-webui --mcp` and complete the handshake, as an MCP client does. */
async function connect() {
  const proc = Bun.spawn(['bun', bin, '--mcp'], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  servers.push(proc)
  const inbox = messages(proc.stdout)
  const send = (message: object) => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    proc.stdin.flush()
  }
  const receive = async (match: (message: any) => boolean) => {
    for (;;) {
      const { value } = await inbox.next()
      if (!value) throw new Error('the MCP server closed stdout')
      if (match(value)) return value
    }
  }
  const request = (id: number, method: string, params: object = {}) => send({ id, method, params })
  const render = (id: number, content: string) =>
    request(id, 'tools/call', {
      name: 'render',
      arguments: { content: [content], open: false },
      _meta: { progressToken: id },
    })
  const reply = (id: number) => receive((m) => m.id === id)
  /** The `served` URL, which reaches the client as a progress notification while the call runs. */
  const served = async (id: number): Promise<string> => {
    const { params } = await receive((m) => m.params?.progressToken === id)
    return JSON.parse(params.message).url
  }
  request(0, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  await reply(0)
  send({ method: 'notifications/initialized' })
  return { proc, request, render, reply, served }
}

describe('smithers-webui --mcp', () => {
  it('serves a render call and answers with its events once the window closes', async () => {
    const client = await connect()
    client.request(1, 'tools/list')
    expect((await client.reply(1)).result.tools.map((t: any) => t.name)).toEqual(['render'])

    client.render(2, plan)
    const url = await client.served(2)
    const token = /name="smithers-token" content="([0-9a-f]+)"/.exec(await (await fetch(url)).text())![1]!
    const window = new WebSocket(`${url.replace('http', 'ws')}/__live__?t=${token}`)
    await new Promise((resolve) => window.addEventListener('open', resolve))
    await fetch(`${url}/__signal__`, {
      method: 'POST',
      headers: { 'x-smithers-token': token },
      body: JSON.stringify({ name: 'approve', payload: { plan: 'A' } }),
    })
    window.close()

    const { result } = await client.reply(2)
    expect(JSON.parse(result.content[0].text)).toEqual([
      { event: 'served', url, port: Number(new URL(url).port) },
      { event: 'signal', name: 'approve', payload: { plan: 'A' } },
      { event: 'closed', reason: 'window' },
    ])
  }, 10000)

  it('stops the page and exits when the client disconnects', async () => {
    const client = await connect()
    client.render(1, plan)
    const url = await client.served(1)
    expect((await fetch(url)).status).toBe(200)
    client.proc.stdin.end()
    expect(await client.proc.exited).toBe(0)
    await expect(fetch(url)).rejects.toThrow()
  }, 10000)

  it('exits when the client disconnects before the page is served', async () => {
    const client = await connect()
    // A nonblocking writer can open only after the server has reached readFile.
    // Holding it open keeps startup pending while the MCP client disconnects.
    const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-'))
    try {
      const path = join(dir, 'plan.mdx')
      expect(Bun.spawnSync(['mkfifo', path]).exitCode).toBe(0)
      client.render(1, path)
      const deadline = performance.now() + 5000
      const openWriter = async () => {
        for (;;) {
          try {
            return await open(path, constants.O_WRONLY | constants.O_NONBLOCK)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENXIO' || performance.now() >= deadline) throw error
            await Bun.sleep(10)
          }
        }
      }
      const fifo = await openWriter()
      try {
        client.proc.stdin.end()
        await fifo.write('# Late plan\n')
      } finally {
        await fifo.close()
      }
      expect(await client.proc.exited).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 10000)

  it('lets SIGTERM end the server during a render that follows a failed one', async () => {
    const client = await connect()
    client.render(1, 'missing.mdx')
    expect((await client.reply(1)).result.isError).toBe(true)
    client.render(2, plan)
    const url = await client.served(2)
    client.proc.kill('SIGTERM')
    await client.proc.exited
    await expect(fetch(url)).rejects.toThrow()
  }, 10000)
})
