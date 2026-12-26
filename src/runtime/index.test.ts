import { describe, it, expect, afterEach } from 'vitest'
import { signal } from './index.ts'
import { SW_RUNTIME_MODULE } from '../shell.ts'

type Bridge = { __smithers_signal__?: ((name: string, payload: unknown) => Promise<unknown>) | undefined }
const bridge = globalThis as unknown as Bridge

/** Load the browser-side `signal` from the module text the server sends, with `window` supplied. */
function loadServed(): typeof signal {
  const body = SW_RUNTIME_MODULE.replace(/^export /m, '')
  return new Function('window', `${body}\nreturn signal`)(globalThis)
}

afterEach(() => {
  delete bridge.__smithers_signal__
})

// The page loads `SW_RUNTIME_MODULE`, a plain-JS copy of `signal`. Both copies
// run the same cases, so an edit to one that changes behavior fails here.
describe.each([
  ['typed source', signal],
  ['browser-side module served at /__sw_runtime__.js', loadServed()],
])('signal (%s)', (_, signal) => {
  it('rejects outside the smithers-webui runtime', async () => {
    await expect(signal('approve')).rejects.toThrow(/outside the smithers-webui runtime/)
  })

  it('forwards the name and payload to the page bridge and resolves to undefined', async () => {
    const calls: [string, unknown][] = []
    bridge.__smithers_signal__ = async (name, payload) => {
      calls.push([name, payload])
      return { status: 200 }
    }
    await expect(signal('approve', { plan: 'A' })).resolves.toBeUndefined()
    await signal('reject')
    expect(calls).toEqual([
      ['approve', { plan: 'A' }],
      ['reject', undefined],
    ])
  })

  it('rejects payload serialization errors through the returned promise', async () => {
    bridge.__smithers_signal__ = (name, payload) => Promise.resolve(JSON.stringify({ name, payload }))
    const circular: Record<string, unknown> = {}
    circular.self = circular
    for (const payload of [{ bytes: 1n }, circular]) {
      const error = await signal('size', payload).catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(TypeError)
    }
    await expect(signal('retry', { bytes: '1' })).resolves.toBeUndefined()
  })

  it('preserves the thrown bridge error and calls the bridge synchronously', async () => {
    let called = false
    const error = new Error('bridge failed')
    bridge.__smithers_signal__ = () => {
      called = true
      throw error
    }
    const posted = signal('send')
    expect(called).toBe(true)
    await expect(posted).rejects.toBe(error)
  })

  it('propagates a failed post', async () => {
    bridge.__smithers_signal__ = () => Promise.reject(new Error('network down'))
    await expect(signal('approve')).rejects.toThrow('network down')
  })
})
