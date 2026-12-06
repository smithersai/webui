// Uphill metric script. `bun .agents/uphill/metrics/metrics.ts <category>` appends
// metric lines for one category to $UPHILL_METRICS. Run from the repository root.
import { Glob } from 'bun'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const out = process.env.UPHILL_METRICS
if (!out) {
  console.error('UPHILL_METRICS is not set')
  process.exit(1)
}
const category = process.argv[2]
const lines: string[] = []
const q = (s: string) => JSON.stringify(s)
const glob = (pattern: string) => [...new Glob(pattern).scanSync('.')].sort()
const read = (path: string) => readFileSync(path, 'utf8')

const isTest = (path: string) => /\.test(-d)?\.tsx?$/.test(path)
const prod = [...glob('src/**/*.ts'), ...glob('src/**/*.tsx')].filter((p) => !isTest(p)).sort()

/** Drop comments and blank out string and template contents, keeping line numbers. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/`(?:\\.|[^`\\])*`/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, (m) => ' '.repeat(m.length))
}

function safety() {
  const proc = Bun.spawnSync(['python3', 'scripts/check-safety-audit.py', '--stats'], { stdout: 'pipe', stderr: 'pipe' })
  const text = proc.stdout.toString()
  const drift = text.split('\n').filter((l) => l.startsWith('DRIFT ')).length
  lines.push(
    proc.exitCode === 0
      ? 'safety-audit-drift pass'
      : `safety-audit-drift fail note ${q(`${drift} drift, run python3 scripts/check-safety-audit.py`)}`,
  )
  const tiers = /"tiers":\s*(\{[^}]*\})/.exec(text)
  if (tiers) {
    const t = JSON.parse(tiers[1]!) as Record<string, number>
    const total = Object.values(t).reduce((a, b) => a + b, 0)
    const proved = (t.FV ?? 0) + (t.FUZZ ?? 0)
    lines.push(`audit-proved-share ${total > 0 ? Math.round((proved * 1000) / total) / 10 : 0}`)
  }
  let any = 0
  for (const file of prod) {
    const text = code(read(file))
    const hit = /\b(?:eval\s*\(|new\s+Function\b|innerHTML|outerHTML|document\.write|dangerouslySetInnerHTML)/.exec(text)
    lines.push(hit ? `no-dynamic-code ${file} fail note ${q(`uses ${hit[0]}`)}` : `no-dynamic-code ${file} pass`)
    any += (text.match(/(?::\s*any\b|\bas\s+any\b|<any>)/g) ?? []).length
  }
  lines.push(`any-count ${any}`)
}

function verification() {
  let theorems = 0
  for (const file of glob('verify/lean/**/*.lean').filter((f) => !f.includes('.lake/'))) {
    const text = read(file)
      .replace(/\/-[\s\S]*?-\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/--.*$/gm, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
    theorems += (text.match(/^\s*theorem\s+/gm) ?? []).length
    const hit = /(?<![\w.])(sorry|admit|axiom|native_decide)(?![\w'])/.exec(text)
    lines.push(hit ? `lean-no-sorry ${file} fail note ${q(`contains ${hit[1]}`)}` : `lean-no-sorry ${file} pass`)
  }
  lines.push(`lean-theorems ${theorems}`)
  lines.push(`smt-proofs ${glob('verify/smt/proofs/*.smt2').length}`)
  const pins = existsSync('verify/smt/model_pins.json') ? Object.keys(JSON.parse(read('verify/smt/model_pins.json'))).length : 0
  lines.push(`smt-source-pins ${pins}`)

  // Modules that only re-export or declare types have nothing to test.
  const testable = prod.filter((p) => !/(^|\/)types\.ts$/.test(p) && p !== 'src/index.ts' && p !== 'src/runtime/ui/index.ts')
  // A module counts as tested by its sibling `*.test.ts`, or by an `index.test.ts` covering its directory.
  // `bin.ts` runs the CLI on import, so `cli.test.ts` covers it as a subprocess.
  const tested = testable.filter(
    (p) =>
      existsSync(p.replace(/\.tsx?$/, '.test.ts')) ||
      existsSync(join(dirname(p), 'index.test.ts')) ||
      (p === 'src/bin.ts' && existsSync('src/cli.test.ts')),
  )
  for (const p of testable) if (!tested.includes(p)) console.error(`untested module: ${p}`)
  lines.push(`tested-modules ${testable.length > 0 ? Math.round((tested.length * 1000) / testable.length) / 10 : 0}`)
  let cases = 0
  for (const file of glob('src/**/*.test.ts')) cases += (read(file).match(/^\s*it\(/gm) ?? []).length
  lines.push(`test-cases ${cases}`)
  lines.push(`fuzz-targets ${glob('fuzz/*.ts').filter((f) => !f.endsWith('prng.ts')).length}`)
}

function style() {
  let exported = 0
  let documented = 0
  for (const file of prod) {
    const src = read(file)
    const rows = src.split('\n')
    lines.push(`file-lines ${file} ${rows.length}`)
    const long = rows.findIndex((l) => l.length > 120)
    lines.push(long >= 0 ? `line-length ${file} fail note ${q(`line ${long + 1} is ${rows[long]!.length} columns`)}` : `line-length ${file} pass`)
    const todo = rows.findIndex((l) => /\b(TODO|FIXME|XXX|HACK)\b/.test(l))
    lines.push(todo >= 0 ? `no-todo-markers ${file} fail note ${q(`line ${todo + 1}`)}` : `no-todo-markers ${file} pass`)
    const text = code(src)
    const bad = /^\s*(?:export\s+)?(interface|enum)\s+\w+/m.exec(text)
    lines.push(bad ? `no-interface-or-enum ${file} fail note ${q(`declares an ${bad[1]}`)}` : `no-interface-or-enum ${file} pass`)
    // Detect exports in code only, so `export function` inside an emitted template is not counted.
    const codeRows = text.split('\n')
    for (let i = 0; i < rows.length; i++) {
      const row = codeRows[i] ?? ''
      if (!/^export\s+(?:async\s+)?(?:function\*?|const|type|class)\s/.test(row) || /^export\s+type\s*\{/.test(row)) continue
      exported += 1
      let j = i - 1
      while (j >= 0 && rows[j]!.trim() === '') j -= 1
      if (j >= 0 && rows[j]!.trim().endsWith('*/')) documented += 1
      else console.error(`no JSDoc: ${file}:${i + 1}`)
    }
  }
  lines.push(`jsdoc-coverage ${exported > 0 ? Math.round((documented * 1000) / exported) / 10 : 100}`)
}

function documentation() {
  const docs = ['README.md', 'SAFETY.md', 'SKILL.md', 'AGENTS.md', ...glob('{verify,bench,fuzz}/**/README.md').filter((f) => !f.includes('.lake/'))]
  for (const file of docs) {
    if (!existsSync(file)) continue
    const text = read(file).replace(/```[\s\S]*?```/g, '')
    const broken: string[] = []
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1]!
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue
      const path = target.split('#')[0]!
      if (path !== '' && !existsSync(join(dirname(file), path))) broken.push(target)
    }
    lines.push(broken.length > 0 ? `broken-links ${file} fail note ${q(broken.join(', '))}` : `broken-links ${file} pass`)
  }
}

if (category === 'safety') safety()
else if (category === 'verification') verification()
else if (category === 'style') style()
else if (category === 'documentation') documentation()
else {
  console.error(`unknown category: ${category}`)
  process.exit(1)
}
appendFileSync(out, `${lines.join('\n')}\n`)
