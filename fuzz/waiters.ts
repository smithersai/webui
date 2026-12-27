import { createSignalQueue } from '../src/signals.ts'
import { createRng } from './prng.ts'

function observer(cap: number) {
  const queue = createSignalQueue(cap)
  const pending = new Set<number>()
  const resolved: number[] = []
  const ops: string[] = []
  const snapshots: string[] = []
  let nextId = 0

  function apply(op: string) {
    if (op === 'w') {
      const id = nextId++
      pending.add(id)
      // Never await a queue promise. A missed wake must produce a mismatch
      // rather than prevent the next checkpoint from running.
      void queue.wait().then(
        () => {
          pending.delete(id)
          resolved.push(id)
        },
        () => resolved.push(-1),
      )
    } else if (op === 'p') {
      const value = ops.length
      queue.push({ name: String(value), payload: value })
      ops.push(String(value))
      return
    } else if (op === 's') queue.shift()
    else if (op === 'd') queue.drain()
    else throw new Error(`Unexpected waiter operation ${op}`)
    ops.push(op)
  }

  function checkpoint() {
    ops.push('c')
    snapshots.push(`${queue.size()}/${queue.dropped()}[${resolved.join(' ')}][${[...pending].join(' ')}]`)
  }

  return { apply, checkpoint, result: () => ({ query: `P ${cap} ${ops.join(' ')}`, want: snapshots.join(';') }) }
}

// Lowercase acts on queue A, uppercase on B. Each string is one synchronous
// turn. Project both queues at every checkpoint, including the inactive one.
async function schedule(a: number, b: number, turns: string[], label: string) {
  const left = observer(a)
  const right = observer(b)
  const replay = `${label}, capacities ${a}/${b}, turns ${turns.join(' ')}`
  try {
    for (const turn of turns) {
      for (const code of turn) {
        const op = code.toLowerCase()
        const target = code === op ? left : right
        target.apply(op)
      }
      await Promise.resolve()
      left.checkpoint()
      right.checkpoint()
    }
  } catch (cause) {
    throw new Error(replay, { cause })
  }
  return [left, right].map((queue) => ({ target: 'signalWaiters', replay, ...queue.result() }))
}

/** Generate paired traces for the Lean waiter oracle, independently of the other fuzz targets. */
export async function waiterCases(seed: number, count: number) {
  const cases = [
    // The push settles both promises before drain. Observe callbacks at the checkpoint.
    ...await schedule(1, 2, ['wwW', 'pd', 'w', 'PW', 'psw', 'p', 'D'], 'rearm'),
    // A zero-capacity queue must never notify, even as the other queue fills.
    ...await schedule(0, 1, ['wWw', 'p', 'PPW', 'spD', 'W', 'dP'], 'refusal'),
  ]
  for (let i = 0; i < count; i++) {
    const current = (seed + i) >>> 0
    const r = createRng(current)
    const a = r.int(5)
    const b = r.int(5)
    const turns = Array.from({ length: 4 + r.int(9) }, () =>
      Array.from({ length: 1 + r.int(6) }, () => r.pick(['w', 'w', 'p', 's', 'd', 'W', 'W', 'P', 'S', 'D'])).join(''),
    )
    cases.push(...await schedule(a, b, turns, `bun fuzz/differential.ts --iterations 1 --seed ${current}`))
  }
  return cases
}
