import { readZipArchive } from './readZipArchive'

export type ImportedScriptChapter = {
  title: string
  script: string
  sourcePath?: string
  sourceStart?: number
  sourceEnd?: number
}

export type ImportedScriptEpisode = {
  title: string
  number?: number
  script: string
  sourcePath?: string
  sourceChapters?: ImportedScriptChapter[]
  sceneEstimates?: { sceneId: string; seconds: number }[]
  expectedDuration?: number
}

export type ScriptImportResult = {
  episodes: ImportedScriptEpisode[]
  warnings: string[]
  skipped: string[]
  sourceCount: number
  sceneGrouped: boolean
}

export type ExistingScriptEpisode = {
  id: string
  number: number
  title: string
  hasScript: boolean
  hasStoryboard: boolean
  hasVideo: boolean
}

export type ScriptImportStrategy = 'merge' | 'append' | 'current'

export type PlannedScriptImportItem = {
  episode: ImportedScriptEpisode
  number: number
  title: string
  action: 'create' | 'update'
  targetEpisodeId?: string
  targetLabel?: string
  protectedExisting?: boolean
}

const MAX_SCRIPT_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_SCRIPT_BYTES = 64 * 1024 * 1024
const MAX_SCRIPT_FILES = 500
const MAX_DOCX_XML_BYTES = 32 * 1024 * 1024

const SCRIPT_TEXT_EXT = /\.(?:txt|md|markdown)$/iu
const DOCX_EXT = /\.docx$/iu
const ZIP_EXT = /\.zip$/iu

const chineseDigits: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}
const chineseUnits: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
const episodeMarker =
  /^(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*集|(?:episode|ep)\.?\s*([0-9]+))/iu

