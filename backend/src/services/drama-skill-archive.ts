import fs from 'node:fs/promises'
import path from 'node:path'
import yauzl from 'yauzl'
import { ZipFile } from 'yazl'
import { DramaSkillError } from './drama-skill-tuning.js'

const MAX_SKILL_ZIP_ENTRIES = 250
const MAX_SKILL_ZIP_BYTES = 32 * 1024 * 1024

function normalizeArchiveEntryPath(rawPath: string): string | null {
  const posixPath = rawPath.replace(/\\/gu, '/').replace(/^\/+/u, '')
  if (!posixPath || posixPath.endsWith('/')) return null
  if (posixPath.startsWith('__MACOSX/') || posixPath.includes('/.DS_Store') || posixPath === '.DS_Store') return null
  const normalized = path.posix.normalize(posixPath)
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new DramaSkillError(`压缩包内存在非法路径：${rawPath}`, 400)
  }
  if (normalized.split('/').some(seg => seg === '.git' || seg === 'node_modules' || seg === '__pycache__')) {
    return null
  }
  return normalized
}

export function extractSkillZipBuffer(buffer: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        reject(new DramaSkillError('无法解析上传的 .zip 压缩包', 400))
        return
      }
      const rawEntries = new Map<string, Buffer>()
      let count = 0
      let totalBytes = 0
      let failed = false

      const fail = (err: unknown) => {
        if (failed) return
        failed = true
        try { zipfile.close() } catch { /* ignore */ }
        reject(err instanceof Error ? err : new DramaSkillError('压缩包读取失败', 400))
      }

      zipfile.on('error', err => fail(new DramaSkillError(`ZIP 读取错误：${err.message}`, 400)))
      zipfile.on('end', () => {
        if (failed) return
        resolve(stripSingleRootPrefix(rawEntries))
      })
      zipfile.on('entry', (entry) => {
        if (failed) return
        let cleanPath: string | null
        try {
          cleanPath = normalizeArchiveEntryPath(entry.fileName)
        } catch (err) {
          fail(err)
          return
        }
        if (!cleanPath) {
          zipfile.readEntry()
          return
        }
        count++
        if (count > MAX_SKILL_ZIP_ENTRIES) {
          fail(new DramaSkillError(`Skill 压缩包文件数超过上限（${MAX_SKILL_ZIP_ENTRIES}）`, 400))
          return
        }
        if (totalBytes + entry.uncompressedSize > MAX_SKILL_ZIP_BYTES) {
          fail(new DramaSkillError('Skill 压缩包解压体积超过 32MB 上限', 400))
          return
        }
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            fail(new DramaSkillError(`无法读取压缩包条目：${cleanPath}`, 400))
            return
          }
          const chunks: Buffer[] = []
          stream.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length
            if (totalBytes > MAX_SKILL_ZIP_BYTES) {
              fail(new DramaSkillError('Skill 压缩包解压体积超过 32MB 上限', 400))
              return
            }
            chunks.push(chunk)
          })
          stream.on('error', err => fail(err))
          stream.on('end', () => {
            if (!failed) {
              rawEntries.set(cleanPath!, Buffer.concat(chunks))
              zipfile.readEntry()
            }
          })
        })
      })
      zipfile.readEntry()
    })
  })
}

function stripSingleRootPrefix(entries: Map<string, Buffer>): Map<string, Buffer> {
  const keys = [...entries.keys()]
  if (!keys.length || keys.some(k => !k.includes('/'))) return entries
  const firstSeg = keys[0]!.split('/')[0]!
  if (!keys.every(k => k.startsWith(`${firstSeg}/`))) return entries
  const stripped = new Map<string, Buffer>()
  for (const [k, buf] of entries.entries()) {
    const rest = k.slice(firstSeg.length + 1)
    if (rest) stripped.set(rest, buf)
  }
  return stripped
}

export async function buildDirectoryZipBuffer(dirPath: string): Promise<Buffer> {
  const zip = new ZipFile()
  async function walk(currentDir: string, prefix: string) {
    const dirents = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of dirents) {
      if (entry.name === '.backup.json' || entry.name === '.DS_Store' || entry.name === '__pycache__') continue
      const abs = path.join(currentDir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(abs, rel)
      } else if (entry.isFile()) {
        const buf = await fs.readFile(abs)
        zip.addBuffer(buf, rel)
      }
    }
  }
  await walk(dirPath, '')
  zip.end()

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

export interface DetectedLocalDramaPack {
  relPath: string
  fileName: string
  dramaTitle: string
  stageTag: 'stage1' | 'stage2' | 'stage3' | 'full'
  stageLabel: string
  sizeBytes: number
  updatedAt: string
}

export async function scanDetectedStudioPacks(dataRoot: string): Promise<DetectedLocalDramaPack[]> {
  const studioRoot = path.join(dataRoot, 'agy-studio')
  const found: Array<DetectedLocalDramaPack & { mtimeMs: number }> = []

  async function inspectPackFile(absFile: string, relPath: string) {
    const st = await fs.stat(absFile).catch(() => null)
    if (!st || !st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) return
    const fileName = path.basename(absFile)
    let dramaTitle = fileName.replace(/\.drama-pack\.json$/iu, '').replace(/[_-]?0[123].*$/iu, '')
    let stageTag: DetectedLocalDramaPack['stageTag'] = 'full'
    let stageLabel = '制作包'

    try {
      const raw = JSON.parse(await fs.readFile(absFile, 'utf8')) as {
        project?: { title?: string }
        assets?: unknown[]
        episodes?: Array<{ segments?: unknown[] }>
      }
      if (raw.project?.title?.trim()) dramaTitle = raw.project.title.trim()
      const assetCount = Array.isArray(raw.assets) ? raw.assets.length : 0
      const eps = Array.isArray(raw.episodes) ? raw.episodes : []
      const segCount = eps.reduce((sum, ep) => sum + (Array.isArray(ep?.segments) ? ep.segments.length : 0), 0)
      if (assetCount > 0 && eps.length === 0) {
        stageTag = 'stage2'
        stageLabel = `02 资产包 (${assetCount} 项)`
      } else if (eps.length > 0 && segCount === 0 && assetCount === 0) {
        stageTag = 'stage1'
        stageLabel = `01 剧本包 (${eps.length} 集)`
      } else if (segCount > 0 && assetCount === 0) {
        stageTag = 'stage3'
        stageLabel = `03 分镜包 (${eps.length} 集 / ${segCount} 段)`
      } else {
        stageLabel = `综合包 (${eps.length} 集 / ${assetCount} 资产)`
      }
    } catch {
      // keep filename fallback
    }

    found.push({
      relPath,
      fileName,
      dramaTitle,
      stageTag,
      stageLabel,
      sizeBytes: st.size,
      updatedAt: new Date(st.mtimeMs).toISOString(),
      mtimeMs: st.mtimeMs,
    })
  }

  const topDirs = await fs.readdir(studioRoot, { withFileTypes: true }).catch(() => [])
  for (const dir of topDirs) {
    const absEntry = path.join(studioRoot, dir.name)
    if (dir.isFile() && dir.name.endsWith('.drama-pack.json')) {
      await inspectPackFile(absEntry, dir.name)
      continue
    }
    if (!dir.isDirectory()) continue
    const children = await fs.readdir(absEntry, { withFileTypes: true }).catch(() => [])
    for (const child of children) {
      if (child.isFile() && child.name.endsWith('.drama-pack.json')) {
        await inspectPackFile(path.join(absEntry, child.name), `${dir.name}/${child.name}`)
      }
    }
  }

  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 12)
    .map(({ mtimeMs: _m, ...item }) => item)
}
