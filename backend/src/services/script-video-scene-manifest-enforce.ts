import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import {
  isSameScriptVideoSceneAssetVersion,
  parseScriptVideoSceneLocation,
} from './script-video-asset-package.js'
import {
  manifestLookupKey,
  normalizeManifestHandle,
  splitManifestList,
  type ScriptVideoChunkSceneManifest,
  type ScriptVideoManifestAssetKind,
  type ScriptVideoManifestRole,
} from './script-video-scene-manifest.js'

export type ManifestKnownAssetRef = {
  lookupId: string
  kind: ScriptVideoManifestAssetKind
  names: string[]
  confirmedAliases?: string[]
  identity?: string
  originalName?: string
  versionLabel?: string
  hasImagePrompt: boolean
  hasVoiceDesign: boolean
}

export type StructuredManifestPlanItem = {
  kind: ScriptVideoManifestAssetKind
  name: string
  role: ScriptVideoManifestRole
  knownTarget?: ManifestKnownAssetRef
}

export type StructuredManifestPlan = {
  items: StructuredManifestPlanItem[]
  mustGenerate: Array<{ kind: ScriptVideoManifestAssetKind; name: string; role: ScriptVideoManifestRole }>
  needsVoiceOnly: Array<{ kind: ScriptVideoManifestAssetKind; name: string; reuseId: string }>
  canSkipModelCall: boolean
}

function findKnownMatchForManifestItem(
  item: { kind: ScriptVideoManifestAssetKind; name: string; role: ScriptVideoManifestRole },
  known: readonly ManifestKnownAssetRef[],
): ManifestKnownAssetRef | undefined {
  const sameKind = known.filter(entry => entry.kind === item.kind)
  const targetKey = normalizeManifestHandle(item.name)
  const exact = sameKind.find(entry =>
    entry.names.some(n => normalizeManifestHandle(n) === targetKey) ||
    (entry.confirmedAliases ?? []).some(a => normalizeManifestHandle(a) === targetKey) ||
    (entry.identity && normalizeManifestHandle(entry.identity.replace(/[｜|]/gu, '_')) === targetKey),
  )
  if (exact) return exact
  if (item.kind === 'scene') {
    const compatible = sameKind.filter(entry =>
      isSameScriptVideoSceneAssetVersion(
        { name: item.name },
        {
          name: entry.names[0]!,
          assetIdentity: entry.identity,
          originalName: entry.originalName,
          versionLabel: entry.versionLabel,
          aliases: entry.confirmedAliases,
        },
      ),
    )
    if (compatible.length === 1) return compatible[0]
  }
  if (item.role === 'voice_only' && item.kind === 'character') {
    const byBase = sameKind.filter(entry => {
      const base = scriptVideoCharacterBase({ name: entry.names[0]!, assetIdentity: entry.identity })
      return normalizeManifestHandle(base) === targetKey
    })
    if (byBase.length >= 1) return byBase[0]
  }
  return undefined
}

export function planStructuredSceneManifest(
  manifest: ScriptVideoChunkSceneManifest,
  known: readonly ManifestKnownAssetRef[],
  allowedKinds: readonly ScriptVideoManifestAssetKind[],
): StructuredManifestPlan {
  const rawItems: Array<{ kind: ScriptVideoManifestAssetKind; name: string; role: ScriptVideoManifestRole }> = []
  if (allowedKinds.includes('scene')) {
    for (const name of manifest.sceneHeadingsRaw) rawItems.push({ kind: 'scene', name, role: 'scene' })
  }
  if (allowedKinds.includes('character')) {
    for (const name of manifest.castHeadings) rawItems.push({ kind: 'character', name, role: 'character' })
    for (const name of manifest.crowdHeadings) rawItems.push({ kind: 'character', name, role: 'crowd' })
    for (const name of manifest.voiceOnlyHeadings) rawItems.push({ kind: 'character', name, role: 'voice_only' })
  }
  if (allowedKinds.includes('prop')) {
    for (const name of manifest.propHeadings) rawItems.push({ kind: 'prop', name, role: 'prop' })
  }
  if (allowedKinds.includes('creature')) {
    for (const name of manifest.creatureHeadings) rawItems.push({ kind: 'creature', name, role: 'creature' })
  }

  const items: StructuredManifestPlanItem[] = rawItems.map(item => ({
    ...item,
    knownTarget: findKnownMatchForManifestItem(item, known),
  }))

  const mustGenerate: StructuredManifestPlan['mustGenerate'] = []
  const needsVoiceOnly: StructuredManifestPlan['needsVoiceOnly'] = []

  for (const item of items) {
    if (!item.knownTarget || !item.knownTarget.hasImagePrompt) {
      mustGenerate.push({ kind: item.kind, name: item.name, role: item.role })
    } else if (item.role !== 'crowd' && (item.kind === 'character' || item.kind === 'creature') && !item.knownTarget.hasVoiceDesign) {
      needsVoiceOnly.push({ kind: item.kind, name: item.name, reuseId: item.knownTarget.lookupId })
    }
  }

  return {
    items,
    mustGenerate,
    needsVoiceOnly,
    canSkipModelCall: mustGenerate.length === 0 && needsVoiceOnly.length === 0,
  }
}