function parseEpisodeNumber(label: string): number | undefined {
  if (/^\d+$/u.test(label)) {
    const value = Number(label)
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  if (/^[零〇一二两三四五六七八九]+$/u.test(label)) {
    const value = Number(Array.from(label, (char) => chineseDigits[char]).join(''))
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  let total = 0
  let group = 0
  let digit = 0
  for (const char of label) {
    if (char in chineseDigits) digit = chineseDigits[char]!
    else if (char in chineseUnits) {
      group += (digit || 1) * chineseUnits[char]!
      digit = 0
    } else if (char === '万') {
      total += (group + digit || 1) * 10000
      group = 0
      digit = 0
    } else return undefined
  }
  const result = total + group + digit
  return result > 0 ? result : undefined
}

function episodeHeading(line: string): { title: string; number: number } | undefined {
  // Markdown 标题与方括号只用于识别，原始标题行完整留在剧本里。
  const title = line
    .trim()
    .replace(/^#{1,6}\s*/u, '')
    .replace(/\s+#+$/u, '')
    .trim()
  const normalized = title.normalize('NFKC')
  const wrapped = /^[【\[]/u.test(normalized)
  const content = wrapped ? normalized.slice(1).trimStart() : normalized
  const match = episodeMarker.exec(content)
  if (!match) return
  const rest = content.slice(match[0].length)
  if (rest && !/^[\s:|\-—–]/u.test(rest) && !(wrapped && /^[】\]]/u.test(rest))) return
  const number = parseEpisodeNumber((match[1] || match[2])!)
  if (number !== undefined) return { title, number }
}

function filenameEpisodeNumber(title: string): number | undefined {
  const normalized = title.normalize('NFKC')
  const match =
    normalized.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*集/u) ??
    normalized.match(/(?:^|[^a-z0-9])(?:episode|ep)[\s._-]*(\d+)(?=$|[^a-z0-9])/iu) ??
    normalized.match(/^(\d+)$/u)
  return match?.[1] ? parseEpisodeNumber(match[1]) : undefined
}

function stripScriptExtension(name: string) {
  return name.replace(/\.(?:txt|md|markdown|docx)$/iu, '').trim()
}

function isIgnoredEntryPath(rawPath: string) {
  const parts = rawPath.replace(/\\/gu, '/').split('/').filter(Boolean)
  if (!parts.length) return true
  if (rawPath.endsWith('/')) return true
  return parts.some(
    part =>
      part === '__MACOSX' ||
      part.startsWith('.') ||
      part.startsWith('~$') ||
      part.toLowerCase() === 'thumbs.db',
  )
}

export function decodeScriptBytes(bytes: Uint8Array): string {
  const decode = (encoding: string) => new TextDecoder(encoding, { fatal: true }).decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode('utf-16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode('utf-16be')
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decode('utf-8')
  try {
    return decode('utf-8')
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/giu, (whole, hex, dec, named) => {
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    switch (named.toLowerCase()) {
      case 'amp': return '&'
      case 'lt': return '<'
      case 'gt': return '>'
      case 'quot': return '"'
      case 'apos': return "'"
      default: return whole
    }
  })
}

/** 从 DOCX 的 word/document.xml 纯 JS 提取段落文本，不依赖浏览器 DOMParser，前后端和单测行为一致。 */
export function extractDocxXmlText(xml: string): string {
  // 去掉 Word 修订模式中被删除的文本，避免把旧删稿带入剧本。
  const cleaned = xml
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/gu, '')
    .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/gu, '')
  const paragraphs: string[] = []
  const paragraphPattern = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gu
  const tokenPattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(?:br|cr)\b[^>]*\/?>|<w:tab\b[^>]*\/?>/gu
  for (const paragraph of cleaned.matchAll(paragraphPattern)) {
    let line = ''
    for (const token of paragraph[1]!.matchAll(tokenPattern)) {
      if (token[1] !== undefined) line += decodeXmlEntities(token[1])
      else if (token[0].startsWith('<w:tab')) line += '\t'
      else line += '\n'
    }
    paragraphs.push(line)
  }
  if (!paragraphs.length) {
    let fallback = ''
    for (const token of cleaned.matchAll(tokenPattern)) {
      if (token[1] !== undefined) fallback += decodeXmlEntities(token[1])
      else if (token[0].startsWith('<w:tab')) fallback += '\t'
      else fallback += '\n'
    }
    return fallback.replace(/\r\n?/gu, '\n').trim()
  }
  return paragraphs.join('\n').replace(/\r\n?/gu, '\n')
}

export async function readDocxText(blob: Blob): Promise<string> {
  let documentXml: Uint8Array | undefined
  for await (const entry of readZipArchive(blob)) {
    const normalized = entry.path.replace(/\\/gu, '/').replace(/^\/+/u, '').toLowerCase()
    if (normalized === 'word/document.xml') {
      documentXml = await entry.read({
        maxUncompressedSize: MAX_DOCX_XML_BYTES,
        maxCompressedSize: MAX_SCRIPT_FILE_BYTES,
      })
      break
    }
  }
  if (!documentXml) throw new Error('DOCX 文件缺少正文内容（word/document.xml）')
  return extractDocxXmlText(new TextDecoder('utf-8').decode(documentXml))
}

/** 连续剧本按独立集标题分割；首集包含标题前的说明，保留正文及原换行。 */
export function splitEpisodeScript(text: string, fallbackTitle: string, sourcePath?: string): ImportedScriptEpisode[] {
  const normalizedText = text.replace(/^\uFEFF/u, '')
  if (!normalizedText.trim()) return []
  const episodes: ImportedScriptEpisode[] = []
  let current: { title: string; number: number } | undefined
  let start = 0
  for (const line of normalizedText.matchAll(/^[^\r\n]+/gmu)) {
    const heading = episodeHeading(line[0])
    if (!heading) continue
    if (current) {
      episodes.push({
        ...current,
        script: normalizedText.slice(start, line.index),
        ...(sourcePath ? { sourcePath } : {}),
      })
      start = line.index!
    }
    current = heading
  }
  if (current) {
    episodes.push({
      ...current,
      script: normalizedText.slice(start),
      ...(sourcePath ? { sourcePath } : {}),
    })
  } else {
    const title = stripScriptExtension(fallbackTitle.trim()) || '未命名剧本'
    const number = filenameEpisodeNumber(title)
    episodes.push({
      title,
      ...(number !== undefined ? { number } : {}),
      script: normalizedText,
      ...(sourcePath ? { sourcePath } : {}),
    })
  }
  return episodes
}

/** 导入单个文本内容：若正文包含 2 个及以上分集标题则自动拆成多集，否则作为单集导入。 */
export function importEpisodeText(text: string, filename: string, sourcePath?: string): ImportedScriptEpisode[] {
  const normalizedText = text.replace(/^\uFEFF/u, '')
  if (!normalizedText.trim()) return []
  const basename = filename.split(/[/\\]/u).pop() ?? ''
  const title = stripScriptExtension(basename)

  const headings: { title: string; number: number }[] = []
  for (const line of normalizedText.matchAll(/^[^\r\n]+/gmu)) {
    const heading = episodeHeading(line[0])
    if (heading) headings.push(heading)
    if (headings.length >= 2) break
  }
  if (headings.length >= 2) {
    return splitEpisodeScript(normalizedText, title || '未命名剧本', sourcePath)
  }

  const numberFromName = filenameEpisodeNumber(title)
  if (numberFromName !== undefined) {
    return [{
      title: title || `第${numberFromName}集`,
      number: numberFromName,
      script: normalizedText,
      ...(sourcePath ? { sourcePath } : {}),
    }]
  }
  if (headings[0]) {
    return [{
      title: title || headings[0].title,
      number: headings[0].number,
      script: normalizedText,
      ...(sourcePath ? { sourcePath } : {}),
    }]
  }
  return [{
    title: title || '未命名剧本',
    script: normalizedText,
    ...(sourcePath ? { sourcePath } : {}),
  }]
}

const titleOrder = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
})

