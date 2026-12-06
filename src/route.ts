import { LIMITS } from './security.ts'

/**
 * The closed set of things the render server can answer with.
 *
 * No variant carries a filesystem path: a request URL can only select one of
 * the modules compiled at startup, never a file on disk.
 */
export type Route =
  | { kind: 'shell' }
  | { kind: 'client' }
  | { kind: 'ui' }
  | { kind: 'runtime' }
  | { kind: 'mdx'; index: number }
  | { kind: 'app' }
  | { kind: 'signal' }
  | { kind: 'live' }
  | { kind: 'method_not_allowed' }
  | { kind: 'not_found' }

const MDX_PREFIX = '/__mdx__/'
const MDX_SUFFIX = '.js'

/**
 * Parse a canonical decimal index: 1 to `LIMITS.mdxIndexDigits` ASCII digits
 * with no leading zero (except `0` itself). Returns `null` for anything else.
 */
export function parseIndex(s: string): number | null {
  if (s.length === 0 || s.length > LIMITS.mdxIndexDigits) return null
  if (s.length > 1 && s.charCodeAt(0) === 48) return null
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const d = s.charCodeAt(i) - 48
    if (d < 0 || d > 9) return null
    n = n * 10 + d
  }
  return n
}

/**
 * Map a request method and URL path to a `Route`.
 *
 * An `mdx` route is returned only for an index below `mdxCount`, and `app`
 * only when a layout was built. Unknown paths are `not_found` before the
 * method is considered.
 */
export function classifyRoute(method: string, path: string, mdxCount: number, hasApp: boolean): Route {
  const route = resolvePath(path, mdxCount, hasApp)
  if (route.kind === 'not_found') return route
  if (route.kind === 'signal') return method === 'POST' ? route : { kind: 'method_not_allowed' }
  if (route.kind === 'live') return method === 'GET' ? route : { kind: 'method_not_allowed' }
  return method === 'GET' || method === 'HEAD' ? route : { kind: 'method_not_allowed' }
}

function resolvePath(path: string, mdxCount: number, hasApp: boolean): Route {
  if (path === '/') return { kind: 'shell' }
  if (path === '/__client__.js') return { kind: 'client' }
  if (path === '/__sw_ui__.js') return { kind: 'ui' }
  if (path === '/__sw_runtime__.js') return { kind: 'runtime' }
  if (path === '/__signal__') return { kind: 'signal' }
  if (path === '/__live__') return { kind: 'live' }
  if (path === '/__app__.js') return hasApp ? { kind: 'app' } : { kind: 'not_found' }
  if (path.startsWith(MDX_PREFIX) && path.endsWith(MDX_SUFFIX)) {
    const index = parseIndex(path.slice(MDX_PREFIX.length, path.length - MDX_SUFFIX.length))
    if (index !== null && index < mdxCount) return { kind: 'mdx', index }
  }
  return { kind: 'not_found' }
}

/** Why a request was refused, or `ok`. */
export type Verdict = 'ok' | 'bad_host' | 'bad_origin' | 'bad_token'

/**
 * Decide whether a routed request may proceed.
 *
 * Every route needs an acceptable `Host`. The two routes that change server
 * state, `signal` and `live`, also need an acceptable `Origin` and the session
 * token.
 */
export function authorize(kind: Route['kind'], hostOk: boolean, originOk: boolean, tokenOk: boolean): Verdict {
  if (!hostOk) return 'bad_host'
  if (kind !== 'signal' && kind !== 'live') return 'ok'
  if (!originOk) return 'bad_origin'
  return tokenOk ? 'ok' : 'bad_token'
}
