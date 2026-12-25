/** A small seeded generator, so every run tests the same documents. */
export function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const vocabulary =
  'session store login cache region deploy flag batch query index latency window owner check rollback cost phase limit retry queue worker schema table row write read'.split(' ')

/** Generate MDX from the constructs agents use, `count` blocks long. */
export function randomDocument(next: () => number, count: number): string {
  const pick = <T,>(xs: T[]) => xs[Math.floor(next() * xs.length)]!
  const phrase = (n = 3 + Math.floor(next() * 9)) => Array.from({ length: n }, () => pick(vocabulary)).join(' ')
  const inline = () =>
    pick([phrase, () => `${phrase(3)} \`a < ${phrase(1)}\` ${phrase(2)}`, () => `**${phrase(2)}** and *${phrase(1)}*`,
      () => `[${phrase(2)}](https://example.com/${phrase(1)})`, () => `${phrase(2)} <Badge variant="warn">${phrase(1)}</Badge>`])()
  const makers = [
    () => `${'#'.repeat(1 + Math.floor(next() * 4))} ${phrase()}`,
    () => `${inline()}\n${inline()}`,
    () => `- ${inline()}\n- ${inline()}\n  - ${phrase()}`,
    () => `1. ${inline()}\n\n   ${phrase()}\n\n2. ${inline()}`,
    () => `| a | b |\n| - | -: |\n${Array.from({ length: 1 + Math.floor(next() * 4) }, () => `| ${inline()} | ${phrase(1)} |`).join('\n')}`,
    () => `\`\`\`ts\nconst x: Array<${phrase(1)}> = {}\n\n# ${phrase()}\n\`\`\``,
    () => `<Card>\n  ## ${phrase()}\n\n  ${inline()}\n\n  - ${phrase()}\n</Card>`,
    () => `> ${phrase()}\n> ${phrase()}`,
    () => '---',
  ]
  return `import { Badge, Card } from 'smithers-webui/ui'\n\n${Array.from({ length: count }, () => pick(makers)()).join('\n\n')}\n`
}
