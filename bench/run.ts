#!/usr/bin/env bun
/**
 * Statistical benchmark suite with a 0-tolerance parity gate.
 *
 *   bun bench/run.ts [--quick] [--rounds N] [--json <path>] [--inject-mismatch] [--self-test]
 *
 * See `bench/README.md` for the method.
 */
import { compileMdx } from '../src/bundle.ts'
import { authorize, classifyRoute } from '../src/route.ts'
import { escapeHtml, isAllowedHost, isAllowedOrigin, tokensEqual } from '../src/security.ts'
import { startServer, type ServerHandle } from '../src/server.ts'
import { renderShell } from '../src/shell.ts'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'

/** One benchmark: `op` is timed, `check` runs outside the timed region on every output. */
export type Bench = {
  name: string
  /** What one operation covers. */
  what: string
  /** Operations per timed sample. Times are reported per operation. */
  batch: number
  /** Timed samples per round. */
  samples: number
  /** Discarded samples before the first round. */
  warmup: number
  op: () => unknown | Promise<unknown>
  /** Return `null` when the output matches the independent expectation, else a description. */
  check: (out: any) => string | null
}

/** Summary statistics over per-operation times, in nanoseconds. */
export type Stats = {
  n: number
  min: number
  median: number
  mean: number
  p95: number
  p99: number
  iqr: number
  max: number
  opsPerSec: number
}

/** Result of one benchmark across all rounds. */
export type Result = { name: string; what: string; batch: number; stats: Stats; checks: number; mismatches: number }

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
function value(name: string): string | undefined {
  const i = args.indexOf(name)
  return i < 0 ? undefined : args[i + 1]
}

const quick = flag('--quick')
const inject = flag('--inject-mismatch')
const rounds = Number(value('--rounds') ?? (quick ? 3 : 10))
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 1000) {
  console.error(`bench: --rounds must be an integer in 1..1000, got ${value('--rounds')}`)
  process.exit(2)
}

/** Nearest-rank percentile of an ascending array: the value at rank `ceil(p/100 * n)`. */
export function percentile(sorted: number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(sorted.length, rank) - 1]!
}

/** Summarize per-operation times. */
export function summarize(times: number[]): Stats {
  const sorted = [...times].sort((a, b) => a - b)
  const median = percentile(sorted, 50)
  return {
    n: sorted.length,
    min: sorted[0]!,
    median,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    iqr: percentile(sorted, 75) - percentile(sorted, 25),
    max: sorted[sorted.length - 1]!,
    opsPerSec: 1e9 / median,
  }
}

function fmt(ns: number): string {
  if (ns >= 1e6) return `${(ns / 1e6).toFixed(2)} ms`
  if (ns >= 1e3) return `${(ns / 1e3).toFixed(2)} µs`
  return `${ns.toFixed(1)} ns`
}

/** Independent reference for `escapeHtml`: a code-unit loop with a `switch`, no regex, no table. */
function refEscape(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    switch (c) {
      case 38:
        out += '&amp;'
        break
      case 60:
        out += '&lt;'
        break
      case 62:
        out += '&gt;'
        break
      case 34:
        out += '&quot;'
        break
      case 39:
        out += '&#39;'
        break
      default:
        out += s[i]
    }
  }
  return out
}

function count(haystack: string, needle: string): number {
  let n = 0
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + needle.length)) n += 1
  return n
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const here = fileURLToPath(new URL('.', import.meta.url))
const binPath = fileURLToPath(new URL('../src/bin.ts', import.meta.url))
const plan = await Bun.file(`${here}../examples/plan/plan.mdx`).text()

