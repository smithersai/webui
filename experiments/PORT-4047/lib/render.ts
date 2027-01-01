import { escapeMdx } from './scan.ts'

/** What the renderer needs to know about a block. `key` changes whenever its output could. */
export type Source = { id: string; key: string; src: string }

/** `html` when the block needs no script, else `null`: React has to draw it. */
export type Drawn = { html: string | null; repaired: boolean }

type Node = {
  type: string
  name?: string | null
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  attributes?: Attribute[]
  children?: Node[]
  position?: { start: { offset: number }; end: { offset: number } }
  data?: { estree?: { body: Estree[] } }
}
type Attribute = {
  type: string
  name?: string
  value?: string | null | { value: string; data?: { estree?: { body: Estree[] } } }
}
type Estree = { type: string; [key: string]: unknown }

const UI_IMPORT = 'smithers-webui/ui'
const RUNTIME_IMPORT = 'smithers-webui/runtime'

/** Name of the wrapper component that marks a block in compiled output. */
const WRAPPER = 'SwBlock'

/**
 * Compile blocks to one ES module, each block wrapped in `<SwBlock k r>`.
 *
 * One module means one copy of the document's own imports and exports, so
 * blocks that share a value keep sharing it. Asked for `tree`, returns the HTML tree too.
 */
export async function compileBlocks(
  esm: string,
  blocks: Source[],
  want: { tree?: boolean } = {},
): Promise<{ js: string; tree: Node }> {
  let source = esm.length > 0 ? `${esm}\n\n` : ''
  const ranges = blocks.map((b, i) => {
    // Blocks taken out from between two lists would let the lists join. An empty expression keeps them apart.
    if (i > 0 && /^\s*(?:[-*+]|\d+[.)])\s/.test(blocks[i - 1]!.src)) source += '{/* */}\n\n'
    const start = source.length
    source += `${b.src.replace(/\s+$/, '')}\n\n`
    return { start, end: source.length, block: b }
  })
  let tree: Node = { type: 'root', children: [] }
  // Loaded on first use: a document of plain Markdown never pays for it.
  const [{ compile }, { default: remarkGfm }] = await Promise.all([import('@mdx-js/mdx'), import('remark-gfm')])

  const wrap = () => (root: Node) => {
    const out: Node[] = []
    let at = 0
    let current: Node | undefined
    let owner = -1
    for (const child of root.children ?? []) {
      const start = child.position?.start.offset ?? 0
      while (at < ranges.length && start >= ranges[at]!.end) at += 1
      const range = ranges[at]
      if (child.type === 'mdxjsEsm' || !range || start < range.start) {
        out.push(child)
        continue
      }
      if (owner !== at || !current) {
        owner = at
        const { id, key } = range.block
        const attribute = (name: string, value: string) => ({ type: 'mdxJsxAttribute', name, value })
        current = {
          type: 'mdxJsxFlowElement',
          name: WRAPPER,
          attributes: [attribute('key', id), attribute('k', id), attribute('r', key)],
          children: [],
        }
        out.push(current)
      }
      current.children!.push(child)
    }
    root.children = out
  }
  const capture = () => (root: Node) => {
    tree = structuredClone(root)
  }

  const js = String(
    await compile(source, {
      jsxImportSource: 'react',
      remarkPlugins: [remarkGfm, wrap],
      rehypePlugins: want.tree ? [capture] : [],
    }),
  )
  new Bun.Transpiler({ loader: 'js' }).transformSync(js)
  return { js, tree }
}

/**
 * Compile blocks, and keep going when one of them is not valid MDX.
 *
 * Agents write `p95 <200ms`, which MDX rejects. A block that does not compile
 * on its own is shown as plain Markdown with `<` and `{` taken literally.
 * `repaired` maps each such block to the source that was drawn instead.
 * Throws only when the document's own imports and exports are at fault.
 */
export async function compileTolerant(esm: string, blocks: Source[], want: { tree?: boolean } = {}) {
  try {
    return { ...(await compileBlocks(esm, blocks, want)), repaired: new Map<string, string>() }
  } catch (error) {
    await compileBlocks(esm, [])
    const repaired = new Map<string, string>()
    const fixed: Source[] = []
    for (const b of blocks) {
      let src = b.src
      for (const attempt of [b.src, escapeMdx(b.src), fence(b.src)]) {
        src = attempt
        try {
          await compileBlocks(esm, [{ ...b, src }])
          break
        } catch {}
      }
      if (src !== b.src) repaired.set(b.id, src)
      fixed.push({ ...b, src })
    }
    if (repaired.size === 0) throw error
    return { ...(await compileBlocks(esm, fixed, want)), repaired }
  }
}

