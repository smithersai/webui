import { describe, it, expect } from 'vitest'
import { initialLiveness, livenessStep, type Liveness } from './liveness.ts'

type WindowEvent = 'open' | 'close'
const run = (events: WindowEvent[]) => events.reduce<Liveness>(livenessStep, initialLiveness)

// The history characterization in Liveness.lean counts backwards, without
// clamping individual closes or carrying any state from livenessStep.
function maxSuffixBalance(events: WindowEvent[]) {
  let balance = 0
  let peak = 0
  for (let i = events.length - 1; i >= 0; i--) {
    balance += events[i] === 'open' ? 1 : -1
    peak = Math.max(peak, balance)
  }
  return peak
}

describe('livenessStep', () => {
  it('matches the suffix balances of every open/close history through length 12', () => {
    function check(events: WindowEvent[]) {
      const first = events.indexOf('open')
      const ever = first !== -1
      const closed = ever && events.some((_, i) => i >= first && maxSuffixBalance(events.slice(0, i + 1)) === 0)
      expect(run(events), events.join(' ')).toEqual({ live: maxSuffixBalance(events), ever, closed })
      if (events.length === 12) return
      check([...events, 'open'])
      check([...events, 'close'])
    }
    check([])
  })

  it('distinguishes an overlapping replacement from a gap when 256 windows disconnect', () => {
    const opens = Array<WindowEvent>(256).fill('open')
    const closes = Array<WindowEvent>(256).fill('close')
    expect(run([...opens, 'open', ...closes])).toEqual({ live: 1, ever: true, closed: false })
    expect(run([...opens, ...closes, 'open'])).toEqual({ live: 1, ever: true, closed: true })
  })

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
