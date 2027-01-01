import { renderShell } from '../../../src/shell.ts'
import { ui } from '../../../src/runtime/ui/styles.ts'
import { mkdir } from 'node:fs/promises'
import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'

const root = new URL('../', import.meta.url).pathname
const build = `${root}.build`

/** Everything the page needs, ready to serve from memory. */
export type Assets = { css: string; main: string; react: string; importMap: string }

const reviewCss = await Bun.file(`${root}client/review.css`).text()

/** Tailwind run in this process. Used once at build time, and again only for class names it has not seen. */
async function tailwind(candidates: string[]): Promise<string> {
  const { compile } = await import('tailwindcss')
  const applied = [
    ['.sw-card', ui.card],
    ['.sw-badge', ui.badge],
    ['.sw-button', ui.button],
    ...Object.entries(ui.badges).map(([k, v]) => [`.sw-badge-${k}`, v]),
    ...Object.entries(ui.buttons).map(([k, v]) => [`.sw-button-${k}`, v]),
  ]
  const input = [
    '@import "tailwindcss";',
    '@plugin "@tailwindcss/typography";',
    ...applied.map(([selector, classes]) => `@layer components { ${selector} { @apply ${classes}; } }`),
  ].join('\n')
  const compiled = await compile(input, {
    base: root,
    loadStylesheet: async (id) => {
      const path = Bun.resolveSync(id === 'tailwindcss' ? 'tailwindcss/index.css' : id, root)
      return { path, base: root, content: await Bun.file(path).text() }
    },
    loadModule: async (id) => {
      const path = Bun.resolveSync(id, root)
      return { path, base: root, module: (await import(path)).default }
    },
  })
  return compiled.build(candidates)
}

const classToken = /[A-Za-z0-9_\-:/.[\]()%#!,]+/g

/** Class names a document might use, taken from its `className` attributes. */
function candidatesIn(source: string): string[] {
  const out = new Set<string>()
  for (const m of source.matchAll(/className=(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g))
    for (const c of (m[1] ?? m[2] ?? m[3] ?? '').match(classToken) ?? []) out.add(c)
  return [...out]
}

const baseClasses = ['prose', 'antialiased', ...Object.values(ui).flatMap((v) => (typeof v === 'string' ? v : Object.values(v).join(' ')).split(' '))]

/** Build the page assets into `.build`. Run once per install; a release would ship the result. */
export async function buildAssets(): Promise<void> {
  await mkdir(build, { recursive: true })
  const result = await Bun.build({
    entrypoints: [`${root}client/main.ts`, `${root}client/react.tsx`],
    outdir: build,
    target: 'browser',
    format: 'esm',
    minify: true,
    external: ['/react.js'],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  if (!result.success) throw new Error(result.logs.map(String).join('\n'))
  const paper = /<style>([\s\S]*?)<\/style>/.exec(renderShell({ title: '', token: '' }))![1]!
  await Bun.write(`${build}/base.css`, `${await tailwind(baseClasses)}\n${paper}`)
}

/** Load built assets, building them first when they are missing. */
export async function loadAssets(): Promise<Assets> {
  if (!(await Bun.file(`${build}/base.css`).exists())) await buildAssets()
  const [css, main, react] = await Promise.all(
    ['base.css', 'main.js', 'react.js'].map((f) => Bun.file(`${build}/${f}`).text()),
  )
  const shim = (name: string, module: object) => {
    const names = Object.keys(module).filter((k) => k !== 'default' && /^[A-Za-z_$][\w$]*$/.test(k))
    const js = `const m=globalThis.${name};export default m;export const {${names.join(',')}}=m`
    return `data:text/javascript,${encodeURIComponent(js)}`
  }
  const importMap = JSON.stringify({
    imports: {
      react: shim('__sw_react', React),
      'react/jsx-runtime': shim('__sw_jsx', jsxRuntime),
      'smithers-webui/ui': '/ui.js',
      'smithers-webui/runtime': '/runtime.js',
    },
  })
  return { css: `${css}\n${reviewCss}`, main: main!, react: react!, importMap }
}

/** Extra CSS for the utility classes a document uses beyond the prebuilt set, or `''`. */
export async function extraCss(source: string): Promise<string> {
  const wanted = candidatesIn(source).filter((c) => !baseClasses.includes(c))
  if (wanted.length === 0) return ''
  return onlyUtilities(await tailwind(wanted))
}

/** Keep the theme and utilities layers. The base layer is already in the page. */
function onlyUtilities(css: string): string {
  const out: string[] = []
  for (const name of ['theme', 'utilities']) {
    const start = css.indexOf(`@layer ${name} {`)
    if (start < 0) continue
    let depth = 0
    let i = css.indexOf('{', start)
    for (; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      if (css[i] === '}' && (depth -= 1) === 0) break
    }
    out.push(css.slice(start, i + 1))
  }
  return out.join('\n')
}
