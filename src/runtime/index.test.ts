import { describe, it, expect, afterEach } from 'vitest'
import { signal } from './index.ts'

type Bridge = { __smithers_signal__?: ((name: string, payload: unknown) => Promise<unknown>) | undefined }
const bridge = globalThis as unknown as Bridge

afterEach(() => {
  delete bridge.__smithers_signal__
})

describe('signal', () => {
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

  it('propagates a failed post', async () => {
    bridge.__smithers_signal__ = () => Promise.reject(new Error('network down'))
    await expect(signal('approve')).rejects.toThrow('network down')
  })
})
