import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { Badge, Button, Card } from 'smithers-webui/ui'
import { describe, expect, it } from 'vitest'
import App, { createDecision } from '../examples/plan/App.tsx'
import { documentPage, markup } from '../test/document.ts'
import { extractTitle } from './bundle.ts'

const components = { Badge, Button, Card }

describe('offline document authoring from source to static page', () => {
  it('presents the shipped plan with its table, status and decision controls', async () => {
    const source = await Bun.file(new URL('../examples/plan/plan.mdx', import.meta.url)).text()
    const Page = await documentPage(source)
    const html = render(h(App, { mdx: [(props) => h(Page, props)] }))
    expect(html).toContain('<h1>' + extractTitle(source) + '</h1>')
    // The shell maps typography colors on .prose.sm-document itself.
    expect(html).toContain('<article class="prose sm-document max-w-none">')
    expect(html.match(/<tr>/g)).toHaveLength(4)
    expect(html).toMatch(/<article[\s\S]*<table>[\s\S]*<\/article>/)
    // At 640px with a 24px browser font, a longer error moved Reject under the pointer on Approve.
    // Both buttons must precede the status, which gets a full line even above the mobile breakpoint.
    expect(html).toMatch(/<div [^>]*tabindex="-1"[^>]*><button [^>]*>Reject<\/button>/i)
    expect(html).toMatch(/>Reject<\/button><button [^>]*>Approve<\/button><span [^>]*role="status"/)
    expect(html).toMatch(/<span [^>]* basis-full[ "][^>]*>Awaiting approval<\/span>/)
  })

  it('keeps the first plan active when the consumer receives multiple documents', async () => {
    const pages = await Promise.all(['# Active', '# Archived'].map(documentPage))
    const html = render(h(App, { mdx: pages.map((Page) => () => h(Page)) }))
    expect(html).toContain('<h1>Active</h1>')
    expect(html).not.toContain('Archived')
  })

  it('does not offer a decision without a plan', () => {
    expect(render(h(App, { mdx: [] }))).not.toContain('<button')
  })

  it.each(['approve', 'reject'] as const)('locks out competing decisions before and after %s', async (choice) => {
    const request = Promise.withResolvers<void>()
    const calls: unknown[] = []
    const states: string[] = []
    const decide = createDecision((...args) => {
      calls.push(args)
      return request.promise
    }, (state) => states.push(state))

    const sent = decide(choice)
    await decide(choice === 'approve' ? 'reject' : 'approve')
    expect(states).toEqual(['pending'])
    request.resolve()
    await sent
    await decide(choice)
    expect(states).toEqual(['pending', choice === 'approve' ? 'approved' : 'rejected'])
    expect(calls).toEqual([[choice, {}]])
  })

  it('allows a retry after delivery fails without claiming the first decision succeeded', async () => {
    const states: string[] = []
    const decide = createDecision(async (choice) => {
      if (choice === 'reject') throw new Error('HTTP 429')
    }, (state) => states.push(state))
    await decide('reject')
    await decide('approve')
    expect(states).toEqual(['pending', 'error', 'pending', 'approved'])
  })

  it.each(['approve', 'reject'] as const)('restores %s on failure unless focus moved', async (choice) => {
    let active: string = choice
    const target = (name: string) => ({
      matches: (selector: string) => selector === ':focus' && active === name,
      focus: (options?: FocusOptions) => {
        // Scrolling the row into view would move the buttons under the pointer.
        expect(options?.preventScroll).toBe(true)
        active = name
      },
    })
    const row = target('row')
    const button = { ...target(choice), parentElement: row }
    const decide = createDecision(async () => { throw new Error('HTTP 503') }, (_, retry) => retry?.(row))
    const first = decide(choice, button)
    expect(active).toBe('row')
    await first
    expect(active).toBe(choice)

    const second = decide(choice, button)
    active = 'elsewhere'
    await second
    expect(active).toBe('elsewhere')
    await decide(choice, button)
    expect(active).toBe('elsewhere')
  })

  it('loads UI primitives through the published import path in authored MDX', async () => {
    const source = [
      "import { Card, Badge } from 'smithers-webui/ui'",
      '',
      '<Card role="status"><Badge variant="success">Ready</Badge></Card>',
    ].join('\n')
    expect(await markup(source)).toMatch(/^<div [^>]*role="status"><span [^>]*>Ready<\/span><\/div>$/)
  })

  it('reuses a compiled decision page with new form state', async () => {
    const Page = await documentPage('<Card><Button disabled={!props.ready}>{props.label}</Button></Card>')
    const pending = render(h(Page, { components, ready: false, label: 'Wait' }))
    const ready = render(h(Page, { components, ready: true, label: 'Submit' }))
    expect(pending).toMatch(/<button [^>]*disabled=""[^>]*>Wait<\/button>/)
    expect(ready).toContain('>Submit</button>')
    expect(ready).not.toContain('disabled=')
  })

  it('supports an exported layout wrapping Markdown and UI children', async () => {
    const source = [
      'export default function Layout({children}) { return <main>{children}</main> }',
      '',
      '# Review',
      '',
      '<Badge>Draft</Badge>',
    ].join('\n')
    expect(await markup(source, { components })).toMatch(/^<main><h1>Review<\/h1>\s*<span [^>]*>Draft<\/span><\/main>$/)
  })

  it('lets a consumer wrap an entire GFM checklist in a card', async () => {
    const wrapper = ({ children }: { children?: ReactNode }) => h(Card, { role: 'group' }, children)
    const html = await markup('- [x] Build\n- [ ] Ship', { components: { wrapper } })
    expect(html).toMatch(/^<div [^>]*role="group"><ul class="contains-task-list">/)
    expect(html.match(/type="checkbox"/g)).toHaveLength(2)
    expect(html.match(/checked=""/g)).toHaveLength(1)
  })

  it('places per-row status badges in an authored table', async () => {
    const source = 'Name | State\n---|---\nPlan | <Badge>{props.state}</Badge>'
    const html = await markup(source, { components, state: 'Accepted' })
    expect(html).toMatch(/<td>Plan<\/td>\s*<td><span [^>]*>Accepted<\/span><\/td>/)
  })

  it('shows an example heading as code while using the real heading for the document', async () => {
    const source = '~~~md\n# Example\n~~~\n\n# Release notes'
    const html = await markup(source)
    expect(html).toContain('># Example\n</code>')
    expect(html).toContain('<h1>' + extractTitle(source) + '</h1>')
    expect(html.match(/<h1>/g)).toHaveLength(1)
  })
})
