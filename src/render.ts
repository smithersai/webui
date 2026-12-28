import { startServer } from './server.ts'
import { resolveBrowserCommand } from './browser.ts'
import type { RenderEvent, RenderOptions, Platform } from './types.ts'

/**
 * The streaming event source for the `render` command.
 *
 * Yields events in this order:
 *   1. `served`: server is up
 *   2. `opened` or `open_failed`: browser launch attempted (unless `--no-open`,
 *      or the session ended before the launch)
 *   3. `signal` events: zero or more, as the user interacts
 *   4. `closed`: window/server shut down
 *
 * The listener stops as soon as the session ends, even if the consumer is not
 * currently asking for an event. Every signal the server accepted is still
 * yielded before `closed`. If the consumer stops iterating early, the server is
 * stopped all the same.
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
    onDiagnostic: opts.onDiagnostic,
  })

  type Reason = 'window' | 'signal' | 'timeout'
  const { abort, closeAfterMs } = opts
  const end: { reason?: Reason | undefined } = {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  let stopping: Promise<void> | undefined

  // Release everything once. Every caller shares the same stop promise.
  function shutdown() {
    if (stopping) return stopping
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort) abort?.removeEventListener('abort', onAbort)
    stopping = server.stop()
    // The generator may be paused, with nobody awaiting `stopping` yet. Mark a
    // rejection as handled here. The awaits below still surface it.
    void stopping.catch(() => undefined)
    return stopping
  }

  try {
    // Arm every trigger before the first yield. The callbacks run while the
    // generator is paused, so shutdown never waits for the consumer.
    const ended = new Promise<void>((resolve) => {
      function finish(reason: Reason) {
        if (end.reason !== undefined) return
        // Record the reason before stopping: stopping disconnects the liveness
        // sockets, which resolves `server.closed`.
        end.reason = reason
        void shutdown()
        resolve()
      }

      void server.closed.then(() => finish('window'))
      if (closeAfterMs) timer = setTimeout(() => finish('timeout'), closeAfterMs)
      // Checked last, so an already aborted signal also clears the timer.
      if (abort?.aborted) finish('signal')
      else if (abort) {
        onAbort = () => finish('signal')
        abort.addEventListener('abort', onAbort, { once: true })
      }
    })

    yield { event: 'served', url: server.url, port: server.port }

    // The session may have ended while the consumer held `served`.
    if (open && end.reason === undefined) {
      const cmd = resolveBrowserCommand({
        browser,
        platform: process.platform as Platform,
        url: server.url,
        windowSize,
      })
      let launch: RenderEvent | undefined
      try {
        if (typeof Bun !== 'undefined') {
          Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' }).unref()
          launch = { event: 'opened', browser: cmd[0] ?? browser }
        } else {
          const { spawn } = await import('node:child_process')
          // The session may also have ended during the import.
          if (end.reason === undefined) {
            spawn(cmd[0]!, cmd.slice(1), { stdio: 'ignore', detached: true }).unref()
            launch = { event: 'opened', browser: cmd[0] ?? browser }
          }
        }
      } catch (err) {
        launch = { event: 'open_failed', error: err instanceof Error ? err.message : String(err) }
      }
      if (launch) yield launch
    }

    // Pump signals until the end. The end is checked after each batch, so a
    // page that keeps signaling cannot postpone it.
    for (;;) {
      for (const s of server.drainSignals()) yield { event: 'signal', name: s.name, payload: s.payload }
      if (end.reason !== undefined) break
      await Promise.race([server.signalReady(), ended])
    }

    await shutdown()
    // Include signals that arrived while the final batch was being consumed.
    for (const s of server.drainSignals()) yield { event: 'signal', name: s.name, payload: s.payload }
    yield { event: 'closed', reason: end.reason }
  } finally {
    await shutdown()
  }
}
