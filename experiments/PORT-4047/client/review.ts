/** The review layer: change marks, notes, reading position. It works on block elements, whoever drew them. */

export type Note = { block: string; text: string; revision: number; about: string }
export type BlockState = { id: string; born: number; since: number }
type Mark = 'changed' | 'added'

const SEEN_MS = 600

const find = (id: string) => document.getElementById(id)
const content = (section: Element) => section.querySelector<HTMLElement>(':scope > .sw-content')!
const label = (section: Element) => (content(section).textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)

function element<K extends keyof HTMLElementTagNameMap>(name: K, className: string, text = '') {
  const el = document.createElement(name)
  el.className = className
  el.textContent = text
  return el
}

export function createReview(options: { sendNote: (block: string, text: string) => Promise<void> }) {
  const list = document.getElementById('sw-doc')!
  const bar = document.getElementById('sw-bar')!
  const status = document.getElementById('sw-status')!
  const next = document.getElementById('sw-next') as HTMLButtonElement
  const orphans = document.getElementById('sw-orphans')!

  const marks = new Map<string, Mark>()
  const seen = new Set<string>()
  const before = new Map<string, HTMLElement>()
  /** The previous version each block currently offers, so an open one stays open. */
  const shown = new Map<string, HTMLElement>()
  let notes: Note[] = []
  let revision = 1
  let anchor: { id: string; top: number } | undefined
  let appliedAt = -Infinity

  // A change counts as seen after it has been readable on screen for a moment.
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const id = e.target.id
        const readable = e.intersectionRatio >= 0.5 || e.intersectionRect.height >= innerHeight * 0.4
        if (readable && marks.has(id) && !timers.has(id)) timers.set(id, setTimeout(() => markSeen(id), SEEN_MS))
        if (!readable) {
          clearTimeout(timers.get(id))
          timers.delete(id)
        }
      }
    },
    { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
  )

  function markSeen(id: string) {
    timers.delete(id)
    if (document.visibilityState !== 'visible' || !marks.has(id)) return
    seen.add(id)
    say()
  }

  const unseen = () => [...marks.keys()].filter((id) => !seen.has(id) && find(id))

  function say(announce = false) {
    const total = marks.size
    const left = unseen().length
    bar.hidden = revision === 1
    next.hidden = total === 0
    const count = `${total} ${total === 1 ? 'change' : 'changes'}`
    const progress = total === 0 ? 'No visible changes' : left === 0 ? `${count}, all viewed` : `${count}, ${left} not viewed`
    const text = `Revision ${revision}. ${progress}.`
    if (announce || status.textContent !== text) status.textContent = text
  }

  function tools(section: HTMLElement) {
    const aside = section.querySelector<HTMLElement>(':scope > .sw-tools')
    if (!aside) return
    const id = section.id
    let add = aside.querySelector<HTMLButtonElement>(':scope > .sw-add')
    if (!add) {
      add = element('button', 'sw-add', 'Add note')
      add.type = 'button'
      aside.append(add)
    }
    add.setAttribute('aria-label', `Add note to: ${label(section)}`)
    const mark = marks.get(id)
    aside.querySelector('.sw-mark')?.remove()
    if (mark) aside.prepend(element('span', 'sw-mark', mark === 'added' ? 'New' : 'Changed'))
    section.dataset.mark = mark ?? ''
    const old = mark === 'changed' ? before.get(id) : undefined
    if (shown.get(id) !== old) aside.querySelector('.sw-previous')?.remove()
    if (old && shown.get(id) !== old) {
      const details = element('details', 'sw-previous')
      const copy = old.cloneNode(true) as HTMLElement
      copy.inert = true
      details.append(element('summary', '', 'Previous version'), copy)
      aside.append(details)
    }
    if (old) shown.set(id, old)
    else shown.delete(id)
    const mine = notes.filter((n) => n.block === id)
    aside.querySelector('.sw-notes')?.remove()
    if (mine.length > 0) aside.append(noteList(mine))
  }

  function noteList(mine: Note[]) {
    const ul = element('ul', 'sw-notes')
    for (const n of mine) {
      const li = element('li', '', n.text)
      if (n.revision !== revision) li.append(element('small', '', ` Written on revision ${n.revision}`))
      ul.append(li)
    }
    return ul
  }

  /** Mark the table rows and list items whose text is new, so one edited cell is easy to find. */
  function markRows(section: HTMLElement) {
    const old = before.get(section.id)
    for (const el of content(section).querySelectorAll('[data-new]')) el.removeAttribute('data-new')
    if (!old || marks.get(section.id) !== 'changed') return
    const rows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('tbody tr, li')]
    // The two ways of drawing a block differ in the white space between cells.
    const text = (r: HTMLElement) => (r.textContent ?? '').replace(/\s+/g, '')
    const known = new Set(rows(old).map(text))
    if (known.size > 0) for (const row of rows(content(section))) if (!known.has(text(row))) row.dataset.new = ''
  }

  function openForm(section: HTMLElement, text = '') {
    const aside = section.querySelector<HTMLElement>(':scope > .sw-tools')!
    const open = aside.querySelector<HTMLTextAreaElement>('textarea')
    if (open) return open.focus()
    const form = element('form', 'sw-form')
    const box = element('textarea', '')
    box.setAttribute('aria-label', `Note on: ${label(section)}`)
    box.value = text
    const send = element('button', 'sw-button sw-button-secondary', 'Send note')
    const problem = element('p', 'sw-problem')
    problem.setAttribute('role', 'alert')
    form.append(box, send, problem)
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const value = box.value.trim()
      if (!value) return
      send.disabled = true
      try {
        await options.sendNote(section.id, value)
        form.remove()
        aside.querySelector<HTMLButtonElement>('.sw-add')!.focus()
      } catch {
        send.disabled = false
        problem.textContent = 'Not sent. Your text is still here. Try again.'
      }
    })
    aside.append(form)
    if (!text) box.focus()
  }

  list.addEventListener('click', (e) => {
    const add = (e.target as Element).closest?.('.sw-add')
    if (add) openForm(add.closest<HTMLElement>('.sw-block')!)
  })
  next.addEventListener('click', () => {
    const ids = unseen().length > 0 ? unseen() : [...marks.keys()].filter(find)
    const inOrder = ids.map((id) => find(id)!).sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1))
    const target = inOrder[0]
    if (!target) return
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center' })
  })

  function drawNotes() {
    const lost = notes.filter((n) => !find(n.block))
    orphans.replaceChildren()
    orphans.hidden = lost.length === 0
    if (lost.length > 0) {
      orphans.append(element('h2', '', 'Notes on removed parts'), noteList(lost))
      for (const [i, li] of [...orphans.querySelectorAll('li')].entries())
        li.append(element('small', '', `. It was about: ${lost[i]!.about}`))
    }
  }

  return {
    label,
    unseen,
    /** Milliseconds since the page last changed under the reader. */
    age: () => performance.now() - appliedAt,

    /** Call before a newer revision is drawn. `from` is the revision the reader has now, however many they missed. */
    before(blocks: BlockState[], from: number) {
      for (const id of seen) {
        marks.delete(id)
        before.delete(id)
      }
      const cleared = [...seen]
      seen.clear()
      for (const b of blocks) {
        if (b.since <= from) continue
        const status = b.born > from ? 'added' : 'changed'
        const el = find(b.id)
        if (status === 'changed' && el && !before.has(b.id) && marks.get(b.id) !== 'added')
          before.set(b.id, content(el).cloneNode(true) as HTMLElement)
        if (!marks.has(b.id)) marks.set(b.id, status)
      }
      const top = [...list.querySelectorAll<HTMLElement>('.sw-block')].find((s) => s.getBoundingClientRect().bottom > 0)
      const kept = new Set(blocks.map((b) => b.id))
      anchor = undefined
      for (let el: Element | null | undefined = top; el; el = el.nextElementSibling)
        if (kept.has(el.id)) {
          anchor = { id: el.id, top: el.getBoundingClientRect().top }
          break
        }
      return cleared
    },

    /** Call once the new revision is in the page. */
    after(n: number, touched: Iterable<string>, allNotes: Note[], announce: boolean) {
      revision = n
      notes = allNotes
      for (const id of [...marks.keys()]) if (!find(id)) marks.delete(id)
      const ids = new Set([...touched, ...marks.keys(), ...notes.map((note) => note.block)])
      for (const id of ids) {
        const section = find(id)
        if (!section) continue
        tools(section)
        markRows(section)
        observer.unobserve(section)
        if (marks.has(id)) observer.observe(section)
      }
      drawNotes()
      const el = anchor && window.scrollY > 0 ? find(anchor.id) : null
      if (el) window.scrollBy({ top: el.getBoundingClientRect().top - anchor!.top, behavior: 'instant' })
      if (announce) appliedAt = performance.now()
      say(announce)
    },

    /** What a reload would lose. */
    save: () => ({
      n: revision,
      marks: [...marks],
      seen: [...seen],
      scroll: scrollY,
      drafts: [...document.querySelectorAll<HTMLTextAreaElement>('.sw-form textarea')].map((t) => [
        t.closest('.sw-block')!.id,
        t.value,
      ]),
    }),

    restore(blocks: BlockState[], saved: { n: number; marks: [string, Mark][]; seen: string[]; scroll: number; drafts: [string, string][] }) {
      for (const [id, mark] of saved.marks) if (find(id)) marks.set(id, mark)
      for (const id of saved.seen) if (marks.has(id)) seen.add(id)
      // Revisions that arrived during the reload. Their previous text is gone, so they only get a mark.
      for (const b of blocks)
        if (b.since > saved.n) {
          marks.set(b.id, b.born > saved.n ? 'added' : 'changed')
          seen.delete(b.id)
        }
      for (const [id, text] of saved.drafts) if (text && find(id)) openForm(find(id)!, text)
      requestAnimationFrame(() => scrollTo({ top: saved.scroll, behavior: 'instant' }))
    },
  }
}
