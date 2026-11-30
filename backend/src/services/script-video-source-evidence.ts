import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { isScriptVideoCameraHeading, isScriptVideoNonvisualMention } from './script-video-asset-scope.js'
import { scriptVideoSpeakerSeparator, unquotedSpeaker } from './script-video-foley.js'
import {
  annotateScriptVideoAssets, isScriptVideoCharacterRoleName, isScriptVideoGenericCharacterRole,
  type AssetMention, type MentionAsset, type ScriptVideoReferenceProblem,
} from './script-video-mentions.js'

const castHeading = /^[ \t]*(?:人物|出场人物|角色|出场角色)[ \t]*[：:][ \t]*/u
const contextHeading = /^[ \t]*(?:概要|概述|梗概|简介|提要|剧情概要|剧情简介|剧情梗概|故事梗概|本集(?:概要|简介|梗概|回顾)|上集回顾|前情(?:回顾|提要)?|前镜回顾|本段事件|独立生成|角色设定|(?:编辑|导演|制作|编剧)?备注|导演手记|场次|场号|时间|天气|环境|时长|标题)[ \t]*[：:]/u
const locationHeading = /^[ \t]*(?:场景(?:[一二三四五六七八九十\d]+)?|地点|场所)[ \t]*[：:]/u
const numberedScene = /^[ \t]*(?:(?:场次|场号)[ \t]*[：:]?[ \t]*)?(?:\d+\s*[-‐‑‒–—―]\s*\d+|第[零〇一二三四五六七八九十百两\d]+场)(?=$|[^\d])/u
const episodeHeading = /^[ \t]*第[零〇一二三四五六七八九十百两\d]+[集章幕](?=$|[\s：:、.｜|-])/u
const actionHeading = /^[ \t]*(?:画面与动作|画面|动作|情绪提示)[ \t]*[：:]/u
const speechHeading = /^[ \t]*(?:对白(?:[ \t]*[/／][ \t]*音效)?|台词|画外音|旁白|心声)[ \t]*[：:][ \t]*/u
const soundHeading = /^[ \t]*(?:音效|声音|环境音|拟音|配乐|音乐|BGM|SFX|字幕|广播|录音|道具|生物)[ \t]*[：:]/iu
const markedVoice = /[（(【\[][^）)】\]\r\n]*(?:画外|旁白|心声|内心独白|\b(?:V\.?O|O\.?V|O\.?S)\b)[^）)】\]\r\n]*[）)】\]]/iu
const silentDirection = /(?:未出声|不出声|无声|静默|沉默)/u
const absentBefore = /(?:未|没(?:有)?|并未|从未|尚未)(?:见到|拍到|看到|出现|出场|登场|现身)的?[ \t]*$/u
const absentAfter = /^[ \t]*[，,（(【\[]?[ \t]*(?:本[场段集]|这[场段集])?[ \t]*(?:(?:并|尚)?未(?:曾|能)?|没(?:有)?|不)(?:出现|出场|登场|现身|入画|出镜)(?=[ \t]*[，。！？、；：,.;:!?）)】\]\r\n]|$)/u
const nameText = /^[\p{L}\p{N}·・_. /／-]+$/u
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

