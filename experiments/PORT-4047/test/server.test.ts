import { startReview, type ReviewEvent } from '../lib/server.ts'

type Review = Awaited<ReturnType<typeof startReview>>
const open: Review[] = []
afterEach(async () => {
  for (const r of open.splice(0)) await r.stop()
})

async function start(source = '# One\n\nText.\n') {
  const events: ReviewEvent[] = []
  const review = await startReview({ source, renderer: 'hybrid', onEvent: (e) => events.push(e) })
  open.push(review)
  const post = (path: string, body: unknown, token = review.pageToken, headers: Record<string, string> = {}) =>
    fetch(review.url + path, {
      method: 'POST',
      headers: { 'x-smithers-token': token, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  return { review, events, post }
}

test('an answer to the revision on screen reaches the agent with that revision’s digest', async () => {
  const { review, events, post } = await start()
  const digest = review.digest()
  expect((await post('/signal', { name: 'approve', payload: { a: 1 }, digest, unseenChanges: 0 })).status).toBe(200)
  expect(events).toEqual([{ event: 'signal', name: 'approve', payload: { a: 1 }, revision: 1, digest, unseenChanges: 0 }])
  expect(digest).toBe(new Bun.CryptoHasher('sha256').update('# One\n\nText.\n').digest('hex'))
})

test('an answer to an older revision is refused and never reported as an approval', async () => {
  const { review, events, post } = await start()
  const old = review.digest()
  await review.revise('# One\n\nOther text.\n')
  expect((await post('/signal', { name: 'approve', digest: old })).status).toBe(409)
  expect((await post('/signal', { name: 'approve' })).status).toBe(409)
  expect(events.map((e) => e.event)).toEqual(['stale_signal', 'stale_signal'])
})

test('the page cannot revise, the agent token cannot answer, and foreign origins can do neither', async () => {
  const { review, events, post } = await start()
  expect((await post('/revise', '# X', review.pageToken)).status).toBe(403)
  expect((await post('/revise', '# X', '')).status).toBe(403)
  expect((await post('/signal', { name: 'approve', digest: review.digest() }, review.agentToken)).status).toBe(403)
  const foreign = { origin: 'http://example.com' }
  expect((await post('/note', { block: 'b1', text: 'x' }, review.pageToken, foreign)).status).toBe(403)
  expect((await post('/revise', '# X', review.agentToken, foreign)).status).toBe(403)
  expect((await fetch(review.url, { headers: { host: 'example.com' } })).status).toBe(403)
  expect(await (await fetch(review.url)).text()).not.toContain(review.agentToken)
  expect(events).toEqual([])
})

test('revisions sent at once apply in order', async () => {
  const { review } = await start()
  const receipts = await Promise.all(Array.from({ length: 20 }, (_, i) => review.revise(`# One\n\nText ${i}.\n`)))
  expect(receipts.map((r) => r.revision)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2))
  expect(review.latest().blocks[1]!.src).toBe('Text 19.')
})

test('a revision that cannot be compiled leaves the current one in place', async () => {
  const { review, post } = await start()
  const res = await post('/revise', 'export const a = (\n\n<b>{a}</b>\n', review.agentToken)
  const after = review.latest()
  expect([200, 422]).toContain(res.status)
  if (res.status === 422) expect(after.n).toBe(1)
  expect((await post('/revise', '   ', review.agentToken)).status).toBe(422)
  expect(await (await fetch(review.url)).text()).toContain('</main>')
})

test('a reload keeps the session, and closing the page ends it', async () => {
  const { review, events } = await start()
  const connect = () => new WebSocket(`${review.url.replace('http', 'ws')}/live?t=${review.pageToken}&n=1`)
  const opened = (ws: WebSocket) => new Promise((r) => (ws.onopen = r))
  const first = connect()
  await opened(first)
  first.close()
  await Bun.sleep(300)
  const second = connect()
  await opened(second)
  await Bun.sleep(1700)
  expect(events).toEqual([])
  second.close()
  await Bun.sleep(1800)
  expect(events).toEqual([{ event: 'closed', reason: 'window' }])
})

test('the title and state cannot break out of their elements', async () => {
  const { review } = await start('# </title><script>x</script>\n\ntext\n')
  const html = await (await fetch(review.url)).text()
  expect(html).not.toContain('<script>x')
})
