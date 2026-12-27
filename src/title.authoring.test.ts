import { describe, expect, it } from 'vitest'
import { extractTitle } from './bundle.ts'

describe('title scan of author source', () => {
  it('keeps inline Markdown in the source label', () => {
    expect(extractTitle('# [Plan](#plan) **draft**')).toBe('[Plan](#plan) **draft**')
  })

  it('does not evaluate embedded expressions for the title', () => {
    expect(extractTitle('# Phase {props.phase}')).toBe('Phase {props.phase}')
  })

  it('preserves closing hashes as authored text', () => {
    expect(extractTitle('# Review ###')).toBe('Review ###')
  })

  it('trims outer Unicode spacing without collapsing internal text', () => {
    expect(extractTitle('#\u00a0  一  二\t三\u3000')).toBe('一  二\t三')
  })

  it('ignores headings nested under list and quote markers', () => {
    expect(extractTitle('> # Reply\n- # Item\n# Report')).toBe('Report')
  })

  it('does not treat a four-space code sample as an opening fence', () => {
    expect(extractTitle('    ~~~\n# Plan')).toBe('Plan')
  })

  it('keeps an over-indented closer inside a code block', () => {
    expect(extractTitle('~~~\n    ~~~\n# Example\n~~~\n# Report')).toBe('Report')
  })

  it('resets the required width between successive blocks', () => {
    expect(extractTitle('~~~~~\n# A\n~~~~~\n~~~\n# B\n~~~\n# C')).toBe('C')
  })
})