type CandidateShape = {
  kind: ScriptVideoManifestAssetKind
  name: string
  assetIdentity: string
  imagePrompt: string
  reuseId?: string
  voice?: unknown
  occurrences?: unknown
}

type ReusedShape = {
  reuseId: string
  occurrences?: unknown
  voice?: unknown
}

function canonicalSceneIdentity(rawSceneName: string, fallbackIdentity: string): string {
  const parsed = parseScriptVideoSceneLocation(rawSceneName)
  if (!parsed || (!parsed.time && !parsed.state)) return fallbackIdentity || rawSceneName
  const suffix = parsed.time && parsed.state
    ? `${parsed.time}·${parsed.state}`
    : parsed.time ?? parsed.state!
  return `${parsed.name}｜${suffix}`
}

function canonicalCharacterIdentity(rawCharName: string, role: ScriptVideoManifestRole, fallbackIdentity: string): string {
  if (role === 'crowd' || role === 'voice_only') return rawCharName
  const sepIdx = rawCharName.search(/[-_－＿]/u)
  if (sepIdx > 0) {
    const base = rawCharName.slice(0, sepIdx).trim()
    const ver = rawCharName.slice(sepIdx + 1).trim()
    if (base && ver) return `${base}｜${ver}`
  }
  const paren = /^(.+?)[（(]([^（）()]+)[）)]$/u.exec(rawCharName)
  if (paren?.[1]?.trim() && paren[2]?.trim()) {
    return `${paren[1].trim()}｜${paren[2].trim()}`
  }
  return fallbackIdentity && !fallbackIdentity.includes('·') ? fallbackIdentity : rawCharName
}

function matchCandidateToPlanItem(
  candidate: CandidateShape,
  planItems: readonly StructuredManifestPlanItem[],
): StructuredManifestPlanItem | undefined {
  const sameKind = planItems.filter(item => item.kind === candidate.kind)
  if (!sameKind.length) return undefined
  const candKey = normalizeManifestHandle(candidate.name)
  const exact = sameKind.find(item => normalizeManifestHandle(item.name) === candKey)
  if (exact) return exact
  // 多人合写的描述不属于其中任何一人，不能沿用首个人物的底名或复用标识。
  if (candidate.kind === 'character' && splitManifestList(candidate.name).length > 1) return undefined
  if (candidate.reuseId) {
    const known = sameKind.find(item => item.knownTarget?.lookupId === candidate.reuseId)
    if (known) return known
  }

  if (candidate.kind === 'scene') {
    const byVersion = sameKind.filter(item =>
      isSameScriptVideoSceneAssetVersion(
        { name: candidate.name, assetIdentity: candidate.assetIdentity },
        { name: item.name },
      ),
    )
    if (byVersion.length === 1) return byVersion[0]
    return undefined
  }

  if (candidate.kind === 'character') {
    const sortedByLen = [...sameKind].sort((a, b) => b.name.length - a.name.length)
    for (const item of sortedByLen) {
      const itemKey = normalizeManifestHandle(item.name)
      if (candKey.startsWith(itemKey + '_') || candKey.startsWith(itemKey + '（')) {
        return item
      }
    }
    const candBase = normalizeManifestHandle(scriptVideoCharacterBase(candidate))
    if (candBase) {
      const byBase = sameKind.filter(item => normalizeManifestHandle(scriptVideoCharacterBase({ name: item.name })) === candBase)
      if (byBase.length === 1) return byBase[0]
    }
  }
  return undefined
}

