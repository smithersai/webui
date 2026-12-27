import { describe, expect, it } from 'vitest'
import { markup } from '../test/document.ts'

const tick = String.fromCharCode(96)
const fence = tick.repeat(3)
const compact = async (source: string) => (await markup(source)).replace(/>\n</g, '><')

describe('compileMdx document structure', () => {
  it('retains the document outline', async () => {
    expect(await compact('# Plan\n\n### Risk')).toMatchInlineSnapshot('"<h1>Plan</h1><h3>Risk</h3>"')
  })

  it('distinguishes a setext heading from a separator', async () => {
    expect(await compact('Review\n---\n\n---')).toBe('<h2>Review</h2><hr/>')
  })

  it('starts a new paragraph after a blank line', async () => {
    expect(await compact('One\n\n\nTwo')).toBe('<p>One</p><p>Two</p>')
  })

  it('preserves soft wraps without inserting breaks', async () => {
    expect(await markup('One\nTwo')).toBe('<p>One\nTwo</p>')
  })

  it('emits a line break for two trailing spaces', async () => {
    expect(await markup('One  \nTwo')).toBe('<p>One<br/>\nTwo</p>')
  })

  it('nests attributed quotations', async () => {
    expect(await compact('> Reply\n>\n> > Original')).toBe(
      '<blockquote><p>Reply</p><blockquote><p>Original</p></blockquote></blockquote>',
    )
  })

  it('resumes a numbered sequence from its authored start', async () => {
    expect(await compact('4. Build\n5. Ship')).toBe('<ol start="4"><li>Build</li><li>Ship</li></ol>')
  })

  it('keeps paragraph wrappers in loose lists', async () => {
    expect(await compact('- A\n\n- B')).toBe('<ul><li><p>A</p></li><li><p>B</p></li></ul>')
  })

  it('keeps substeps within the parent step', async () => {
    expect(await compact('1. Build\n   - Test')).toBe('<ol><li>Build\n<ul><li>Test</li></ul></li></ol>')
  })

  it('retains emphasis inside a strong phrase', async () => {
    expect(await markup('**Review _today_**')).toBe('<p><strong>Review <em>today</em></strong></p>')
  })

  it('treats an escaped asterisk as punctuation', async () => {
    expect(await markup('\\*note\\*')).toBe('<p>*note*</p>')
  })

  it('normalizes newlines inside inline code', async () => {
    expect(await markup(tick + 'a\nb' + tick)).toBe('<p><code>a b</code></p>')
  })

  it('allows a literal backtick inside a wider span', async () => {
    const delimiter = tick.repeat(2)
    expect(await markup(delimiter + ' ' + tick + ' ' + delimiter)).toBe('<p><code>' + tick + '</code></p>')
  })

  it('keeps the language but omits fence metadata from source text', async () => {
    const source = fence + 'ts title="sample"\nlet count = 1\n' + fence
    expect(await markup(source)).toBe('<pre><code class="language-ts">let count = 1\n</code></pre>')
  })

  it('shows expressions and task markers literally in examples', async () => {
    expect(await markup('~~~\n- [x] {total}\n~~~')).toBe('<pre><code>- [x] {total}\n</code></pre>')
  })

  it('uses a later reference definition without displaying it', async () => {
    expect(await markup('[Plan][P]\n\n[p]: #plan')).toBe('<p><a href="#plan">Plan</a></p>')
  })

  it('preserves title hints on document links', async () => {
    expect(await markup('[Open](#details "Read more")')).toBe('<p><a href="#details" title="Read more">Open</a></p>')
  })

  it('allows formatted text in a link label', async () => {
    expect(await markup('[**Next**](#step)')).toBe('<p><a href="#step"><strong>Next</strong></a></p>')
  })

  it('leaves an unresolved reference visible for the author', async () => {
    expect(await markup('[Later][draft]')).toBe('<p>[Later][draft]</p>')
  })
})

