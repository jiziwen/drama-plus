import { scriptVideoCharacterBase } from './script-video-asset-identity.js'

type AssetName = { name: string; assetIdentity?: string; originalName?: string; versionLabel?: string; sourcePath?: string; aliases?: readonly string[] }
type PackageAsset = AssetName & { isCrowd?: boolean; id: string; kind: string; subjectId?: string }
export type ScriptVideoAssetSubject = { id: string; kind: string; name: string; versions: { assetId: string; name: string; label: string }[] }
export type ScriptVideoSceneTime = '日间' | '夜间'
export type ScriptVideoSceneLocation = {
  name: string
  time?: ScriptVideoSceneTime
  sourceTime?: string
  state?: string
  sourceState?: string
}

const day = /^(?:(?:次日|翌日|第二天)?(?:清晨|早晨|黎明|拂晓|上午|中午|正午|午后|下午|傍晚|黄昏|白天|日间|日景)|雪日|雨日|日|日内|日外|内日|外日)$/u
const night = /^(?:夜间|夜景|夜晚|深夜|午夜|雨夜|雪夜|风雪夜|雷雨夜|暴雨夜|半夜|凌晨|晚上|夜|夜内|夜外|内夜|外夜)$/u
const placement = /^(?:室内|室外|内景|外景|内|外)$/u
const outerPlacement = /^(?:内景|外景|内|外)$/u
const outerSinglePlacement = /^(?:内|外)$/u
const separator = '[\\s,，、;；|｜:：/／_\\-‐‑‒–—―·・]+'
const weatherQualifier = '(?:下雪白天|下雨白天|暴雪|大雪|风雪夜|风雪|雪夜|雪日|雪景|雪天|下雪|飘雪|暴雨夜|雷雨夜|暴雨|大雨|雷雨|雨夜|雨日|雨景|雨天|下雨|大火|火海|着火|失火|焚毁|战损废墟|战损|废墟|坍塌|浓雾|大雾|迷雾|血雾|黑雾)'
const outerQualifier = `(?:(?:次日|翌日|第二天)?(?:清晨|早晨|黎明|拂晓|上午|中午|正午|午后|下午|傍晚|黄昏|白天|日间|日景)|夜间|夜景|夜晚|深夜|午夜|雨夜|雪夜|风雪夜|雷雨夜|暴雨夜|半夜|凌晨|晚上|日内|日外|内日|外日|夜内|夜外|内夜|外夜|${weatherQualifier}|内景|外景|日|夜|内|外)`
const leadingQualifier = new RegExp('^(' + outerQualifier + ')' + separator, 'u')
const trailingQualifier = new RegExp('(' + separator + ')(' + outerQualifier + ')$', 'u')
const qualifierList = /[\s,，、;；|｜:：/／_\-‐‑‒–—―·・()（）]+/u

const weatherStateRules: ReadonlyArray<[RegExp, string]> = [
  [/(?:暴雪|大雪|风雪夜|风雪|雪夜|雪日|雪景|雪天|下雪|飘雪)/u, '雪'],
  [/(?:暴雨夜|雷雨夜|暴雨|大雨|雷雨|雨夜|雨日|雨景|雨天|下雨|倾盆大雨)/u, '雨'],
  [/(?:火海|大火|烈火|着火|失火|焚毁|起火)/u, '火'],
  [/(?:战损废墟|废墟|坍塌|损毁|战损|残垣)/u, '废墟'],
  [/(?:浓雾|大雾|迷雾|血雾|黑雾)/u, '雾'],
]

function sceneTimeWord(value: string): ScriptVideoSceneTime | undefined {
  if (/^下[雨雪]白天$/u.test(value)) return '日间'
  if (day.test(value)) return '日间'
  if (night.test(value)) return '夜间'
}

export function scriptVideoSceneTime(value?: string): ScriptVideoSceneTime | undefined {
  const terms = value?.split(qualifierList).map(sceneTimeWord).filter(Boolean) ?? []
  return terms.length && terms.every(time => time === terms[0]) ? terms[0] : undefined
}

function sceneStateWord(value: string): string | undefined {
  for (const [pattern, canonical] of weatherStateRules) {
    if (pattern.test(value)) return canonical
  }
}

