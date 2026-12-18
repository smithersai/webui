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
