import { afterEach, describe, expect, it, vi } from 'vitest'
import { signal } from './runtime/index.ts'
import { createSignalQueue } from './signals.ts'

const choice = (id: number) => ({ name: 'choose', payload: { id } })

describe('signals over multiple decisions', () => {
  it('reopens one slot after a single shift', () => {
    const q = createSignalQueue(2)
    q.push(choice(1))
    q.push(choice(2))
    q.shift()
    expect(q.push(choice(3))).toBe(true)
    expect(q.push(choice(4))).toBe(false)
    expect(q.drain()).toEqual([choice(2), choice(3)])
  })

  it('retains the drop count across both forms of consumption', () => {
    const q = createSignalQueue(1)
    for (let i = 0; i < 4; i++) {
      q.push(choice(i))
      q.push(choice(-1))
      if (i % 2) q.shift()
      else q.drain()
      expect(q.dropped()).toBe(i + 1)
    }
  })

  it('returns a detached batch that consumers can edit', () => {
    const q = createSignalQueue()
    q.push(choice(1))
    const batch = q.drain()
    q.push(choice(2))
    batch.push(choice(3))
    expect(q.drain()).toEqual([choice(2)])
    expect(batch).toEqual([choice(1), choice(3)])
  })

  it('does not coalesce repeated clicks on the same choice', () => {
    const q = createSignalQueue()
    const click = choice(0)
    q.push(click)
    q.push(click)
    expect(q.drain()).toEqual([click, click])
  })

  it('keeps cancel in arrival order with pending edits', () => {
    const q = createSignalQueue()
    q.push({ name: 'edit', payload: '' })
    q.push({ name: 'cancel', payload: null })
    expect(q.drain()).toEqual([{ name: 'edit', payload: '' }, { name: 'cancel', payload: null }])
  })

  it('keeps the original payload object on delivery', () => {
    const q = createSignalQueue()
    const payload = { rows: [{ enabled: false, weight: 0 }] }
    q.push({ name: 'save', payload })
    expect(q.shift()?.payload).toBe(payload)
  })

  it('wakes a listener even when another consumer drains synchronously', async () => {
    const q = createSignalQueue()
    const ready = q.wait()
    q.push(choice(1))
    q.drain()
    await expect(ready).resolves.toBeUndefined()
    expect(q.size()).toBe(0)
  })

  it('does not reserve an item for each listener', async () => {
    const q = createSignalQueue()
    const listeners = [q.wait().then(q.shift), q.wait().then(q.shift)]
    q.push(choice(1))
    expect(await Promise.all(listeners)).toEqual([choice(1), undefined])
  })

  it('rearms after an earlier notification has been consumed', async () => {
    const q = createSignalQueue()
    const first = q.wait()
    q.push(choice(1))
    await first
    q.shift()
    const next = vi.fn()
    const second = q.wait().then(next)
    await Promise.resolve()
    expect(next).not.toHaveBeenCalled()
    q.push(choice(2))
    await second
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('keeps notification subscriptions local to their queue', async () => {
    const a = createSignalQueue()
    const b = createSignalQueue()
    const called = vi.fn()
    const ready = b.wait().then(called)
    a.push(choice(1))
    await Promise.resolve()
    expect(called).not.toHaveBeenCalled()
    b.push(choice(2))
    await ready
    expect(called).toHaveBeenCalledTimes(1)
  })

  it('exposes the full synchronous burst when a listener resumes', async () => {
    const q = createSignalQueue()
    const received = q.wait().then(q.drain)
    q.push(choice(1))
    q.push(choice(2))
    expect(await received).toEqual([choice(1), choice(2)])
  })

  it('does not wake listeners on refused input', async () => {
    const q = createSignalQueue(0)
    const ready = vi.fn()
    void q.wait().then(ready)
    q.push(choice(1))
    await Promise.resolve()
    expect(ready).not.toHaveBeenCalled()
  })
})

describe('signal acknowledgement', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the caller pending until the bridge settles', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal('__smithers_signal__', () => pending)
    const done = vi.fn()
    const request = signal('save').then(done)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    finish()
    await request
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('allows later requests to finish before an earlier one', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal('__smithers_signal__', (name: string) => name === 'slow' ? pending : Promise.resolve())
    const order: string[] = []
    const first = signal('slow').then(() => order.push('slow'))
    await signal('fast').then(() => order.push('fast'))
    expect(order).toEqual(['fast'])
    finish()
    await first
    expect(order).toEqual(['fast', 'slow'])
  })

  it('uses a replacement bridge on subsequent interactions', async () => {
    const first = vi.fn(async () => {})
    const second = vi.fn(async () => {})
    vi.stubGlobal('__smithers_signal__', first)
    await signal('edit')
    vi.stubGlobal('__smithers_signal__', second)
    await signal('save')
    expect(first.mock.calls).toEqual([['edit', undefined]])
    expect(second.mock.calls).toEqual([['save', undefined]])
  })

  it('recovers when a runtime becomes available after initial rendering', async () => {
    vi.stubGlobal('__smithers_signal__', undefined)
    await expect(signal('edit')).rejects.toThrow()
    vi.stubGlobal('__smithers_signal__', async () => {})
    await expect(signal('edit')).resolves.toBeUndefined()
  })

  it('does not collapse intentionally falsy payloads into an omitted value', async () => {
    const send = vi.fn(async () => {})
    vi.stubGlobal('__smithers_signal__', send)
    for (const value of [false, 0, '', null]) await signal('set', value)
    expect(send.mock.calls).toEqual([['set', false], ['set', 0], ['set', ''], ['set', null]])
  })

  it('does not retry a rejected interaction automatically', async () => {
    const send = vi.fn(async () => { throw new Error('cancelled') })
    vi.stubGlobal('__smithers_signal__', send)
    await expect(signal('submit')).rejects.toThrow('cancelled')
    expect(send).toHaveBeenCalledTimes(1)
  })
})