export function scriptVideoSceneState(value?: string): { state: string; sourceState: string } | undefined {
  if (!value?.trim()) return undefined
  const terms = value.split(qualifierList).filter(Boolean)
  for (const term of terms) {
    const matched = sceneStateWord(term)
    if (matched) return { state: matched, sourceState: term }
  }
  return undefined
}

const sceneQualifierSuffix = /^(?:(?:暴雪|大雪|风雪|暴雨|大雨|雷雨|雷劫|天劫|渡劫|雨|雪|雾|火|战损|废墟|昏暗|深夜|半夜|午夜|初|入)?(?:夜晚|夜景|夜间|雨夜|雪夜|雷劫夜|雷雨夜|暴雨夜|风雪夜|白天|日间|日景|黄昏|傍晚|清晨|早晨|黎明|拂晓|深夜|午夜|凌晨|晚上|室内|室外|内景|外景|日内|日外|内日|外日|夜内|夜外|内夜|外夜|日|夜|内|外))$/u

export function isScriptVideoSceneQualifier(value?: string): boolean {
  const trimmed = value?.trim()
  if (!trimmed) return false
  if (sceneQualifierSuffix.test(trimmed)) return true
  const terms = trimmed.split(qualifierList).filter(Boolean)
  return terms.length > 0 && terms.every(term => placement.test(term) || Boolean(sceneTimeWord(term)) || Boolean(sceneStateWord(term)) || sceneQualifierSuffix.test(term))
}

export function scriptVideoSceneHeaderContext(prefix: string) {
  const lines = [...prefix.slice(0, 2400).matchAll(/[^\r\n]+/gu)].slice(0, 5)
  const timeLine = lines.find(line => /^[ \t]*(?:\*{1,2})?(?:时间|时段)(?:\*{1,2})?[：:]/u.test(line[0]))
  const weatherLine = lines.find(line => /^[ \t]*(?:\*{1,2})?(?:天气(?:\/环境)?|环境|气象|状态)(?:\*{1,2})?[：:]/u.test(line[0]))
  const separateTime = timeLine?.[0].replace(/^[^：:]*[：:]\s*/u, '').trim()
  const separateWeather = weatherLine?.[0].replace(/^[^：:]*[：:]\s*/u, '').trim()
  return { lines, timeLine, sourceTime: separateTime, time: scriptVideoSceneTime(separateTime),
    state: scriptVideoSceneState(separateTime) ?? scriptVideoSceneState(separateWeather) }
}

function customSceneState(value?: string): string | undefined {
  if (!value?.trim()) return undefined
  const weather = scriptVideoSceneState(value)
  if (weather) return weather.state
  const remaining = value
    .split(qualifierList)
    .map(term => term.trim())
    .filter(term => term && !placement.test(term) && !sceneTimeWord(term))
  if (!remaining.length) return undefined
  return remaining.join('·').normalize('NFKC').toLowerCase()
}

export function scriptVideoSceneLocationKey(name: string) {
  return name.normalize('NFKC').toLowerCase().replace(/[\s·・|｜]+/gu, '')
}

