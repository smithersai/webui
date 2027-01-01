import { compile } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'
import { mkdir } from 'node:fs/promises'
import { createElement, Fragment, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const dir = new URL('../.build/reference/', import.meta.url).pathname
await mkdir(dir, { recursive: true })

/** Offsets of every top-level node, from the reference MDX parser. */
export async function topLevel(source: string): Promise<{ type: string; start: number; end: number }[]> {
  type Positioned = { type: string; position: { start: { offset: number }; end: { offset: number } } }
  let nodes: { type: string; start: number; end: number }[] = []
  const read = () => (root: { children: Positioned[] }) => {
    nodes = root.children.map((c) => ({ type: c.type, start: c.position.start.offset, end: c.position.end.offset }))
  }
  await compile(source, { remarkPlugins: [remarkGfm, read] })
  return nodes
}

/** The whole document through the reference MDX compiler and React, as static HTML. */
export async function referenceHtml(source: string): Promise<string> {
  return moduleHtml(String(await compile(source, { remarkPlugins: [remarkGfm] })))
}

/** Run a compiled document and return its HTML. Tests only: the server never runs documents. */
export async function moduleHtml(js: string): Promise<string> {
  // This folder has its own package.json, so the package cannot import itself by name from here.
  const src = new URL('../../../src/runtime/', import.meta.url).pathname
  js = js.replace(/^(import .* from )(['"])smithers-webui\/(ui|runtime)\2/gm, (_, start: string, q: string, name: string) =>
    `${start}${q}${src}${name === 'ui' ? 'ui/' : ''}index.ts${q}`)
  const path = `${dir}${new Bun.CryptoHasher('sha256').update(js).digest('hex')}.mjs`
  await Bun.write(path, js)
  const { default: Content } = (await import(path)) as { default: ComponentType<{ components: object }> }
  const SwBlock = ({ children }: { children?: React.ReactNode }) => createElement(Fragment, null, children)
  return renderToStaticMarkup(createElement(Content, { components: { SwBlock } }))
}

/** Reduce HTML to what a reader gets: tags, links, alignment, and text. */
export function normalize(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<([a-z][a-z0-9]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*\/?>/g, (_, name: string, raw: string) => {
      const keep: string[] = []
      for (const m of raw.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
        const [, key, value = ''] = m
        if (key === 'style') keep.push(`align="${/text-align:(\w+)/.exec(value)?.[1]}"`)
        else if (['align', 'href', 'src', 'id', 'title', 'alt', 'start'].includes(key!)) keep.push(`${key}="${value}"`)
        else if (key === 'checked') keep.push('checked')
        else if (key === 'class' && value.startsWith('language-')) keep.push(`class="${value}"`)
      }
      return `<${[name, ...keep.sort()].join(' ')}>`
    })
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .split(/(<pre>[\s\S]*?<\/pre>)/)
    .map((part) => (part.startsWith('<pre>') ? part : part.replace(/\s+/g, ' ').replace(/ ?(<\/?(?:p|ul|ol|li|table|thead|tbody|tr|t[hd]|div|h\d|blockquote|hr|br|input)\b[^>]*>) ?/g, '$1')))
    .join('')
    .trim()
}