export function enforceStructuredSceneManifest(input: {
  assets: readonly CandidateShape[]
  reused: readonly ReusedShape[]
  plan: StructuredManifestPlan
  visibleIds: Set<string>
}): { assets: CandidateShape[]; reused: ReusedShape[] } {
  const { assets, reused, plan, visibleIds } = input
  const allowedReuseIds = new Set(
    plan.items.flatMap(item => item.knownTarget ? [item.knownTarget.lookupId] : []),
  )
  const nextReusedMap = new Map<string, ReusedShape>()
  for (const entry of reused) {
    if (!allowedReuseIds.has(entry.reuseId)) continue
    visibleIds.add(entry.reuseId)
    nextReusedMap.set(entry.reuseId, { ...entry })
  }

  const nextAssetsByPlanKey = new Map<string, CandidateShape>()
  for (const candidate of assets) {
    const planItem = matchCandidateToPlanItem(candidate, plan.items)
    if (!planItem) continue
    const planKey = manifestLookupKey(planItem.kind, planItem.name)

    const cleanedOccurrences = Array.isArray(candidate.occurrences)
      ? candidate.occurrences.map(occ => {
          if (!occ || typeof occ !== 'object') return occ
          const entry = occ as { label?: unknown; quote?: unknown }
          if (typeof entry.label === 'string' && typeof entry.quote === 'string' && entry.quote.includes(planItem.name)) {
            return { ...entry, label: planItem.name }
          }
          return occ
        })
      : candidate.occurrences

    if (planItem.knownTarget?.hasImagePrompt) {
      const reuseId = planItem.knownTarget.lookupId
      visibleIds.add(reuseId)
      const prev = nextReusedMap.get(reuseId)
      if (prev) {
        if (Array.isArray(cleanedOccurrences) && cleanedOccurrences.length) {
          prev.occurrences = [...(Array.isArray(prev.occurrences) ? prev.occurrences : []), ...cleanedOccurrences]
        }
        if (prev.voice === undefined && candidate.voice !== undefined) prev.voice = candidate.voice
      } else {
        nextReusedMap.set(reuseId, {
          reuseId,
          ...(cleanedOccurrences !== undefined && { occurrences: cleanedOccurrences }),
          ...(candidate.voice !== undefined && { voice: candidate.voice }),
        })
      }
      continue
    }

    if (nextAssetsByPlanKey.has(planKey)) continue
    const lockedIdentity = planItem.knownTarget?.identity ?? (
      planItem.kind === 'scene'
        ? canonicalSceneIdentity(planItem.name, candidate.assetIdentity)
        : planItem.kind === 'character'
          ? canonicalCharacterIdentity(planItem.name, planItem.role, candidate.assetIdentity)
          : planItem.name
    )
    if (planItem.knownTarget) visibleIds.add(planItem.knownTarget.lookupId)
    nextAssetsByPlanKey.set(planKey, {
      ...candidate,
      name: planItem.name,
      assetIdentity: lockedIdentity,
      ...(cleanedOccurrences !== undefined && { occurrences: cleanedOccurrences }),
      ...(planItem.knownTarget ? { reuseId: planItem.knownTarget.lookupId } : { reuseId: undefined }),
    })
  }

  for (const item of plan.items) {
    if (!item.knownTarget?.hasImagePrompt) {
      // 场头明确列出的实体不能因模型漏答而消失。空提示词允许后续分段继续补全。
      // 场景由时段对齐逻辑补齐，音色栏的发声者不单独推断为出镜人物。
      const key = manifestLookupKey(item.kind, item.name)
      if (item.kind === 'scene' || item.role === 'voice_only' || nextAssetsByPlanKey.has(key)) continue
      if (item.knownTarget) visibleIds.add(item.knownTarget.lookupId)
      nextAssetsByPlanKey.set(key, {
        kind: item.kind,
        name: item.name,
        assetIdentity: item.knownTarget?.identity ?? (item.kind === 'character'
          ? canonicalCharacterIdentity(item.name, item.role, item.name)
          : item.name),
        imagePrompt: '',
        reuseId: item.knownTarget?.lookupId,
      })
      continue
    }
    const reuseId = item.knownTarget.lookupId
    visibleIds.add(reuseId)
    if (!nextReusedMap.has(reuseId)) {
      nextReusedMap.set(reuseId, { reuseId })
    }
  }

  return {
    assets: [...nextAssetsByPlanKey.values()],
    reused: [...nextReusedMap.values()],
  }
}

