import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import {
  isSameScriptVideoSceneAssetVersion,
  parseScriptVideoSceneLocation,
  scriptVideoSceneLocationKey,
  splitCompoundSceneSegments,
  type ScriptVideoSceneLocation,
} from './script-video-asset-package.js'
import {
  scriptVideoAssetOccurrenceSchema,
  type ScriptVideoAssetOccurrence,
} from './script-video-asset-scenes.js'

export type ScriptVideoManifestAssetKind = 'character' | 'scene' | 'prop' | 'creature'
export type ScriptVideoManifestRole = 'scene' | 'character' | 'crowd' | 'voice_only' | 'prop' | 'creature'

export type ScriptVideoChunkSceneManifest = {
  isStructured: boolean
  sceneHeadingsRaw: string[]
  castHeadings: string[]
  crowdHeadings: string[]
  propHeadings: string[]
  creatureHeadings: string[]
  voiceOnlyHeadings: string[]
  occurrencesByKey: Map<string, ScriptVideoAssetOccurrence[]>
}

type SourceLike = { title: string; script: string; episodeNumber?: number }
type ChunkLike = { source: SourceLike; offset: number; end: number; text: string; kinds: readonly ScriptVideoManifestAssetKind[] }
type SceneRangeLike = { id: string; title: string; start: number; end: number }

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
export const normalizeManifestHandle = (value: string) =>
  normalize(value).replace(/\(/gu, '（').replace(/\)/gu, '）').replace(/[-_－＿‐‑‒–—―]/gu, '_')

export const manifestLookupKey = (kind: ScriptVideoManifestAssetKind, name: string) =>
  `${kind}:${normalizeManifestHandle(name)}`

const emptyManifestEntry = /^(?:无|暂无|没有|空|略|无(?:人物|角色|道具|生物|群众|群像|动物)|none|null|n\/a|[-—–―/／]+)$/iu
const genericNonCharacterSpeaker = /^(?:旁白|画外音|音效|环境音|背景音|配乐|音乐|群声|众人|百姓|系统提示音)$/iu

const sceneHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:场景|地点|场所)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u
const castHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:人物|出场人物|角色|出场角色)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u
const crowdHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:群众|群像|群演|出场群众|群体)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u
const propHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:道具|关键道具|出场道具|器物)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u
const creatureHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:生物|动物|灵兽|坐骑|妖兽|出场生物)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u
const voiceHeadingLine = /^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)?(?:\*{1,2})?(?:音色|配音|声线)(?:\*{1,2})?[ \t]*[：:][ \t]*(.+)$/u

const MAX_HEADER_SCAN_LINES = 16

export function splitManifestList(rawBody: string): string[] {
  const body = rawBody.replace(/\*{1,2}/gu, '').trim()
  const entries: string[] = []
  for (const raw of body.split(/[、，,；;｜|](?![^（(【\[]*[）)】\]])/u)) {
    const entry = raw.trim().replace(/^@/u, '').replace(/[。.;；]+$/u, '').trim()
    if (!entry || entry.length > 80 || emptyManifestEntry.test(entry)) continue
    entries.push(entry)
  }
  return entries
}

function splitSceneBody(rawBody: string): string[] {
  const body = rawBody.replace(/\*{1,2}/gu, '').trim().replace(/[。.;；]+$/u, '').trim()
  if (!body || emptyManifestEntry.test(body)) return []
  return splitCompoundSceneSegments(body)
    .map(seg => seg.trim().replace(/^@/u, ''))
    .filter(seg => seg.length > 0 && seg.length <= 120 && !emptyManifestEntry.test(seg))
}

function parseVoiceSpeakers(rawBody: string): string[] {
  const body = rawBody.replace(/\*{1,2}/gu, '').trim()
  if (!body || emptyManifestEntry.test(body)) return []
  const speakers: string[] = []
  for (const match of body.matchAll(/(?:^|[、，,；;])\s*([^\s、，,；;=＝:：（）()【】\[\]]{1,40})\s*[=＝]/gu)) {
    const name = match[1]!.trim().replace(/^@/u, '')
    if (!name || emptyManifestEntry.test(name) || genericNonCharacterSpeaker.test(name)) continue
    speakers.push(name)
  }
  return speakers
}

