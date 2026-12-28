/** Grow the benchmark to 64 KiB by repeating only the Markdown under the single MDX layout. */
export function expandPlan(plan: string): string {
  const start = plan.search(/^# Refactor plan$/m)
  if (start < 0) throw new Error('Missing plan heading in the MDX benchmark fixture')
  const body = plan.slice(start)
  let largeMdx = plan.slice(0, start)
  for (let i = 0; Buffer.byteLength(largeMdx) < 64 * 1024; i++)
    largeMdx += `${body.replace('# Refactor plan', `# Refactor plan ${i}`)}\n\n`
  return largeMdx
}
