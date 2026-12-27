/**
 * Differential fuzzer: TypeScript implementation versus the Lean 4 model.
 *
 * Every vector is evaluated twice: by the production function in `src/`, and
 * by `webui-lean-ref` (`verify/lean/Main.lean`), the executable built from the
 * same definitions the Lean theorems are proved about. Any disagreement fails
 * the run, so the proofs in `verify/lean/` are about the code that ships.
 *
 *   bun fuzz/differential.ts [--iterations N] [--seed S] [--oracle <path>]
 */
import { authorize, classifyRoute, parseIndex, type Route } from '../src/route.ts'
import { initialLiveness, livenessStep } from '../src/liveness.ts'
import {
  asciiLower,
  displayHost,
  escapeHtml,
  isAllowedHost,
  isAllowedOrigin,
  isRebindSafeName,
  parseWindowSize,
  tokensEqual,
} from '../src/security.ts'
import { createSignalQueue } from '../src/signals.ts'
import { waiterCases } from './waiters.ts'
import { arg, createRng, fromUnits, units, type Rng } from './prng.ts'
import { existsSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const iterations = arg('iterations', 20000)
const seed = arg('seed', 0x5eed)
const oracleFlag = process.argv.indexOf('--oracle')
const oracle =
  oracleFlag >= 0
    ? process.argv[oracleFlag + 1]!
    : (process.env.WEBUI_LEAN_REF ?? join(import.meta.dir, '../verify/lean/.lake/build/bin/webui-lean-ref'))

if (!existsSync(oracle)) {
  console.error(`differential: Lean oracle not found at ${oracle}. Run \`lake build\` in verify/lean first.`)
  process.exit(1)
}

/** Code units that sit on a branch of some modelled function. */
const HOT = [
  0, 9, 10, 13, 32, 34, 35, 38, 39, 44, 45, 46, 47, 48, 49, 55, 56, 57, 58, 59, 60, 62, 64, 65, 70, 71, 90, 91,
  92, 93, 95, 96, 97, 102, 103, 108, 111, 115, 116, 120, 122, 123, 127, 128, 255, 256, 353, 0x212a, 0xd800,
  0xdfff, 0xff10, 0xffff,
]

const unit = (r: Rng) => (r.chance(0.8) ? r.pick(HOT) : r.int(0x10000))
const text = (r: Rng, max: number) => Array.from({ length: r.int(max + 1) }, () => unit(r))

/** Mutate a seed string: flip, insert, delete, or duplicate code units. */
function mutate(r: Rng, s: string): number[] {
  const xs = units(s)
  const edits = r.int(4)
  for (let i = 0; i < edits; i++) {
    const at = r.int(xs.length + 1)
    const op = r.int(4)
    if (op === 0 && xs.length > 0) xs[at % xs.length] = unit(r)
    else if (op === 1) xs.splice(at, 0, unit(r))
    else if (op === 2 && xs.length > 0) xs.splice(at % xs.length, 1)
    else xs.splice(at, 0, ...xs.slice(0, r.int(xs.length + 1)))
  }
  return xs
}

const nums = (xs: readonly number[]) => xs.join(' ')
const bool = (b: boolean) => (b ? '1' : '0')
const group = (xs: readonly number[] | null) => (xs === null ? '0' : `1 ${nums(xs)}`.trimEnd())

function showRoute(r: Route): string {
  return r.kind === 'mdx' ? `mdx ${r.index}` : r.kind
}

const PATHS = [
  '/',
  '/__client__.js',
  '/__sw_ui__.js',
  '/__sw_runtime__.js',
  '/__signal__',
  '/__live__',
  '/__app__.js',
  '/__mdx__/0.js',
  '/__mdx__/7.js',
  '/__mdx__/12.js',
  '/__mdx__/999999.js',
  '/__mdx__/1000000.js',
  '/__mdx__/00.js',
  '/__mdx__/.js',
  '/__mdx__/../0.js',
  '/etc/passwd',
  '',
]
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'get', '']
const methodCode = (m: string) => (m === 'GET' ? 0 : m === 'HEAD' ? 1 : m === 'POST' ? 2 : 3)
const HOSTS = [
  '127.0.0.1:8080',
  'localhost:8080',
  'LOCALHOST:8080',
  '[::1]:8080',
  'evil.com:8080',
  '127.0.0.1.nip.io:8080',
  'localhost.evil.com:8080',
  '127.0.0.1:8081',
  '127.0.0.1',
  'localhost',
  '[evil]:8080',
  'devbox.local:8080',
  ':8080',
  '',
]
const BINDS = ['127.0.0.1', '0.0.0.0', '::1', '::', 'localhost', 'devbox.local', 'DevBox.Local', 'fe80::1']
const PORTS = [8080, 80, 1, 65535, 8081]
const SIZES = ['1100x800', '100x100', '16384x16384', '99x800', '16385x800', '800x', 'x800', '1100x800x1', '1e3x800']
const KINDS = ['shell', 'client', 'ui', 'runtime', 'mdx', 'app', 'signal', 'live', 'method_not_allowed', 'not_found'] as const

