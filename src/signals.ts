import { LIMITS } from './security.ts'

/** A `signal(name, payload)` call received from the browser. */
export type Signal = { name: string; payload: unknown }

/** A bounded FIFO of signals between the HTTP handler and the event stream. */
export type SignalQueue = {
  /** Append a signal. Returns `false`, leaving the queue unchanged, when it is full. */
  push: (s: Signal) => boolean
  /** Remove and return the oldest signal, or `undefined` when empty. */
  shift: () => Signal | undefined
  /** Remove and return every buffered signal, oldest first. */
  drain: () => Signal[]
  /** Number of buffered signals. */
  size: () => number
  /** Number of signals refused because the queue was full. */
  dropped: () => number
  /** Resolve once the queue is non-empty. Any number of callers may wait. */
  wait: () => Promise<void>
}

/**
 * Create a bounded FIFO signal queue.
 *
 * The queue never holds more than `capacity` signals, delivers them in arrival
 * order, and loses none it accepted: every accepted signal is returned by
 * exactly one `shift` or `drain`.
 */
export function createSignalQueue(capacity: number = LIMITS.signalQueue): SignalQueue {
  const items: Signal[] = []
  let waiters: (() => void)[] = []
  let refused = 0

  function push(s: Signal): boolean {
    if (items.length >= capacity) {
      refused += 1
      return false
    }
    items.push(s)
    const woken = waiters
    waiters = []
    for (const fn of woken) fn()
    return true
  }

  function shift(): Signal | undefined {
    return items.shift()
  }

  function drain(): Signal[] {
    return items.splice(0, items.length)
  }

  function wait(): Promise<void> {
    if (items.length > 0) return Promise.resolve()
    return new Promise<void>((r) => waiters.push(r))
  }

  return { push, shift, drain, size: () => items.length, dropped: () => refused, wait }
}