function stripScriptVideoSceneHeadingPrefix(value: string): string {
  return value.trim().replace(/^#{1,6}\s+|\*{1,2}/gu, '').trim()
    .replace(/^[【[]\s*([\s\S]*?)\s*[】\]]$/u, '$1')
    .replace(/^@|^(?:场次|场号|场景|地点|场所)\s*[：:]\s*/u, '')
    .replace(/^(?:[1-9]\d*\s*[-‐‑‒–—―]\s*\d{1,3}(?:\s*\/\s*\d+)?(?!\d)|第\s*[零〇一二三四五六七八九十百两\d]+\s*场)[\s:：.,，、|｜\-‐‑‒–—―]*/u, '')
    .replace(/^(?:场景|地点|场所)\s*[：:]\s*/u, '')
    .trim()
}

function stripOuterSceneQualifiers(raw: string): { name: string; terms: string[] } {
  let name = raw
  const terms: string[] = []
  for (;;) {
    const bracket = /[（(]([^）()]*)[）)]$/u.exec(name)
    const bracketTerms = bracket?.[1].split(qualifierList).filter(Boolean)
    if (bracketTerms?.length && bracketTerms.every(term => outerPlacement.test(term) || sceneTimeWord(term) || sceneStateWord(term))) {
      terms.push(...bracketTerms)
      name = name.slice(0, bracket!.index).trim()
      continue
    }
    const trailing = trailingQualifier.exec(name)
    if (trailing && !(outerSinglePlacement.test(trailing[2]) && /[_－＿]/u.test(trailing[1]))) {
      terms.push(trailing[2])
      name = name.slice(0, trailing.index).trim()
      continue
    }
    const leading = leadingQualifier.exec(name)
    if (!leading) break
    terms.push(leading[1])
    name = name.slice(leading[0].length).trim()
  }
  return { name, terms }
}

export function splitCompoundSceneSegments(text: string, transitionsOnly = false): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '（' || ch === '(' || ch === '【' || ch === '[') {
      depth++
      continue
    }
    if (ch === '）' || ch === ')' || ch === '】' || ch === ']') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth > 0) continue
    const arrow = ch === '→' || ch === '⇒' || ch === '➜' || (ch === '-' && text[i + 1] === '>')
    if (arrow || (!transitionsOnly && '/／、与及'.includes(ch))) {
      parts.push(text.slice(start, i).trim())
      if (ch === '-') i++
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(Boolean)
}

export function parseScriptVideoSceneLocation(value: string): ScriptVideoSceneLocation | undefined {
  const { name, terms } = stripOuterSceneQualifiers(stripScriptVideoSceneHeadingPrefix(value))
  if (!name || placement.test(name) || sceneTimeWord(name)) return
  const joined = terms.join(' ')
  const time = scriptVideoSceneTime(joined)
  const detectedState = scriptVideoSceneState(joined)
  return {
    name,
    ...(time && { time, sourceTime: terms.find(term => sceneTimeWord(term) === time) }),
    ...(detectedState && { state: detectedState.state, sourceState: detectedState.sourceState }),
  }
}

/** A transition separates independent headings. The final place's weather is not a shared qualifier. */
export function parseScriptVideoSceneLocations(value: string): ScriptVideoSceneLocation[] {
  const stripped = stripScriptVideoSceneHeadingPrefix(value)
  const transitions = splitCompoundSceneSegments(stripped, true)
  if (transitions.length > 1) {
    const places = transitions.flatMap(parseScriptVideoSceneLocations)
    const last = places.at(-1)
    return places.map(place => place.time || !last?.time ? place
      : { ...place, time: last.time, sourceTime: last.sourceTime })
  }
  const { name: base, terms: outerTerms } = stripOuterSceneQualifiers(stripped)
  const outerJoined = outerTerms.join(' ')
  const outerTime = scriptVideoSceneTime(outerJoined)
  const outerSourceTime = outerTime ? outerTerms.find(term => sceneTimeWord(term) === outerTime) : undefined
  const outerState = scriptVideoSceneState(outerJoined)
  const segments = splitCompoundSceneSegments(base)
  if (segments.length > 1) {
    const parsed = segments.map(segment => parseScriptVideoSceneLocation(segment))
    if (parsed.every((item): item is ScriptVideoSceneLocation => Boolean(item && item.name.length >= 2))) {
      const seen = new Set<string>()
      const results: ScriptVideoSceneLocation[] = []
      for (const item of parsed) {
        const time = item.time ?? outerTime
        const sourceTime = item.sourceTime ?? (time === outerTime ? outerSourceTime : undefined)
        const state = item.state ?? outerState?.state
        const sourceState = item.sourceState ?? (state === outerState?.state ? outerState?.sourceState : undefined)
        const merged: ScriptVideoSceneLocation = {
          name: item.name,
          ...(time && { time, ...(sourceTime && { sourceTime }) }),
          ...(state && { state, ...(sourceState && { sourceState }) }),
        }
        const dedupeKey = `${scriptVideoSceneLocationKey(merged.name)}|${merged.time ?? ''}|${merged.state ?? ''}`
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          results.push(merged)
        }
      }
      if (results.length) return results
    }
  }
  const single = parseScriptVideoSceneLocation(value)
  return single ? [single] : []
}