function buildHeaderOccurrence(
  source: SourceLike,
  scene: SceneRangeLike | undefined,
  lineOffsetInScript: number,
  lineText: string,
  label: string,
): ScriptVideoAssetOccurrence | undefined {
  const idx = lineText.indexOf(label)
  if (idx < 0) return undefined
  const trimmedFull = lineText.trim()
  let quote: string
  let offset: number
  if (trimmedFull.length <= 160 && trimmedFull.includes(label)) {
    quote = trimmedFull
    offset = lineOffsetInScript + lineText.indexOf(trimmedFull)
  } else {
    const winStart = Math.max(0, idx - 32)
    const winEnd = Math.min(lineText.length, Math.max(idx + label.length + 32, winStart + 140))
    const slice = lineText.slice(winStart, winEnd)
    quote = slice.trim()
    if (!quote.includes(label) || quote.length > 160) return undefined
    offset = lineOffsetInScript + winStart + slice.indexOf(quote)
  }
  const parsed = scriptVideoAssetOccurrenceSchema.safeParse({
    label,
    quote,
    offset,
    sourceTitle: source.title,
    ...(source.episodeNumber !== undefined && { episodeNumber: source.episodeNumber }),
    ...(scene?.id && { sceneId: scene.id }),
    ...(scene?.title && { sceneTitle: scene.title }),
  })
  return parsed.success ? parsed.data : undefined
}

