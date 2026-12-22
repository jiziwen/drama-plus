import fs from 'node:fs/promises'
import path from 'node:path'

export type DramaSkillStage = 'novel' | 'assets' | 'storyboard'

export const DRAMA_SKILL_STAGES: readonly DramaSkillStage[] = ['novel', 'assets', 'storyboard']

export const STAGE_DIR_MAP: Record<DramaSkillStage, string> = {
  novel: '01-script',
  assets: '02-assets',
  storyboard: '03-storyboard',
}

export interface DramaSkillRule {
  text: string
  enabled: boolean
  fromChat: boolean
}

export interface DramaSkillBackupPayload {
  savedAt: string
  files: Record<string, string | null>
}

export class DramaSkillError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'DramaSkillError'
    this.status = status
  }
}

export function isDramaSkillStage(value: unknown): value is DramaSkillStage {
  return value === 'novel' || value === 'assets' || value === 'storyboard'
}

const CHAT_PREFIX_RE = /^\[Agy\s*对话沉淀\]\s*/iu
const TUNING_HEADER = '# 实战调优规则（最高优先级 · 与小李短剧面板双向同步）'

export interface TuningFileParsed {
  title?: string
  summary?: string
  rules: DramaSkillRule[]
}

export function parseTuningFile(markdown: string): TuningFileParsed {
  let frontmatter = ''
  let body = markdown
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u)
  if (fmMatch) {
    frontmatter = fmMatch[1]!
    body = markdown.slice(fmMatch[0].length)
  }
  const readFm = (key: string) => {
    const m = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'mu'))
    return m ? stripQuotes(m[1]!) : undefined
  }
  return {
    title: readFm('title') || undefined,
    summary: readFm('summary') || undefined,
    rules: parseTuningMarkdown(body),
  }
}

export function parseTuningMarkdown(markdown: string): DramaSkillRule[] {
  const rules: DramaSkillRule[] = []
  for (const rawLine of markdown.split(/\r?\n/u)) {
    const match = rawLine.match(/^\s*-\s*\[([ xX])\]\s+(.+?)\s*$/u)
    if (!match) continue
    const enabled = match[1]!.toLowerCase() === 'x'
    let body = match[2]!.trim()
    const fromChat = CHAT_PREFIX_RE.test(body)
    if (fromChat) body = body.replace(CHAT_PREFIX_RE, '').trim()
    if (body) rules.push({ text: body, enabled, fromChat })
  }
  return rules
}

