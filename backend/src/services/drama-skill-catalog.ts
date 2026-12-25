import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildDirectoryZipBuffer, extractSkillZipBuffer } from './drama-skill-archive.js'
import {
  computeSkillDirStatSignature,
  getCachedSkillItem,
  invalidateSkillCatalogCache,
  setCachedSkillItem,
} from './drama-skill-fast-cache.js'
import {
  readSkillSubfileHistoryDetail,
  resetSkillToBaseline,
  seedCopiedSkillBaseline,
  syncAndInspectSkillHistory,
  undoSkillRecentChanges,
  type DramaSkillSubfileWithHistory,
} from './drama-skill-history.js'
import { pruneDramaSkillSuitesBySkill } from './drama-skill-suites-novels.js'
import {
  DRAMA_SKILL_STAGES,
  DramaSkillError,
  STAGE_DIR_MAP,
  ensureSkillTuningAndBridgeBinding,
  parseSkillMetadata,
  parseTuningFile,
  serializeTuningMarkdown,
  slugifySkillId,
  type DramaSkillRule,
  type DramaSkillStage,
} from './drama-skill-tuning.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..')

const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u
const EDITABLE_TEXT_EXT = /\.(?:md|txt|json|ya?ml|py|ts|js|mjs|sh)$/iu

const BUILTIN_SKILL_KEYS = new Set<string>([
  'novel:novel-to-standard-script',
  'novel:female-novel-to-script',
  'novel:anwei-shiqi-drama',
  'novel:xiaosuji-script',
  'novel:korean-cinema-script',
  'assets:drama-asset-pack',
  'assets:xiaosuji-assets',
  'assets:korean-cinema-assets',
  'storyboard:fengzi-storyboard-pack',
  'storyboard:female-storyboard-pack',
  'storyboard:xiaosuji-aesthetic-asset-storyboard',
  'storyboard:short-drama-director-custom',
  'storyboard:laotang-seedance25-30s',
])

export function isBuiltinDramaSkill(stage: DramaSkillStage, id: string): boolean {
  return BUILTIN_SKILL_KEYS.has(`${stage}:${id}`)
}

export interface DramaSkillCatalogItem {
  id: string
  stage: DramaSkillStage
  builtin: boolean
  relDir: string
  displayName: string
  summary: string
  rules: DramaSkillRule[]
  activeRuleCount: number
  files: string[]
  hasUndo: boolean
  hasBaselineDiff: boolean
  revisionHash: string
  lastModifiedAt: string | null
  recentChangedFiles: string[]
  baselineChangedFiles: string[]
}

function skillsBaseDir(rootDir = DEFAULT_REPO_ROOT): string {
  return path.join(rootDir, '.agents', 'skills')
}

function resolveSkillDir(stage: DramaSkillStage, id: string, rootDir = DEFAULT_REPO_ROOT): string {
  if (!SKILL_ID_RE.test(id)) throw new DramaSkillError(`非法的 Skill ID：${id}`, 400)
  const stageDir = path.join(skillsBaseDir(rootDir), STAGE_DIR_MAP[stage])
  const target = path.resolve(stageDir, id)
  if (path.dirname(target) !== path.resolve(stageDir)) {
    throw new DramaSkillError('非法的 Skill 目录路径', 400)
  }
  return target
}

function resolveSafeSubfile(skillDir: string, relFile: string): { abs: string; normalized: string } {
  const normalized = path.posix.normalize(relFile.replace(/\\/gu, '/').replace(/^\/+/u, ''))
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new DramaSkillError('非法的文件路径', 400)
  }
  if (normalized === '.backup.json' || normalized === '.history.json' || !EDITABLE_TEXT_EXT.test(normalized)) {
    throw new DramaSkillError('仅支持读写文本或脚本文件（.md / .txt / .json / .py / .ts 等）', 400)
  }
  const abs = path.resolve(skillDir, normalized)
  const resolvedBase = path.resolve(skillDir)
  if (!abs.startsWith(resolvedBase + path.sep)) {
    throw new DramaSkillError('文件路径超出当前 Skill 目录范围', 400)
  }
  return { abs, normalized }
}

