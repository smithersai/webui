import { expect, it } from 'vitest'
import { renderClient, renderShell } from '../../shell.ts'

const html = renderShell({ title: '', token: '' })
const paper = html.split('<style>')[1]!.split('</style>')[0]!

it('embeds Paper as CSS and scopes automatic dark mode to the default layout', () => {
  expect(paper).not.toContain('<')
  expect(paper).toContain('body:has(> #root > .sm-document)')
  expect(paper).toContain('.prose.sm-document')
  expect(html).toContain('bg-white text-slate-900')
  expect(paper).toContain('@media (prefers-color-scheme: dark)')
  expect(paper).toContain(':not([data-theme=light]):has(body > #root > .sm-document)')
  expect(renderClient({ mdxCount: 1, hasApp: false })).toContain('prose sm-document')
})

function luminance(hex: string) {
  function linear(offset: number) {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4)
}

it('keeps text and focus contrast in the light, dark and automatic dark themes', () => {
  const themes = paper.split('}').filter((rule) => rule.includes('--sm-paper:'))
  expect(themes).toHaveLength(3)
  for (const theme of themes) {
    const colors = new Map(Array.from(theme.matchAll(/--sm-(\w+): #([a-f0-9]{6});/g),
      ([, name, hex]) => [name, luminance(hex!) + 0.05] as const))
    function contrast(a: string, b: string) {
      const ratio = colors.get(a)! / colors.get(b)!
      return Math.max(ratio, 1 / ratio)
    }
    expect(contrast('onBrand', 'brand')).toBeGreaterThanOrEqual(4.5)
    for (const bg of ['paper', 'surface', 'wash']) {
      expect(contrast('focus', bg)).toBeGreaterThanOrEqual(3)
      for (const fg of ['ink', 'muted', 'brand']) expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5)
    }
    for (const fg of ['ran', 'success', 'warning', 'danger']) expect(contrast(fg, 'wash')).toBeGreaterThanOrEqual(4.5)
  }
})