export function scriptVideoSceneAssetLocation(asset: AssetName): ScriptVideoSceneLocation | undefined {
  const identityParts = (asset.assetIdentity ?? '').split(/[｜|]/u).map(part => part.trim()).filter(Boolean)
  const identityBase = identityParts[0]
  const identitySuffix = identityParts.slice(1).join('｜')
  const identity = identityBase ? parseScriptVideoSceneLocation(identityBase) : undefined
  const name = parseScriptVideoSceneLocation(asset.originalName || asset.name)
  const location = identity || name || (identityBase ? { name: identityBase } : undefined)
  if (!location) return
  const time = scriptVideoSceneTime(asset.versionLabel) ?? scriptVideoSceneTime(identitySuffix) ?? location.time ?? name?.time
  const state = customSceneState(asset.versionLabel) ?? customSceneState(identitySuffix) ?? location.state ?? name?.state
  const sourceState = scriptVideoSceneState(asset.versionLabel)?.sourceState
    ?? scriptVideoSceneState(identitySuffix)?.sourceState
    ?? location.sourceState
    ?? name?.sourceState
    ?? (state && asset.versionLabel?.trim())
  return {
    name: location.name,
    ...(time && { time, sourceTime: location.sourceTime ?? name?.sourceTime ?? asset.versionLabel }),
    ...(state && { state, ...(sourceState && { sourceState }) }),
  }
}

export function scriptVideoSceneAssetVersionKey(asset: AssetName): string | undefined {
  const location = scriptVideoSceneAssetLocation(asset)
  if (!location || (!location.time && !location.state)) return undefined
  const base = scriptVideoSceneLocationKey(location.name)
  if (location.time && location.state) return `${base}|${location.time}|${location.state}`
  if (location.time) return `${base}|${location.time}`
  return `${base}||${location.state}`
}

export function isSameScriptVideoSceneAssetVersion(first: AssetName, second: AssetName) {
  const left = scriptVideoSceneAssetLocation(first)
  const right = scriptVideoSceneAssetLocation(second)
  if (!left || !right) return false
  if ((!left.time && !left.state) || left.time !== right.time || (left.state ?? '') !== (right.state ?? '')) return false
  const leftKey = scriptVideoSceneLocationKey(left.name)
  const rightKey = scriptVideoSceneLocationKey(right.name)
  const aliasesContain = (asset: AssetName, key: string) => asset.aliases?.some(alias => {
    const parsed = parseScriptVideoSceneLocation(alias)
    return parsed
      && (!parsed.time || parsed.time === left.time)
      && (!parsed.state || parsed.state === left.state)
      && scriptVideoSceneLocationKey(parsed.name) === key
  })
  return leftKey === rightKey || Boolean(aliasesContain(first, rightKey) || aliasesContain(second, leftKey))
}

export function buildScriptVideoAssetPackage(assets: readonly PackageAsset[]) {
  const subjects = new Map<string, ScriptVideoAssetSubject>()
  const included = new Set<string>()
  for (const asset of assets) {
    if (included.has(asset.id)) continue
    included.add(asset.id)
    const [identity, ...state] = (asset.assetIdentity ?? '').split(/[｜|]/u)
    const scene = asset.kind === 'scene' ? scriptVideoSceneAssetLocation(asset) : undefined
    const character = asset.kind === 'character' && !asset.isCrowd
      ? (identity && !state.length ? scriptVideoCharacterBase({ name: identity }) : scriptVideoCharacterBase(asset))
      : undefined
    const name = scene?.name || character || identity.trim() || asset.name
    const key = scene ? scriptVideoSceneLocationKey(name)
      : identity.trim() || character ? name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '') : asset.id
    const id = asset.subjectId?.trim() || `${asset.isCrowd ? 'crowd' : asset.kind}:${key}`
    const subject = subjects.get(id) ?? { id, kind: asset.kind, name, versions: [] }
    const sceneLabel = scene?.time && scene?.state ? `${scene.time}·${scene.state}` : scene?.time || scene?.state
    subject.versions.push({
      assetId: asset.id, name: asset.name,
      label: asset.versionLabel?.trim() || state.join('｜').trim() || sceneLabel || (asset.name === name ? '默认' : asset.name),
    })
    subjects.set(id, subject)
  }
  return { subjects: [...subjects.values()] }
}