type Case = { query: string; want: string }

/** One generator per oracle query form. Each returns the query line and the TypeScript answer. */
const generators: Record<string, (r: Rng) => Case> = {
  escapeHtml(r) {
    const xs = r.chance(0.5) ? text(r, 48) : mutate(r, '</title><script>alert("x")</script>&amp;\'')
    return { query: `E ${nums(xs)}`.trimEnd(), want: nums(units(escapeHtml(fromUnits(xs)))) }
  },
  tokensEqual(r) {
    const a = text(r, 24)
    const b = r.chance(0.5) ? mutate(r, fromUnits(a)) : r.chance(0.5) ? [...a] : text(r, 24)
    return {
      query: `T ${nums(a)} | ${nums(b)}`.replace(/ +/g, ' '),
      want: bool(tokensEqual(fromUnits(a), fromUnits(b))),
    }
  },
  asciiLower(r) {
    const xs = r.chance(0.5) ? text(r, 32) : mutate(r, 'LocalHost.EXAMPLE:8080 [Z@`{')
    return { query: `L ${nums(xs)}`.trimEnd(), want: nums(units(asciiLower(fromUnits(xs)))) }
  },
  isRebindSafeName(r) {
    const xs = r.chance(0.3) ? text(r, 20) : mutate(r, r.pick(['localhost', '127.0.0.1', '[::1]', '[fe80::1]', 'evil.com', '10.0.0.5']))
    return { query: `S ${nums(xs)}`.trimEnd(), want: bool(isRebindSafeName(fromUnits(xs))) }
  },
  displayHost(r) {
    const xs = r.chance(0.3) ? text(r, 16) : mutate(r, r.pick(BINDS))
    return { query: `D ${nums(xs)}`.trimEnd(), want: nums(units(displayHost(fromUnits(xs)))) }
  },
  isAllowedHost(r) {
    const port = r.pick(PORTS)
    const bind = r.chance(0.8) ? r.pick(BINDS) : fromUnits(mutate(r, r.pick(BINDS)))
    const header = r.chance(0.05) ? null : r.chance(0.3) ? text(r, 24) : mutate(r, r.pick(HOSTS).replace('8080', String(port)))
    const bindName = units(asciiLower(displayHost(bind)))
    return {
      query: `H ${bool(port === 80)} ${group(header)} | ${nums(bindName)} | ${nums(units(`:${port}`))}`.replace(/ +/g, ' '),
      want: bool(isAllowedHost(header === null ? null : fromUnits(header), bind, port)),
    }
  },
  isAllowedOrigin(r) {
    const host = r.chance(0.1) ? null : mutate(r, r.pick(HOSTS))
    const origin = r.chance(0.15)
      ? null
      : r.chance(0.5) && host !== null
        ? mutate(r, `http://${fromUnits(host)}`)
        : mutate(r, r.pick(['http://evil.com', 'null', 'https://127.0.0.1:8080', 'HTTP://LOCALHOST:8080']))
    return {
      query: `O ${group(origin)} | ${group(host)}`.replace(/ +/g, ' '),
      want: bool(isAllowedOrigin(origin === null ? null : fromUnits(origin), host === null ? null : fromUnits(host))),
    }
  },
  parseIndex(r) {
    const xs = r.chance(0.3) ? text(r, 8) : mutate(r, String(r.int(r.pick([10, 1000, 1000000, 100000000]))))
    const got = parseIndex(fromUnits(xs))
    return { query: `I ${nums(xs)}`.trimEnd(), want: got === null ? 'none' : String(got) }
  },
  classifyRoute(r) {
    const method = r.pick(METHODS)
    const count = r.pick([0, 1, 2, 8, 13, 1000000])
    const hasApp = r.chance(0.5)
    const path = r.chance(0.1) ? text(r, 24) : mutate(r, r.pick(PATHS))
    return {
      query: `R ${methodCode(method)} ${count} ${bool(hasApp)} ${nums(path)}`.trimEnd(),
      want: showRoute(classifyRoute(method, fromUnits(path), count, hasApp)),
    }
  },
  authorize(r) {
    const kind = r.int(KINDS.length)
    const [h, o, t] = [r.chance(0.5), r.chance(0.5), r.chance(0.5)]
    return { query: `A ${kind} ${bool(h)} ${bool(o)} ${bool(t)}`, want: authorize(KINDS[kind]!, h, o, t) }
  },
  livenessStep(r) {
    const events = Array.from({ length: r.int(40) }, () => (r.chance(0.55) ? 0 : 1))
    let s = initialLiveness
    for (const e of events) s = livenessStep(s, e === 0 ? 'open' : 'close')
    return { query: `V ${nums(events)}`.trimEnd(), want: `${s.live} ${bool(s.ever)} ${bool(s.closed)}` }
  },
  signalQueue(r) {
    const cap = r.int(6)
    const q = createSignalQueue(cap)
    const ops: string[] = []
    const out: string[] = []
    const n = r.int(40)
    for (let i = 0; i < n; i++) {
      const op = r.int(10)
      if (op < 6) {
        const x = r.int(1000)
        ops.push(String(x))
        out.push(bool(q.push({ name: String(x), payload: x })))
      } else if (op < 9) {
        ops.push('s')
        out.push(q.shift()?.name ?? 'none')
      } else {
        ops.push('d')
        out.push(`[${q.drain().map((s) => s.name).join(' ')}]`)
      }
    }
    out.push(`size ${q.size()} refused ${q.dropped()}`)
    return { query: `Q ${cap} ${ops.join(' ')}`.trimEnd(), want: out.join(';') }
  },
  parseWindowSize(r) {
    const xs = r.chance(0.2) ? text(r, 12) : mutate(r, r.pick(SIZES))
    const got = parseWindowSize(fromUnits(xs))
    return { query: `W ${nums(xs)}`.trimEnd(), want: got === null ? 'none' : `${got.w} ${got.h}` }
  },
}