/** 有集号的先按集号排列，无集号的按文件标题自然排序；相同项维持导入顺序。 */
export function sortImportedEpisodes(items: ImportedScriptEpisode[]): ImportedScriptEpisode[] {
  return [...items].sort((a, b) => {
    if (a.number !== undefined && b.number !== undefined) return a.number - b.number
    if (a.number !== undefined) return -1
    if (b.number !== undefined) return 1
    return titleOrder.compare(a.title, b.title)
  })
}

type SceneMarker = { start: number; number: number; sceneId: string }
type EpisodeGroup = {
  number: number
  chapters: ImportedScriptChapter[]
  estimates: Map<string, Set<number>>
  lastSource?: ImportedScriptEpisode
  explicitTitle?: string
}

function sceneMarkers(script: string): SceneMarker[] {
  const markers: SceneMarker[] = []
  for (const line of script.matchAll(/^[^\r\n]+/gmu)) {
    if (!line[0].includes('场次')) continue
    const plain = line[0].normalize('NFKC').replaceAll('**', '').trim()
    const match = /^(?:#{1,6}\s*)?(?:场次|【场次】|\[场次\])\s*:\s*(\d+)\s*[-–—]\s*(\d+)\s*$/u.exec(plain)
    if (!match) continue
    const number = Number(match[1])
    const scene = Number(match[2])
    if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(scene)) continue
    markers.push({
      start: line.index!,
      number,
      sceneId: number + '-' + String(scene).padStart(2, '0'),
    })
  }
  return markers
}

function compareChapters(a: ImportedScriptEpisode, b: ImportedScriptEpisode) {
  if (a.number !== undefined && b.number !== undefined && a.number !== b.number) {
    return a.number - b.number
  }
  const chapterHeading = /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*章/u
  const first = chapterHeading.exec(a.title.normalize('NFKC'))
  const second = chapterHeading.exec(b.title.normalize('NFKC'))
  if (first && second) {
    const left = parseEpisodeNumber(first[1]!)
    const right = parseEpisodeNumber(second[1]!)
    if (left !== undefined && right !== undefined && left !== right) return left - right
  }
  return (
    titleOrder.compare(a.title, b.title) ||
    titleOrder.compare(a.sourcePath || '', b.sourcePath || '')
  )
}

function chapterSlice(source: ImportedScriptEpisode, start: number, end: number): ImportedScriptChapter {
  return {
    title: source.title,
    script: source.script.slice(start, end),
    ...(source.sourcePath ? { sourcePath: source.sourcePath } : {}),
    sourceStart: start,
    sourceEnd: end,
  }
}

function appendSceneText(
  group: EpisodeGroup,
  sceneId: string,
  source: ImportedScriptEpisode,
  start: number,
  end: number,
) {
  if (start === end) return
  const part = chapterSlice(source, start, end)
  const values = group.estimates.get(sceneId)!
  for (const line of part.script.matchAll(/^[^\r\n]+/gmu)) {
    if (!line[0].includes('本场预计时长')) continue
    const plain = line[0].normalize('NFKC').replaceAll('**', '').trim()
    const estimate =
      /^(?:【本场预计时长】|\[本场预计时长\]|本场预计时长)\s*:\s*(\d+(?:\.\d+)?)\s*秒\s*$/u.exec(plain)
    const seconds = Number(estimate?.[1])
    if (Number.isFinite(seconds) && seconds > 0) values.add(seconds)
  }
  const last = group.chapters.at(-1)
  if (group.lastSource === source && last?.sourceEnd === start) {
    last.script += part.script
    last.sourceEnd = end
  } else {
    group.chapters.push(part)
  }
  group.lastSource = source
}

