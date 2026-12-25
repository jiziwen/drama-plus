import fs from 'node:fs/promises'
import path from 'node:path'
import { getCachedNovelCharCount } from './drama-skill-fast-cache.js'
import { DramaSkillError, slugifySkillId, type DramaSkillStage } from './drama-skill-tuning.js'

export interface DramaSkillSuite {
  id: string
  name: string
  description: string
  builtin?: boolean
  novelSkillId: string
  assetsSkillId: string
  storyboardSkillId: string
}

export interface StoredNovelItem {
  fileName: string
  relPath: string
  title: string
  charCount: number
  sizeBytes: number
  updatedAt: string
}

const DEFAULT_SUITES: DramaSkillSuite[] = [
  {
    id: 'fengzi-full',
    name: '疯子高燃 · 全套',
    description: '男频/高燃通用：V6.4 标准 30s 剧本 + 0.618 三视图资产 + 疯子 12 重质检分镜',
    builtin: true,
    novelSkillId: 'novel-to-standard-script',
    assetsSkillId: 'drama-asset-pack',
    storyboardSkillId: 'fengzi-storyboard-pack',
  },
  {
    id: 'female-full',
    name: '女频 · 全套',
    description: '女频高保真情感拉扯：女频细腻心理戏剧本 + 标准 0.618 三视图提资产 + 女频专属心动特写分镜',
    builtin: true,
    novelSkillId: 'female-novel-to-script',
    assetsSkillId: 'drama-asset-pack',
    storyboardSkillId: 'female-storyboard-pack',
  },
  {
    id: 'xiaosuji-full',
    name: '小苏记唯美 · 全套',
    description: '女性向高氛围：小苏记节点情感改编 + 五色色卡资产 + 5500K 穿堂风动态光影分镜',
    builtin: true,
    novelSkillId: 'xiaosuji-script',
    assetsSkillId: 'xiaosuji-assets',
    storyboardSkillId: 'xiaosuji-aesthetic-asset-storyboard',
  },
  {
    id: 'korean-cinema-full',
    name: '韩系电影感 · 全套',
    description: '院线实拍质感：五阶门控戏剧对白 + 韩系浓颜定妆资产 + ARRI 动态树影实拍分镜',
    builtin: true,
    novelSkillId: 'korean-cinema-script',
    assetsSkillId: 'korean-cinema-assets',
    storyboardSkillId: 'short-drama-director-custom',
  },
  {
    id: 'laotang-female-full',
    name: '老唐 30s 连续表演 · 全套',
    description: '女频高保真剧本 + 标准 0.618 三视图资产 + 老唐 30s 原生四阶段连续表演分镜（显式音频标记 + 90°正俯视站位）',
    builtin: true,
    novelSkillId: 'female-novel-to-script',
    assetsSkillId: 'drama-asset-pack',
    storyboardSkillId: 'laotang-seedance25-30s',
  },
]

function suitesFilePath(rootDir: string): string {
  return path.join(rootDir, '.agents', 'skills', 'suites.json')
}

export async function listDramaSkillSuites(rootDir: string): Promise<DramaSkillSuite[]> {
  const fp = suitesFilePath(rootDir)
  const raw = await fs.readFile(fp, 'utf8').catch(() => null)
  if (!raw) {
    await fs.mkdir(path.dirname(fp), { recursive: true })
    await fs.writeFile(fp, `${JSON.stringify({ suites: DEFAULT_SUITES }, null, 2)}\n`, 'utf8')
    return DEFAULT_SUITES
  }
  try {
    const parsed = JSON.parse(raw) as { suites?: DramaSkillSuite[] }
    return Array.isArray(parsed.suites) ? parsed.suites : DEFAULT_SUITES
  } catch {
    return DEFAULT_SUITES
  }
}

export async function saveDramaSkillSuite(
  input: {
    name: string
    description?: string
    novelSkillId: string
    assetsSkillId: string
    storyboardSkillId: string
  },
  rootDir: string,
): Promise<DramaSkillSuite> {
  const name = input.name.trim()
  if (!name) throw new DramaSkillError('请输入套装预设名称', 400)
  const suites = await listDramaSkillSuites(rootDir)
  const baseId = slugifySkillId(name, 'novel').replace(/^novel-/u, 'suite-')
  const id = suites.some(s => s.id === baseId) ? `${baseId}-${Date.now().toString(36).slice(-4)}` : baseId
  const created: DramaSkillSuite = {
    id,
    name,
    description: input.description?.trim() || '自定义三步组合预设',
    builtin: false,
    novelSkillId: input.novelSkillId,
    assetsSkillId: input.assetsSkillId,
    storyboardSkillId: input.storyboardSkillId,
  }
  const next = [...suites, created]
  await fs.writeFile(suitesFilePath(rootDir), `${JSON.stringify({ suites: next }, null, 2)}\n`, 'utf8')
  return created
}

