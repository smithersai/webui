import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startServer, type ServerHandle } from './server.ts'

const servers: ServerHandle[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const doc = (...lines: string[]) => `${lines.join('\n')}\n`

/** Write each source to a real `.mdx` file and return the paths in order. */
async function files(...sources: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'smithers-webui-title-'))
  dirs.push(dir)
  const paths = sources.map((_, i) => join(dir, `${i}.mdx`))
  await Promise.all(paths.map((path, i) => writeFile(path, sources[i]!)))
  return paths
}

/** Start a loopback server and read the title from the HTML it serves. */
async function servedTitle(options: Omit<Parameters<typeof startServer>[0], 'host' | 'port'>) {
  const server = await startServer({ host: '127.0.0.1', port: 0, ...options })
  servers.push(server)
  const res = await fetch(`${server.url}/`)
  expect(res.status).toBe(200)
  return (await res.text()).match(/<title>([^<]*)<\/title>/)?.[1]
}

describe('served title: fenced code', () => {
  it('stdin: ignores a nested block inside a longer backtick fence', async () => {
    const stdin = doc(
      '````md',
      '```sh',
      '# install dependencies',
      '```',
      '````',
      '',
      '# Migration plan',
    )
    expect(await servedTitle({ stdin })).toBe('Migration plan')
  })

  it('file: a shorter bare tilde marker does not close a longer fence', async () => {
    const contentPaths = await files(
      doc('~~~~md', '~~~', '# sample heading', '~~~', '~~~~', '', '# Style guide'),
    )
    expect(await servedTitle({ contentPaths })).toBe('Style guide')
  })

  it('stdin: an equal-length marker with trailing text does not close the fence', async () => {
    const stdin = doc('```md', '```ts', '# sample heading', '```', '', '# Deploy plan')
    expect(await servedTitle({ stdin })).toBe('Deploy plan')
  })

  it('file: a closing marker may be longer than the opener', async () => {
    const contentPaths = await files(
      doc('```sh', '# build the release', '`````', '', '# Release checklist'),
    )
    expect(await servedTitle({ contentPaths })).toBe('Release checklist')
  })

  it('file: a CRLF closing marker may have trailing spaces and tabs', async () => {
    const contentPaths = await files('```sh\r\n# install\r\n``` \t\r\n\r\n# Windows setup\r\n')
    expect(await servedTitle({ contentPaths })).toBe('Windows setup')
  })

  it('stdin: a line starting with triple-backtick inline code does not open a fence', async () => {
    const stdin = doc('```bun test``` runs the suite.', '', '# Test plan')
    expect(await servedTitle({ stdin })).toBe('Test plan')
  })
})

describe('served title: document selection', () => {
  it('files: skips an empty file and uses the first non-empty one', async () => {
    const contentPaths = await files('', doc('# Overview'), doc('# Appendix'))
    expect(await servedTitle({ contentPaths })).toBe('Overview')
  })

  it('stdin and file: skips whitespace-only stdin', async () => {
    const contentPaths = await files(doc('# Saved plan'))
    expect(await servedTitle({ stdin: '\n  \n', contentPaths })).toBe('Saved plan')
  })

  it('stdin and file: a non-empty first document without a heading uses the default', async () => {
    const contentPaths = await files(doc('# Appendix'))
    expect(await servedTitle({ stdin: 'Status: ready for review.\n', contentPaths })).toBe(
      'smithers-webui',
    )
  })

  it('files: an explicit title beats the first non-empty document', async () => {
    const contentPaths = await files('', doc('# Overview'))
    expect(await servedTitle({ title: 'Sprint review', contentPaths })).toBe('Sprint review')
  })
})
