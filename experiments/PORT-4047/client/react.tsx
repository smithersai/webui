import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import { createPortal, flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

// Compiled documents import `react` through the import map, which reads these.
const shared = globalThis as unknown as { __sw_react: unknown; __sw_jsx: unknown }
shared.__sw_react = React
shared.__sw_jsx = jsxRuntime

type BlockProps = { k: string; r: string; children?: React.ReactNode }

class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? <p role="alert">This part could not be displayed.</p> : this.props.children
  }
}

const sameKey = (a: BlockProps, b: BlockProps) => a.r === b.r

// Blocks whose key did not change are not drawn again, so what the reader typed or opened inside them stays.
const Section = React.memo(function Section({ k, children }: BlockProps) {
  return (
    <section className="sw-block" id={k}>
      <div className="sw-content">
        <Boundary>{children}</Boundary>
      </div>
      <aside className="sw-tools" />
    </section>
  )
}, sameKey)

const Island = React.memo(function Island({ k, children }: BlockProps) {
  const slot = document.querySelector(`[id="${k}"] > .sw-content`)
  return slot ? createPortal(<Boundary>{children}</Boundary>, slot) : null
}, sameKey)

type Element = React.ReactElement<BlockProps & { children?: React.ReactNode }>
type Compiled = { default: (props: { components: object }) => Element }

const Unknown = ({ children }: { children?: React.ReactNode }) => (
  <>
    <span role="alert">This component is not available.</span> {children}
  </>
)

/**
 * Run a compiled document. A name it uses but never defines would otherwise
 * blank the page: an unknown component shows a message, and `{name}` shows as written.
 */
function run(Content: Compiled['default'], components: Record<string, unknown>): Element {
  for (let i = 0; i < 100; i += 1)
    try {
      return Content({ components })
    } catch (error) {
      const message = (error as Error).message
      const component = /^Expected component `(\w+)` to be defined/.exec(message)?.[1]
      const variable = error instanceof ReferenceError ? /^([\w$]+) is not defined/.exec(message)?.[1] : undefined
      if (component) components[component] = Unknown
      else if (variable) (globalThis as Record<string, unknown>)[variable] = `{${variable}}`
      else throw error
    }
  throw new Error('too many undefined names')
}

let root: Root | undefined
/** The latest drawing of each block. A revision's module replaces only the blocks it holds. */
const drawn = new Map<string, Element>()
let extras: React.ReactNode[] = []

/** Draw the given blocks, in order, and return once they are in the DOM. */
export async function draw(url: string | null, whole: boolean, ids: string[]): Promise<void> {
  const SwBlock = whole ? Section : Island
  if (url) {
    const { default: Content } = (await import(url)) as Compiled
    const top = run(Content, { SwBlock })
    // The module returns its blocks as siblings. Anything else in there is the footnote list.
    const children = (top.type as unknown) === SwBlock ? [top] : React.Children.toArray(top.props.children)
    extras = []
    for (const child of children) {
      if (!React.isValidElement(child)) continue
      const el = child as Element
      if ((el.type as unknown) === SwBlock) drawn.set(el.props.k, React.cloneElement(el, { key: el.props.k }))
      else extras.push(el)
    }
  }
  const keep = new Set(ids)
  for (const id of drawn.keys()) if (!keep.has(id)) drawn.delete(id)
  root ??= createRoot(whole ? document.getElementById('sw-doc')! : document.createElement('div'))
  flushSync(() => root!.render(<Boundary>{[...ids.flatMap((id) => drawn.get(id) ?? []), ...extras]}</Boundary>))
}