/** 若剧本包含「场次 N-M」标记，按集号自动归并跨章内容并汇总场次预计时长；否则直接按集号/标题排序。 */
export function groupImportedEpisodes(items: ImportedScriptEpisode[]): {
  episodes: ImportedScriptEpisode[]
  warnings: string[]
  sourceCount: number
  sceneGrouped: boolean
} {
  const sources = [...items]
    .sort(compareChapters)
    .map((source) => ({ source, markers: sceneMarkers(source.script) }))
  const hasMarkers = sources.some(({ markers }) => markers.length)
  if (!hasMarkers) {
    return {
      episodes: sortImportedEpisodes(items),
      warnings: [],
      sourceCount: items.length,
      sceneGrouped: false,
    }
  }

  // 如果每条 source 自身已经按集标题分好且只包含单一集号，同时不存在跨文档合并需求，直接保留独立集并附上预计时长。
  const distinctEpisodeNumbers = new Set(
    sources.flatMap(({ markers }) => markers.map(marker => marker.number)),
  )
  const alreadySeparatedByEpisode =
    items.every(item => item.number !== undefined) &&
    sources.every(({ source, markers }) => markers.length > 0 && markers.every(marker => marker.number === source.number)) &&
    distinctEpisodeNumbers.size === items.length

  const groups = new Map<number, EpisodeGroup>()
  const unresolved: ImportedScriptEpisode[] = []
  const warnings: string[] = []
  let active: { group: EpisodeGroup; sceneId: string } | undefined

  for (const { source, markers } of sources) {
    if (!active && !markers.length) {
      unresolved.push({
        ...source,
        sourceChapters: [chapterSlice(source, 0, source.script.length)],
      })
      warnings.push(
        `${source.sourcePath || source.title} 没有场次标记，前面也没有可承接的场次，将单独保留。`,
      )
      continue
    }
    let start = 0
    for (const [index, marker] of markers.entries()) {
      if (active && (index > 0 || source.script.slice(0, marker.start).trim())) {
        appendSceneText(active.group, active.sceneId, source, start, marker.start)
        start = marker.start
      }
      let group = groups.get(marker.number)
      if (!group) {
        group = {
          number: marker.number,
          chapters: [],
          estimates: new Map(),
          ...(alreadySeparatedByEpisode ? { explicitTitle: source.title } : {}),
        }
        groups.set(marker.number, group)
      }
      if (!group.estimates.has(marker.sceneId)) group.estimates.set(marker.sceneId, new Set())
      active = { group, sceneId: marker.sceneId }
    }
    if (active) appendSceneText(active.group, active.sceneId, source, start, source.script.length)
  }

  const episodes: ImportedScriptEpisode[] = []
  for (const { number, chapters, estimates, explicitTitle } of groups.values()) {
    const sceneEstimates: NonNullable<ImportedScriptEpisode['sceneEstimates']> = []
    for (const [sceneId, values] of estimates) {
      if (values.size === 1) sceneEstimates.push({ sceneId, seconds: [...values][0]! })
      else if (values.size > 1) {
        warnings.push(
          `第${number}集场次 ${sceneId} 的预计时长冲突（${[...values].join('、')}秒），请核对原文。`,
        )
      }
    }
    const total = sceneEstimates.reduce((sum, row) => sum + row.seconds, 0)
    const script = chapters.reduce((text, chapter) => {
      const joiner = text && !/[\r\n]$/u.test(text) && !/^[\r\n]/u.test(chapter.script) ? '\n' : ''
      return text + joiner + chapter.script
    }, '')
    episodes.push({
      number,
      title: explicitTitle || [...new Set(chapters.map((chapter) => chapter.title))].join('、'),
      script,
      sourceChapters: chapters,
      ...(sceneEstimates.length ? { sceneEstimates } : {}),
      ...(sceneEstimates.length === estimates.size && total > 0
        ? { expectedDuration: Number(total.toFixed(9)) }
        : {}),
    })
  }
  return {
    episodes: [...episodes.sort((a, b) => a.number! - b.number!), ...unresolved],
    warnings,
    sourceCount: items.length,
    sceneGrouped: true,
  }
}

