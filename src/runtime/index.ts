/**
 * Send a structured event from the rendered browser page back to the agent.
 *
 * On the server side, this surfaces as a `signal` event in the `render` event stream.
 * With `--format jsonl` that is one line:
 *   `{"type":"chunk","data":{"event":"signal","name":<name>,"payload":<payload>}}`
 *
 * Use it for approval flows, multi-option pickers, form submissions — any
 * point where the agent should resume reasoning based on a user choice.
 *
 * The page does not load this file: it loads `SW_RUNTIME_MODULE` in `src/shell.ts`,
 * a plain-JS copy. Change both together; `index.test.ts` runs the same cases on each.
 *
 * @example
 * ```tsx
 * import { signal } from 'smithers-webui/runtime'
 * <button onClick={() => signal('approve', { plan: 'A' })}>Approve plan A</button>
 * ```
 */
export async function signal(name: string, payload?: unknown): Promise<void> {
  const w = globalThis as unknown as { __smithers_signal__?: (n: string, p: unknown) => Promise<unknown> }
  if (typeof w.__smithers_signal__ !== 'function') {
    throw new Error('signal() called outside the smithers-webui runtime')
  }
  await w.__smithers_signal__(name, payload)
}