const rng = createRng(seed)
const cases: (Case & { target: string; replay?: string })[] = []
for (const [target, gen] of Object.entries(generators))
  for (let i = 0; i < iterations; i++) cases.push({ target, ...gen(rng) })

// One paired async schedule per 100 scalar iterations, rounded up.
for (const vector of await waiterCases(seed, Math.ceil(iterations / 100))) cases.push(vector)

const input = join(tmpdir(), `webui-differential-${process.pid}.txt`)
await Bun.write(input, `${cases.map((c) => c.query).join('\n')}\n`)
const proc = Bun.spawn([oracle], { stdin: Bun.file(input), stdout: 'pipe', stderr: 'inherit' })
const answers = (await new Response(proc.stdout).text()).split('\n')
const code = await proc.exited
await unlink(input)

if (code !== 0) {
  console.error(`differential: oracle exited ${code}`)
  process.exit(1)
}
if (answers.length < cases.length) {
  console.error(`differential: oracle answered ${answers.length} of ${cases.length} queries`)
  process.exit(1)
}

const perTarget: Record<string, number> = {}
let mismatches = 0
for (let i = 0; i < cases.length; i++) {
  const c = cases[i]!
  perTarget[c.target] = (perTarget[c.target] ?? 0) + 1
  if (answers[i] === c.want) continue
  mismatches += 1
  if (mismatches <= 10)
    console.error(`MISMATCH ${c.target} ${c.replay ?? ''}\n  query: ${c.query}\n  ts:    ${c.want}\n  lean:  ${answers[i]}`)
}

for (const [target, n] of Object.entries(perTarget)) console.log(`  ${target.padEnd(18)} ${n} vectors`)
console.log(
  `differential: ${cases.length} vectors, ${Object.keys(perTarget).length} targets, ${mismatches} mismatches (seed ${seed})`,
)
process.exit(mismatches === 0 ? 0 : 1)
