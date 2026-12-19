import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT } from '../utils/paths.js'
import type { PlannedEpisode } from './agy-workflow-script-utils.js'

export interface NovelChapterMeta {
  index: number
  title: string
  chars: number
  startLine: number
  endLine: number
}

export interface UploadedNovelIndex {
  uploadId: string
  fileName: string
  filePath: string
  totalChars: number
  totalLines: number
  totalChapters: number
  preview: string
  chapters: NovelChapterMeta[]
  createdAt: string
}

export interface PlanningWindow {
  windowIndex: number
  filePath: string
  chapterStart: number
  chapterEnd: number
  startLine: number
  endLine: number
  chars: number
}

const UPLOADS_ROOT = path.join(DATA_ROOT, 'workspace', 'agy-novel-uploads')
const CHAPTER_HEADING_RE = /^\s*(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷部]|Chapter\s+\d+|番外[一二三四五六七八九十0-9\s：:])/iu
const DEFAULT_WINDOW_MAX_CHARS = 22_000
const FALLBACK_CHUNK_CHARS = 2_500

function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n')
}

export function splitNovelIntoChapters(text: string): { lines: string[]; chapters: NovelChapterMeta[] } {
  const normalized = normalizeText(text)
  const lines = normalized.split('\n')
  const headingLines: Array<{ line: number; title: string }> = []

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (!trimmed || trimmed.length > 80) continue
    if (CHAPTER_HEADING_RE.test(trimmed)) {
      headingLines.push({ line: i + 1, title: trimmed })
    }
  }

  const chapters: NovelChapterMeta[] = []
  if (headingLines.length >= 2) {
    // Include prologue lines before first chapter heading inside chapter 1 if non-trivial
    for (let i = 0; i < headingLines.length; i++) {
      const startLine = i === 0 ? 1 : headingLines[i]!.line
      const endLine = i + 1 < headingLines.length ? headingLines[i + 1]!.line - 1 : lines.length
      const chars = lines.slice(startLine - 1, endLine).join('\n').length
      chapters.push({ index: i + 1, title: headingLines[i]!.title, chars, startLine, endLine })
    }
    return { lines, chapters }
  }

  // Fallback for unchaptered text: split on paragraph boundaries every ~2,500 chars
  let chunkStart = 1
  let acc = 0
  let idx = 1
  for (let i = 0; i < lines.length; i++) {
    acc += lines[i]!.length + 1
    const isLast = i === lines.length - 1
    if ((acc >= FALLBACK_CHUNK_CHARS && lines[i]!.trim() === '') || acc >= FALLBACK_CHUNK_CHARS * 1.4 || isLast) {
      const endLine = i + 1
      const chars = lines.slice(chunkStart - 1, endLine).join('\n').length
      if (chars > 0) {
        chapters.push({
          index: idx++,
          title: headingLines[0]?.title && idx === 2 ? headingLines[0].title : `第${idx - 1}段`,
          chars,
          startLine: chunkStart,
          endLine,
        })
      }
      chunkStart = endLine + 1
      acc = 0
    }
  }
  if (chapters.length === 0) {
    chapters.push({ index: 1, title: '全文', chars: normalized.length, startLine: 1, endLine: lines.length })
  }
  return { lines, chapters }
}

export function saveUploadedNovelFile(fileName: string, rawText: string): UploadedNovelIndex {
  const uploadId = `novel-${Date.now()}-${randomUUID().slice(0, 6)}`
  const dir = path.join(UPLOADS_ROOT, uploadId)
  fs.mkdirSync(dir, { recursive: true })
  const normalized = normalizeText(rawText)
  const filePath = path.join(dir, 'source.txt')
  fs.writeFileSync(filePath, normalized, 'utf8')

  const { lines, chapters } = splitNovelIntoChapters(normalized)
  const index: UploadedNovelIndex = {
    uploadId,
    fileName: fileName.trim() || 'novel.txt',
    filePath,
    totalChars: normalized.length,
    totalLines: lines.length,
    totalChapters: chapters.length,
    preview: normalized.slice(0, 2_000),
    chapters,
    createdAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2), 'utf8')
  return index
}

