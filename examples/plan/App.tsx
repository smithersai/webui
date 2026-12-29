import { useState, type ComponentProps, type ComponentType, type ReactNode } from 'react'
import { Card, Button, Badge } from 'smithers-webui/ui'
import { signal } from 'smithers-webui/runtime'

type Status = 'waiting' | 'pending' | 'approved' | 'rejected' | 'error'
type Decision = 'approve' | 'reject'
type Labels = Record<Status, Pick<ComponentProps<typeof Badge>, 'variant' | 'children'>> &
  Record<Decision, Pick<ComponentProps<typeof Button>, 'variant' | 'children'>>
type Target = { matches(selector: string): boolean; focus(options?: FocusOptions): void }
type Change = [Status, ((row: Target | null) => void)?]

/** Accept one decision per mounted plan, reopening the controls only on failure. */
export function createDecision(send: typeof signal, set: (...next: Change) => void) {
  let locked = false
  return async (name: Decision, button?: Target & { parentElement: Target | null }) => {
    if (locked) return
    locked = true
    // Hold focus on the row while the native button is disabled.
    if (button?.matches(':focus')) button.parentElement?.focus({ preventScroll: true })
    set('pending')
    try {
      await send(name, {})
      set(name === 'approve' ? 'approved' : 'rejected')
    } catch {
      locked = false
      // The ref runs after React re-enables the buttons. Respect focus moved elsewhere.
      set('error', (row) => {
        if (row?.matches(':focus')) button?.focus({ preventScroll: true })
      })
    }
  }
}

function Review({ labels, children }: { labels: Labels; children: ReactNode }) {
  const [[state, ref], set] = useState<Change>(['waiting'])
  const [decide] = useState(() => createDecision(signal, (...next) => set(next)))
  // When tabbing to either choice, leave room below it for the live status.
  const button = (name: Decision) => (
    <Button
      className="scroll-mb-36"
      {...labels[name]}
      disabled={state !== 'waiting' && state !== 'error'}
      onClick={(e) => decide(name, e.currentTarget)}
    />
  )
  return (
    <>
      <Card>
        <article className="prose sm-document max-w-none">
          {children}
        </article>
      </Card>
      <div tabIndex={-1} ref={ref} className="flex flex-wrap gap-3 justify-center">
        {button('reject')}
        {button('approve')}
        <Badge role="status" className="basis-full justify-center text-center" {...labels[state]} />
      </div>
    </>
  )
}

type Mdx = ComponentType<{ Review: typeof Review }>

/** Render the first document and let the plan supply its own decision labels. */
export default function App({ mdx: [Plan] }: { mdx: Mdx[] }) {
  return (
    <main className="sm-document mx-auto max-w-3xl space-y-5 px-4 py-12 sm:px-6">
      {Plan ? <Plan Review={Review} /> : null}
    </main>
  )
}