function fence(src: string): string {
  const longest = Math.max(2, ...(src.match(/`+/g) ?? []).map((run) => run.length))
  const mark = '`'.repeat(longest + 1)
  return `${mark}\n${src.trim()}\n${mark}`
}

/** A bare link whose host is not a plain domain name. The native parser leaves `http://127.0.0.1:80` unlinked. */
const unusualLink = /\bhttps?:\/\/(?!(?:[a-z0-9-]+\.)+[a-z]{2,})/i
const codeSpan = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g

/** Whether the block means the same in plain Markdown as in MDX, so the native parser can draw it. */
export function isPlain(src: string): boolean {
  const body = src.replace(/^\s*\n/, '')
  if (/^ {0,3}(?:```|~~~)/.test(body) && !/[<{]/.test(afterFence(body))) return true
  if (/(?:^|\n[ \t]*\n)(?: {4}|\t)/.test(body)) return false
  const prose = body.replace(codeSpan, '')
  return !/[<{]/.test(prose) && !unusualLink.test(prose)
}

function afterFence(body: string): string {
  const mark = /^ *([`~]{3,})/.exec(body)![1]!
  const close = body.indexOf(`\n${mark}`, mark.length)
  return close < 0 ? '' : body.slice(close + 1 + mark.length)
}

/** Draw a plain block with Bun's native Markdown parser. `refs` holds the document's link definitions. */
export function drawPlain(src: string, refs: string): string {
  const text = refs && src.includes('[') ? `${src}\n\n${refs}` : src
  return Bun.markdown.html(text, { autolinks: true, tables: true, strikethrough: true, tasklists: true })
}

/**
 * Draw every block. Plain blocks and blocks built only from this package's
 * components become HTML. The rest are left to React and returned as `null`.
 */
export async function drawBlocks(esm: string, refs: string, blocks: Source[]): Promise<Map<string, Drawn>> {
  const out = new Map<string, Drawn>()
  const rich: Source[] = []
  for (const b of blocks) {
    if (isPlain(b.src)) out.set(b.id, { html: drawPlain(b.src, refs), repaired: false })
    else rich.push(b)
  }
  if (rich.length === 0) return out
  const { tree, repaired } = await compileTolerant([esm, refs].filter(Boolean).join('\n\n'), rich, { tree: true })
  const names = importedNames(tree)
  for (const b of rich) out.set(b.id, { html: '', repaired: repaired.has(b.id) })
  for (const node of tree.children ?? []) {
    if (node.name !== WRAPPER) continue
    const id = node.attributes!.find((a) => a.name === 'k')!.value as string
    out.set(id, { html: toHtml(node.children ?? [], names), repaired: repaired.has(id) })
  }
  return out
}

type Names = { ui: Set<string>; signal: boolean }

function importedNames(tree: Node): Names {
  const names: Names = { ui: new Set(), signal: false }
  for (const node of tree.children ?? []) {
    if (node.type !== 'mdxjsEsm') continue
    for (const statement of node.data?.estree?.body ?? []) {
      if (statement.type !== 'ImportDeclaration') continue
      const from = (statement.source as { value: string }).value
      for (const s of statement.specifiers as { imported?: { name: string }; local: { name: string } }[]) {
        if (!s.imported || s.imported.name !== s.local.name) continue
        if (from === UI_IMPORT) names.ui.add(s.local.name)
        if (from === RUNTIME_IMPORT && s.local.name === 'signal') names.signal = true
      }
    }
  }
  return names
}

/** Marks a construct that only React can draw. */
class NeedsReact extends Error {}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (s: string) => escapeText(s).replace(/"/g, '&quot;')

const voidTags = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col'])
const scriptedTags = new Set(['script', 'style', 'iframe', 'object', 'embed', 'textarea', 'select', 'video', 'audio'])
const plainAttributes = new Set([
  'id', 'title', 'alt', 'width', 'height', 'role', 'type', 'href', 'src', 'start', 'lang', 'dir', 'target', 'rel',
])
const renamed: Record<string, string> = { className: 'class', htmlFor: 'for', colSpan: 'colspan', rowSpan: 'rowspan' }
const flags = new Set(['disabled', 'checked', 'open', 'hidden'])

function toHtml(nodes: Node[], names: Names): string | null {
  try {
    return nodes.map((n) => nodeHtml(n, names)).join('')
  } catch (error) {
    if (error instanceof NeedsReact) return null
    throw error
  }
}

function nodeHtml(node: Node, names: Names): string {
  const inner = () => (node.children ?? []).map((n) => nodeHtml(n, names)).join('')
  if (node.type === 'text') return escapeText(node.value ?? '')
  if (node.type === 'element') return tag(node.tagName!, Object.entries(node.properties ?? {}), inner())
  if (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
    const body = node.data?.estree?.body ?? []
    if (body.length === 0) return ''
    const value = literal((body[0] as { expression?: Estree }).expression)
    if (typeof value === 'string' || typeof value === 'number') return escapeText(String(value))
    if (value === null || typeof value === 'boolean') return ''
    throw new NeedsReact()
  }
  if (node.type !== 'mdxJsxFlowElement' && node.type !== 'mdxJsxTextElement') throw new NeedsReact()

  const props = (node.attributes ?? []).map((a): [string, unknown] => {
    if (a.type !== 'mdxJsxAttribute' || !a.name) throw new NeedsReact()
    if (a.value === null || a.value === undefined) return [a.name, true]
    if (typeof a.value === 'string') return [a.name, a.value]
    const expression = (a.value.data?.estree?.body[0] as { expression?: Estree } | undefined)?.expression
    if (a.name === 'onClick' && names.signal) return ['data-signal', JSON.stringify(signalCall(expression))]
    return [a.name, literal(expression)]
  })
  const name = node.name
  if (!name) {
    return inner()
  }
  if (/^[a-z][a-z0-9]*$/.test(name)) return tag(name, props, inner())
  if (!names.ui.has(name)) throw new NeedsReact()
  return component(name, props, inner())
}

function component(name: string, props: [string, unknown][], children: string): string {
  const own = Object.fromEntries(props)
  const variant = own.variant
  if (variant !== undefined && typeof variant !== 'string') throw new NeedsReact()
  const rest = props.filter(([k]) => k !== 'variant' && k !== 'className')
  const classes = (base: string) => [base, own.className].filter(Boolean).join(' ')
  if (name === 'Card') return tag('div', [['className', classes('sw-card')], ...rest], children)
  if (name === 'Badge')
    return tag('span', [['className', classes(`sw-badge sw-badge-${variant ?? 'neutral'}`)], ...rest], children)
  if (name === 'Button')
    return tag('button', [['className', classes(`sw-button sw-button-${variant ?? 'primary'}`)], ...rest], children)
  throw new NeedsReact()
}

function tag(name: string, props: [string, unknown][], children: string): string {
  if (scriptedTags.has(name)) throw new NeedsReact()
  let out = `<${name}`
  for (const [key, raw] of props) {
    if (raw === undefined || raw === null) continue
    if (flags.has(key)) {
      if (raw) out += ` ${key}`
      continue
    }
    const value = Array.isArray(raw) ? raw.join(' ') : raw
    if (key === 'align') {
      out += ` align="${escapeAttribute(String(value))}"`
      continue
    }
    const allowed = plainAttributes.has(key) || key in renamed || /^(?:data|aria)-[a-z-]+$/.test(key)
    if (!allowed || typeof value === 'object' || typeof value === 'boolean') throw new NeedsReact()
    if ((key === 'href' || key === 'src') && !/^(?:https?:|mailto:|[#/.]|[^:]*$)/i.test(String(value)))
      throw new NeedsReact()
    out += ` ${renamed[key] ?? key}="${escapeAttribute(String(value))}"`
  }
  return voidTags.has(name) ? `${out}>` : `${out}>${children}</${name}>`
}

/** Read a constant expression without running it. */
function literal(node: Estree | undefined): unknown {
  if (!node) throw new NeedsReact()
  if (node.type === 'Literal' && !('regex' in node) && !('bigint' in node)) return node.value
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const value = literal(node.argument as Estree)
    if (typeof value === 'number') return -value
  }
  if (node.type === 'TemplateLiteral' && (node.expressions as Estree[]).length === 0)
    return (node.quasis as { value: { cooked: string } }[])[0]!.value.cooked
  if (node.type === 'ArrayExpression') return (node.elements as (Estree | null)[]).map((e) => literal(e ?? undefined))
  if (node.type === 'ObjectExpression')
    return Object.fromEntries(
      (node.properties as Estree[]).map((p) => {
        const key = p.key as { name?: string; value?: unknown }
        if (p.type !== 'Property' || p.computed || p.kind !== 'init' || key.name === '__proto__') throw new NeedsReact()
        return [String(key.name ?? key.value), literal(p.value as Estree)]
      }),
    )
  throw new NeedsReact()
}

/** Read `() => signal('name', { constant: 'payload' })` without running it. */
function signalCall(node: Estree | undefined): { name: string; payload?: unknown } {
  const body = node?.body as Estree | undefined
  if (node?.type !== 'ArrowFunctionExpression' || body?.type !== 'CallExpression') throw new NeedsReact()
  const callee = body.callee as { type: string; name?: string }
  const args = body.arguments as Estree[]
  if (callee.type !== 'Identifier' || callee.name !== 'signal' || args.length < 1 || args.length > 2)
    throw new NeedsReact()
  const name = literal(args[0])
  if (typeof name !== 'string') throw new NeedsReact()
  return args[1] ? { name, payload: literal(args[1]) } : { name }
}
