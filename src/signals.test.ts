import { describe, it, expect } from 'vitest'
import { LIMITS } from './security.ts'
import { createSignalQueue } from './signals.ts'

const sig = (n: number) => ({ name: `s${n}`, payload: n })

describe('createSignalQueue', () => {
  it('delivers in arrival order', () => {
    const q = createSignalQueue(8)
    for (let i = 0; i < 5; i++) expect(q.push(sig(i))).toBe(true)
    expect(q.size()).toBe(5)
    expect(q.shift()).toEqual(sig(0))
    expect(q.drain()).toEqual([sig(1), sig(2), sig(3), sig(4)])
    expect(q.size()).toBe(0)
    expect(q.shift()).toBeUndefined()
    expect(q.drain()).toEqual([])
  })

  it('refuses pushes past capacity without disturbing the queue', () => {
    const q = createSignalQueue(2)
    expect(q.push(sig(0))).toBe(true)
    expect(q.push(sig(1))).toBe(true)
    expect(q.push(sig(2))).toBe(false)
    expect(q.dropped()).toBe(1)
    expect(q.drain()).toEqual([sig(0), sig(1)])
    expect(q.push(sig(3))).toBe(true)
  })

  it('defaults to LIMITS.signalQueue', () => {
    const q = createSignalQueue()
    for (let i = 0; i < LIMITS.signalQueue; i++) expect(q.push(sig(i))).toBe(true)
    expect(q.push(sig(-1))).toBe(false)
    expect(q.size()).toBe(LIMITS.signalQueue)
  })

  it('wait resolves immediately when non-empty', async () => {
    const q = createSignalQueue(2)
    q.push(sig(0))
    await q.wait()
    expect(q.size()).toBe(1)
  })

  it('wait wakes every waiter on the next push', async () => {
    const q = createSignalQueue(2)
    let woken = 0
    const a = q.wait().then(() => (woken += 1))
    const b = q.wait().then(() => (woken += 1))
    await Promise.resolve()
    expect(woken).toBe(0)
    q.push(sig(0))
    await Promise.all([a, b])
    expect(woken).toBe(2)
  })

  it('a capacity of zero refuses everything', () => {
    const q = createSignalQueue(0)
    expect(q.push(sig(0))).toBe(false)
    expect(q.size()).toBe(0)
  })
})