export function parsePastedScript(text: string, fallbackTitle = '未命名剧本'): ScriptImportResult {
  const trimmed = text.replace(/^\uFEFF/u, '')
  if (!trimmed.trim()) {
    return { episodes: [], warnings: [], skipped: [], sourceCount: 0, sceneGrouped: false }
  }
  const split = importEpisodeText(trimmed, fallbackTitle)
  const grouped = groupImportedEpisodes(split)
  return {
    episodes: grouped.episodes,
    warnings: grouped.warnings,
    skipped: [],
    sourceCount: 1,
    sceneGrouped: grouped.sceneGrouped,
  }
}

export async function readScriptImportFiles(
  files: readonly (Blob & { name?: string; webkitRelativePath?: string })[],
): Promise<ScriptImportResult> {
  const rawItems: ImportedScriptEpisode[] = []
  const warnings: string[] = []
  const skipped: string[] = []
  let sourceCount = 0
  let totalBytes = 0

  function countScriptBytes(bytes: number, label: string) {
    totalBytes += bytes
    if (totalBytes > MAX_TOTAL_SCRIPT_BYTES) {
      throw new Error(`本次读取的剧本文本累计超过 ${Math.round(MAX_TOTAL_SCRIPT_BYTES / 1024 / 1024)} MB，请分批导入。`)
    }
    sourceCount++
    if (sourceCount > MAX_SCRIPT_FILES) {
      throw new Error(`单次最多导入 ${MAX_SCRIPT_FILES} 个剧本文件（超出于 ${label}），请分批导入。`)
    }
  }

  for (const file of files) {
    const name = file.name || '未命名文件'
    const relativePath = file.webkitRelativePath || name
    if (isIgnoredEntryPath(relativePath)) continue

    if (ZIP_EXT.test(name)) {
      let matchedInZip = 0
      try {
        for await (const entry of readZipArchive(file, {
          onInvalidName: message => warnings.push(`${name}：${message}`),
        })) {
          if (isIgnoredEntryPath(entry.path)) continue
          const entryName = entry.path.split(/[/\\]/u).pop() || entry.path
          if (SCRIPT_TEXT_EXT.test(entryName)) {
            countScriptBytes(entry.uncompressedSize, entry.path)
            const bytes = await entry.read({
              maxUncompressedSize: MAX_SCRIPT_FILE_BYTES,
              maxCompressedSize: MAX_SCRIPT_FILE_BYTES,
            })
            const parsed = importEpisodeText(decodeScriptBytes(bytes), entryName, `${name}/${entry.path}`)
            if (parsed.length) {
              rawItems.push(...parsed)
              matchedInZip++
            } else {
              skipped.push(`${entry.path}（空文件）`)
            }
          } else if (DOCX_EXT.test(entryName)) {
            countScriptBytes(entry.uncompressedSize, entry.path)
            const bytes = await entry.read({
              maxUncompressedSize: MAX_SCRIPT_FILE_BYTES,
              maxCompressedSize: MAX_SCRIPT_FILE_BYTES,
            })
            try {
              const text = await readDocxText(new Blob([bytes as BlobPart]))
              const parsed = importEpisodeText(text, entryName, `${name}/${entry.path}`)
              if (parsed.length) {
                rawItems.push(...parsed)
                matchedInZip++
              } else {
                skipped.push(`${entry.path}（无正文）`)
              }
            } catch (error) {
              warnings.push(`${entry.path}：${error instanceof Error ? error.message : 'DOCX 解析失败'}`)
            }
          } else {
            skipped.push(entry.path)
          }
        }
      } catch (error) {
        warnings.push(`${name}：${error instanceof Error ? error.message : 'ZIP 读取失败'}`)
      }
      if (!matchedInZip) warnings.push(`${name} 中没有可识别的剧本文件（支持 .txt / .md / .docx）。`)
      continue
    }

    if (DOCX_EXT.test(name)) {
      if (file.size > MAX_SCRIPT_FILE_BYTES) {
        warnings.push(`${relativePath} 超过 16 MB，已跳过。`)
        continue
      }
      countScriptBytes(file.size, relativePath)
      try {
        const text = await readDocxText(file)
        const parsed = importEpisodeText(text, name, relativePath)
        if (parsed.length) rawItems.push(...parsed)
        else skipped.push(`${relativePath}（无正文）`)
      } catch (error) {
        warnings.push(`${relativePath}：${error instanceof Error ? error.message : 'DOCX 解析失败'}`)
      }
      continue
    }

    if (SCRIPT_TEXT_EXT.test(name)) {
      if (file.size > MAX_SCRIPT_FILE_BYTES) {
        warnings.push(`${relativePath} 超过 16 MB，已跳过。`)
        continue
      }
      countScriptBytes(file.size, relativePath)
      const bytes = new Uint8Array(await file.arrayBuffer())
      const parsed = importEpisodeText(decodeScriptBytes(bytes), name, relativePath)
      if (parsed.length) rawItems.push(...parsed)
      else skipped.push(`${relativePath}（空文件）`)
      continue
    }

    skipped.push(relativePath)
  }

  const grouped = groupImportedEpisodes(rawItems)
  return {
    episodes: grouped.episodes,
    warnings: [...warnings, ...grouped.warnings],
    skipped,
    sourceCount,
    sceneGrouped: grouped.sceneGrouped,
  }
}

