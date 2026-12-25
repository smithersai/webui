import { createRequire } from 'node:module'
import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'

type Route = { request: () => { url: () => string }; abort: () => Promise<void>; fulfill: (r: object) => Promise<void> }
export type Page = {
  goto: (url: string, options?: object) => Promise<unknown>
  route: (url: RegExp, fn: (r: Route) => Promise<void>) => Promise<void>
  routeWebSocket: (url: RegExp, fn: (ws: Socket) => void) => Promise<void>
  addInitScript: (fn: string) => Promise<void>
  addScriptTag: (options: { content: string }) => Promise<unknown>
  evaluate: <T>(fn: string | (() => T | Promise<T>)) => Promise<T>
  waitForFunction: (fn: string, arg?: unknown, options?: { timeout: number }) => Promise<unknown>
  locator: (selector: string, options?: { hasText: string }) => Locator
  keyboard: { type: (s: string) => Promise<void> }
  reload: () => Promise<unknown>
  screenshot: (options: object) => Promise<unknown>
  close: () => Promise<void>
}
type Socket = { close: () => void; connectToServer: () => { onMessage: (fn: () => void) => void } }
type Locator = {
  click: (options?: object) => Promise<void>
  hover: () => Promise<void>
  textContent: (options?: object) => Promise<string | null>
  inputValue: () => Promise<string>
  innerText: () => Promise<string>
  allTextContents: () => Promise<string[]>
  isVisible: () => Promise<boolean>
  count: () => Promise<number>
  first: () => Locator
  locator: (selector: string) => Locator
}
export type Browser = { newPage: (options?: object) => Promise<Page>; close: () => Promise<void>; version: () => string }

/** Launch the Chromium that Playwright finds. Playwright is not a dependency: set PLAYWRIGHT_FROM if it lives elsewhere. */
export async function launch(): Promise<Browser> {
  const from = process.env.PLAYWRIGHT_FROM ?? `${import.meta.dir}/`
  const { chromium } = createRequire(from)('playwright') as { chromium: { launch: () => Promise<Browser> } }
  return chromium.launch()
}

const dir = new URL('../.build/', import.meta.url).pathname
let cdn: { react: string; tailwind: string } | undefined

async function cdnFiles() {
  if (cdn) return cdn
  await Bun.write(`${dir}cdn-entry.ts`, `import * as R from 'react'\nimport * as J from 'react/jsx-runtime'\nimport { createRoot } from 'react-dom/client'\nObject.assign(globalThis, { __cdn: { react: R, jsx: J, client: { createRoot } } })\n`)
  const built = await Bun.build({
    entrypoints: [`${dir}cdn-entry.ts`],
    target: 'browser',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const names = Object.keys(React).filter((k) => k !== 'default')
  const react = `${await built.outputs[0]!.text()};const m=globalThis.__cdn.react;export default m;export const {${names.join(',')}}=m`
  const tailwind = await Bun.file(Bun.resolveSync('@tailwindcss/browser', dir)).text()
  return (cdn = { react, tailwind })
}

/**
 * Stand in for the CDNs the original page loads from. `blocked` models no network.
 * `local` answers from memory with fewer requests than the real CDN, so it flatters the original.
 */
export async function serveCdn(page: Page, mode: 'blocked' | 'local', delay = 0): Promise<void> {
  const files = await cdnFiles()
  await page.route(/^https:\/\/(esm\.sh|cdn\.tailwindcss\.com)\//, async (route) => {
    if (mode === 'blocked') return route.abort()
    if (delay > 0) await Bun.sleep(delay)
    const url = route.request().url()
    const from = `import 'https://esm.sh/react@19';`
    const body = url.includes('tailwindcss') ? files.tailwind
      : url.endsWith('/client') ? `${from}export const createRoot=globalThis.__cdn.client.createRoot`
      : url.includes('jsx') ? `${from}export const {${Object.keys(jsxRuntime).filter((k) => k !== 'default').join(',')}}=globalThis.__cdn.jsx`
      : files.react
    await route.fulfill({ body, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } })
  })
}

/** Record when text first appears in the top heading, and when the last button appears, after a paint. */
export const probe = `
window.__at = {}
const painted = (key) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { window.__at[key] ??= performance.timeOrigin + performance.now() }; c.port2.postMessage(0) })
const seen = {}
const lastButton = () => [...document.querySelectorAll('.sw-content button')].at(-1) ?? [...document.querySelectorAll('button')].at(-1)
const look = () => {
  const h = document.querySelector('h1')?.textContent ?? ''
  const m = /mark(\\d+)/.exec(h)
  if (m && !seen[m[1]]) { seen[m[1]] = true; painted('mark' + m[1]) }
  if (!seen.answer && lastButton()?.textContent === 'Approve plan') { seen.answer = true; painted('answer') }
}
const start = () => { look(); new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true }) }
start()
`
