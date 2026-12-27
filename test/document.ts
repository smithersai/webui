import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createElement as h, type ComponentType, type ElementType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { compileMdx } from '../src/bundle.ts'

type Props = { components?: Record<string, ElementType> | undefined; [key: string]: unknown }

/** Load only fixed test fixtures. Keep the module under the project so React resolves normally. */
export async function documentPage(source: string) {
  const js = await compileMdx(source)
  const dir = await mkdtemp(join(import.meta.dirname, '.mdx-'))
  try {
    const path = join(dir, 'page.mjs')
    await Bun.write(path, js)
    const page = await import(/* @vite-ignore */ path) as { default: ComponentType<Props> }
    return page.default
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Render a test document with the same component map an author passes to an MDX page. */
export async function markup(source: string, props: Props = {}) {
  return renderToStaticMarkup(h(await documentPage(source), props))
}