export async function ensureSkillsDirectoryLayout(rootDir = DEFAULT_REPO_ROOT): Promise<void> {
  const agentsDir = path.join(rootDir, '.agents')
  await fs.mkdir(agentsDir, { recursive: true })
  for (const stage of DRAMA_SKILL_STAGES) {
    await fs.mkdir(path.join(skillsBaseDir(rootDir), STAGE_DIR_MAP[stage]), { recursive: true })
  }
  const manifestPath = path.join(agentsDir, 'skills.json')
  const exists = await fs.stat(manifestPath).then(() => true).catch(() => false)
  if (!exists) {
    const manifest = {
      entries: DRAMA_SKILL_STAGES.map(stage => ({ path: `.agents/skills/${STAGE_DIR_MAP[stage]}` })),
    }
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
}

async function listEditableFiles(skillDir: string): Promise<string[]> {
  const result: string[] = []
  async function walk(dir: string, prefix: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === 'node_modules') continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(abs, rel)
      } else if (entry.isFile() && EDITABLE_TEXT_EXT.test(entry.name)) {
        result.push(rel)
      }
    }
  }
  await walk(skillDir, '')
  return result.sort((a, b) => {
    if (a === 'SKILL.md') return -1
    if (b === 'SKILL.md') return 1
    if (a === 'TUNING.md') return -1
    if (b === 'TUNING.md') return 1
    return a.localeCompare(b)
  })
}

export async function listDramaSkills(rootDir = DEFAULT_REPO_ROOT): Promise<DramaSkillCatalogItem[]> {
  await ensureSkillsDirectoryLayout(rootDir)
  const items: DramaSkillCatalogItem[] = []

  for (const stage of DRAMA_SKILL_STAGES) {
    const stageFolder = STAGE_DIR_MAP[stage]
    const stageAbs = path.join(skillsBaseDir(rootDir), stageFolder)
    const dirents = await fs.readdir(stageAbs, { withFileTypes: true }).catch(() => [])
    for (const entry of dirents) {
      if (!entry.isDirectory() || !SKILL_ID_RE.test(entry.name)) continue
      const skillDir = path.join(stageAbs, entry.name)
      const skillMdStat = await fs.stat(path.join(skillDir, 'SKILL.md')).catch(() => null)
      if (!skillMdStat || !skillMdStat.isFile()) continue

      const files = await listEditableFiles(skillDir)
      const cacheKey = path.resolve(skillDir)
      const statSig = await computeSkillDirStatSignature(skillDir, files)
      const cached = getCachedSkillItem(cacheKey, statSig)
      if (cached) {
        items.push(cached)
        continue
      }

      const skillMd = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8').catch(() => null)
      if (skillMd === null) continue

      const meta = parseSkillMetadata(skillMd, entry.name)
      const tuningRaw = await fs.readFile(path.join(skillDir, 'TUNING.md'), 'utf8').catch(() => '')
      const tuning = parseTuningFile(tuningRaw)
      const rules = tuning.rules
      const history = await syncAndInspectSkillHistory(skillDir, files)

      const builtItem: DramaSkillCatalogItem = {
        id: entry.name,
        stage,
        builtin: isBuiltinDramaSkill(stage, entry.name),
        relDir: `.agents/skills/${stageFolder}/${entry.name}`,
        displayName: tuning.title || meta.displayName,
        summary: tuning.summary || meta.summary,
        rules,
        activeRuleCount: rules.filter(r => r.enabled).length,
        files,
        hasUndo: history.hasUndo,
        hasBaselineDiff: history.hasBaselineDiff,
        revisionHash: history.revisionHash,
        lastModifiedAt: history.lastModifiedAt,
        recentChangedFiles: history.recentChangedFiles,
        baselineChangedFiles: history.baselineChangedFiles,
      }
      const postSig = await computeSkillDirStatSignature(skillDir, files)
      setCachedSkillItem(cacheKey, postSig, builtItem)
      items.push(builtItem)
    }
  }

  return items
}

