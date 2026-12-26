import { compile as mdxCompile } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'

/**
 * Compile a single MDX source string to ESM JSX (React).
 *
 * The output is a string of JS with a default export — a React component.
 * Suitable to write to disk and feed to a bundler, or to evaluate as ESM.
 *
 * GFM is enabled (tables, strikethrough, task lists). Tables are critical for
 * the typical agent use case — plans, comparisons, status grids.
 *
 * Rejects when the MDX does not compile, or (under Bun) when the compiled
 * output is not a parseable ES module.
 */
export async function compileMdx(source: string): Promise<string> {
  const compiled = await mdxCompile(source, {
    jsx: false,
    jsxImportSource: 'react',
    development: false,
    outputFormat: 'program',
    remarkPlugins: [remarkGfm],
  })
  const js = String(compiled)
  assertModule(js)
  return js
}

/**
 * Reject compiler output that is not a valid ES module.
 *
 * MDX parses each `import` / `export` block on its own, so two blocks that
 * declare the same name compile without complaint into a module no browser
 * will load. Parsing the result here turns a blank window into a startup error.
 */
function assertModule(js: string): void {
  if (typeof Bun === 'undefined') return
  try {
    new Bun.Transpiler({ loader: 'js' }).transformSync(js)
  } catch (err) {
    const reason = (err as { message?: unknown }).message ?? err
    throw new Error(`MDX compiled to invalid JavaScript: ${String(reason)}`)
  }
}

/**
 * Extract the first `# heading` from an MDX source — used to derive a window title.
 *
 * A heading is a line that starts with `#` followed by whitespace and at
 * least one other character, outside a fenced code block. The scan is one
 * pass over the source: its cost is linear in the input length, whatever the
 * input.
 */
export function extractTitle(source: string): string | null {
  let start = 0
  let marker = 0
  let width = 0
  while (start < source.length) {
    let end = start
    while (end < source.length && source.charCodeAt(end) !== 10 && source.charCodeAt(end) !== 13) end += 1

    let i = start
    while (i < end && i - start < 3 && source.charCodeAt(i) === 32) i += 1
    const c = source.charCodeAt(i)
    if (c === 96 || c === 126) {
      let run = 1
      while (i + run < end && source.charCodeAt(i + run) === c) run += 1
      if (run >= 3 && marker === 0) {
        // A backtick fence cannot have a backtick in its info string.
        if (c !== 96 || !source.slice(i + run, end).includes('`')) {
          marker = c
          width = run
        }
      } else if (c === marker && run >= width) {
        i += run
        while (i < end && (source.charCodeAt(i) === 32 || source.charCodeAt(i) === 9)) i += 1
        if (i === end) marker = 0
      }
    } else if (marker === 0 && i === start && c === 35 && end > start + 1) {
      if (/\s/.test(source.charAt(start + 1))) {
        const title = source.slice(start + 1, end).trim()
        if (title.length > 0) return title
      }
    }
    start = end + 1
    if (source.charCodeAt(end) === 13 && source.charCodeAt(start) === 10) start += 1
  }
  return null
}
