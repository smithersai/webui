import { expect, it } from 'vitest'
import { ui } from './styles.ts'

it('gives every button a keyboard outline, conditional motion and distinct disabled states', () => {
  expect(ui.button).toContain('focus-visible:outline-2')
  expect(ui.button).toContain('motion-safe:transition-colors')
  expect(ui.button).toContain('disabled:cursor-not-allowed')
  for (const variant of Object.values(ui.buttons)) {
    expect(variant).toContain('enabled:hover:')
    expect(variant).toContain('enabled:active:')
  }
})

it('keeps long unbroken content inside each primitive on narrow screens', () => {
  for (const classes of [ui.card, ui.badge, ui.button]) expect(classes).toContain('[overflow-wrap:anywhere]')
})

it('scrolls plain Markdown tables inside a card on phones instead of splitting words', () => {
  expect(ui.card).toContain('max-sm:[&_table:not([class])]:overflow-x-auto')
  expect(ui.card).toContain('max-sm:[&_table:not([class])]:[overflow-wrap:break-word]')
})

it('spaces primitives in prose without overriding classes the author sets', () => {
  expect(ui.card).toContain('[:where(.prose>&)]:my-6')
  expect(ui.button).toContain('[:where(.prose)>button:where(&)]:my-1')
  const childRules = ui.card.split(' ').filter((token) => /^(max-sm:)?\[&/.test(token))
  expect(childRules).toHaveLength(5)
  for (const token of childRules) expect(token).toContain(':not([class])')
})
