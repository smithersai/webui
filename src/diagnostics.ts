import type { Route, Verdict } from './route.ts'
import type { SignalQueue } from './signals.ts'

// Only 403 has multiple causes. Never read response bodies or error messages for labels.
const reasons = {
  400: 'invalid json',
  404: 'not found',
  405: 'method not allowed',
  413: 'payload too large',
  426: 'upgrade required',
  429: 'signal queue full',
  500: 'internal error',
  503: 'server stopped',
} as const

type Denial = Exclude<Verdict, 'ok'>
type Failure = Denial | (typeof reasons)[keyof typeof reasons]

/** Only closed labels can cross from the handler into a trace. */
export type RequestTrace = { route: Route['kind'] | 'unrouted'; denial?: Denial | undefined }

/** Local, per-server measurements. No client-provided strings are included. */
export type ServerDiagnostic =
  | {
      event: 'request'
      id: number
      route: RequestTrace['route']
      status: number
      reason?: Failure | undefined
      durationMs: number
    }
  | { event: 'socket'; action: 'open' | 'close'; live: number }
  | {
      event: 'stopped'
      requests: number
      clientErrors: number
      serverErrors: number
      accepted: number
      dropped: number
      peakQueued: number
    }

/** Maintain constant-size counters without retaining requests or callback results. */
export function createDiagnostics(onDiagnostic: (record: ServerDiagnostic) => void, queue: SignalQueue) {
  let requests = 0
  let clientErrors = 0
  let serverErrors = 0
  let accepted = 0
  let peakQueued = 0

  async function emit(record: ServerDiagnostic) {
    try {
      await onDiagnostic(record)
    } catch {
      // Observer failures must not change the response, delivery or shutdown.
    }
  }

  async function request(handle: (trace: RequestTrace) => Response | Promise<Response> | undefined) {
    const trace: RequestTrace = { route: 'unrouted' }
    const id = ++requests
    const start = performance.now()
    let status = 500
    try {
      const response = await handle(trace)
      status = response?.status ?? 101
      return response
    } finally {
      if (status >= 500) serverErrors += 1
      else if (status >= 400) clientErrors += 1
      const { route, denial } = trace
      const reason = status === 403 ? denial : reasons[status as keyof typeof reasons]
      void emit({ event: 'request', id, route, status, reason, durationMs: performance.now() - start })
    }
  }

  return {
    request,
    signal() {
      accepted += 1
      peakQueued = Math.max(peakQueued, queue.size())
    },
    socket(action: 'open' | 'close', live: number) {
      void emit({ event: 'socket', action, live })
    },
    stop() {
      const dropped = queue.dropped()
      void emit({ event: 'stopped', requests, clientErrors, serverErrors, accepted, dropped, peakQueued })
    },
  }
}
