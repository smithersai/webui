import { createReview, type BlockState, type Note } from './review.ts'

type State = {
  n: number
  digest: string
  whole: boolean
  module: string | null
  blocks: (BlockState & { html?: string })[]
  notes: Note[]
  css?: string
}

const token = document.querySelector<HTMLMetaElement>('meta[name="smithers-token"]')!.content
const list = document.getElementById('sw-doc')!
const warning = document.getElementById('sw-warning')!
let state = JSON.parse(document.getElementById('sw-state')!.textContent!) as State

const storageKey = 'sw:' + token
const SETTLE_MS = 700

async function post(path: string, body: unknown): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-smithers-token': token },
    body: JSON.stringify(body),
  })
  if (res.ok) return
  if (res.status === 409) throw new Error('stale')
  throw new Error(`HTTP ${res.status}`)
}

const review = createReview({
  sendNote: (block, text) =>
    post('/note', { block, text, about: review.label(document.getElementById(block)!), revision: state.n }),
})

function warn(text: string) {
  warning.textContent = text
  warning.hidden = text === ''
}

/** Send an answer, bound to the revision on screen. The server refuses it when a newer one exists. */
async function signal(name: string, payload?: unknown): Promise<void> {
  if (review.age() < SETTLE_MS) {
    warn('The page changed just before your click, so nothing was sent. Check the change, then answer again.')
    throw new Error('page changed under the click')
  }
  try {
    await post('/signal', { name, payload, digest: state.digest, unseenChanges: review.unseen().length })
    warn('')
  } catch (error) {
    warn(
      (error as Error).message === 'stale'
        ? 'A newer revision arrived, so your answer was not sent. Check the change, then answer again.'
        : 'Your answer was not sent because the agent is not reachable.',
    )
    throw error
  }
}
;(window as unknown as { __smithers_signal__: typeof signal }).__smithers_signal__ = signal

list.addEventListener('click', async (e) => {
  const button = (e.target as Element).closest?.<HTMLElement>('[data-signal]')
  if (!button) return
  const { name, payload } = JSON.parse(button.dataset.signal!) as { name: string; payload?: unknown }
  await signal(name, payload).catch(() => {})
})

let broken = ''
let react: Promise<{ draw: (url: string | null, whole: boolean, ids: string[]) => Promise<void> }> | undefined
async function drawReact(s: State) {
  if (!s.module && !react) return
  react ??= import('/react.js' as string)
  await (await react).draw(s.module, s.whole, s.blocks.map((b) => b.id))
}

function drawHtml(s: State): string[] {
  const touched: string[] = []
  let at: Element | null = list.firstElementChild
  const keep = new Set(s.blocks.map((b) => b.id))
  while (at && !keep.has(at.id)) at = at.nextElementSibling
  for (const b of s.blocks) {
    let section = document.getElementById(b.id)
    if (!section) {
      section = document.createElement('section')
      section.id = b.id
      section.className = 'sw-block'
      section.innerHTML = '<div class="sw-content"></div><aside class="sw-tools"></aside>'
      touched.push(b.id)
    }
    if (b.html !== undefined) {
      const slot = section.firstElementChild!
      slot.innerHTML = b.html
      touched.push(b.id)
    }
    if (section === at) {
      do at = at.nextElementSibling
      while (at && !keep.has(at.id))
    } else list.insertBefore(section, at)
  }
  for (const el of [...list.children]) if (!keep.has(el.id)) el.remove()
  return touched
}

async function show(s: State) {
  if (s.n > state.n) {
    // The two layouts share no page structure. A reload keeps notes, drafts, marks and scroll.
    if (s.whole !== state.whole) return location.reload()
    if (s.css !== undefined) document.getElementById('sw-extra')!.textContent = s.css
    // Fetch the script first, so the page never sits half updated.
    if (s.module) {
      await (react ??= import('/react.js' as string))
      await import(s.module)
    }
    const cleared = review.before(s.blocks, state.n)
    const touched = s.whole ? s.blocks.map((b) => b.id) : drawHtml(s)
    await drawReact(s)
    review.after(s.n, [...cleared, ...touched], s.notes, true)
  } else review.after(s.n, [], s.notes, false)
  state = s
}

let queue = Promise.resolve()
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/live?t=${token}&n=${state.n}`)
  ws.onmessage = (e) => {
    const s = JSON.parse(e.data as string) as State
    queue = queue.then(() => show(s)).catch((error) => {
      console.error(error)
      warn('A newer revision could not be displayed. Reload the page to see it.')
    })
  }
  ws.onopen = () => warn(broken)
  ws.onclose = () => {
    warn('Disconnected from the agent. You can keep reading. Answers cannot be sent.')
    setTimeout(connect, 500)
  }
  addEventListener('pagehide', () => {
    ws.onclose = null
    ws.close()
  })
}

addEventListener('pagehide', () => sessionStorage.setItem(storageKey, JSON.stringify(review.save())))

await drawReact(state).catch((error) => {
  console.error(error)
  broken = 'Part of this page could not be displayed.'
})
warn(broken)
const saved = sessionStorage.getItem(storageKey)
if (saved) review.restore(state.blocks, JSON.parse(saved))
review.after(state.n, state.blocks.map((b) => b.id), state.notes, false)
document.documentElement.dataset.ready = ''
connect()