const propInteractionPrefix = /^(?:佩戴|试戴|戴着|戴上|摘下|架着|手持|持握|手拿|拿着|手握|握着|手端|端着|手提|提着|手举|举着|手捧|捧着|撑着|背着|怀抱|抱着|披着|握刀|拔刀|持剑|拔剑|端茶|举杯)/u
const disguiseMarker = /男扮女装|女扮男装/u

export function collapsePropInteractionCharacterCandidates<
  TAsset extends CandidateShape,
  TReused extends ReusedShape,
>(input: {
  assets: readonly TAsset[]
  reused: readonly TReused[]
  known: readonly ManifestKnownAssetRef[]
  visibleIds: Set<string>
  chunkText: string
  manifest: ScriptVideoChunkSceneManifest
}): { assets: TAsset[]; reused: TReused[] } {
  const { assets, reused, known, visibleIds, chunkText, manifest } = input
  const knownCharacters = known.filter(item => item.kind === 'character')
  const baseHandleMap = new Map<string, string>()
  for (const handle of manifest.castHeadings) {
    const key = normalizeManifestHandle(handle)
    if (key) baseHandleMap.set(key, handle)
  }
  for (const item of knownCharacters) {
    for (const name of item.names) {
      const key = normalizeManifestHandle(name)
      if (key && !baseHandleMap.has(key)) baseHandleMap.set(key, name)
    }
  }
  if (!baseHandleMap.size) return { assets: [...assets], reused: [...reused] }

  const sortedBaseEntries = [...baseHandleMap.entries()].sort((a, b) => b[0].length - a[0].length)
  const normalizedScript = normalizeManifestHandle(chunkText)
  const nextAssets: TAsset[] = []
  const nextReused: TReused[] = [...reused]

  for (const candidate of assets) {
    const candKey = normalizeManifestHandle(candidate.name)
    if (candidate.kind !== 'character' || (candKey && normalizedScript.includes(candKey))) {
      nextAssets.push(candidate)
      continue
    }
    const paren = /^(.+?)[（(]([^（）()]+)[）)]$/u.exec(candidate.name.trim())
    let baseHandle: string | undefined
    let baseKey = ''
    let extra = ''
    if (paren) {
      baseKey = normalizeManifestHandle(paren[1]!)
      baseHandle = baseHandleMap.get(baseKey)
      extra = paren[2]!.trim()
    } else {
      for (const [k, h] of sortedBaseEntries) {
        if (candKey.length > k.length + 1 && candKey.startsWith(k + '_')) {
          baseKey = k
          baseHandle = h
          extra = candKey.slice(k.length + 1)
          break
        }
      }
    }
    if (!baseHandle || !extra || disguiseMarker.test(extra) || !propInteractionPrefix.test(extra)) {
      nextAssets.push(candidate)
      continue
    }
    const knownTarget = knownCharacters.find(item =>
      item.names.some(n => normalizeManifestHandle(n) === baseKey) ||
      (item.identity && normalizeManifestHandle(item.identity.replace(/[｜|]/gu, '_')) === baseKey),
    )
    if (knownTarget?.hasImagePrompt) {
      visibleIds.add(knownTarget.lookupId)
      if (!nextReused.some(entry => entry.reuseId === knownTarget.lookupId)) {
        nextReused.push({ reuseId: knownTarget.lookupId, occurrences: candidate.occurrences, voice: candidate.voice } as TReused)
      }
      continue
    }
    nextAssets.push({ ...candidate, name: baseHandle })
  }

  return { assets: nextAssets, reused: nextReused }
}