/** 规划每个待导入剧本的落库方式：新增分集、覆盖已有可编辑集，或导入到当前分集。 */
export function planScriptImport(
  items: readonly ImportedScriptEpisode[],
  existingEpisodes: readonly ExistingScriptEpisode[],
  strategy: ScriptImportStrategy,
  currentEpisodeId?: string,
): PlannedScriptImportItem[] {
  const existingById = new Map(existingEpisodes.map(episode => [episode.id, episode]))
  const current = currentEpisodeId ? existingById.get(currentEpisodeId) : undefined

  if (strategy === 'current' && current && items.length === 1) {
    const episode = items[0]!
    return [{
      episode,
      number: episode.number ?? current.number,
      title: episode.title.trim() || current.title || `第${current.number}集`,
      action: 'update',
      targetEpisodeId: current.id,
      targetLabel: `第 ${current.number} 集 · ${current.title}`,
      protectedExisting: current.hasStoryboard || current.hasVideo,
    }]
  }

  let nextNumber = existingEpisodes.reduce((max, episode) => Math.max(max, episode.number), 0) + 1
  const claimedTargetIds = new Set<string>()
  const onlySingleBlankPlaceholder =
    existingEpisodes.length === 1 &&
    !existingEpisodes[0]!.hasScript &&
    !existingEpisodes[0]!.hasStoryboard &&
    !existingEpisodes[0]!.hasVideo

  return items.map((episode, index) => {
    const preferredNumber = episode.number
    if (strategy === 'merge') {
      // 新建项目默认自带一个空白分集：导入第一集时直接复用该空白集，避免多出一个空壳。
      if (onlySingleBlankPlaceholder && index === 0 && !claimedTargetIds.has(existingEpisodes[0]!.id)) {
        const placeholder = existingEpisodes[0]!
        claimedTargetIds.add(placeholder.id)
        const number = preferredNumber ?? placeholder.number
        nextNumber = Math.max(nextNumber, number + 1)
        return {
          episode,
          number,
          title: episode.title.trim() || `第${number}集`,
          action: 'update',
          targetEpisodeId: placeholder.id,
          targetLabel: `第 ${placeholder.number} 集 · ${placeholder.title}（空白分集）`,
        }
      }
      if (preferredNumber !== undefined) {
        const match = existingEpisodes.find(
          candidate => candidate.number === preferredNumber && !claimedTargetIds.has(candidate.id),
        )
        if (match) {
          if (!match.hasStoryboard && !match.hasVideo) {
            claimedTargetIds.add(match.id)
            return {
              episode,
              number: preferredNumber,
              title: episode.title.trim() || match.title || `第${preferredNumber}集`,
              action: 'update',
              targetEpisodeId: match.id,
              targetLabel: `第 ${match.number} 集 · ${match.title}`,
            }
          }
          // 已有分镜或成片的分集默认受保护，追加为新分集而不误覆盖。
          const assignedNumber = nextNumber++
          return {
            episode,
            number: assignedNumber,
            title: episode.title.trim() || `第${assignedNumber}集`,
            action: 'create',
            protectedExisting: true,
            targetLabel: `第 ${match.number} 集已有分镜，改为新增第 ${assignedNumber} 集`,
          }
        }
      }
    }

    const assignedNumber =
      strategy === 'append'
        ? nextNumber++
        : preferredNumber !== undefined
          ? Math.max(preferredNumber, 1)
          : nextNumber++
    nextNumber = Math.max(nextNumber, assignedNumber + 1)
    return {
      episode,
      number: assignedNumber,
      title: episode.title.trim() || `第${assignedNumber}集`,
      action: 'create',
    }
  })
}
