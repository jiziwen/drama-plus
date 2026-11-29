import { scriptVideoCharacterBase } from './script-video-asset-identity.js'

type AssetName = { name: string; assetIdentity?: string; originalName?: string; versionLabel?: string; sourcePath?: string; aliases?: readonly string[] }
type PackageAsset = AssetName & { id: string; kind: string; subjectId?: string }
export type ScriptVideoAssetSubject = { id: string; kind: string; name: string; versions: { assetId: string; name: string; label: string }[] }
export type ScriptVideoSceneTime = '日间' | '夜间'
export type ScriptVideoSceneLocation = { name: string; time?: ScriptVideoSceneTime; sourceTime?: string }

const day = /^(?:(?:次日|翌日|第二天)?(?:清晨|早晨|黎明|拂晓|上午|中午|正午|午后|下午|傍晚|黄昏|白天|日间|日景)|日|日内|日外|内日|外日)$/u
const night = /^(?:夜间|夜景|夜晚|深夜|午夜|雨夜|半夜|凌晨|晚上|夜|夜内|夜外|内夜|外夜)$/u
const placement = /^(?:室内|室外|内景|外景|内|外)$/u
const separator = '[\\s,，、;；|｜:：/／_\\-‐‑‒–—―]+'
const qualifier = '(?:(?:次日|翌日|第二天)?(?:清晨|早晨|黎明|拂晓|上午|中午|正午|午后|下午|傍晚|黄昏|白天|日间|日景)|夜间|夜景|夜晚|深夜|午夜|雨夜|半夜|凌晨|晚上|日内|日外|内日|外日|夜内|夜外|内夜|外夜|室内|室外|内景|外景|日|夜|内|外)'
const leadingQualifier = new RegExp('^(' + qualifier + ')' + separator, 'u')
const trailingQualifier = new RegExp(separator + '(' + qualifier + ')$', 'u')
const qualifierList = /[\s,，、;；|｜:：/／_\-‐‑‒–—―()（）]+/u

function sceneTimeWord(value: string): ScriptVideoSceneTime | undefined {
  if (day.test(value)) return '日间'
  if (night.test(value)) return '夜间'
}

export function scriptVideoSceneTime(value?: string): ScriptVideoSceneTime | undefined {
  const terms = value?.split(qualifierList).map(sceneTimeWord).filter(Boolean) ?? []
  return terms.length && terms.every(time => time === terms[0]) ? terms[0] : undefined
}

export function scriptVideoSceneLocationKey(name: string) {
  return name.normalize('NFKC').toLowerCase().replace(/[\s·・|｜]+/gu, '')
}

export function parseScriptVideoSceneLocation(value: string): ScriptVideoSceneLocation | undefined {
  let name = value.trim().replace(/^#{1,6}\s+|\*{1,2}/gu, '').trim()
    .replace(/^[【[]\s*([\s\S]*?)\s*[】\]]$/u, '$1')
    .replace(/^@|^(?:场次|场号|场景|地点|场所)\s*[：:]\s*/u, '')
    .replace(/^(?:[1-9]\d*\s*[-‐‑‒–—―]\s*\d{1,3}(?:\s*\/\s*\d+)?(?!\d)|第\s*[零〇一二三四五六七八九十百两\d]+\s*场)[\s:：.,，、|｜\-‐‑‒–—―]*/u, '')
    .replace(/^(?:场景|地点|场所)\s*[：:]\s*/u, '')
    .trim()
  const terms: string[] = []
  for (;;) {
    const bracket = /[（(]([^）()]*)[）)]$/u.exec(name)
    const bracketTerms = bracket?.[1].split(qualifierList).filter(Boolean)
    if (bracketTerms?.length && bracketTerms.every(term => placement.test(term) || sceneTimeWord(term))) {
      terms.push(...bracketTerms)
      name = name.slice(0, bracket!.index).trim()
      continue
    }
    const trailing = trailingQualifier.exec(name)
    if (trailing) {
      terms.push(trailing[1])
      name = name.slice(0, trailing.index).trim()
      continue
    }
    const leading = leadingQualifier.exec(name)
    if (!leading) break
    terms.push(leading[1])
    name = name.slice(leading[0].length).trim()
  }
  if (!name || placement.test(name) || sceneTimeWord(name)) return
  const time = scriptVideoSceneTime(terms.join(' '))
  return { name, ...(time && { time, sourceTime: terms.find(term => sceneTimeWord(term) === time) }) }
}

export function scriptVideoSceneAssetLocation(asset: AssetName): ScriptVideoSceneLocation | undefined {
  const identity = asset.assetIdentity && parseScriptVideoSceneLocation(asset.assetIdentity)
  const name = parseScriptVideoSceneLocation(asset.originalName || asset.name)
  const location = identity || name
  if (!location) return
  const time = scriptVideoSceneTime(asset.versionLabel) ?? location.time ?? name?.time
  return {
    name: location.name,
    ...(time && { time, sourceTime: location.sourceTime ?? name?.sourceTime ?? asset.versionLabel }),
  }
}

export function scriptVideoSceneAssetVersionKey(asset: AssetName): string | undefined {
  const location = scriptVideoSceneAssetLocation(asset)
  return location && location.time && scriptVideoSceneLocationKey(location.name) + '|' + location.time
}

export function isSameScriptVideoSceneAssetVersion(first: AssetName, second: AssetName) {
  const left = scriptVideoSceneAssetLocation(first)
  const right = scriptVideoSceneAssetLocation(second)
  if (!left?.time || left.time !== right?.time) return false
  const leftKey = scriptVideoSceneLocationKey(left.name)
  const rightKey = scriptVideoSceneLocationKey(right.name)
  const aliasesContain = (asset: AssetName, key: string) => asset.aliases?.some(alias => {
    const parsed = parseScriptVideoSceneLocation(alias)
    return parsed && (!parsed.time || parsed.time === left.time) && scriptVideoSceneLocationKey(parsed.name) === key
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
    const character = asset.kind === 'character'
      ? (identity && !state.length ? scriptVideoCharacterBase({ name: identity }) : scriptVideoCharacterBase(asset))
      : undefined
    const name = scene?.name || character || identity.trim() || asset.name
    const key = scene ? scriptVideoSceneLocationKey(name)
      : identity.trim() || character ? name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '') : asset.id
    const id = asset.subjectId?.trim() || `${asset.kind}:${key}`
    const subject = subjects.get(id) ?? { id, kind: asset.kind, name, versions: [] }
    subject.versions.push({
      assetId: asset.id, name: asset.name,
      label: scene?.time || asset.versionLabel?.trim() || state.join('｜').trim() || (asset.name === name ? '默认' : asset.name),
    })
    subjects.set(id, subject)
  }
  return { subjects: [...subjects.values()] }
}