export function serializeTuningMarkdown(
  rules: readonly DramaSkillRule[],
  meta?: { title?: string; summary?: string },
): string {
  const lines: string[] = []
  if (meta?.title || meta?.summary) {
    lines.push('---')
    if (meta.title) lines.push(`title: ${escapeYamlLine(meta.title)}`)
    if (meta.summary) lines.push(`summary: ${escapeYamlLine(meta.summary)}`)
    lines.push('---')
  }
  lines.push(TUNING_HEADER, '')
  for (const rule of rules) {
    const clean = rule.text.replace(/\r?\n+/gu, ' ').trim()
    if (!clean) continue
    const box = rule.enabled ? '[x]' : '[ ]'
    const tag = rule.fromChat ? '[Agy 对话沉淀] ' : ''
    lines.push(`- ${box} ${tag}${clean}`)
  }
  lines.push('')
  return lines.join('\n')
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

export function parseSkillMetadata(skillMd: string, fallbackId: string): {
  displayName: string
  summary: string
  description: string
} {
  let frontmatter = ''
  let body = skillMd
  const fmMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u)
  if (fmMatch) {
    frontmatter = fmMatch[1]!
    body = skillMd.slice(fmMatch[0].length)
  }

  const readField = (key: string): string => {
    const multiMatch = frontmatter.match(new RegExp(`^${key}:\\s*>-?\\s*\\r?\\n((?:[ \\t]+.+\\r?\\n?)+)`, 'mu'))
    if (multiMatch) {
      return multiMatch[1]!.split(/\r?\n/u).map(l => l.trim()).filter(Boolean).join(' ')
    }
    const lineMatch = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'mu'))
    return lineMatch ? stripQuotes(lineMatch[1]!) : ''
  }

  const fmTitle = readField('title')
  const fmSummary = readField('summary')
  const fmName = readField('name')
  const fmDesc = readField('description')

  const headingMatch = body.match(/^#\s+(.+)$/mu)
  const headingTitle = headingMatch
    ? headingMatch[1]!.replace(/（[a-z0-9_-]+）|\([a-z0-9_-]+\)/giu, '').trim()
    : ''

  const displayName = fmTitle || headingTitle || fmName || fallbackId
  const rawSummary = fmSummary || fmDesc || body.replace(/^>.*$/gmu, '').replace(/^#.*$/gmu, '').trim()
  const compactSummary = rawSummary
    .replace(/^【[^】]{1,40}】\s*/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
  const summary = compactSummary.length > 76 ? `${compactSummary.slice(0, 75)}…` : (compactSummary || '自定义短剧创作 Skill')

  return { displayName, summary, description: fmDesc || summary }
}

function stageBridgeNote(stage: DramaSkillStage): string {
  if (stage === 'novel') {
    return '执行前必读同目录 [TUNING.md](./TUNING.md)（`- [x]` 置顶生效）。在小李短剧流水线中配合 `.agents/skills/drama-plus-bridge/SKILL.md` 完成 0-Token 拆章切片与 `pack-stage1` 剧本包打包。'
  }
  if (stage === 'assets') {
    return '执行前必读同目录 [TUNING.md](./TUNING.md)（`- [x]` 置顶生效）。在小李短剧流水线中配合 `.agents/skills/drama-plus-bridge/SKILL.md` 调用 `pack-stage2` 自动注入全局画风、0.618 三视图排版与双门禁打包。'
  }
  return '执行前必读同目录 [TUNING.md](./TUNING.md)（`- [x]` 置顶生效）。在小李短剧流水线中配合 `.agents/skills/drama-plus-bridge/SKILL.md` 先拉取 `project_assets_whitelist.json` 对齐 `@资产名`，再调用 `pack-stage3` 产出分镜包。'
}

function escapeYamlLine(val: string): string {
  const clean = val.replace(/\r?\n+/gu, ' ').trim()
  return /[:#"'\[\]{}>|]/u.test(clean) ? JSON.stringify(clean) : clean
}

export function ensureSkillTuningAndBridgeBinding(
  rawSkillMd: string,
  opts: { slug: string; stage: DramaSkillStage; displayName?: string },
): string {
  const parsed = parseSkillMetadata(rawSkillMd, opts.slug)
  const title = (opts.displayName?.trim() || parsed.displayName || opts.slug).trim()
  const summary = parsed.summary
  const desc = parsed.description || `${title}（${summary}）`

  let body = rawSkillMd
  const fmMatch = rawSkillMd.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u)
  if (fmMatch) body = rawSkillMd.slice(fmMatch[0].length).trimStart()

  const fmBlock = [
    '---',
    `name: ${opts.slug}`,
    `title: ${escapeYamlLine(title)}`,
    `summary: ${escapeYamlLine(summary)}`,
    `category: ${opts.stage}`,
    `description: ${escapeYamlLine(desc)}`,
    '---',
    '',
  ].join('\n')

  if (!body.includes('TUNING.md')) {
    const callout = `> **★ 最高优先级实战调优清单**：${stageBridgeNote(opts.stage)}\n\n`
    body = callout + body
  }
  return `${fmBlock}${body.trim()}\n`
}

export function slugifySkillId(input: string, stage: DramaSkillStage): string {
  const ascii = input
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\.(?:zip|md)$/iu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 42)
  if (ascii.length >= 3) return ascii
  const suffix = Date.now().toString(36).slice(-5)
  return `${stage}-skill-${suffix}`
}

const BACKUP_FILE = '.backup.json'

export async function saveSkillBackup(skillDir: string, relPaths: readonly string[]): Promise<void> {
  const files: Record<string, string | null> = {}
  for (const rel of relPaths) {
    const abs = path.join(skillDir, rel)
    try {
      files[rel] = await fs.readFile(abs, 'utf8')
    } catch {
      files[rel] = null
    }
  }
  const payload: DramaSkillBackupPayload = { savedAt: new Date().toISOString(), files }
  await fs.writeFile(path.join(skillDir, BACKUP_FILE), JSON.stringify(payload, null, 2), 'utf8')
}

export async function hasSkillBackup(skillDir: string): Promise<boolean> {
  try {
    const st = await fs.stat(path.join(skillDir, BACKUP_FILE))
    return st.isFile()
  } catch {
    return false
  }
}

export async function restoreSkillBackup(skillDir: string): Promise<void> {
  const backupPath = path.join(skillDir, BACKUP_FILE)
  const raw = await fs.readFile(backupPath, 'utf8').catch(() => null)
  if (!raw) throw new DramaSkillError('当前没有可撤回的上次改动', 400)
  const parsed = JSON.parse(raw) as DramaSkillBackupPayload
  for (const [rel, content] of Object.entries(parsed.files || {})) {
    const safeRel = path.posix.normalize(rel.replace(/\\/gu, '/'))
    if (safeRel.startsWith('..') || path.posix.isAbsolute(safeRel)) continue
    const abs = path.join(skillDir, safeRel)
    if (content === null) {
      await fs.rm(abs, { force: true })
    } else {
      await fs.mkdir(path.dirname(abs), { recursive: true })
      await fs.writeFile(abs, content, 'utf8')
    }
  }
  await fs.rm(backupPath, { force: true })
}
