import { describe, it, expect } from 'vitest'
import { compileMdx, extractTitle } from './bundle.ts'

describe('compileMdx', () => {
  it('compiles a markdown heading into a React element', async () => {
    const out = await compileMdx('# Hello\n\nWorld')
    // The compiled output is JS that renders an h1 element. We assert on the
    // shape of the output (jsx call with `h1`) rather than the exact text,
    // because @mdx-js/mdx's emit can change between minor versions.
    expect(out).toMatch(/_jsx\b|jsx\(/)
    expect(out).toContain('h1')
    expect(out).toContain('Hello')
  })

  it('preserves JSX components in MDX', async () => {
    const out = await compileMdx('<Button>click</Button>')
    expect(out).toContain('Button')
  })

  it('emits a default export', async () => {
    const out = await compileMdx('# x')
    expect(out).toContain('export default')
  })
})

describe('compileMdx: invalid output', () => {
  // Regression: MDX checks each ESM block separately, so a name declared in
  // two blocks used to compile into a module the browser refused to load,
  // leaving a blank window and no error for the agent.
  it('rejects MDX whose blocks declare the same name twice', async () => {
    const src = '# x\n\nexport const meta = { a: 1 }\n\nexport const meta = { a: 2 }\n'
    await expect(compileMdx(src)).rejects.toThrow(/MDX compiled to invalid JavaScript/)
  })

  it('accepts distinct exports and a layout', async () => {
    const src = 'export const a = 1\n\nexport const b = 2\n\nexport default function Layout({ children }) { return children }\n\n# x\n'
    const out = await compileMdx(src)
    expect(out).toContain('export const a')
    expect(out).toContain('export const b')
  })

  it('rejects unbalanced JSX and unterminated expressions', async () => {
    await expect(compileMdx('<Card>')).rejects.toThrow()
    await expect(compileMdx('{unclosed')).rejects.toThrow()
    await expect(compileMdx('import {')).rejects.toThrow()
  })
})

describe('extractTitle', () => {
  it('returns the first H1', () => {
    expect(extractTitle('# Plan\n\nstuff')).toBe('Plan')
  })

  it('ignores H2 and below', () => {
    expect(extractTitle('## Subhead\n\nbody')).toBeNull()
  })

  it('returns null when no heading exists', () => {
    expect(extractTitle('just a paragraph')).toBeNull()
  })

  it('trims trailing whitespace', () => {
    expect(extractTitle('#   Hello   ')).toBe('Hello')
  })

  it('uses the first heading that has text', () => {
    expect(extractTitle('intro\n# First\n# Second')).toBe('First')
    expect(extractTitle('#   \n# Real')).toBe('Real')
  })

  it('handles CRLF line endings and tabs', () => {
    expect(extractTitle('#\tPlan\r\nbody')).toBe('Plan')
  })

  // Regression: `\s+` in the old pattern crossed line breaks, so an empty
  // `#` line took the next paragraph as the title.
  it('does not take a title from the line after an empty heading', () => {
    expect(extractTitle('#\nbody text')).toBeNull()
    expect(extractTitle('#\n\nbody text')).toBeNull()
  })

  it('ignores a heading that is only whitespace', () => {
    expect(extractTitle('#    ')).toBeNull()
    expect(extractTitle('#')).toBeNull()
    expect(extractTitle('')).toBeNull()
  })

  // Regression: a `#` line inside a code example used to become the title.
  it('skips headings inside fenced code blocks', () => {
    expect(extractTitle('```md\n# Example\n```\n# Actual title')).toBe('Actual title')
    expect(extractTitle('~~~\n# Example\n~~~\n\n# Real')).toBe('Real')
    expect(extractTitle('   ```\n# Example\n   ```\n# Real')).toBe('Real')
    expect(extractTitle('```\n# only in code\n```\n')).toBeNull()
  })

  it('does not let a tilde line close a backtick fence', () => {
    expect(extractTitle('```\n~~~\n# still code\n```\n# Real')).toBe('Real')
  })

  it('treats inline backticks and short runs as ordinary text', () => {
    expect(extractTitle('``not a fence``\n# Title')).toBe('Title')
    expect(extractTitle('# `code` title')).toBe('`code` title')
  })

  it('requires whitespace after the hash', () => {
    expect(extractTitle('#hashtag')).toBeNull()
    expect(extractTitle(' # indented')).toBeNull()
  })

  // Regression: the old pattern `/^#\s+(.+?)\s*$/m` backtracked
  // quadratically on a heading with a long run of spaces before a final
  // character. One million spaces took minutes; the scan is now linear.
  it('stays linear on a heading with a very long whitespace run', () => {
    const start = performance.now()
    expect(extractTitle(`# a${' '.repeat(1_000_000)}b`)).toHaveLength(1_000_002)
    expect(extractTitle(`#${' '.repeat(1_000_000)}`)).toBeNull()
    expect(extractTitle(`${'#\n'.repeat(300_000)}# end`)).toBe('end')
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('extractTitle: fence and line-ending rules', () => {
  it('does not close a fence with a shorter run', () => {
    expect(extractTitle('````md\n```\n# Example\n````\n# Real')).toBe('Real')
  })

  it('closes a fence with a longer run', () => {
    expect(extractTitle('```\n# Example\n`````\n# Real')).toBe('Real')
  })

  it('does not close a fence with a run that has a text suffix', () => {
    expect(extractTitle('```\n```ts\n# Example\n```\n# Real')).toBe('Real')
  })

  it('does not open a backtick fence whose info contains a backtick', () => {
    expect(extractTitle('```not a fence```\n# Real')).toBe('Real')
  })

  it('opens a tilde fence whose info contains backticks and tildes', () => {
    expect(extractTitle('~~~ md `x` ~~~\n# Example\n~~~\n# Real')).toBe('Real')
  })

  it('does not join following lines into the heading', () => {
    expect(extractTitle('# Plan\ncontinued text\n# Second')).toBe('Plan')
  })

  it('closes a CRLF fence that has a trailing tab', () => {
    expect(extractTitle('```md\r\n# Example\r\n```\t\r\n#\tReal\t\r\nbody')).toBe('Real')
  })

  it('ends a heading at a lone CR', () => {
    expect(extractTitle('# Plan\rbody')).toBe('Plan')
  })

  it('does not take a title from the line after an empty CR-only heading', () => {
    expect(extractTitle('#\rbody')).toBeNull()
  })

  it('skips fenced headings in a CR-only document', () => {
    expect(extractTitle('```md\r# Example\r```\r#\tReal\rbody')).toBe('Real')
  })
})