export function getUploadedNovelIndex(uploadId: string): UploadedNovelIndex | null {
  if (!/^[a-z0-9_-]{4,80}$/iu.test(uploadId)) return null
  const idxPath = path.join(UPLOADS_ROOT, uploadId, 'index.json')
  if (!fs.existsSync(idxPath)) return null
  try {
    return JSON.parse(fs.readFileSync(idxPath, 'utf8')) as UploadedNovelIndex
  } catch {
    return null
  }
}

export function buildPlanningWindows(params: {
  sourceText: string
  workDir: string
  chapterStart?: number
  chapterEnd?: number
  maxWindowChars?: number
}): { windows: PlanningWindow[]; lines: string[]; totalSelectedChars: number; selectedChapters: number } {
  const { lines, chapters } = splitNovelIntoChapters(params.sourceText)
  const startIdx = Math.max(1, params.chapterStart ?? 1)
  const endIdx = Math.min(chapters.length, params.chapterEnd ?? chapters.length)
  const chosen = chapters.filter(c => c.index >= startIdx && c.index <= endIdx)
  const list = chosen.length > 0 ? chosen : chapters

  const maxChars = params.maxWindowChars ?? DEFAULT_WINDOW_MAX_CHARS
  const winDir = path.join(params.workDir, 'windows')
  fs.mkdirSync(winDir, { recursive: true })

  const windows: PlanningWindow[] = []
  let bucket: NovelChapterMeta[] = []
  let bucketChars = 0

  const flush = () => {
    if (bucket.length === 0) return
    const winIdx = windows.length + 1
    const sLine = bucket[0]!.startLine
    const eLine = bucket[bucket.length - 1]!.endLine
    const numbered = lines
      .slice(sLine - 1, eLine)
      .map((l, offset) => `L${sLine + offset}: ${l}`)
      .join('\n')
    const filePath = path.join(winDir, `win_${String(winIdx).padStart(3, '0')}.txt`)
    fs.writeFileSync(filePath, numbered, 'utf8')
    windows.push({
      windowIndex: winIdx,
      filePath,
      chapterStart: bucket[0]!.index,
      chapterEnd: bucket[bucket.length - 1]!.index,
      startLine: sLine,
      endLine: eLine,
      chars: bucketChars,
    })
    bucket = []
    bucketChars = 0
  }

  for (const ch of list) {
    if (bucket.length > 0 && bucketChars + ch.chars > maxChars) flush()
    bucket.push(ch)
    bucketChars += ch.chars
  }
  flush()

  const totalSelectedChars = list.reduce((sum, c) => sum + c.chars, 0)
  return { windows, lines, totalSelectedChars, selectedChapters: list.length }
}

/**
 * Physically slice each planned episode's exact source lines into `episodes_src/epNNNN.txt`
 * so Phase 2 sub-agents NEVER read a multi-million-char full novel file.
 */