describe('compileMdx GitHub formatting', () => {
  const columns = '| Team | Cost |\n| --- | --- |\n'

  it('separates column labels from body rows', async () => {
    expect(await compact(columns + '| A | 2 |')).toBe(
      '<table><thead><tr><th>Team</th><th>Cost</th></tr></thead><tbody><tr><td>A</td><td>2</td></tr></tbody></table>',
    )
  })

  it('omits the body of an empty table', async () => {
    expect(await compact(columns)).toBe('<table><thead><tr><th>Team</th><th>Cost</th></tr></thead></table>')
  })

  it('fills a missing cost with an empty cell', async () => {
    expect(await compact(columns + '| A |')).toContain('<tr><td>A</td><td></td></tr>')
  })

  it('bounds a long row by the column count', async () => {
    expect(await compact(columns + '| A | 2 | surplus |')).toContain('<tbody><tr><td>A</td><td>2</td></tr></tbody>')
  })

  it('displays escaped pipes inside one cell', async () => {
    expect(await compact(columns + '| A\\|B | 2 |')).toContain('<td>A|B</td><td>2</td>')
  })

  it('supports inline formatting in column headings', async () => {
    expect(await compact('**Name** | _Cost_\n---|---')).toContain('<th><strong>Name</strong></th><th><em>Cost</em></th>')
  })

  it('applies per-column alignment in labels and data', async () => {
    const html = await compact('A | B | C\n:---|:---:|---:\na | b | c')
    for (const align of ['left', 'center', 'right'])
      expect(html.match(new RegExp('text-align:' + align, 'g'))).toHaveLength(2)
  })

  it('does not consume a prose paragraph after a table', async () => {
    expect(await compact(columns + 'A | 1\n\nTotal')).toContain('</table><p>Total</p>')
  })

  it('keeps inconsistent delimiter counts as prose', async () => {
    expect(await markup('A | B\n---|---|---')).toBe('<p>A | B\n---|---|---</p>')
  })

  it('marks completed tasks as checked and read-only', async () => {
    const html = await markup('- [X] Review')
    expect(html).toContain('class="contains-task-list"')
    expect(html).toMatch(/<input [^>]*disabled=""[^>]*checked=""\/> Review/)
  })

  it('keeps unfinished tasks unchecked', async () => {
    const html = await markup('- [ ] Deploy')
    expect(html).toContain('type="checkbox"')
    expect(html).not.toContain('checked=')
  })

  it('does not style ordinary siblings as tasks', async () => {
    expect(await compact('- [x] Draft\n- Note')).toContain('</li><li>Note</li>')
  })

  it('recognizes tasks in numbered workflows', async () => {
    expect(await compact('1. [ ] Review')).toContain('<ol class="contains-task-list"><li class="task-list-item">')
  })

  it('marks only a nested list containing a task', async () => {
    expect(await compact('- Phase\n  - [x] Test')).toContain('<ul><li>Phase\n<ul class="contains-task-list">')
  })

  it('retains formatting inside deleted text', async () => {
    expect(await markup('~~**Obsolete**~~')).toBe('<p><del><strong>Obsolete</strong></del></p>')
  })

  it('links a bare email without an explicit destination', async () => {
    expect(await markup('team@example.org')).toBe('<p><a href="mailto:team@example.org">team@example.org</a></p>')
  })

  it('keeps trailing punctuation outside a literal link', async () => {
    expect(await markup('See https://example.org/plan.')).toContain('>https://example.org/plan</a>.')
  })

  it('moves note contents to a linked footnote section', async () => {
    const html = await markup('Plan[^a].\n\n[^a]: Details')
    expect(html).toMatch(/<sup><a [^>]*>1<\/a><\/sup>/)
    expect(html).toMatch(/<section [\s\S]*Details/)
  })

  it('links two references back to one note', async () => {
    const html = await markup('A[^a] B[^a]\n\n[^a]: Shared')
    expect(html.match(/data-footnote-ref=/g)).toHaveLength(2)
    expect(html.match(/Shared/g)).toHaveLength(1)
    expect(html.match(/data-footnote-backref=/g)).toHaveLength(2)
  })
})

describe('MDX author expressions', () => {
  it('reads per-render props in a heading', async () => {
    expect(await markup('# Phase {props.index}', { index: 2 })).toBe('<h1>Phase 2</h1>')
  })

  it('uses named exports in later content', async () => {
    expect(await markup('export const hours = 4\n\n{hours * 2} hours')).toBe('<p>8 hours</p>')
  })

  it('omits a conditional block without a placeholder', async () => {
    expect(await markup('{props.show && <aside>Draft</aside>}', { show: false })).toBe('')
  })

  it('spreads supplied attributes into an authored element', async () => {
    expect(await markup('<details {...props.state} />', { state: { open: true } })).toBe('<details open=""></details>')
  })

  it('renders mapped data inside JSX', async () => {
    const source = '<ul>{props.rows.map(row => <li key={row}>{row}</li>)}</ul>'
    expect(await markup(source, { rows: ['B', 'A'] })).toBe('<ul><li>B</li><li>A</li></ul>')
  })

  it('allows a custom component for Markdown headings', async () => {
    expect(await markup('# Title', { components: { h1: 'h3' } })).toBe('<h3>Title</h3>')
  })

  it('leaves explicit HTML independent of Markdown overrides', async () => {
    expect(await markup('<h1>Title</h1>', { components: { h1: 'h3' } })).toBe('<h1>Title</h1>')
  })

  it('names a missing author component when rendering fails', async () => {
    await expect(markup('<Summary />')).rejects.toThrow(/Expected component .Summary./)
  })

  it('renders Markdown within an authored section', async () => {
    expect(await compact('<section>\n\n**Ready**\n\n</section>')).toBe('<section><p><strong>Ready</strong></p></section>')
  })
})
