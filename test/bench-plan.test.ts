import { expect, it } from 'vitest'
import { expandPlan } from '../bench/plan.ts'
import { compileMdx } from '../src/bundle.ts'

const plan = await Bun.file(new URL('../examples/plan/plan.mdx', import.meta.url)).text()

it('reproduces the duplicate MDX layout when the whole plan is repeated', async () => {
  await expect(compileMdx(`${plan}\n\n${plan}`)).rejects.toMatchObject({ ruleId: 'duplicate-layout' })
})

it('compiles at least 64 KiB of plan content with one layout and numbered sections', async () => {
  const large = expandPlan(plan)
  expect(Buffer.byteLength(large)).toBeGreaterThanOrEqual(64 * 1024)
  expect(large.match(/^export default /gm)).toHaveLength(1)
  expect(large).toContain('# Refactor plan 0')
  expect(large).toContain('# Refactor plan 1')
  await expect(compileMdx(large)).resolves.toContain('export default')
})

it('fails clearly if a plan edit removes the benchmark heading', () => {
  expect(() => expandPlan('# A different heading')).toThrow('Missing plan heading')
})