async function allocateUniqueSkillId(stage: DramaSkillStage, candidateSeed: string, rootDir: string): Promise<string> {
  const base = slugifySkillId(candidateSeed, stage)
  const stageDir = path.join(skillsBaseDir(rootDir), STAGE_DIR_MAP[stage])
  for (let attempt = 0; attempt < 50; attempt++) {
    const id = attempt === 0 ? base : `${base.slice(0, 38)}-${attempt + 1}`
    const exists = await fs.stat(path.join(stageDir, id)).then(() => true).catch(() => false)
    if (!exists) return id
  }
  return `${stage}-${Date.now().toString(36)}`
}

export async function createBlankOrCopiedDramaSkill(
  input: {
    mode: 'copy' | 'blank'
    stage: DramaSkillStage
    displayName: string
    sourceId?: string
  },
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  await ensureSkillsDirectoryLayout(rootDir)
  const title = input.displayName.trim()
  if (!title) throw new DramaSkillError('请输入新 Skill 的名称', 400)

  const id = await allocateUniqueSkillId(input.stage, input.sourceId ? `${input.sourceId}-custom` : title, rootDir)
  const destDir = resolveSkillDir(input.stage, id, rootDir)

  if (input.mode === 'copy') {
    if (!input.sourceId) throw new DramaSkillError('请选择要复制的母本 Skill', 400)
    const srcDir = resolveSkillDir(input.stage, input.sourceId, rootDir)
    const srcExists = await fs.stat(path.join(srcDir, 'SKILL.md')).then(() => true).catch(() => false)
    if (!srcExists) throw new DramaSkillError('所选母本 Skill 不存在', 404)

    await fs.cp(srcDir, destDir, {
      recursive: true,
      filter: src => !['.backup.json', '.history.json'].includes(path.basename(src)),
    })
    const existingTuning = await fs.readFile(path.join(destDir, 'TUNING.md'), 'utf8').catch(() => '')
    const parsedTuning = parseTuningFile(existingTuning)
    await fs.writeFile(
      path.join(destDir, 'TUNING.md'),
      serializeTuningMarkdown(parsedTuning.rules, { title, summary: parsedTuning.summary }),
      'utf8',
    )
    const [srcFiles, destFiles] = await Promise.all([listEditableFiles(srcDir), listEditableFiles(destDir)])
    await seedCopiedSkillBaseline(srcDir, destDir, srcFiles, destFiles)
  } else {
    await fs.mkdir(destDir, { recursive: true })
    const initialBody = `# ${title}\n\n## 核心创作规范\n\n请在此编写本流派的专属规则（也可以直接在 Agy 聊天中让我帮你补全或持续追加调优要求）。\n`
    const boundMd = ensureSkillTuningAndBridgeBinding(initialBody, { slug: id, stage: input.stage, displayName: title })
    await fs.writeFile(path.join(destDir, 'SKILL.md'), boundMd, 'utf8')
    await fs.writeFile(path.join(destDir, 'TUNING.md'), serializeTuningMarkdown([]), 'utf8')
  }

  const all = await listDramaSkills(rootDir)
  const createdItem = all.find(item => item.stage === input.stage && item.id === id)
  if (!createdItem) throw new DramaSkillError('创建 Skill 后读取失败', 500)
  return createdItem
}