export function materializeEpisodeSourceSlices(params: {
  lines: string[]
  window: PlanningWindow
  episodes: PlannedEpisode[]
  workDir: string
}): Map<number, string> {
  const outDir = path.join(params.workDir, 'episodes_src')
  fs.mkdirSync(outDir, { recursive: true })
  const result = new Map<number, string>()
  const totalWinLines = Math.max(1, params.window.endLine - params.window.startLine + 1)

  for (let i = 0; i < params.episodes.length; i++) {
    const ep = params.episodes[i]!
    let sLine = ep.startLine
    let eLine = ep.endLine
    if (!sLine || !eLine || sLine < 1 || eLine < sLine || sLine > params.lines.length) {
      // Fallback: even proportional slice inside the current window with 4-line overlap
      const perEp = Math.max(1, Math.ceil(totalWinLines / Math.max(1, params.episodes.length)))
      sLine = Math.max(params.window.startLine, params.window.startLine + i * perEp - 2)
      eLine = Math.min(params.window.endLine, params.window.startLine + (i + 1) * perEp + 2)
    } else {
      sLine = Math.max(1, sLine)
      eLine = Math.min(params.lines.length, eLine)
    }
    const sliceText = params.lines.slice(sLine - 1, eLine).join('\n').trim()
    const outPath = path.join(outDir, `ep${String(ep.episode).padStart(4, '0')}.txt`)
    fs.writeFileSync(outPath, `${sliceText}\n`, 'utf8')
    result.set(ep.episode, outPath)
  }
  return result
}

/**
 * Deterministically merge incremental registries delta into global registries.json,
 * locking first-seen character voices permanently across multi-million-char novels.
 */
export function mergeGlobalRegistries(globalPath: string, deltaPath: string): void {
  if (!fs.existsSync(deltaPath)) return
  let delta: Record<string, unknown>
  try { delta = JSON.parse(fs.readFileSync(deltaPath, 'utf8')) as Record<string, unknown> } catch { return }

  if (!fs.existsSync(globalPath)) {
    fs.writeFileSync(globalPath, JSON.stringify(delta, null, 2), 'utf8')
    return
  }
  let base: Record<string, unknown>
  try { base = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as Record<string, unknown> } catch {
    fs.writeFileSync(globalPath, JSON.stringify(delta, null, 2), 'utf8')
    return
  }

  const mergeListByKey = (keyField: string, baseArr: unknown, deltaArr: unknown) => {
    const out: Record<string, unknown>[] = Array.isArray(baseArr) ? [...baseArr] as Record<string, unknown>[] : []
    const byKey = new Map<string, number>()
    out.forEach((item, idx) => {
      const k = String(item?.[keyField] ?? '').trim()
      if (k) byKey.set(k, idx)
    })
    if (!Array.isArray(deltaArr)) return out
    for (const raw of deltaArr) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const k = String(item[keyField] ?? '').trim()
      if (!k) continue
      const existingIdx = byKey.get(k)
      if (existingIdx === undefined) {
        byKey.set(k, out.length)
        out.push(item)
      } else {
        const prev = out[existingIdx]!
        // Lock first-seen voice permanently; union asset/state arrays
        const mergedAssets = Array.isArray(prev.assets) || Array.isArray(item.assets)
          ? [...new Set([...(Array.isArray(prev.assets) ? prev.assets : []), ...(Array.isArray(item.assets) ? item.assets : [])])]
          : undefined
        const mergedStates = Array.isArray(prev.states) || Array.isArray(item.states)
          ? [...new Set([...(Array.isArray(prev.states) ? prev.states : []), ...(Array.isArray(item.states) ? item.states : [])])]
          : undefined
        out[existingIdx] = {
          ...prev,
          ...(mergedAssets ? { assets: mergedAssets } : {}),
          ...(mergedStates ? { states: mergedStates } : {}),
          ...(prev.voice ? { voice: prev.voice } : item.voice ? { voice: item.voice } : {}),
        }
      }
    }
    return out
  }

  const merged: Record<string, unknown> = {
    ...base,
    characters: mergeListByKey('name', base.characters, delta.characters),
    scenes: mergeListByKey('asset', base.scenes, delta.scenes),
    props: mergeListByKey('name', base.props, delta.props),
    creatures: mergeListByKey('name', base.creatures, delta.creatures),
    masses: [...new Set([
      ...(Array.isArray(base.masses) ? base.masses : []),
      ...(Array.isArray(delta.masses) ? delta.masses : []),
    ])],
  }
  fs.writeFileSync(globalPath, JSON.stringify(merged, null, 2), 'utf8')
}
