import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const rootSkillPath = resolve(root, 'SKILL.md')
const nestedSkillPath = resolve(root, 'skills', 'smithers-webui', 'SKILL.md')
const pkgPath = resolve(root, 'package.json')

type Frontmatter = Record<string, string>

function parseFrontmatter(content: string): Frontmatter {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match?.[1]) throw new Error('Missing YAML frontmatter block')
  const entries: Frontmatter = {}
  for (const rawLine of match[1].split(/\r?\n/)) {
    if (!rawLine.trim()) continue
    if (rawLine.startsWith('\t')) throw new Error(`Tab indentation in frontmatter: ${rawLine}`)
    const sep = rawLine.indexOf(':')
    if (sep <= 0) throw new Error(`Invalid frontmatter line: ${rawLine}`)
    const key = rawLine.slice(0, sep).trim()
    const val = rawLine.slice(sep + 1).trim()
    if (!/^[a-z0-9_-]+$/i.test(key)) throw new Error(`Invalid frontmatter key: ${key}`)
    if (key in entries) throw new Error(`Duplicate frontmatter key: ${key}`)
    if (!val) throw new Error(`Empty frontmatter value for key: ${key}`)
    entries[key] = val
  }
  return entries
}

describe('skill discovery files', () => {
  it('keeps skills/smithers-webui/SKILL.md in sync with root SKILL.md', () => {
    const rootSkill = readFileSync(rootSkillPath, 'utf8')
    const nestedSkill = readFileSync(nestedSkillPath, 'utf8')
    expect(nestedSkill).toBe(rootSkill)
  })

  it('has valid YAML frontmatter with required skill metadata', () => {
    const skill = readFileSync(nestedSkillPath, 'utf8')
    const fm = parseFrontmatter(skill)
    expect(fm.name).toBe('smithers-webui')
    expect(fm.command).toBe('smithers-webui')
    expect(fm.description).toBeTruthy()
    expect(fm.description!.length).toBeGreaterThan(20)
  })

  it('includes skills/ and SKILL.md in package.json files', () => {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { files?: string[] }
    expect(pkg.files).toContain('SKILL.md')
    expect(pkg.files?.some((f) => f === 'skills' || f === 'skills/')).toBe(true)
  })
})