const smallMdx = plan
// An MDX module can export only one layout. Repeat just the Markdown.
const start = plan.search(/^# Refactor plan$/m)
if (start < 0) throw new Error('Missing plan heading in the MDX benchmark fixture')
const body = plan.slice(start)
let largeMdx = plan.slice(0, start)
for (let i = 0; Buffer.byteLength(largeMdx) < 64 * 1024; i++)
  largeMdx += `${body.replace('# Refactor plan', `# Refactor plan ${i}`)}\n\n`

const smallRef = await compileMdx(smallMdx)
const largeRef = await compileMdx(largeMdx)

const hostileTitle = `</title><script>alert("x&y")</script>'<img src=x onerror=1>`.repeat(70).slice(0, 4096)
const shellToken = 'ab'.repeat(32)
const hostileEscaped = refEscape(hostileTitle)

/** Gate corpus: a server bound to 127.0.0.1:4000 with token `T`. `want` is written by hand. */
const T = '0123456789abcdef'.repeat(4)
const H = '127.0.0.1:4000'
const O = 'http://127.0.0.1:4000'
type Case = { method: string; path: string; host: string | null; origin: string | null; token: string | null; want: string }
const corpus: Case[] = [
  { method: 'GET', path: '/', host: H, origin: null, token: null, want: 'shell/ok' },
  { method: 'HEAD', path: '/', host: 'LOCALHOST:4000', origin: null, token: null, want: 'shell/ok' },
  { method: 'GET', path: '/__client__.js', host: H, origin: null, token: null, want: 'client/ok' },
  { method: 'GET', path: '/__sw_ui__.js', host: H, origin: null, token: null, want: 'ui/ok' },
  { method: 'GET', path: '/__sw_runtime__.js', host: '[::1]:4000', origin: null, token: null, want: 'runtime/ok' },
  { method: 'GET', path: '/__mdx__/0.js', host: H, origin: null, token: null, want: 'mdx:0/ok' },
  { method: 'GET', path: '/__mdx__/2.js', host: H, origin: null, token: null, want: 'mdx:2/ok' },
  { method: 'GET', path: '/__mdx__/3.js', host: H, origin: null, token: null, want: 'not_found/ok' },
  { method: 'GET', path: '/__mdx__/00.js', host: H, origin: null, token: null, want: 'not_found/ok' },
  { method: 'GET', path: '/__mdx__/../../etc/passwd', host: H, origin: null, token: null, want: 'not_found/ok' },
  { method: 'GET', path: '/__app__.js', host: H, origin: null, token: null, want: 'not_found/ok' },
  { method: 'GET', path: '/package.json', host: H, origin: null, token: null, want: 'not_found/ok' },
  { method: 'DELETE', path: '/', host: H, origin: null, token: null, want: 'method_not_allowed/ok' },
  { method: 'GET', path: '/__signal__', host: H, origin: null, token: T, want: 'method_not_allowed/ok' },
  { method: 'POST', path: '/__signal__', host: H, origin: O, token: T, want: 'signal/ok' },
  { method: 'POST', path: '/__signal__', host: H, origin: null, token: T, want: 'signal/ok' },
  { method: 'POST', path: '/__signal__', host: H, origin: O, token: null, want: 'signal/bad_token' },
  { method: 'POST', path: '/__signal__', host: H, origin: O, token: `${T.slice(0, -1)}0`, want: 'signal/bad_token' },
  { method: 'POST', path: '/__signal__', host: H, origin: O, token: T.slice(1), want: 'signal/bad_token' },
  { method: 'POST', path: '/__signal__', host: H, origin: 'http://evil.example', token: T, want: 'signal/bad_origin' },
  { method: 'POST', path: '/__signal__', host: H, origin: 'null', token: T, want: 'signal/bad_origin' },
  { method: 'POST', path: '/__signal__', host: H, origin: 'https://127.0.0.1:4000', token: T, want: 'signal/bad_origin' },
  { method: 'POST', path: '/__signal__', host: 'evil.example:4000', origin: 'http://evil.example:4000', token: T, want: 'signal/bad_host' },
  { method: 'GET', path: '/__live__', host: H, origin: O, token: T, want: 'live/ok' },
  { method: 'GET', path: '/__live__', host: H, origin: O, token: 'wrong', want: 'live/bad_token' },
  { method: 'GET', path: '/__live__', host: H, origin: 'http://evil.example', token: T, want: 'live/bad_origin' },
  { method: 'POST', path: '/__live__', host: H, origin: O, token: T, want: 'method_not_allowed/ok' },
  { method: 'GET', path: '/', host: 'evil.example:4000', origin: null, token: null, want: 'shell/bad_host' },
  { method: 'GET', path: '/', host: '127.0.0.1.evil.example:4000', origin: null, token: null, want: 'shell/bad_host' },
  { method: 'GET', path: '/', host: '127.0.0.1:4001', origin: null, token: null, want: 'shell/bad_host' },
  { method: 'GET', path: '/', host: null, origin: null, token: null, want: 'shell/bad_host' },
  { method: 'GET', path: '/', host: '192.168.1.20:4000', origin: null, token: null, want: 'shell/ok' },
]
if (inject) corpus[0]!.want = 'shell/bad_host'

/** One pass of the per-request gate over the corpus, composed as `server.ts` composes it. */
function gate(): string[] {
  const out = new Array<string>(corpus.length)
  for (let i = 0; i < corpus.length; i++) {
    const c = corpus[i]!
    const route = classifyRoute(c.method, c.path, 3, false)
    const verdict = authorize(
      route.kind,
      isAllowedHost(c.host, '127.0.0.1', 4000),
      isAllowedOrigin(c.origin, c.host),
      c.token !== null && tokensEqual(c.token, T),
    )
    out[i] = `${route.kind === 'mdx' ? `mdx:${route.index}` : route.kind}/${verdict}`
  }
  return out
}

const warmServer: ServerHandle = await startServer({ stdin: smallMdx, host: '127.0.0.1', port: 0 })
const warmShell = renderShell({ title: 'Refactor plan', token: warmServer.token })
let seq = 0

const benches: Bench[] = [
  {
    name: 'compile-mdx-small',
    what: `compileMdx, ${Buffer.byteLength(smallMdx)} B plan (warm)`,
    batch: 1,
    samples: quick ? 10 : 20,
    warmup: 10,
    op: () => compileMdx(smallMdx),
    check: (out: string) =>
      out === smallRef && out.includes('export default') ? null : 'output differs from reference compile',
  },
  {
    name: 'compile-mdx-large',
    what: `compileMdx, ${Buffer.byteLength(largeMdx)} B GFM doc (warm)`,
    batch: 1,
    samples: 2,
    warmup: 2,
    op: () => compileMdx(largeMdx),
    check: (out: string) =>
      out === largeRef && out.includes('export default') ? null : 'output differs from reference compile',
  },
  {
    name: 'shell-render',
    what: `renderShell + escapeHtml, hostile ${hostileTitle.length} B title`,
    batch: 100,
    samples: 20,
    warmup: 5,
    op: () => [renderShell({ title: hostileTitle, token: shellToken }), escapeHtml(hostileTitle)],
    check: ([html, escaped]: [string, string]) => {
      if (escaped !== hostileEscaped) return 'escapeHtml differs from the char-loop reference'
      if (!html.includes(`<title>${hostileEscaped}</title>`)) return 'shell title is not the reference escape'
      if (count(html, '<script') !== 3 || count(html, '</title>') !== 1) return 'shell structure changed by the title'
      return html.includes(`content="${shellToken}"`) ? null : 'shell token missing'
    },
  },
  {
    name: 'route-authorize',
    what: `request gate over ${corpus.length} mixed requests (per corpus pass)`,
    batch: 200,
    samples: 20,
    warmup: 5,
    op: gate,
    check: (out: string[]) => {
      for (let i = 0; i < corpus.length; i++)
        if (out[i] !== corpus[i]!.want)
          return `case ${i} ${corpus[i]!.method} ${corpus[i]!.path}: got ${out[i]}, want ${corpus[i]!.want}`
      return out.length === corpus.length ? null : 'corpus length changed'
    },
  },
  {
    name: 'server-startup-cold',
    what: 'startServer → first GET / → stop (fresh server per sample)',
    batch: 1,
    samples: quick ? 3 : 5,
    warmup: 2,
    op: async () => {
      const s = await startServer({ stdin: smallMdx, host: '127.0.0.1', port: 0 })
      try {
        const res = await fetch(`${s.url}/`)
        return { status: res.status, body: await res.text(), token: s.token }
      } finally {
        await s.stop()
      }
    },
    check: (out: { status: number; body: string; token: string }) =>
      out.status === 200 && out.body === renderShell({ title: 'Refactor plan', token: out.token })
        ? null
        : `status ${out.status} or body differs from the reference shell`,
  },
  {
    name: 'http-get-shell-warm',
    what: 'GET / on a long-lived server',
    batch: 1,
    samples: quick ? 30 : 50,
    warmup: 30,
    op: async () => {
      const res = await fetch(`${warmServer.url}/`)
      return { status: res.status, body: await res.text() }
    },
    check: (out: { status: number; body: string }) =>
      out.status === 200 && out.body === warmShell ? null : `status ${out.status} or body differs from the reference shell`,
  },
  {
    name: 'signal-roundtrip',
    what: 'authenticated POST /__signal__ → drainSignals()',
    batch: 1,
    samples: quick ? 30 : 50,
    warmup: 30,
    op: async () => {
      const id = seq++
      const res = await fetch(`${warmServer.url}/__signal__`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-smithers-token': warmServer.token },
        body: JSON.stringify({ name: 'bench', payload: { id, pad: 'p'.repeat(64) } }),
      })
      await res.arrayBuffer()
      return { id, status: res.status, got: warmServer.drainSignals() }
    },
    check: (out: { id: number; status: number; got: { name: string; payload: any }[] }) => {
      if (out.status !== 200) return `status ${out.status}`
      if (out.got.length !== 1) return `expected exactly 1 signal, drained ${out.got.length}`
      const s = out.got[0]!
      return s.name === 'bench' && s.payload?.id === out.id && s.payload?.pad === 'p'.repeat(64)
        ? null
        : `signal ${JSON.stringify(s).slice(0, 80)} is not the one posted (id ${out.id})`
    },
  },
  {
    name: 'cli-cold-start',
    what: 'spawn `bun src/bin.ts --help` to exit',
    batch: 1,
    samples: quick ? 1 : 2,
    warmup: 1,
    op: async () => {
      const proc = Bun.spawn([process.execPath, binPath, '--help'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
      const stdout = await new Response(proc.stdout).text()
      return { code: await proc.exited, stdout }
    },
    check: (out: { code: number; stdout: string }) =>
      out.code === 0 && out.stdout.includes('render') ? null : `exit ${out.code} or help text lacks "render"`,
  },
]

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/** Time one sample of `batch` operations. Returns ns per operation and every output. */
async function sample(b: Bench): Promise<{ ns: number; outs: unknown[] }> {
  const outs = new Array<unknown>(b.batch)
  const t0 = Bun.nanoseconds()
  for (let i = 0; i < b.batch; i++) {
    const r = b.op()
    outs[i] = r instanceof Promise ? await r : r
  }
  return { ns: (Bun.nanoseconds() - t0) / b.batch, outs }
}

async function main(): Promise<number> {
  const started = Bun.nanoseconds()
  const times = benches.map(() => [] as number[])
  const checks = benches.map(() => 0)
  const mismatches = benches.map(() => 0)
  const reports: string[] = []

  function verify(i: number, outs: unknown[]) {
    for (const out of outs) {
      checks[i]! += 1
      const why = benches[i]!.check(out)
      if (why === null) continue
      mismatches[i]! += 1
      if (reports.length < 10) reports.push(`PARITY MISMATCH ${benches[i]!.name}: ${why}`)
    }
  }

  for (const b of benches) for (let w = 0; w < b.warmup; w++) await sample(b)
  warmServer.drainSignals()

  // Interleaved rounds: every benchmark runs in every round, and the starting
  // benchmark rotates, so machine drift is shared instead of landing on one.
  for (let r = 0; r < rounds; r++)
    for (let k = 0; k < benches.length; k++) {
      const i = (r + k) % benches.length
      const b = benches[i]!
      for (let s = 0; s < b.samples; s++) {
        const { ns, outs } = await sample(b)
        times[i]!.push(ns)
        verify(i, outs)
      }
    }

  await warmServer.stop()

  const results: Result[] = benches.map((b, i) => ({
    name: b.name,
    what: b.what,
    batch: b.batch,
    stats: summarize(times[i]!),
    checks: checks[i]!,
    mismatches: mismatches[i]!,
  }))
  const totalChecks = checks.reduce((a, b) => a + b, 0)
  const totalMismatches = mismatches.reduce((a, b) => a + b, 0)
  const seconds = (Bun.nanoseconds() - started) / 1e9
  const env = {
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpus: cpus().length,
    rounds,
    mode: quick ? 'quick' : 'default',
  }

  console.log(
    `env: bun ${env.bun}, ${env.platform}/${env.arch}, ${env.cpus} cpus, ${rounds} interleaved rounds (${env.mode}), nearest-rank percentiles, times per operation`,
  )
  console.log('')
  console.log('| Benchmark | Batch | n | Median | p95 | p99 | IQR | Min | Max | ops/s | Parity checks | Mismatches |')
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const { name, batch, stats: s, checks: c, mismatches: m } of results)
    console.log(
      `| \`${name}\` | ${batch} | ${s.n} | ${fmt(s.median)} | ${fmt(s.p95)} | ${fmt(s.p99)} | ${fmt(s.iqr)} | ${fmt(s.min)} | ${fmt(s.max)} | ${Math.round(s.opsPerSec).toLocaleString('en-US')} | ${c} | ${m} |`,
    )
  console.log('')
  for (const line of reports) console.log(line)
  console.log(`bench: ${results.length} benchmarks, ${totalChecks} parity checks, ${totalMismatches} mismatches (${seconds.toFixed(1)} s)`)

  const json = value('--json')
  if (json) await Bun.write(json, `${JSON.stringify({ env, seconds, totalChecks, totalMismatches, results }, null, 2)}\n`)

  return totalMismatches === 0 ? 0 : 1
}

/** Prove the gate is live: a child run with one corrupted expectation must exit 1 and name the mismatch. */
async function selfTest(): Promise<number> {
  await warmServer.stop()
  const proc = Bun.spawn([process.execPath, fileURLToPath(import.meta.url), '--quick', '--rounds', '1', '--inject-mismatch'], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const out = await new Response(proc.stdout).text()
  const code = await proc.exited
  const live = code === 1 && out.includes('PARITY MISMATCH route-authorize')
  console.log(
    live
      ? 'bench self-test: PASS (injected mismatch was reported and the gate exited 1)'
      : `bench self-test: FAIL (child exit ${code}; the injected mismatch was not caught)`,
  )
  return live ? 0 : 1
}

process.exit(flag('--self-test') ? await selfTest() : await main())