// Normalize headings and stage bullets while retaining the offsets in the original script.
function screenplayLine(value: string) {
  return value.replace(/^[ \t]*(?:#{1,6}[ \t]+|[△▲▸][ \t]*|[-*][ \t]+)/u, match => ' '.repeat(match.length))
    .replace(/\*{2}/gu, '  ')
}

function castEntries(value: string, knownCharacters: ReadonlySet<string> = new Set()) {
  const heading = castHeading.exec(value)
  if (!heading) return []
  const entries = value.slice(heading[0].length).split(/[、，,；;｜|](?![^（(]*[）)])/u)
    .map(entry => entry.trim().replace(/^@/u, '')).filter(Boolean)
  return entries.flatMap(entry => {
    // A complete known name always wins: “与” can itself be part of a name.
    const isKnownEntry = (value: string) => {
      const raw = value.trim().replace(/^@/u, '')
      if (knownCharacters.has(normalize(raw))) return true
      const bare = raw.replace(/[（(【\[][^（）()【】\[\]]*[）)】\]][ \t]*$/u, '').trim()
      return nameText.test(bare) && knownCharacters.has(normalize(bare))
    }
    if (isKnownEntry(entry)) return [entry]
    const alternatives: string[][] = []
    for (let index = entry.indexOf('与'); index >= 0; index = entry.indexOf('与', index + 1)) {
      const left = entry.slice(0, index).trim(), right = entry.slice(index + 1).trim()
      if (left && right && isKnownEntry(left) && isKnownEntry(right))
        alternatives.push([left, right])
    }
    // Do not guess when a name is unknown or more than one split is possible.
    return alternatives.length === 1 ? alternatives[0] : [entry]
  })
}

function roleName(value: string) {
  const name = value.split(/[（(【\[：:]/u, 1)[0].trim().replace(/^@/u, '')
  return nameText.test(name) ? name : ''
}

function castAliasNames(entry: string) {
  const reversed = /^(.+?)[（(]([^（）()]+)[）)]$/u.exec(entry)
  return reversed && isScriptVideoGenericCharacterRole(reversed[1].trim())
    ? [entry, `${reversed[2].trim()}（${reversed[1].trim()}）`] : [entry]
}

function speechNames(value: string, known: ReadonlySet<string>, labelled: boolean) {
  const attribution = unquotedSpeaker.exec(value)?.[0]
  if (!attribution) return []
  const words = value.slice(attribution.length)
  if (!words.trim() || /^(?:[（(【\[]\s*)?(?:无对白|无台词|无声|静默|沉默)(?:[）)】\]])?[。！？.!?]?[ \t]*$/u.test(words)) return []
  const direction = attribution.match(/[（(【\[][^）)】\]]*[）)】\]]/gu)?.join('') ?? ''
  const voice = markedVoice.test(direction)
  if (!voice && silentDirection.test(direction)) return []
  const names = attribution.split(scriptVideoSpeakerSeparator).map(roleName).filter(Boolean)
  return labelled || voice || /^[“「『"{]/u.test(words) || names.some(name => known.has(normalize(name))) ? names : []
}

type Line = { start: number; projectedEnd: number; shift: number; usage: 'visual' | 'speaker' | 'context'; location?: true }
type SourceProblem = ScriptVideoReferenceProblem & { usage: 'visual' | 'speaker' }

function contradictsVisual(source: string, start: number, end: number) {
  return isScriptVideoNonvisualMention(source, start, end) || absentBefore.test(source.slice(Math.max(0, start - 25), start)) ||
    absentAfter.test(source.slice(end, end + 35))
}

function heardVoice(source: string, start: number, end: number) {
  return /(?:楼上|楼下|门外|窗外|屋外|远处|身后|画外)[ \t]*(?:忽然|突然)?传来[ \t]*$/u.test(source.slice(Math.max(0, start - 15), start)) &&
    /^[ \t]*的(?:说话声|声音)(?=[\s，。！？；：,.!?;:]|$)/u.test(source.slice(end))
}

/** Classify original screenplay use with the same asset resolver as the prompt editor. */
export function scanScriptVideoSourceEvidence(source: string, assets: readonly MentionAsset[], speakerHints: readonly string[] = []) {
  const rawLines = [...source.matchAll(/[^\r\n]+/gu)].map(match => ({ start: match.index, value: screenplayLine(match[0]) }))
  const knownCharacters = new Set(assets.filter(asset => asset.kind === 'character').flatMap(asset =>
    [asset.name, ...(asset.assetIdentity ? [asset.assetIdentity.split(/[｜|]/u, 1)[0]] : []), ...(asset.aliases ?? [])]).map(normalize))
  const cast = rawLines.flatMap(line => castEntries(line.value, knownCharacters))
  const declaredRoles = [...new Set(cast.map(roleName).filter(Boolean))]
  const known = new Set([...declaredRoles, ...speakerHints, ...assets.filter(asset => asset.kind === 'character').flatMap(asset =>
    [asset.name, scriptVideoCharacterBase(asset), ...(asset.aliases ?? [])])].map(normalize))
  const speakers = new Set<string>()
  const lines: Line[] = []
  let projected = ''
  let previousEnd = 0
  for (const { start, value } of rawLines) {
    projected += source.slice(previousEnd, start)
    const speech = speechHeading.exec(value)
    const location = locationHeading.test(value) || numberedScene.test(value)
    const metadata = !location && (castHeading.test(value) || contextHeading.test(value) || soundHeading.test(value) ||
      isScriptVideoCameraHeading(value) || episodeHeading.test(value))
    const action = actionHeading.test(value)
    const names = metadata || location || action ? [] : speechNames(value.slice(speech?.[0].length ?? 0), known, !!speech)
    for (const name of names) speakers.add(name)
    const usage = metadata ? 'context' : speech || names.length ? 'speaker' : 'visual'
    const prefix = speech || !value.trim() ? '' : metadata ? '本段事件：' : names.length ? '对白：' : '画面与动作：'
    const shift = projected.length + prefix.length - start
    lines.push({ start, projectedEnd: start + shift + value.length, shift, usage, ...(location && { location: true }) })
    projected += prefix + value
    previousEnd = start + value.length
  }
  const resolved = annotateScriptVideoAssets(projected, assets, [], {
    autoBind: true,
    cast: cast.flatMap(castAliasNames).map(name => ({ name })),
    detectUnboundSpeakers: true,
  })
  for (const name of resolved.unboundSpeakers) speakers.add(name)
  const kinds = new Map(assets.map(asset => [asset.id, asset.kind]))
  function lineAt(offset: number) {
    let left = 0, right = lines.length
    while (left < right) {
      const index = (left + right) >>> 1
      if (offset < lines[index].projectedEnd) right = index
      else left = index + 1
    }
    return lines[left]
  }
  function original<T extends { start: number; end: number }>(range: T, line: Line): T {
    return { ...range, start: range.start - line.shift, end: range.end - line.shift }
  }
  const mentions = resolved.mentions.flatMap((mention): AssetMention[] => {
    const line = lineAt(mention.start)
    if (!line) return []
    const located = original(mention, line)
    if (located.start < line.start) return []
    if (line.usage === 'visual' && !line.location && mention.usage !== 'speaker' && !mention.spoken &&
      contradictsVisual(source, located.start, located.end))
      return [{ ...located, usage: 'context', contradictsVisual: true }]
    if (line.usage === 'visual' && !line.location && mention.usage === 'visual' &&
        kinds.get(mention.id) === 'character' && heardVoice(source, located.start, located.end))
      return [{ ...located, usage: 'speaker' }]
    return line.usage === 'context' || line.location && kinds.get(mention.id) !== 'scene'
      ? [{ ...located, usage: 'context', spoken: false, literal: true }] : [located]
  })
  const problems = resolved.problems.flatMap((problem): SourceProblem[] => {
    const locations = new Map<SourceProblem['usage'], Array<{ start: number; end: number }>>()
    for (const range of problem.occurrences ?? [problem]) {
      const line = lineAt(range.start)
      if (!line || line.usage === 'context' || line.location && !problem.candidateIds?.some(id => kinds.get(id) === 'scene')) continue
      const found = original({ start: range.start, end: range.end }, line)
      if (found.start < line.start || line.usage === 'visual' && !line.location && contradictsVisual(source, found.start, found.end)) continue
      const characterVoice = line.usage === 'visual' && !line.location && !!problem.candidateIds?.length &&
        problem.candidateIds.every(id => kinds.get(id) === 'character') && heardVoice(source, found.start, found.end)
      const usage = characterVoice ? 'speaker' : line.usage
      const previous = locations.get(usage) ?? []
      previous.push(found)
      locations.set(usage, previous)
    }
    return [...locations].map(([usage, ranges]) => ({ ...problem, ...ranges[0], usage,
      occurrences: ranges.length > 1 ? ranges : undefined }))
  })
  return { mentions, problems, castEntries: cast, declaredRoles, speakers: [...speakers] }
}

export function scriptVideoSourceDeclaresCharacter(
  asset: MentionAsset,
  label: string,
  source: string,
  scan?: ReturnType<typeof scanScriptVideoSourceEvidence>,
) {
  if (asset.kind !== 'character') return false
  const role = normalize(label)
  const directRole = isScriptVideoCharacterRoleName(asset, label)
  const aliases = [asset.name, scriptVideoCharacterBase({ ...asset, assetIdentity: undefined })].map(normalize)
  const declared = scan?.castEntries ?? [...source.matchAll(/[^\r\n]+/gu)].flatMap(match => castEntries(screenplayLine(match[0])))
  if (declared.some(entry => {
    const name = normalize(entry)
    return directRole && name === role || aliases.some(full => name === `${role}(${full})` || name === `${full}(${role})`)
  })) return true
  if (!directRole) return false
  const evidence = scan ?? scanScriptVideoSourceEvidence(source, [asset])
  if (evidence.speakers.some(name => normalize(name) === role)) return true
  const exactSubject = (hit: { start: number; end: number }) => {
    const text = source.slice(hit.start, hit.end)
    return normalize(text.replace(/^@/u, '')) === role && (text.startsWith('@') || !/\p{Script=Han}/u.test(source[hit.start - 1] ?? ''))
  }
  return evidence.mentions.some(hit => hit.id === asset.id && !hit.literal && (hit.usage === 'speaker' || hit.usage === 'visual') && exactSubject(hit)) ||
    evidence.problems.some(problem => problem.candidateIds?.includes(asset.id) && (problem.occurrences ?? [problem]).some(exactSubject))
}

/** Reject only references for which the quoted occurrence has clear contrary evidence. */
export function scriptVideoSourceQuoteSupportsAsset(
  source: string,
  evidence: { label: string; quote: string; offset: number },
  asset: MentionAsset,
  scan: Pick<ReturnType<typeof scanScriptVideoSourceEvidence>, 'mentions' | 'problems'> = scanScriptVideoSourceEvidence(source, [asset]),
) {
  const { label, quote, offset } = evidence
  const end = offset + quote.length
  if (source.slice(offset, end) !== quote) return false
  const name = normalize(label)
  const within = (item: { start: number; end: number }) => item.start >= offset && item.end <= end &&
    normalize(source.slice(item.start, item.end).replace(/^@/u, '')) === name
  const matches = scan.mentions.filter(item => item.id === asset.id && within(item))
  if (matches.some(item => !item.literal && (item.usage === 'visual' || item.usage === 'speaker')) ||
    scan.problems.some(item => item.candidateIds?.includes(asset.id) && (item.occurrences ?? [item]).some(within))) return true
  if (matches.length) return false
  return asset.kind !== 'character' || !isScriptVideoGenericCharacterRole(label) || isScriptVideoCharacterRoleName(asset, label)
}