export async function importDramaSkillUpload(
  input: {
    buffer: Buffer
    fileName: string
    stage: DramaSkillStage
    displayName?: string
  },
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  await ensureSkillsDirectoryLayout(rootDir)
  const lower = input.fileName.toLowerCase()
  const baseFileSeed = input.fileName.replace(/\.(?:zip|md)$/iu, '').trim()

  if (lower.endsWith('.md')) {
    const rawMd = input.buffer.toString('utf8')
    if (!rawMd.trim()) throw new DramaSkillError('上传的 Markdown 文件内容为空', 400)
    const parsed = parseSkillMetadata(rawMd, baseFileSeed || 'imported-skill')
    const title = input.displayName?.trim() || parsed.displayName
    const id = await allocateUniqueSkillId(input.stage, baseFileSeed || title, rootDir)
    const destDir = resolveSkillDir(input.stage, id, rootDir)
    await fs.mkdir(destDir, { recursive: true })
    // Preserve uploaded Markdown verbatim without altering author rules
    await fs.writeFile(path.join(destDir, 'SKILL.md'), rawMd, 'utf8')
    await fs.writeFile(path.join(destDir, 'TUNING.md'), serializeTuningMarkdown([], { title }), 'utf8')
    const all = await listDramaSkills(rootDir)
    return all.find(s => s.stage === input.stage && s.id === id)!
  }

  if (!lower.endsWith('.zip')) {
    throw new DramaSkillError('请上传 .zip 技能压缩包或 .md 规范文件', 400)
  }

  const entries = await extractSkillZipBuffer(input.buffer)
  if (!entries.size) throw new DramaSkillError('ZIP 压缩包内没有有效文件', 400)

  let skillMdKey = [...entries.keys()].find(k => k.toLowerCase() === 'skill.md')
  if (!skillMdKey) {
    const nested = [...entries.keys()].find(k => k.toLowerCase().endsWith('/skill.md'))
    if (nested) {
      const prefix = nested.slice(0, -'skill.md'.length)
      const rebased = new Map<string, Buffer>()
      for (const [k, v] of entries.entries()) {
        if (k.startsWith(prefix)) rebased.set(k.slice(prefix.length), v)
      }
      entries.clear()
      for (const [k, v] of rebased.entries()) entries.set(k, v)
      skillMdKey = 'SKILL.md'
    } else {
      const mdKeys = [...entries.keys()].filter(k => k.toLowerCase().endsWith('.md'))
      if (mdKeys.length === 0) throw new DramaSkillError('ZIP 包内未找到 SKILL.md 或任何 .md 规则文件', 400)
      skillMdKey = mdKeys[0]!
    }
  }

  const rawSkillMd = entries.get(skillMdKey)!.toString('utf8')
  const parsed = parseSkillMetadata(rawSkillMd, baseFileSeed || 'imported-skill')
  const title = input.displayName?.trim() || parsed.displayName
  const id = await allocateUniqueSkillId(input.stage, baseFileSeed || title, rootDir)
  const destDir = resolveSkillDir(input.stage, id, rootDir)
  await fs.mkdir(destDir, { recursive: true })

  for (const [relKey, buf] of entries.entries()) {
    const targetRel = relKey === skillMdKey ? 'SKILL.md' : relKey
    const abs = path.resolve(destDir, targetRel)
    if (!abs.startsWith(path.resolve(destDir) + path.sep)) continue
    await fs.mkdir(path.dirname(abs), { recursive: true })
    // Preserve all archive files (including SKILL.md) byte-for-byte untouched
    await fs.writeFile(abs, buf)
  }

  const hasTuning = await fs.stat(path.join(destDir, 'TUNING.md')).then(() => true).catch(() => false)
  if (!hasTuning) {
    await fs.writeFile(path.join(destDir, 'TUNING.md'), serializeTuningMarkdown([], { title }), 'utf8')
  }

  const all = await listDramaSkills(rootDir)
  return all.find(s => s.stage === input.stage && s.id === id)!
}

export async function updateDramaSkillRules(
  stage: DramaSkillStage,
  id: string,
  rules: readonly DramaSkillRule[],
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const exists = await fs.stat(path.join(skillDir, 'SKILL.md')).then(() => true).catch(() => false)
  if (!exists) throw new DramaSkillError('目标 Skill 不存在', 404)

  const beforeFiles = await listEditableFiles(skillDir)
  await syncAndInspectSkillHistory(skillDir, beforeFiles)
  const prevRaw = await fs.readFile(path.join(skillDir, 'TUNING.md'), 'utf8').catch(() => '')
  const prevMeta = parseTuningFile(prevRaw)
  await fs.writeFile(
    path.join(skillDir, 'TUNING.md'),
    serializeTuningMarkdown(rules, { title: prevMeta.title, summary: prevMeta.summary }),
    'utf8',
  )

  const all = await listDramaSkills(rootDir)
  return all.find(s => s.stage === stage && s.id === id)!
}

