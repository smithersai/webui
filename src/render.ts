import { startServer } from './server.ts'
import { resolveBrowserCommand } from './browser.ts'
import type { RenderEvent, RenderOptions, Platform } from './types.ts'

/**
 * The streaming event source for the `render` command.
 *
 * Yields events in this order:
 *   1. `served` — server is up
 *   2. `opened` or `open_failed` — browser launch attempted (unless `--no-open`)
 *   3. `signal` events — zero or more, as the user interacts
 *   4. `closed` — window/server shut down
 *
 * Every signal the server accepted is yielded before `closed`, including ones
 * that arrive in the same instant the window closes. If the consumer stops
 * iterating early, the server is stopped all the same.
 */
export async function* renderEvents(opts: RenderOptions): AsyncGenerator<RenderEvent> {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 0
  const open = opts.open ?? true
  const browser = opts.browser ?? 'chrome'
  const windowSize = opts.windowSize ?? '1100x800'

  const server = await startServer({
    stdin: opts.stdin,
    contentPaths: opts.content,
    appPath: opts.app,
    host,
    port,
    title: opts.title,
  })

  type Reason = 'window' | 'signal' | 'timeout'
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  let stopped = false

  // Everything after startup runs under `finally`, so a consumer that stops
  // iterating early (`return()`, `break`, a thrown error) still gets the
  // listener closed, the timer cleared, and the abort handler removed.
  try {
    yield { event: 'served', url: server.url, port: server.port }

    if (open) {
      const cmd = resolveBrowserCommand({
        browser,
        platform: process.platform as Platform,
        url: server.url,
        windowSize,
      })
      try {
        if (typeof Bun !== 'undefined') {
          Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' }).unref()
        } else {
          const { spawn } = await import('node:child_process')
          spawn(cmd[0]!, cmd.slice(1), { stdio: 'ignore', detached: true }).unref()
        }
        yield { event: 'opened', browser: cmd[0] ?? browser }
      } catch (err) {
        yield { event: 'open_failed', error: err instanceof Error ? err.message : String(err) }
      }
    }

    // Race: window close, optional timeout, abort (SIGINT / SIGTERM)
    const racers: Promise<Reason>[] = [server.closed.then(() => 'window' as const)]
    if (opts.closeAfterMs)
      racers.push(new Promise<Reason>((r) => (timer = setTimeout(() => r('timeout'), opts.closeAfterMs))))
    const { abort } = opts
    if (abort)
      racers.push(
        new Promise<Reason>((r) => {
          if (abort.aborted) return r('signal')
          onAbort = () => r('signal')
          abort.addEventListener('abort', onAbort, { once: true })
        }),
      )
    const ended = Promise.race(racers)
    // Recorded by its own handler, not by the race below: when a signal and
    // the end are both ready the race reports the signal, and a page that
    // keeps signaling must not be able to postpone the end.
    const end: { reason?: Reason | undefined } = {}
    void ended.then((r) => (end.reason = r))

    // Pump signals until the end. Each pass drains the whole queue before it
    // looks at the end reason, so a signal the server accepted is never
    // dropped, even when it lands in the same instant the window closes.
    for (;;) {
      for (const s of server.drainSignals()) yield { event: 'signal', name: s.name, payload: s.payload }
      if (end.reason !== undefined) break
      await Promise.race([server.signalReady(), ended])
    }

    await server.stop()
    stopped = true
    for (const s of server.drainSignals()) yield { event: 'signal', name: s.name, payload: s.payload }
    yield { event: 'closed', reason: end.reason }
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) opts.abort?.removeEventListener('abort', onAbort)
    if (!stopped) await server.stop()
  }
}
