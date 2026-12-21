import fs from 'node:fs'
import path from 'node:path'

export interface NovelChapterMeta {
  index: number
  title: string
  chars: number
  startLine: number
  endLine: number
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

export interface PlannedEpisode {
  episode: number
  title: string
  startLine?: number
  endLine?: number
  notes?: string
  sourceFile?: string
}

export interface ParsedScriptEpisode {
  number: number
  title: string
  script: string
  sceneCount: number
}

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
    if (CHAPTER_HEADING_RE.test(trimmed)) headingLines.push({ line: i + 1, title: trimmed })
  }

  const chapters: NovelChapterMeta[] = []
  if (headingLines.length >= 2) {
    for (let i = 0; i < headingLines.length; i++) {
      const startLine = i === 0 ? 1 : headingLines[i]!.line
      const endLine = i + 1 < headingLines.length ? headingLines[i + 1]!.line - 1 : lines.length
      const chars = lines.slice(startLine - 1, endLine).join('\n').length
      chapters.push({ index: i + 1, title: headingLines[i]!.title, chars, startLine, endLine })
    }
    return { lines, chapters }
  }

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
  fs.writeFileSync(path.join(params.workDir, 'novel_source.txt'), normalizeText(params.sourceText), 'utf8')

  const windows: PlanningWindow[] = []
  let bucket: NovelChapterMeta[] = []
  let bucketChars = 0

  const flush = () => {
    if (bucket.length === 0) return
    const winIdx = windows.length + 1
    const sLine = bucket[0]!.startLine
    const eLine = bucket[bucket.length - 1]!.endLine
    const numbered = lines.slice(sLine - 1, eLine).map((l, offset) => `L${sLine + offset}: ${l}`).join('\n')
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
  fs.writeFileSync(
    path.join(params.workDir, 'novel_index.json'),
    JSON.stringify({ totalChapters: chapters.length, selectedChapters: list.length, totalSelectedChars, windows }, null, 2),
    'utf8',
  )
  return { windows, lines, totalSelectedChars, selectedChapters: list.length }
}

export function readEpisodePlan(planPath: string): PlannedEpisode[] {
  if (!fs.existsSync(planPath)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(planPath, 'utf8')) as { episodes?: unknown } | unknown[]
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.episodes) ? raw.episodes : []
    const out: PlannedEpisode[] = []
    for (let idx = 0; idx < list.length; idx++) {
      const obj = (list[idx] && typeof list[idx] === 'object' ? list[idx] : {}) as Record<string, unknown>
      const num = Number(obj.episode ?? obj.number ?? idx + 1)
      if (!Number.isFinite(num) || num <= 0) continue
      const startLine = Number(obj.startLine ?? obj.start_line)
      const endLine = Number(obj.endLine ?? obj.end_line)
      out.push({
        episode: Math.round(num),
        title: String(obj.title ?? `第${num}集`).trim(),
        ...(Number.isFinite(startLine) && startLine > 0 ? { startLine: Math.round(startLine) } : {}),
        ...(Number.isFinite(endLine) && endLine > 0 ? { endLine: Math.round(endLine) } : {}),
        ...(typeof obj.notes === 'string' ? { notes: obj.notes } : {}),
      })
    }
    return out.sort((a, b) => a.episode - b.episode)
  } catch {
    return []
  }
}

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
  const mergeList = (keyField: string, baseArr: unknown, deltaArr: unknown) => {
    const out: Record<string, unknown>[] = Array.isArray(baseArr) ? [...baseArr] as Record<string, unknown>[] : []
    const byKey = new Map<string, number>()
    out.forEach((item, i) => {
      const k = String(item?.[keyField] ?? item?.name ?? '').trim()
      if (k) byKey.set(k, i)
    })
    if (!Array.isArray(deltaArr)) return out
    for (const raw of deltaArr) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const k = String(item[keyField] ?? item.name ?? '').trim()
      if (!k) continue
      const idx = byKey.get(k)
      if (idx === undefined) {
        byKey.set(k, out.length)
        out.push(item)
      } else {
        const prev = out[idx]!
        const merged = { ...item, ...prev }
        if (Array.isArray(prev.costumes) || Array.isArray(item.costumes)) {
          merged.costumes = [...new Set([...(Array.isArray(prev.costumes) ? prev.costumes : []), ...(Array.isArray(item.costumes) ? item.costumes : [])])]
        }
        out[idx] = merged
      }
    }
    return out
  }
  const next = {
    ...base,
    ...delta,
    characters: mergeList('name', base.characters, delta.characters),
    scenes: mergeList('name', base.scenes, delta.scenes),
    props: mergeList('name', base.props, delta.props),
    creatures: mergeList('name', base.creatures, delta.creatures),
    crowds: mergeList('name', base.crowds, delta.crowds),
  }
  fs.writeFileSync(globalPath, JSON.stringify(next, null, 2), 'utf8')
}