export async function readDramaSkillSubfile(
  stage: DramaSkillStage,
  id: string,
  relFile: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillSubfileWithHistory> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const { abs, normalized } = resolveSafeSubfile(skillDir, relFile)
  const content = await fs.readFile(abs, 'utf8').catch(() => null)
  if (content === null) throw new DramaSkillError(`文件不存在：${normalized}`, 404)
  const editableFiles = await listEditableFiles(skillDir)
  return readSkillSubfileHistoryDetail(skillDir, editableFiles, normalized, content)
}

export async function writeDramaSkillSubfile(
  stage: DramaSkillStage,
  id: string,
  relFile: string,
  content: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const exists = await fs.stat(path.join(skillDir, 'SKILL.md')).then(() => true).catch(() => false)
  if (!exists) throw new DramaSkillError('目标 Skill 不存在', 404)

  const { abs, normalized } = resolveSafeSubfile(skillDir, relFile)
  const beforeFiles = await listEditableFiles(skillDir)
  await syncAndInspectSkillHistory(skillDir, beforeFiles)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
  void normalized

  const all = await listDramaSkills(rootDir)
  return all.find(s => s.stage === stage && s.id === id)!
}

export async function undoDramaSkillLastChange(
  stage: DramaSkillStage,
  id: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const editableFiles = await listEditableFiles(skillDir)
  await undoSkillRecentChanges(skillDir, editableFiles)
  const all = await listDramaSkills(rootDir)
  const item = all.find(s => s.stage === stage && s.id === id)
  if (!item) throw new DramaSkillError('Skill 读取失败', 404)
  return item
}

export async function resetDramaSkillBaseline(
  stage: DramaSkillStage,
  id: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<DramaSkillCatalogItem> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const exists = await fs.stat(path.join(skillDir, 'SKILL.md')).then(() => true).catch(() => false)
  if (!exists) throw new DramaSkillError('目标 Skill 不存在', 404)
  const editableFiles = await listEditableFiles(skillDir)
  await resetSkillToBaseline(skillDir, editableFiles)
  const all = await listDramaSkills(rootDir)
  const item = all.find(s => s.stage === stage && s.id === id)
  if (!item) throw new DramaSkillError('Skill 读取失败', 404)
  return item
}

export async function listDramaSkillRevisions(
  rootDir = DEFAULT_REPO_ROOT,
): Promise<Record<string, string>> {
  const skills = await listDramaSkills(rootDir)
  const revisions: Record<string, string> = {}
  for (const sk of skills) {
    revisions[`${sk.stage}:${sk.id}`] = sk.revisionHash
  }
  return revisions
}

export async function deleteDramaSkill(
  stage: DramaSkillStage,
  id: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<void> {
  if (isBuiltinDramaSkill(stage, id)) {
    throw new DramaSkillError('系统内置规则不可删除；如需还原初始内容可使用「恢复为出厂初始原版」', 400)
  }
  const all = await listDramaSkills(rootDir)
  const sameStage = all.filter(s => s.stage === stage)
  if (!sameStage.some(s => s.id === id)) throw new DramaSkillError('目标 Skill 不存在', 404)
  if (sameStage.length <= 1) {
    throw new DramaSkillError('每个阶段至少保留 1 个可用 Skill，避免工作流断档', 400)
  }
  const skillDir = resolveSkillDir(stage, id, rootDir)
  await fs.rm(skillDir, { recursive: true, force: true })
  invalidateSkillCatalogCache(skillDir)
  await pruneDramaSkillSuitesBySkill(stage, id, rootDir)
}

export async function exportDramaSkillZip(
  stage: DramaSkillStage,
  id: string,
  rootDir = DEFAULT_REPO_ROOT,
): Promise<{ filename: string; buffer: Buffer }> {
  const skillDir = resolveSkillDir(stage, id, rootDir)
  const exists = await fs.stat(path.join(skillDir, 'SKILL.md')).then(() => true).catch(() => false)
  if (!exists) throw new DramaSkillError('目标 Skill 不存在', 404)
  const buffer = await buildDirectoryZipBuffer(skillDir)
  return { filename: `${id}.zip`, buffer }
}
