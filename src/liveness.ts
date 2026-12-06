/**
 * Window-liveness state for the render server.
 *
 * `live` counts open `/__live__` WebSocket connections, `ever` records that at
 * least one connected, and `closed` latches once the last one disconnects.
 */
export type Liveness = { live: number; ever: boolean; closed: boolean }

/** The state before any browser window has connected. */
export const initialLiveness: Liveness = { live: 0, ever: false, closed: false }

/**
 * Advance the liveness state by one WebSocket `open` or `close`.
 *
 * `live` never goes negative, `closed` never resets, and `closed` implies `ever`.
 */
export function livenessStep(s: Liveness, e: 'open' | 'close'): Liveness {
  if (e === 'open') return { live: s.live + 1, ever: true, closed: s.closed }
  const live = s.live > 0 ? s.live - 1 : 0
  return { live, ever: s.ever, closed: s.closed || (s.ever && live === 0) }
}
