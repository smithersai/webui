import { describe, it, expect } from 'vitest'
import { authorize, classifyRoute, parseIndex } from './route.ts'

describe('parseIndex', () => {
  it('parses canonical decimal indices', () => {
    expect(parseIndex('0')).toBe(0)
    expect(parseIndex('7')).toBe(7)
    expect(parseIndex('999999')).toBe(999999)
  })

  it('rejects empty, long, padded, and non-digit input', () => {
    for (const bad of ['', '1000000', '00', '01', '-1', '+1', '1.0', '1e2', ' 1', '1 ', '0x1', '١', '１'])
      expect(parseIndex(bad)).toBeNull()
  })
})

describe('classifyRoute', () => {
  it('maps each static path', () => {
    expect(classifyRoute('GET', '/', 1, false)).toEqual({ kind: 'shell' })
    expect(classifyRoute('GET', '/__client__.js', 1, false)).toEqual({ kind: 'client' })
    expect(classifyRoute('GET', '/__sw_ui__.js', 1, false)).toEqual({ kind: 'ui' })
    expect(classifyRoute('GET', '/__sw_runtime__.js', 1, false)).toEqual({ kind: 'runtime' })
    expect(classifyRoute('POST', '/__signal__', 1, false)).toEqual({ kind: 'signal' })
    expect(classifyRoute('GET', '/__live__', 1, false)).toEqual({ kind: 'live' })
  })

  it('agrees on HEAD and GET routing except for the live stream', () => {
    const paths = ['/', '/__client__.js', '/__sw_ui__.js', '/__sw_runtime__.js', '/__signal__', '/__app__.js', '/missing']
    for (let i = 0; i <= 16; i++) paths.push('/__mdx__/' + i + '.js')
    for (const hasApp of [false, true]) {
      for (let count = 0; count <= 16; count++) {
        for (const path of paths) {
          expect(classifyRoute('HEAD', path, count, hasApp)).toEqual(classifyRoute('GET', path, count, hasApp))
        }
        expect(classifyRoute('GET', '/__live__', count, hasApp)).toEqual({ kind: 'live' })
        expect(classifyRoute('HEAD', '/__live__', count, hasApp)).toEqual({ kind: 'method_not_allowed' })
      }
    }
  })

  it('serves only MDX indices below mdxCount', () => {
    expect(classifyRoute('GET', '/__mdx__/0.js', 2, false)).toEqual({ kind: 'mdx', index: 0 })
    expect(classifyRoute('GET', '/__mdx__/1.js', 2, false)).toEqual({ kind: 'mdx', index: 1 })
    expect(classifyRoute('GET', '/__mdx__/2.js', 2, false)).toEqual({ kind: 'not_found' })
    expect(classifyRoute('GET', '/__mdx__/0.js', 0, false)).toEqual({ kind: 'not_found' })
  })

  it('treats every non-canonical MDX path as not found', () => {
    for (const path of [
      '/__mdx__/.js',
      '/__mdx__/00.js',
      '/__mdx__/0.jsx',
      '/__mdx__/0',
      '/__mdx__/../0.js',
      '/__mdx__/0.js/',
      '/__mdx__//0.js',
      '/__mdx__/-1.js',
      '/__mdx__/1e0.js',
      '/__mdx__/99999999999999999999.js',
      '/__MDX__/0.js',
    ])
      expect(classifyRoute('GET', path, 5, true)).toEqual({ kind: 'not_found' })
  })

  it('serves the app layout only when one was built', () => {
    expect(classifyRoute('GET', '/__app__.js', 1, true)).toEqual({ kind: 'app' })
    expect(classifyRoute('GET', '/__app__.js', 1, false)).toEqual({ kind: 'not_found' })
  })

  it('never maps a filesystem-looking path to content', () => {
    for (const path of ['/etc/passwd', '/../../etc/passwd', '/package.json', '/src/server.ts', '/%2e%2e/x', '//', ''])
      expect(classifyRoute('GET', path, 3, true)).toEqual({ kind: 'not_found' })
  })

  it('enforces methods per route', () => {
    expect(classifyRoute('HEAD', '/', 1, false)).toEqual({ kind: 'shell' })
    expect(classifyRoute('POST', '/', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('GET', '/__signal__', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('PUT', '/__signal__', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('POST', '/__live__', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('HEAD', '/__live__', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('DELETE', '/__mdx__/0.js', 1, false)).toEqual({ kind: 'method_not_allowed' })
    expect(classifyRoute('get', '/', 1, false)).toEqual({ kind: 'method_not_allowed' })
  })

  it('reports not_found before method_not_allowed', () => {
    expect(classifyRoute('POST', '/nope', 1, false)).toEqual({ kind: 'not_found' })
  })
})

describe('authorize', () => {
  const kinds = ['shell', 'client', 'ui', 'runtime', 'mdx', 'app', 'signal', 'live', 'method_not_allowed', 'not_found'] as const

  it('matches the full decision table', () => {
    for (const kind of kinds)
      for (const hostOk of [true, false])
        for (const originOk of [true, false])
          for (const tokenOk of [true, false]) {
            const gated = kind === 'signal' || kind === 'live'
            const want = !hostOk ? 'bad_host' : !gated ? 'ok' : !originOk ? 'bad_origin' : tokenOk ? 'ok' : 'bad_token'
            expect(authorize(kind, hostOk, originOk, tokenOk)).toBe(want)
          }
  })
})

describe('classifyRoute index limit', () => {
  it('enforces both the index digit limit and the content count boundary', () => {
    expect(classifyRoute('GET', '/__mdx__/999999.js', 999999, false)).toEqual({ kind: 'not_found' })
    expect(classifyRoute('GET', '/__mdx__/999999.js', 1000000, false)).toEqual({ kind: 'mdx', index: 999999 })
    expect(classifyRoute('GET', '/__mdx__/1000000.js', 1000001, false)).toEqual({ kind: 'not_found' })
  })
})
