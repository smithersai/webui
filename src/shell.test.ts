import { describe, it, expect } from 'vitest'
import { startServer } from './server.ts'
import { renderClient, renderShell, SW_RUNTIME_MODULE, SW_UI_MODULE } from './shell.ts'

describe('renderShell', () => {
  it('escapes a hostile title so it cannot leave the <title> element', () => {
    const html = renderShell({ title: '</title><script>alert(1)</script>', token: 'abc' })
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html.match(/<script/g)).toHaveLength(3)
  })

  it('escapes the token inside its attribute', () => {
    const html = renderShell({ title: 't', token: '"><script>x</script>' })
    expect(html).toContain('content="&quot;&gt;&lt;script&gt;x&lt;/script&gt;"')
    expect(html.match(/<script/g)).toHaveLength(3)
  })

  it('embeds the token in a meta tag and loads the client module', () => {
    const html = renderShell({ title: 'Plan', token: 'deadbeef' })
    expect(html).toContain('<meta name="smithers-token" content="deadbeef" />')
    expect(html).toContain('<script type="module" src="/__client__.js"></script>')
    expect(html).toContain('"smithers-webui/ui":"/__sw_ui__.js"')
  })
})

describe('renderClient', () => {
  it('imports one module per MDX source, in order', () => {
    const js = renderClient({ mdxCount: 3, hasApp: false })
    expect(js).toContain("import M0 from '/__mdx__/0.js'")
    expect(js).toContain("import M2 from '/__mdx__/2.js'")
    expect(js).not.toContain('/__mdx__/3.js')
    expect(js).toContain('const Mdx = [M0, M1, M2]')
    expect(js).toContain('const Root = DefaultLayout')
    expect(js).not.toContain('/__app__.js')
  })

  it('wraps with the app layout when present', () => {
    const js = renderClient({ mdxCount: 1, hasApp: true })
    expect(js).toContain("import App from '/__app__.js'")
    expect(js).toContain('React.createElement(App, { mdx: Mdx })')
  })

  it('sends the session token on the signal POST and the liveness socket', () => {
    const js = renderClient({ mdxCount: 1, hasApp: false })
    expect(js).toContain("'x-smithers-token': token")
    expect(js).toContain("'/__live__?t=' + token")
  })

  /** The page's own signal bridge, over the given `fetch` and session token. */
  const bridge = (fetch: unknown, token: string): ((name: string, payload?: unknown) => Promise<unknown>) => {
    const js = renderClient({ mdxCount: 0, hasApp: false })
    const start = js.indexOf('window.__smithers_signal__ = ')
    const end = js.indexOf('\nconst Mdx')
    const source = js.slice(start + 'window.__smithers_signal__ = '.length, end)
    return new Function('fetch', 'token', `return ${source}`)(fetch, token)
  }

  it('delivers a signal from the page to the real server', async () => {
    const server = await startServer({ stdin: '# Plan', host: '127.0.0.1', port: 0 })
    try {
      // What a browser adds to a request from this page: its base URL and its origin.
      const fromPage = (path: string, init: RequestInit) =>
        fetch(new URL(path, server.url), { ...init, headers: { ...init.headers, origin: server.url } })
      const signal = bridge(fromPage, server.token)
      await signal('approve', { plan: 'A', notes: ['é', null, 2] })
      await signal('cancel')
      expect(server.drainSignals()).toEqual([
        { name: 'approve', payload: { plan: 'A', notes: ['é', null, 2] } },
        expect.objectContaining({ name: 'cancel' }),
      ])
      await expect(bridge(fromPage, 'wrong')('approve')).rejects.toThrow('HTTP 403')
      expect(() => signal('approve', { size: 1n })).toThrow(TypeError)
      expect(server.drainSignals()).toEqual([])
    } finally {
      await server.stop()
    }
  })

  // A refused signal (403, 413, 429) must reject in the page, or the UI
  // would report an approval the agent never received.
  it('rejects the signal promise when the server does not accept it', async () => {
    const make = (status: number) => bridge(async () => new Response('x', { status }), 't')
    await expect(make(200)('approve', {})).resolves.toBeInstanceOf(Response)
    for (const status of [400, 403, 413, 429])
      await expect(make(status)('approve', {})).rejects.toThrow(`signal was not accepted: HTTP ${status}`)
  })

  it('is valid JavaScript', () => {
    const transpiler = new Bun.Transpiler({ loader: 'js' })
    expect(() => transpiler.transformSync(renderClient({ mdxCount: 4, hasApp: true }))).not.toThrow()
    expect(() => transpiler.transformSync(SW_UI_MODULE)).not.toThrow()
    expect(() => transpiler.transformSync(SW_RUNTIME_MODULE)).not.toThrow()
  })
})