export function slicePlannedWindows(workDir: string): { totalEpisodes: number; episodes: PlannedEpisode[] } {
  const indexFile = path.join(workDir, 'novel_index.json')
  const sourceFile = path.join(workDir, 'novel_source.txt')
  if (!fs.existsSync(indexFile) || !fs.existsSync(sourceFile)) {
    throw new Error(`请先执行 chunk-novel 初始化目录：${workDir}`)
  }
  const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as { windows: PlanningWindow[] }
  const lines = normalizeText(fs.readFileSync(sourceFile, 'utf8')).split('\n')
  const registriesPath = path.join(workDir, 'registries.json')
  const outDir = path.join(workDir, 'episodes_src')
  fs.mkdirSync(outDir, { recursive: true })

  let nextEp = 1
  const all: PlannedEpisode[] = []
  for (const win of idx.windows) {
    const planPath = path.join(workDir, `win_${win.windowIndex}_plan.json`)
    const deltaPath = path.join(workDir, `win_${win.windowIndex}_reg_delta.json`)
    if (fs.existsSync(deltaPath)) mergeGlobalRegistries(registriesPath, deltaPath)
    const planned = readEpisodePlan(planPath)
    if (!planned.length) continue
    const totalWinLines = Math.max(1, win.endLine - win.startLine + 1)
    for (let i = 0; i < planned.length; i++) {
      const ep = planned[i]!
      const epNum = nextEp++
      let sLine = ep.startLine ?? 0
      let eLine = ep.endLine ?? 0
      if (sLine < 1 || eLine < sLine || sLine > lines.length) {
        const perEp = Math.max(1, Math.ceil(totalWinLines / planned.length))
        sLine = Math.max(win.startLine, win.startLine + i * perEp - 2)
        eLine = Math.min(win.endLine, win.startLine + (i + 1) * perEp + 2)
      } else {
        eLine = Math.min(lines.length, eLine)
      }
      const slicePath = path.join(outDir, `ep${String(epNum).padStart(4, '0')}.txt`)
      fs.writeFileSync(slicePath, `${lines.slice(sLine - 1, eLine).join('\n').trim()}\n`, 'utf8')
      all.push({ ...ep, episode: epNum, startLine: sLine, endLine: eLine, sourceFile: slicePath })
    }
  }
  fs.writeFileSync(path.join(workDir, 'episode_plan.json'), JSON.stringify({ episodes: all }, null, 2), 'utf8')
  return { totalEpisodes: all.length, episodes: all }
}

export function parseStandardScriptEpisodes(text: string): ParsedScriptEpisode[] {
  const chunks = text.replace(/\r\n/g, '\n').split(/(?=^第\d+集[：:])/gmu)
  const out: ParsedScriptEpisode[] = []
  for (const chunk of chunks) {
    const trimmed = chunk.trim()
    const m = /^第(\d+)集[：:]\s*([^\n]+)/u.exec(trimmed)
    if (!m) continue
    const number = Number.parseInt(m[1]!, 10)
    const title = m[2]!.trim().replace(/^第\d+集[·：:\s]*/u, '').trim() || m[2]!.trim()
    const sceneCount = trimmed.match(/^\*{0,2}场次\*{0,2}[：:]/gmu)?.length ?? 0
    out.push({ number, title, script: `${trimmed}\n`, sceneCount })
  }
  return out.sort((a, b) => a.number - b.number)
}