export async function deleteDramaSkillSuite(id: string, rootDir: string): Promise<void> {
  const suites = await listDramaSkillSuites(rootDir)
  const hit = suites.find(s => s.id === id)
  if (!hit) throw new DramaSkillError('目标套装预设不存在', 404)
  const next = suites.filter(s => s.id !== id)
  await fs.writeFile(suitesFilePath(rootDir), `${JSON.stringify({ suites: next }, null, 2)}\n`, 'utf8')
}

export async function pruneDramaSkillSuitesBySkill(
  stage: DramaSkillStage,
  skillId: string,
  rootDir: string,
): Promise<void> {
  const fp = suitesFilePath(rootDir)
  const raw = await fs.readFile(fp, 'utf8').catch(() => null)
  if (!raw) return
  const suites = await listDramaSkillSuites(rootDir)
  const matchesDeleted = (s: DramaSkillSuite) =>
    (stage === 'novel' && s.novelSkillId === skillId)
    || (stage === 'assets' && s.assetsSkillId === skillId)
    || (stage === 'storyboard' && s.storyboardSkillId === skillId)
  const next = suites.filter(s => !matchesDeleted(s))
  if (next.length !== suites.length) {
    await fs.writeFile(fp, `${JSON.stringify({ suites: next }, null, 2)}\n`, 'utf8')
  }
}

const NOVEL_EXT_RE = /\.(?:txt|md)$/iu
const MAX_NOVEL_BYTES = 32 * 1024 * 1024

function novelsDir(dataRoot: string): string {
  return path.join(dataRoot, 'agy-studio', 'novels')
}

function sanitizeNovelFilename(rawName: string): string {
  const extMatch = rawName.match(NOVEL_EXT_RE)
  const ext = extMatch ? extMatch[0].toLowerCase() : '.txt'
  const stem = rawName
    .replace(NOVEL_EXT_RE, '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/gu, '_')
    .trim()
    .slice(0, 80)
  return `${stem || '未命名小说'}${ext}`
}

export async function listStoredNovels(dataRoot: string): Promise<StoredNovelItem[]> {
  const dir = novelsDir(dataRoot)
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const items: Array<StoredNovelItem & { mtimeMs: number }> = []

  for (const entry of entries) {
    if (!entry.isFile() || !NOVEL_EXT_RE.test(entry.name)) continue
    const abs = path.join(dir, entry.name)
    const st = await fs.stat(abs).catch(() => null)
    if (!st || st.size <= 0 || st.size > MAX_NOVEL_BYTES) continue
    const nonSpaceChars = await getCachedNovelCharCount(abs, Math.trunc(st.mtimeMs), st.size)
    items.push({
      fileName: entry.name,
      relPath: `data/agy-studio/novels/${entry.name}`,
      title: entry.name.replace(NOVEL_EXT_RE, ''),
      charCount: nonSpaceChars,
      sizeBytes: st.size,
      updatedAt: new Date(st.mtimeMs).toISOString(),
      mtimeMs: st.mtimeMs,
    })
  }

  return items
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(({ mtimeMs: _m, ...rest }) => rest)
}

export async function saveUploadedNovel(
  dataRoot: string,
  input: { fileName: string; buffer: Buffer; customTitle?: string },
): Promise<StoredNovelItem> {
  if (!NOVEL_EXT_RE.test(input.fileName)) {
    throw new DramaSkillError('仅支持导入 .txt 或 .md 格式的小说文件', 400)
  }
  if (input.buffer.length <= 0 || input.buffer.length > MAX_NOVEL_BYTES) {
    throw new DramaSkillError('小说文件为空或超过 32MB 上限', 400)
  }
  const ext = input.fileName.toLowerCase().endsWith('.md') ? '.md' : '.txt'
  const rawName = input.customTitle?.trim() ? `${input.customTitle.trim()}${ext}` : input.fileName
  const safeName = sanitizeNovelFilename(rawName)

  const dir = novelsDir(dataRoot)
  await fs.mkdir(dir, { recursive: true })
  const abs = path.resolve(dir, safeName)
  if (path.dirname(abs) !== path.resolve(dir)) {
    throw new DramaSkillError('非法的小说文件名', 400)
  }
  await fs.writeFile(abs, input.buffer)

  const list = await listStoredNovels(dataRoot)
  const saved = list.find(n => n.fileName === safeName)
  if (!saved) throw new DramaSkillError('保存小说后读取失败', 500)
  return saved
}

export async function deleteStoredNovel(dataRoot: string, fileName: string): Promise<void> {
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    throw new DramaSkillError('非法的小说文件名', 400)
  }
  const dir = novelsDir(dataRoot)
  const abs = path.resolve(dir, fileName)
  if (path.dirname(abs) !== path.resolve(dir)) {
    throw new DramaSkillError('非法的小说路径', 400)
  }
  await fs.rm(abs, { force: true })
}
