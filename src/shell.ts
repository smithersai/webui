import { paper } from './runtime/ui/paper.ts'
import { ui } from './runtime/ui/styles.ts'
import { escapeHtml } from './security.ts'

/**
 * Render the HTML shell served at `/`.
 *
 * `title` and `token` are the only request-dependent values; both pass through
 * `escapeHtml`. The import map is a compile-time constant.
 */
export function renderShell(opts: { title: string; token: string }): string {
  // Import map: MDX-compiled modules emit bare `import { jsx } from 'react/jsx-runtime'`
  // and similar. We remap React + jsx-runtime + smithers-webui paths to esm.sh
  // so the browser can resolve them without a bundle step.
  const importMap = {
    imports: {
      react: 'https://esm.sh/react@19',
      'react/jsx-runtime': 'https://esm.sh/react@19/jsx-runtime',
      'react/jsx-dev-runtime': 'https://esm.sh/react@19/jsx-dev-runtime',
      'react-dom': 'https://esm.sh/react-dom@19',
      'react-dom/client': 'https://esm.sh/react-dom@19/client',
      'smithers-webui/ui': '/__sw_ui__.js',
      'smithers-webui/runtime': '/__sw_runtime__.js',
    },
  }
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="smithers-token" content="${escapeHtml(opts.token)}" />
    <title>${escapeHtml(opts.title)}</title>
    <script type="importmap">${JSON.stringify(importMap)}</script>
    <script src="https://cdn.tailwindcss.com?plugins=typography"></script>
    <style>
      ${paper}
      html, body, #root { height: 100%; }
      body { margin: 0; }
      body:has(> #root > .sm-document) {
        color-scheme: var(--sm-scheme);
        background-color: var(--sm-paper);
        color: var(--sm-ink);
        font-family: var(--sm-sans);
      }
      .prose.sm-document {
        --tw-prose-body: var(--sm-ink);
        --tw-prose-headings: var(--sm-ink);
        --tw-prose-lead: var(--sm-muted);
        --tw-prose-links: var(--sm-brand);
        --tw-prose-bold: var(--sm-ink);
        --tw-prose-counters: var(--sm-muted);
        --tw-prose-bullets: var(--sm-rule);
        --tw-prose-hr: var(--sm-line);
        --tw-prose-quotes: var(--sm-ink);
        --tw-prose-quote-borders: var(--sm-rule);
        --tw-prose-captions: var(--sm-muted);
        --tw-prose-kbd: var(--sm-ink);
        --tw-prose-code: var(--sm-ink);
        --tw-prose-pre-code: var(--sm-ink);
        --tw-prose-pre-bg: var(--sm-wash);
        --tw-prose-th-borders: var(--sm-rule);
        --tw-prose-td-borders: var(--sm-line);
      }
      :where(.sm-document) :is(code, kbd, pre) { font-family: var(--sm-mono); }
      :where(.sm-document a:focus-visible) { outline: 2px solid var(--sm-focus); outline-offset: 3px; }
    </style>
  </head>
  <body class="bg-white text-slate-900 antialiased">
    <div id="root"></div>
    <script type="module" src="/__client__.js"></script>
  </body>
</html>`
}

/**
 * Render the browser bootstrap module served at `/__client__.js`.
 *
 * It imports React, the compiled MDX modules, and either the user's layout or
 * the default prose layout. The only request-dependent values are integers below
 * `mdxCount` and the `hasApp` branch, so no request or content text reaches it.
 * The session token is read from the shell's `<meta>` tag at runtime.
 */
export function renderClient(opts: { mdxCount: number; hasApp: boolean }): string {
  const mdxImports = Array.from({ length: opts.mdxCount }, (_, i) => `import M${i} from '/__mdx__/${i}.js'`).join(
    '\n',
  )
  const mdxList = `[${Array.from({ length: opts.mdxCount }, (_, i) => `M${i}`).join(', ')}]`
  const appImport = opts.hasApp ? `import App from '/__app__.js'` : ''
  const liveness = `
const token = document.querySelector('meta[name="smithers-token"]').content
const wsScheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
const ws = new WebSocket(wsScheme + '//' + location.host + '/__live__?t=' + token)
window.addEventListener('beforeunload', () => { try { ws.close() } catch {} })
window.__smithers_signal__ = function (name, payload) {
  return fetch('/__signal__', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-smithers-token': token },
    body: JSON.stringify({ name, payload }),
  }).then((res) => {
    if (!res.ok) throw new Error('signal was not accepted: HTTP ' + res.status)
    return res
  })
}`
  return `import React from 'https://esm.sh/react@19'
import { createRoot } from 'https://esm.sh/react-dom@19/client'
${mdxImports}
${appImport}
${liveness}
const Mdx = ${mdxList}
function DefaultLayout() {
  return React.createElement('main', {
    className: 'prose sm-document mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-12 [overflow-wrap:anywhere]'
  },
    Mdx.map((C, i) => React.createElement(C, { key: i }))
  )
}
const Root = ${opts.hasApp ? '() => React.createElement(App, { mdx: Mdx })' : 'DefaultLayout'}
createRoot(document.getElementById('root')).render(React.createElement(Root))
`
}

// Browser-side `smithers-webui/ui` module. Plain ESM, no JSX, no transpile.
// React is resolved via the importmap.
/** Browser-side `smithers-webui/ui` module source. */
export const SW_UI_MODULE = `import { createElement as h } from 'react'
const cx = (...xs) => xs.filter(Boolean).join(' ')

const ui = ${JSON.stringify(ui)}
export function Button({ variant = 'primary', className = '', ...rest }) {
  return h('button', { className: cx(ui.button, ui.buttons[variant], className), ...rest })
}

export function Card({ className = '', ...rest }) {
  return h('div', { className: cx(ui.card, className), ...rest })
}

export function Badge({ variant = 'neutral', className = '', ...rest }) {
  return h('span', { className: cx(ui.badge, ui.badges[variant], className), ...rest })
}
`

// Browser-side `smithers-webui/runtime` module — exposes `signal()`.
/** Browser-side `smithers-webui/runtime` module source. */
export const SW_RUNTIME_MODULE = `export function signal(name, payload) {
  if (typeof window.__smithers_signal__ !== 'function')
    return Promise.reject(new Error('signal() called outside the smithers-webui runtime'))
  return window.__smithers_signal__(name, payload).then(() => undefined)
}
`
