import { describe, it, expect } from 'vitest'
import { initialLiveness, livenessStep, type Liveness } from './liveness.ts'

const run = (events: ('open' | 'close')[]) => events.reduce<Liveness>(livenessStep, initialLiveness)

describe('livenessStep', () => {
  it('starts idle', () => {
    expect(initialLiveness).toEqual({ live: 0, ever: false, closed: false })
  })

  it('closes after the only window disconnects', () => {
    expect(run(['open'])).toEqual({ live: 1, ever: true, closed: false })
    expect(run(['open', 'close'])).toEqual({ live: 0, ever: true, closed: true })
  })

  it('stays open while any window remains', () => {
    expect(run(['open', 'open', 'close'])).toEqual({ live: 1, ever: true, closed: false })
    expect(run(['open', 'open', 'close', 'close'])).toEqual({ live: 0, ever: true, closed: true })
  })

  it('ignores a close before any open', () => {
    expect(run(['close'])).toEqual({ live: 0, ever: false, closed: false })
    expect(run(['close', 'close', 'open'])).toEqual({ live: 1, ever: true, closed: false })
  })

  it('keeps closed latched across later connections', () => {
    expect(run(['open', 'close', 'open'])).toEqual({ live: 1, ever: true, closed: true })
  })

  it('does not mutate its input', () => {
    const s = { live: 1, ever: true, closed: false }
    livenessStep(s, 'close')
    expect(s).toEqual({ live: 1, ever: true, closed: false })
  })
})