export function extractChunkSceneManifest(
  chunk: ChunkLike,
  scenes: readonly SceneRangeLike[] = [],
): ScriptVideoChunkSceneManifest {
  const overlapping = scenes.filter(scene => scene.end > chunk.offset && scene.start < chunk.end)
  const sceneHeadingsRaw: string[] = []
  const castHeadings: string[] = []
  const crowdHeadings: string[] = []
  const propHeadings: string[] = []
  const creatureHeadings: string[] = []
  const rawVoiceSpeakers: string[] = []
  const occurrencesByKey = new Map<string, ScriptVideoAssetOccurrence[]>()

  const seenScene = new Set<string>()
  const seenCast = new Set<string>()
  const seenCrowd = new Set<string>()
  const seenProp = new Set<string>()
  const seenCreature = new Set<string>()
  const seenVoice = new Set<string>()

  const pushUnique = (target: string[], seen: Set<string>, items: readonly string[]) => {
    for (const item of items) {
      const key = normalizeManifestHandle(item)
      if (!key || seen.has(key)) continue
      seen.add(key)
      target.push(item)
    }
  }

  const recordOccurrences = (
    kind: ScriptVideoManifestAssetKind,
    items: readonly string[],
    scene: SceneRangeLike | undefined,
    lineOffset: number,
    lineText: string,
  ) => {
    // Only record occurrence evidence when the line lies within or belongs to an active scene of this chunk.
    if (lineOffset < chunk.offset || lineOffset >= chunk.end) return
    for (const item of items) {
      const occ = buildHeaderOccurrence(chunk.source, scene, lineOffset, lineText, item)
      if (!occ) continue
      const key = manifestLookupKey(kind, item)
      const list = occurrencesByKey.get(key) ?? []
      list.push(occ)
      occurrencesByKey.set(key, list)
    }
  }

  let structuredSceneCount = 0
  const blocks = overlapping.length
    ? overlapping.map(scene => ({
        scene,
        baseOffset: scene.start,
        text: chunk.source.script.slice(scene.start, Math.min(scene.end, scene.start + 2_400)),
        limitLines: MAX_HEADER_SCAN_LINES,
      }))
    : [{
        scene: undefined,
        baseOffset: chunk.offset,
        text: chunk.text,
        limitLines: Infinity,
      }]

  for (const block of blocks) {
    let hasScene = false
    let hasCast = false
    let hasProp = false
    let hasAuxCategory = false
    let nonEmptyLines = 0
    for (const match of block.text.matchAll(/^[^\r\n]+/gmu)) {
      const line = match[0]
      if (!line.trim()) continue
      nonEmptyLines++
      if (nonEmptyLines > block.limitLines) break
      const lineOffset = block.baseOffset + match.index

      const sceneMatch = sceneHeadingLine.exec(line)
      if (sceneMatch) {
        hasScene = true
        const items = splitSceneBody(sceneMatch[1]!)
        if (chunk.kinds.includes('scene')) {
          pushUnique(sceneHeadingsRaw, seenScene, items)
          recordOccurrences('scene', items, block.scene, lineOffset, line)
        }
        continue
      }
      const castMatch = castHeadingLine.exec(line)
      if (castMatch) {
        hasCast = true
        const items = splitManifestList(castMatch[1]!)
        if (chunk.kinds.includes('character')) {
          pushUnique(castHeadings, seenCast, items)
          recordOccurrences('character', items, block.scene, lineOffset, line)
        }
        continue
      }
      const crowdMatch = crowdHeadingLine.exec(line)
      if (crowdMatch) {
        hasAuxCategory = true
        const items = splitManifestList(crowdMatch[1]!)
        if (chunk.kinds.includes('character')) {
          pushUnique(crowdHeadings, seenCrowd, items)
          recordOccurrences('character', items, block.scene, lineOffset, line)
        }
        continue
      }
      const propMatch = propHeadingLine.exec(line)
      if (propMatch) {
        hasProp = true
        const items = splitManifestList(propMatch[1]!)
        if (chunk.kinds.includes('prop')) {
          pushUnique(propHeadings, seenProp, items)
          recordOccurrences('prop', items, block.scene, lineOffset, line)
        }
        continue
      }
      const creatureMatch = creatureHeadingLine.exec(line)
      if (creatureMatch) {
        hasAuxCategory = true
        const items = splitManifestList(creatureMatch[1]!)
        if (chunk.kinds.includes('creature')) {
          pushUnique(creatureHeadings, seenCreature, items)
          recordOccurrences('creature', items, block.scene, lineOffset, line)
        }
        continue
      }
      const voiceMatch = voiceHeadingLine.exec(line)
      if (voiceMatch) {
        hasAuxCategory = true
        const items = parseVoiceSpeakers(voiceMatch[1]!)
        if (chunk.kinds.includes('character')) {
          pushUnique(rawVoiceSpeakers, seenVoice, items)
          recordOccurrences('character', items, block.scene, lineOffset, line)
        }
      }
    }
    if (hasScene && hasCast && hasProp && hasAuxCategory) {
      structuredSceneCount++
    }
  }

  const isStructured = blocks.length > 0 && structuredSceneCount === blocks.length

  const coveredBases = new Set<string>([
    ...castHeadings.flatMap(name => [normalizeManifestHandle(name), normalizeManifestHandle(scriptVideoCharacterBase({ name }))]),
    ...crowdHeadings.map(normalizeManifestHandle),
    ...propHeadings.map(normalizeManifestHandle),
    ...creatureHeadings.map(normalizeManifestHandle),
  ].filter(Boolean))

  const voiceOnlyHeadings = isStructured
    ? rawVoiceSpeakers.filter(speaker => !coveredBases.has(normalizeManifestHandle(speaker)))
    : []

  return {
    isStructured,
    sceneHeadingsRaw,
    castHeadings,
    crowdHeadings,
    propHeadings,
    creatureHeadings,
    voiceOnlyHeadings,
    occurrencesByKey,
  }
}

export function resolveVerbatimSceneHeadingAssetName(
  lineText: string,
  location: ScriptVideoSceneLocation,
): string | undefined {
  const match = sceneHeadingLine.exec(lineText)
  if (!match) return undefined
  const locationKey = scriptVideoSceneLocationKey(location.name)
  for (const cleaned of splitSceneBody(match[1]!)) {
    if (/[\s,，、;；|｜:：/／()（）【】\[\]]/u.test(cleaned)) continue
    if (!/[-_－＿‐‑‒–—―]/u.test(cleaned)) continue
    const parsed = parseScriptVideoSceneLocation(cleaned)
    if (!parsed || (!parsed.time && !parsed.state)) continue
    if (
      scriptVideoSceneLocationKey(parsed.name) === locationKey &&
      parsed.time === location.time &&
      (parsed.state ?? '') === (location.state ?? '')
    ) {
      return cleaned
    }
  }
  return undefined
}
