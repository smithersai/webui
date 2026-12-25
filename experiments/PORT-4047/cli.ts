#!/usr/bin/env bun
import { resolveBrowserCommand } from '../../src/browser.ts'
import type { Platform } from '../../src/types.ts'
import type { Renderer } from './lib/document.ts'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const usage = `Usage:
  bun cli.ts open [--renderer react|hybrid] [--no-open]   MDX on stdin. Prints one JSON event per line until the window closes.
  bun cli.ts revise --session <file>                      MDX on stdin. Updates the open window and prints what changed.
  bun cli.ts build                                        Rebuild the page assets.`

const [command, ...rest] = process.argv.slice(2)
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
const print = (v: unknown) => console.log(JSON.stringify(v))

if (command === 'open') {
  const { startReview } = await import('./lib/server.ts')
  const renderer: Renderer = flag('--renderer') === 'hybrid' ? 'hybrid' : 'react'
  let finish!: () => void
  const finished = new Promise<void>((r) => (finish = r))
  const review = await startReview({
    source: await Bun.stdin.text(),
    renderer,
    onEvent(e) {
      print(e)
      if (e.event === 'closed') finish()
    },
  })
  const session = join(tmpdir(), `smithers-webui-${randomUUID()}.json`)
  // Only this user may read the token. `Bun.write` does not apply a mode to a new file.
  await writeFile(session, JSON.stringify({ url: review.url, token: review.agentToken }), { mode: 0o600, flag: 'wx' })
  print({ event: 'served', url: review.url, session, revision: 1, digest: review.digest() })
  if (!rest.includes('--no-open')) {
    const argv = resolveBrowserCommand({
      browser: 'chrome',
      platform: process.platform as Platform,
      url: review.url,
      windowSize: '1100x800',
    })
    try {
      Bun.spawn(argv, { stdout: 'ignore', stderr: 'ignore' }).unref()
    } catch (error) {
      print({ event: 'open_failed', error: String(error) })
    }
  }
  process.once('SIGINT', finish)
  process.once('SIGTERM', finish)
  await finished
  await review.stop()
  await Bun.file(session).delete()
  process.exit(0)
} else if (command === 'revise' && flag('--session')) {
  const { url, token } = (await Bun.file(flag('--session')!).json()) as { url: string; token: string }
  const res = await fetch(`${url}/revise`, {
    method: 'POST',
    headers: { 'x-smithers-token': token },
    body: await Bun.stdin.text(),
  })
  const text = await res.text()
  if (res.ok) console.log(text)
  else {
    print({ event: 'error', error: text })
    process.exit(1)
  }
} else if (command === 'build') {
  const { buildAssets } = await import('./lib/assets.ts')
  await buildAssets()
} else {
  console.error(usage)
  process.exit(2)
}
