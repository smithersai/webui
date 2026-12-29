import { describe, it, expect } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Badge, Button, Card } from './index.ts'
import { SW_UI_MODULE } from '../../shell.ts'

type Component = (props: Record<string, unknown>) => ReactElement

/**
 * Load the browser-side copy of the components from the module text the
 * server sends, with React's `createElement` supplied for its one import.
 */
function loadServed(): Record<'Badge' | 'Button' | 'Card', Component> {
  const body = SW_UI_MODULE.replace(/^import .*$/m, '').replace(/^export function/gm, 'function')
  return new Function('h', `${body}\nreturn { Badge, Button, Card }`)(createElement)
}

/** Tag, sorted class tokens, and the rest of the markup with the class attribute removed. */
function shape(el: ReactElement) {
  const html = renderToStaticMarkup(el)
  const cls = /class="([^"]*)"/.exec(html)?.[1] ?? ''
  return { classes: cls.split(/\s+/).filter(Boolean).sort(), rest: html.replace(/ class="[^"]*"/, '') }
}

describe('ui components', () => {
  it('Button renders a <button> with the variant classes and passes props through', () => {
    const html = renderToStaticMarkup(createElement(Button, { variant: 'secondary', disabled: true }, 'Go'))
    expect(html).toMatch(/^<button /)
    expect(html).toContain('bg-[var(--sm-surface)]')
    expect(html).toContain('disabled=""')
    expect(html).toContain('>Go</button>')
  })

  it('Button defaults to primary', () => {
    expect(renderToStaticMarkup(createElement(Button, null, 'x'))).toContain('bg-[var(--sm-brand)]')
  })

  it('Card renders a <div> and appends className', () => {
    const html = renderToStaticMarkup(createElement(Card, { className: 'extra' }, 'body'))
    expect(html).toMatch(/^<div /)
    expect(html).toContain('rounded-[var(--sm-card)]')
    expect(html).toContain('extra')
  })

  it('Badge renders a <span> per variant and defaults to neutral', () => {
    const warn = renderToStaticMarkup(createElement(Badge, { variant: 'warn' }, 'w'))
    expect(warn).toContain('text-[color:var(--sm-warning)]')
    expect(renderToStaticMarkup(createElement(Badge, null, 'n'))).toContain('text-[color:var(--sm-muted)]')
  })

  it('keeps the native hidden attribute in control of Button and Badge display', () => {
    for (const components of [{ Button, Badge }, loadServed()]) {
      for (const name of ['Button', 'Badge'] as const) {
        const Component = components[name] as Component
        const { classes, rest } = shape(createElement(Component, { hidden: true }, 'Draft'))
        expect(rest).toContain(' hidden=""')
        expect(classes).not.toContain('inline-flex')
        expect(classes).toContain('[:where(&amp;:not([hidden]))]:inline-flex')
        expect(shape(createElement(Component, { hidden: false })).rest).not.toContain(' hidden=')
      }
    }
  })

  it('escapes children and attribute values', () => {
    const html = renderToStaticMarkup(createElement(Badge, { title: '"><script>' }, '<img src=x onerror=alert(1)>'))
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
  })

  // The page loads `SW_UI_MODULE`, a plain-JS copy of these components. The
  // two must render the same element for every variant, or an MDX author
  // sees something different from what the typed source promises.
  it('matches the browser-side module served at /__sw_ui__.js for every variant', () => {
    const served = loadServed()
    const cases: [Component, Component, Record<string, unknown>][] = []
    for (const variant of ['primary', 'secondary', 'ghost', undefined])
      for (const className of ['', 'mt-2 extra'])
        cases.push([Button as Component, served.Button, { variant, className, type: 'button' }])
    for (const variant of ['info', 'success', 'warn', 'error', 'neutral', undefined])
      for (const className of ['', 'ml-1'])
        cases.push([Badge as Component, served.Badge, { variant, className, title: 't' }])
    for (const className of ['', 'p-0']) cases.push([Card as Component, served.Card, { className, id: 'c' }])

    expect(cases).toHaveLength(22)
    for (const [source, browser, props] of cases) {
      const clean = Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined))
      expect(shape(createElement(browser, clean, 'child'))).toEqual(shape(createElement(source, clean, 'child')))
    }
  })
})

it('keeps nested strong and code in control colors while preserving Card typography', () => {
  for (const components of [{ Button, Badge, Card }, loadServed()]) {
    for (const name of ['Button', 'Badge', 'Card'] as const) {
      const nested = createElement('strong', null, createElement('code', null, 'Build'))
      const { classes, rest } = shape(createElement(components[name] as Component, null, nested))
      expect(rest).toContain('<strong><code>Build</code></strong>')
      expect(classes.includes('not-prose')).toBe(name !== 'Card')
    }
  }
})
