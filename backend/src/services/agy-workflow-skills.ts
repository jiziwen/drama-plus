import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type AgySkillCategory = 'novel' | 'storyboard' | 'custody'

export interface AgyWorkflowSkill {
  id: string
  category: AgySkillCategory
  name: string
  description: string
  skillMdPath: string
  sourceDir: string
  relDir: string
  scripts: string[]
  references: string[]
  updatedAt: string
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '../../..')
export const PROJECT_SKILLS_ROOT = path.join(REPO_ROOT, '.agents', 'skills')

export function isValidSkillCategory(value: unknown): value is AgySkillCategory {
  return value === 'novel' || value === 'storyboard' || value === 'custody'
}

interface ParsedFrontmatter {
  name?: string
  description?: string
  category?: string
  stage?: string
  heading?: string
}

function parseSkillMarkdownMeta(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, '\n')
  const meta: ParsedFrontmatter = {}

  let body = normalized
  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---\n', 4)
    if (endIdx > 0) {
      const fmBlock = normalized.slice(4, endIdx)
      body = normalized.slice(endIdx + 5)
      const lines = fmBlock.split('\n')
      let i = 0
      while (i < lines.length) {
        const line = lines[i]!
        const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line)
        if (!m) {
          i++
          continue
        }
        const key = m[1]!.toLowerCase()
        let val = m[2]!.trim()
        if (val === '>' || val === '>-' || val === '|' || val === '|-') {
          const collected: string[] = []
          i++
          while (i < lines.length && (/^\s+/u.test(lines[i]!) || lines[i]!.trim() === '')) {
            collected.push(lines[i]!.trim())
            i++
          }
          val = collected.filter(Boolean).join(' ')
        } else {
          val = val.replace(/^['"]|['"]$/gu, '')
          i++
        }
        if (key === 'name') meta.name = val
        else if (key === 'description') meta.description = val
        else if (key === 'category') meta.category = val.toLowerCase()
        else if (key === 'stage') meta.stage = val.toLowerCase()
      }
    }
  }

  const h1 = /^#\s+(.+)$/mu.exec(body)
  if (h1) meta.heading = h1[1]!.trim()
  return meta
}

function classifyProjectSkill(dirName: string, meta: ParsedFrontmatter): AgySkillCategory | null {
  const explicit = meta.category || meta.stage
  if (explicit === 'novel' || explicit === 'novel-to-script') return 'novel'
  if (explicit === 'storyboard' || explicit === 'script-to-storyboard') return 'storyboard'
  if (explicit === 'custody' || explicit === 'video-gen-custody') return 'custody'

  const haystack = `${dirName} ${meta.name ?? ''} ${meta.heading ?? ''} ${meta.description ?? ''}`
  if (/video-gen-custody|custody|视频托管|分镜视频托管|托管\s*SOP/iu.test(haystack)) return 'custody'
  if (/storyboard|分镜|fengzi/iu.test(haystack)) return 'storyboard'
  if (/novel-to-|小说转|标准剧本|标准资产剧本/iu.test(haystack)) return 'novel'
  return null
}

function listFilesInSubdir(skillDir: string, sub: string): string[] {
  const target = path.join(skillDir, sub)
  if (!fs.existsSync(target)) return []
  try {
    return fs.readdirSync(target, { withFileTypes: true })
      .filter(d => d.isFile() && !d.name.startsWith('.'))
      .map(d => d.name)
      .sort()
  } catch {
    return []
  }
}

function scanProjectSkills(): AgyWorkflowSkill[] {
  if (!fs.existsSync(PROJECT_SKILLS_ROOT)) return []
  const entries = fs.readdirSync(PROJECT_SKILLS_ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))

  const skills: AgyWorkflowSkill[] = []
  for (const entry of entries) {
    const sourceDir = path.join(PROJECT_SKILLS_ROOT, entry.name)
    const skillMdPath = path.join(sourceDir, 'SKILL.md')
    if (!fs.existsSync(skillMdPath)) continue

    try {
      const raw = fs.readFileSync(skillMdPath, 'utf8')
      const stat = fs.statSync(skillMdPath)
      const meta = parseSkillMarkdownMeta(raw)
      const category = classifyProjectSkill(entry.name, meta)
      if (!category) continue

      const id = entry.name
      const displayName = meta.heading || meta.name || entry.name
      skills.push({
        id,
        category,
        name: displayName,
        description: meta.description || `项目 Skill（.agents/skills/${entry.name}）`,
        skillMdPath,
        sourceDir,
        relDir: `.agents/skills/${entry.name}`,
        scripts: listFilesInSubdir(sourceDir, 'scripts'),
        references: listFilesInSubdir(sourceDir, 'references'),
        updatedAt: stat.mtime.toISOString(),
      })
    } catch {
      // skip unreadable skill directory
    }
  }
  return skills
}

export function listAgyWorkflowSkills(category?: AgySkillCategory): AgyWorkflowSkill[] {
  const all = scanProjectSkills()
  return category ? all.filter(s => s.category === category) : all
}

export function getAgyWorkflowSkill(category: AgySkillCategory, id?: string): AgyWorkflowSkill {
  const list = listAgyWorkflowSkills(category)
  if (id) {
    const found = list.find(s => s.id === id)
    if (found) return found
  }
  if (list.length === 0) {
    throw new Error(`项目 .agents/skills/ 中未找到属于「${category}」阶段的可用 Skill`)
  }
  return list[0]!
}
