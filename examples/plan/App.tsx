import { useState, type ComponentType, type ReactNode } from 'react'
import { Card, Button, Badge } from 'smithers-webui/ui'
import { signal } from 'smithers-webui/runtime'

const variants = {
  waiting: 'warn',
  pending: 'info',
  approved: 'success',
  rejected: 'neutral',
  error: 'error',
} as const

type Status = keyof typeof variants
type Decision = 'approve' | 'reject'
type Labels = Record<Status | Decision, string>

/** Accept one decision per mounted plan, reopening the controls only on failure. */
export function createDecision(send: typeof signal, update: (status: Status) => void) {
  let locked = false
  return async (choice: Decision) => {
    if (locked) return
    locked = true
    update('pending')
    try {
      await send(choice, {})
      update(choice === 'approve' ? 'approved' : 'rejected')
    } catch {
      locked = false
      update('error')
    }
  }
}

function Review({ labels, children }: { labels: Labels; children: ReactNode }) {
  const [status, setStatus] = useState<Status>('waiting')
  const [decide] = useState(() => createDecision(signal, setStatus))
  const disabled = status !== 'waiting' && status !== 'error'
  return (
    <>
      <Card>
        <article className="prose sm-document max-w-none">
          {children}
        </article>
      </Card>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Badge role="status" className="mr-auto" variant={variants[status]}>{labels[status]}</Badge>
        <Button variant="secondary" disabled={disabled} onClick={() => decide('reject')}>
          {labels.reject}
        </Button>
        <Button disabled={disabled} onClick={() => decide('approve')}>{labels.approve}</Button>
      </div>
    </>
  )
}

type Mdx = ComponentType<{ Review: typeof Review }>

/** Render the first document and let the plan supply its own decision labels. */
export default function App({ mdx }: { mdx: Mdx[] }) {
  const Plan = mdx[0]
  return (
    <main className="sm-document mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6 sm:py-12">
      {Plan ? <Plan Review={Review} /> : null}
    </main>
  )
}
