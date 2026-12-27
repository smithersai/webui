import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Badge, Button, Card } from './index.ts'

// Keep semantic assertions independent of the theme palette.
const html = (node: ReactElement) => renderToStaticMarkup(node).replace(/ class="[^"]*"/g, '')

describe('Button in an authored form', () => {
  it('retains the submitter name and value', () => {
    const node = h(Button, { type: 'submit', name: 'choice', value: 'yes' }, 'Approve')
    const output = html(node)
    expect(output).toContain(' type="submit"')
    expect(output).toContain(' name="choice"')
    expect(output).toContain(' value="yes"')
    expect(output).toContain('>Approve</button>')
  })

  it('can submit a form outside its card', () => {
    expect(html(h(Card, null, h(Button, { form: 'plan' }, 'Save')))).toContain('<button form="plan">Save</button>')
  })

  it('can reset an edited draft', () => {
    expect(html(h(Button, { type: 'reset', variant: 'ghost' }, 'Undo'))).toBe('<button type="reset">Undo</button>')
  })

  it('allows a draft action to bypass native validation', () => {
    expect(html(h(Button, { formNoValidate: true }))).toMatch(/formnovalidate=""/i)
  })

  it('leaves the browser default type intact when omitted', () => {
    expect(html(h(Button, null, 'Send'))).toMatchInlineSnapshot('"<button>Send</button>"')
  })

  it('preserves an explicit non-submit action inside a form', () => {
    expect(html(h('form', null, h(Button, { type: 'button' }, 'Preview')))).toBe(
      '<form><button type="button">Preview</button></form>',
    )
  })

  it('supports numeric values including zero', () => {
    expect(html(h(Button, { value: 0 }))).toContain('value="0"')
  })

  it('keeps an authored keyboard shortcut', () => {
    expect(html(h(Button, { accessKey: 'a', 'aria-keyshortcuts': 'Alt+A' }))).toMatch(/accesskey="a"/i)
  })

  it('separates an icon from the accessible action name', () => {
    const icon = h('span', { 'aria-hidden': true }, '+')
    expect(html(h(Button, { 'aria-label': 'Add' }, icon))).toBe(
      '<button aria-label="Add"><span aria-hidden="true">+</span></button>',
    )
  })

  it('distinguishes unpressed from disabled', () => {
    expect(html(h(Button, { disabled: false, 'aria-pressed': false }))).toBe('<button aria-pressed="false"></button>')
  })

  it('links a disclosure to its collapsed card', () => {
    const toggle = h(Button, { 'aria-controls': 'detail', 'aria-expanded': false }, 'More')
    const panel = h(Card, { id: 'detail', hidden: true })
    expect(html(h('section', null, toggle, panel))).toBe(
      '<section><button aria-controls="detail" aria-expanded="false">More</button><div id="detail" hidden=""></div></section>',
    )
  })

  it('forwards click handlers without firing them while rendering', () => {
    const onClick = vi.fn()
    const button = Button({ onClick })
    expect(button.props.onClick).toBe(onClick)
    expect(html(button)).toBe('<button></button>')
    expect(onClick).not.toHaveBeenCalled()
  })

  it('allows a custom class after built-in variant styles', () => {
    const button = Button({ className: 'grow sm:grow-0', variant: 'ghost' })
    expect(button.props.className).toMatch(/\S grow sm:grow-0$/)
  })
})

describe('Card as a document region', () => {
  it('can use a nested heading as the region label', () => {
    const title = h('h2', { id: 'label' }, 'Summary')
    expect(html(h(Card, { role: 'region', 'aria-labelledby': 'label' }, title))).toBe(
      '<div role="region" aria-labelledby="label"><h2 id="label">Summary</h2></div>',
    )
  })

  it('accepts programmatic focus without adding a tab stop', () => {
    expect(html(h(Card, { tabIndex: -1 }))).toBe('<div tabindex="-1"></div>')
  })

  it('can announce a complete refresh to readers', () => {
    expect(html(h(Card, { 'aria-busy': true, 'aria-atomic': true }, 'Loading'))).toBe(
      '<div aria-busy="true" aria-atomic="true">Loading</div>',
    )
  })

  it('preserves author-supplied numeric layout styles', () => {
    expect(html(h(Card, { style: { maxWidth: 480, opacity: 0.7 } }))).toContain('style="max-width:480px;opacity:0.7"')
  })

  it('retains focus capture for a group of actions', () => {
    const onFocusCapture = vi.fn()
    expect(Card({ onFocusCapture }).props.onFocusCapture).toBe(onFocusCapture)
  })

  it('keeps authored list semantics around repeated cards', () => {
    const children = ['A', 'B'].map((label) => h(Card, { key: label, role: 'listitem' }, label))
    expect(html(h('div', { role: 'list' }, children))).toBe(
      '<div role="list"><div role="listitem">A</div><div role="listitem">B</div></div>',
    )
  })

  it('does not create wrappers for omitted actions', () => {
    expect(html(h(Card, null, h('p', null, 'Read only'), false, null))).toBe('<div><p>Read only</p></div>')
  })
})

describe('Badge inline status', () => {
  it('displays zero unread items', () => {
    expect(html(h(Badge, null, 0))).toBe('<span>0</span>')
  })

  it('keeps live region attributes for status changes', () => {
    expect(html(h(Badge, { role: 'status', 'aria-live': 'polite', variant: 'success' }, 'Done'))).toBe(
      '<span role="status" aria-live="polite">Done</span>',
    )
  })

  it('supports a localized status inside an English sentence', () => {
    const badge = h(Badge, { lang: 'ar', dir: 'rtl' }, 'جاهز')
    expect(html(h('p', null, 'Status ', badge, '.'))).toBe('<p>Status <span lang="ar" dir="rtl">جاهز</span>.</p>')
  })

  it('keeps a descriptive title on abbreviated labels', () => {
    expect(html(h(Badge, { title: 'Work in progress' }, 'WIP'))).toBe('<span title="Work in progress">WIP</span>')
  })

  it('allows a decorative badge beside a textual action', () => {
    expect(html(h(Button, null, 'Inbox ', h(Badge, { 'aria-hidden': true }, 3)))).toBe(
      '<button>Inbox <span aria-hidden="true">3</span></button>',
    )
  })

  it('preserves rich children within a status', () => {
    expect(html(h(Badge, null, h('strong', null, 2), ' of ', 5))).toBe('<span><strong>2</strong> of 5</span>')
  })

  it('appends authored placement utilities to a colored badge', () => {
    expect(Badge({ variant: 'error', className: 'ml-auto' }).props.className).toMatch(/\S ml-auto$/)
  })
})
