import { randomUUID } from 'node:crypto'
import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import { mergeScriptVideoAssetOccurrences } from './script-video-asset-extraction.js'
import { refreshScriptVideoAssetPlan, ScriptVideoStoreError, type ScriptVideoProject } from './script-video-store.js'
import { scriptVideoVoiceDisguiseFromLabel } from './script-video-voice-profile.js'

const normalizeCompact = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

export function normalizeScriptVideoEntityPrimary(value: string): string {
  return value
    .replace(/[（(][^（）()]*[）)]/gu, '')
    .split(/[｜|]/u, 1)[0]
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, '')
    .trim()
}

export function scriptVideoAssetVariantPart(asset: { assetIdentity?: string; versionLabel?: string }): string {
  const fromIdentity = (asset.assetIdentity ?? '').split(/[｜|]/u).slice(1).join('｜').trim()
  return normalizeCompact(fromIdentity || asset.versionLabel || '')
}

function explicitNameVariantSuffix(name?: string): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return ''
  const paren = /[（(]([^（）()]+)[）)]\s*$/u.exec(trimmed)
  if (paren?.[1]) return normalizeCompact(paren[1])
  const sep = /[_/\-—|｜](.+)$/u.exec(trimmed)
  return sep?.[1] ? normalizeCompact(sep[1]) : ''
}

export function scriptVideoEntityPrimaryNames(asset: {
  kind: string
  name: string
  assetIdentity?: string
  originalName?: string
}): string[] {
  const raw = [
    asset.name,
    asset.assetIdentity?.split(/[｜|]/u, 1)[0],
    asset.kind === 'character' ? scriptVideoCharacterBase(asset) : asset.originalName,
  ]
  const out = new Set<string>()
  for (const label of raw) {
    if (!label) continue
    const norm = normalizeScriptVideoEntityPrimary(label)
    if (norm) out.add(norm)
  }
  return [...out]
}

/**
 * Zero-swallow entity matching for cross-episode extraction & concurrent merging:
 * - Matches exact primary-to-primary OR incoming's PRIMARY name hitting existing's
 *   user-confirmed `aliases` (manually added in UI or recorded via explicit merge-into).
 * - NEVER matches incoming AI-generated aliases or alias-to-alias, preventing generic
 *   titles like "掌柜的" / "师傅" from silently swallowing distinct characters.
 */
export function matchesScriptVideoAssetHighPrecision(
  existing: {
    kind: string
    name: string
    assetIdentity?: string
    originalName?: string
    versionLabel?: string
    aliases?: readonly string[]
    voiceProfile?: { disguise?: string }
  },
  incoming: {
    kind: string
    name: string
    assetIdentity?: string
    aliases?: readonly string[]
    voiceProfile?: { disguise?: string }
  },
): boolean {
  if (existing.kind !== incoming.kind) return false
  if (existing.kind === 'character') {
    const existingDisguise = existing.voiceProfile?.disguise
      ?? scriptVideoVoiceDisguiseFromLabel(existing.assetIdentity)
      ?? scriptVideoVoiceDisguiseFromLabel(existing.name)
    const incomingDisguise = incoming.voiceProfile?.disguise
      ?? scriptVideoVoiceDisguiseFromLabel(incoming.assetIdentity)
      ?? scriptVideoVoiceDisguiseFromLabel(incoming.name)
    if (existingDisguise !== incomingDisguise) return false
  }
  const existingVariant = scriptVideoAssetVariantPart(existing)
  const incomingVariant = scriptVideoAssetVariantPart(incoming)
  if (existingVariant && incomingVariant && existingVariant !== incomingVariant) return false
  if (Boolean(existingVariant) !== Boolean(incomingVariant)) return false
  if (!existingVariant && !incomingVariant) {
    const existingSuffix = explicitNameVariantSuffix(existing.name)
    const incomingSuffix = explicitNameVariantSuffix(incoming.name)
    if (existingSuffix && incomingSuffix && existingSuffix !== incomingSuffix) return false
  }

  const existingPrimaries = new Set(scriptVideoEntityPrimaryNames(existing))
  const incomingPrimaries = new Set(scriptVideoEntityPrimaryNames(incoming))
  for (const name of incomingPrimaries) {
    if (existingPrimaries.has(name)) return true
  }

  // Only match against existing asset's user-confirmed aliases; never trust AI-extracted incoming aliases.
  const existingAliases = new Set((existing.aliases ?? []).map(normalizeScriptVideoEntityPrimary).filter(Boolean))
  for (const name of incomingPrimaries) {
    if (existingAliases.has(name)) return true
  }
  return false
}

export function findScriptVideoSiblingSubjectId(
  existingAssets: readonly {
    kind: string
    name: string
    subjectId?: string
    assetIdentity?: string
    originalName?: string
    aliases?: readonly string[]
  }[],
  incoming: { kind: string; name: string; assetIdentity?: string; aliases?: readonly string[] },
): string | undefined {
  const incomingPrimaries = new Set(scriptVideoEntityPrimaryNames(incoming))
  for (const existing of existingAssets) {
    if (existing.kind !== incoming.kind || !existing.subjectId) continue
    const existingPrimaries = new Set(scriptVideoEntityPrimaryNames(existing))
    const existingAliases = new Set((existing.aliases ?? []).map(normalizeScriptVideoEntityPrimary).filter(Boolean))
    const direct = [...incomingPrimaries].some(name => existingPrimaries.has(name) || existingAliases.has(name))
    if (direct) return existing.subjectId
  }
  return undefined
}

export type ScriptVideoAssetMergeMode = 'attach-variant' | 'consolidate'

export type ScriptVideoAssetMergeOptions = {
  targetAssetId: string
  mode: ScriptVideoAssetMergeMode
  versionLabel?: string
  keepSourceNameAsAlias?: boolean
}

export type ScriptVideoAssetMergeResult = {
  mode: ScriptVideoAssetMergeMode
  sourceAssetId: string
  targetAssetId: string
  targetName: string
  subjectId?: string
  versionLabel?: string
  removedAssetId?: string
  reboundCards: number
  aliases: string[]
}

function replaceIdList(values: readonly string[] | undefined, fromId: string, toId: string): string[] | undefined {
  if (!values) return values
  let changed = false
  const next: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const mapped = value === fromId ? toId : value
    if (mapped !== value) changed = true
    if (!seen.has(mapped)) {
      seen.add(mapped)
      next.push(mapped)
    }
  }
  return changed ? next : [...values]
}

function mergeAliases(primaryName: string, lists: readonly (readonly string[] | undefined)[]): string[] {
  const mainKey = normalizeCompact(primaryName)
  const seen = new Set<string>()
  const result: string[] = []
  for (const list of lists) {
    for (const raw of list ?? []) {
      const cleaned = raw.trim()
      if (!cleaned) continue
      const key = normalizeCompact(cleaned)
      if (!key || key === mainKey || seen.has(key)) continue
      seen.add(key)
      result.push(cleaned)
    }
  }
  return result
}

function isVoiceLocked(asset: any) {
  return Boolean(asset.voiceAudio || asset.voiceProfile?.generatedOutputId || asset.voiceDescription?.sourceLabel === '手动编辑')
}

export function mergeScriptVideoProjectAsset(
  project: ScriptVideoProject,
  sourceAssetId: string,
  options: ScriptVideoAssetMergeOptions,
): ScriptVideoAssetMergeResult {
  const { targetAssetId, mode, keepSourceNameAsAlias = true } = options
  if (sourceAssetId === targetAssetId) {
    throw new ScriptVideoStoreError('不能将资产合并到自身', 400, 'INVALID')
  }
  const sourceIndex = project.assets.findIndex(asset => asset.id === sourceAssetId)
  const targetIndex = project.assets.findIndex(asset => asset.id === targetAssetId)
  if (sourceIndex < 0 || targetIndex < 0) {
    throw new ScriptVideoStoreError('源资产或目标资产不存在', 404, 'NOT_FOUND')
  }
  const source = project.assets[sourceIndex]
  const target = project.assets[targetIndex]
  if (source.kind !== target.kind) {
    throw new ScriptVideoStoreError('只能合并相同类型的资产', 400, 'INVALID')
  }
  if (source.kind === 'audio') {
    throw new ScriptVideoStoreError('音频素材不支持主体合并', 400, 'INVALID')
  }

  const pkg = buildScriptVideoAssetPackage(project.assets)
  const targetSubject = pkg.subjects.find(subject => subject.versions.some(version => version.assetId === target.id))
  const sourceSubject = pkg.subjects.find(subject => subject.versions.some(version => version.assetId === source.id))

  if (mode === 'attach-variant') {
    const subjectName = targetSubject?.name || target.name
    const rawSubjectId = target.subjectId?.trim() || targetSubject?.id || `${target.kind}:${randomUUID().slice(0, 8)}`
    const subjectId = rawSubjectId.length <= 180 ? rawSubjectId : `${target.kind}:${randomUUID().slice(0, 12)}`
    const targetSiblingIds = new Set(targetSubject?.versions.map(version => version.assetId) ?? [target.id])
    for (const asset of project.assets) {
      if (targetSiblingIds.has(asset.id)) {
        asset.subjectId = subjectId
      }
    }
    const usedLabels = new Set(
      (targetSubject?.versions ?? []).map(version => {
        const asset = project.assets.find(item => item.id === version.assetId)
        return normalizeCompact(asset?.versionLabel ?? version.label)
      }),
    )
    const sourceSiblingIds = sourceSubject && sourceSubject.id !== targetSubject?.id
      ? sourceSubject.versions.map(version => version.assetId)
      : [source.id]
    let assignedLabel = ''
    for (const siblingId of sourceSiblingIds) {
      const asset = project.assets.find(item => item.id === siblingId)
      if (!asset) continue
      const desired = (siblingId === source.id && options.versionLabel?.trim())
        || asset.versionLabel?.trim()
        || (asset.name !== subjectName ? asset.name : '变体')
      let label = desired.slice(0, 180)
      if (usedLabels.has(normalizeCompact(label))) {
        for (let suffix = 2; ; suffix++) {
          const candidate = `${desired}-${suffix}`.slice(0, 180)
          if (!usedLabels.has(normalizeCompact(candidate))) {
            label = candidate
            break
          }
        }
      }
      usedLabels.add(normalizeCompact(label))
      asset.subjectId = subjectId
      asset.versionLabel = label
      asset.assetIdentity = `${subjectName}｜${label}`
      if (keepSourceNameAsAlias) {
        asset.aliases = mergeAliases(asset.name, [asset.aliases, [asset.originalName ?? '']])
      }
      if ((asset.kind === 'character' || asset.kind === 'creature') && !isVoiceLocked(asset)) {
        const disguise = asset.kind === 'character'
          ? (asset.voiceProfile?.disguise
            ?? scriptVideoVoiceDisguiseFromLabel(asset.assetIdentity)
            ?? scriptVideoVoiceDisguiseFromLabel(asset.name))
          : undefined
        if (!disguise && !target.voiceProfile?.disguise) {
          if (target.voiceProfile) asset.voiceProfile = structuredClone(target.voiceProfile)
          if (target.voiceDescription && !asset.voiceDescription) asset.voiceDescription = structuredClone(target.voiceDescription)
          if (target.voiceAudio && !asset.voiceAudio) asset.voiceAudio = structuredClone(target.voiceAudio)
          if (target.voiceMode && !asset.voiceMode) asset.voiceMode = target.voiceMode
        }
      }
      if (siblingId === source.id) assignedLabel = label
    }
    for (const episode of project.episodes) {
      refreshScriptVideoAssetPlan(episode, project.assets)
    }
    return {
      mode,
      sourceAssetId: source.id,
      targetAssetId: target.id,
      targetName: target.name,
      subjectId,
      versionLabel: assignedLabel,
      reboundCards: 0,
      aliases: target.aliases ?? [],
    }
  }

  // mode === 'consolidate': merge source into target, rebind all episode references, remove source
  const nextAliases = mergeAliases(target.name, [
    target.aliases,
    source.aliases,
    keepSourceNameAsAlias ? [source.name, source.originalName ?? ''] : [],
  ])
  if (nextAliases.length) target.aliases = nextAliases
  const sourceTitles = [...new Set([...(target.sourceTitles ?? []), ...(source.sourceTitles ?? [])])]
  if (sourceTitles.length) target.sourceTitles = sourceTitles
  const sourceEpisodes = [...new Set<number>([...(target.sourceEpisodes ?? []), ...(source.sourceEpisodes ?? [])])].sort((a, b) => a - b)
  if (sourceEpisodes.length) target.sourceEpisodes = sourceEpisodes
  const mergedOccurrences = mergeScriptVideoAssetOccurrences(target.occurrences, source.occurrences)
  if (mergedOccurrences?.length) target.occurrences = mergedOccurrences
  if (!target.image && source.image) {
    target.image = source.image
    if (source.imageStatus) target.imageStatus = source.imageStatus
  }
  if (!target.imagePrompt && source.imagePrompt) target.imagePrompt = source.imagePrompt
  if (!target.baseAssetId && source.baseAssetId && source.baseAssetId !== target.id) target.baseAssetId = source.baseAssetId
  if (target.kind === 'character' || target.kind === 'creature') {
    if (!target.voiceAudio && source.voiceAudio) target.voiceAudio = structuredClone(source.voiceAudio)
    if (!target.voiceDescription && source.voiceDescription) target.voiceDescription = structuredClone(source.voiceDescription)
    if (!target.voiceProfile && source.voiceProfile) target.voiceProfile = structuredClone(source.voiceProfile)
  }

  project.assets.splice(sourceIndex, 1)
  for (const asset of project.assets) {
    if (asset.baseAssetId === source.id) {
      if (asset.id === target.id) delete asset.baseAssetId
      else asset.baseAssetId = target.id
    }
  }

  let reboundCards = 0
  const oldImageKey = `image:${source.id}`
  const newImageKey = `image:${target.id}`
  const oldAudioKey = `audio:${source.id}`
  const newAudioKey = `audio:${target.id}`

  for (const episode of project.episodes) {
    if (episode.allowedAssetIds) {
      episode.allowedAssetIds = replaceIdList(episode.allowedAssetIds, source.id, target.id)
    }
    for (const card of episode.cards ?? []) {
      let cardChanged = false
      const rebindField = (field: 'assetIds' | 'manualAssetIds' | 'manualReferenceAssetIds' | 'openingAssetIds') => {
        if (!Array.isArray(card[field])) return
        const next = replaceIdList(card[field], source.id, target.id)!
        if (next.length !== card[field].length || next.some((id, idx) => id !== card[field][idx])) {
          card[field] = next
          cardChanged = true
        }
      }
      rebindField('assetIds')
      rebindField('manualAssetIds')
      rebindField('manualReferenceAssetIds')
      rebindField('openingAssetIds')

      if (Array.isArray(card.excludedAssetIds) && card.excludedAssetIds.includes(source.id)) {
        const activeOnTarget = Array.isArray(card.assetIds) && card.assetIds.includes(target.id)
        const nextExcluded = activeOnTarget
          ? card.excludedAssetIds.filter((id: string) => id !== source.id)
          : replaceIdList(card.excludedAssetIds, source.id, target.id)!
        card.excludedAssetIds = nextExcluded
        cardChanged = true
      }

      if (Array.isArray(card.assetOverrides)) {
        const seen = new Set<string>()
        const nextOverrides = []
        let overrideChanged = false
        for (const item of card.assetOverrides) {
          const mappedId = item.assetId === source.id ? target.id : item.assetId
          if (mappedId !== item.assetId) overrideChanged = true
          const dedupKey = `${item.shotId}/${item.usage ?? ''}/${mappedId}`
          if (seen.has(dedupKey)) {
            overrideChanged = true
            continue
          }
          seen.add(dedupKey)
          nextOverrides.push(mappedId !== item.assetId ? { ...item, assetId: mappedId } : item)
        }
        if (overrideChanged) {
          card.assetOverrides = nextOverrides
          cardChanged = true
        }
      }

      if (Array.isArray(card.assetBindingRequirements)) {
        let reqChanged = false
        card.assetBindingRequirements = card.assetBindingRequirements.map((req: any) => {
          const nextAssetId = req.assetId === source.id ? target.id : req.assetId
          const nextCandidates = replaceIdList(req.candidateIds, source.id, target.id) ?? req.candidateIds
          if (nextAssetId !== req.assetId || nextCandidates.length !== req.candidateIds?.length ||
              nextCandidates.some((id: string, idx: number) => id !== req.candidateIds[idx])) {
            reqChanged = true
            return { ...req, ...(nextAssetId !== undefined && { assetId: nextAssetId }), candidateIds: nextCandidates }
          }
          return req
        })
        if (reqChanged) cardChanged = true
      }

      for (const shot of card.shots ?? []) {
        for (const field of ['visualAssetIds', 'speakerAssetIds', 'audioAssetIds'] as const) {
          if (!Array.isArray(shot[field])) continue
          const next = replaceIdList(shot[field], source.id, target.id)!
          if (next.length !== shot[field].length || next.some((id, idx) => id !== shot[field][idx])) {
            shot[field] = next
            cardChanged = true
          }
        }
      }

      if (card.finalPromptEdit?.references?.length) {
        const seenNonNamedKeys = new Set<string>()
        let editChanged = false
        const nextRefs = []
        for (const ref of card.finalPromptEdit.references) {
          const mappedKey = ref.key === oldImageKey ? newImageKey : ref.key === oldAudioKey ? newAudioKey : ref.key
          if (mappedKey !== ref.key) editChanged = true
          if (!ref.named) {
            if (seenNonNamedKeys.has(mappedKey)) {
              editChanged = true
              continue
            }
            seenNonNamedKeys.add(mappedKey)
          }
          nextRefs.push(mappedKey !== ref.key ? { ...ref, key: mappedKey } : ref)
        }
        if (editChanged) {
          card.finalPromptEdit = { ...card.finalPromptEdit, references: nextRefs }
          cardChanged = true
        }
      }

      if (cardChanged) reboundCards++
    }
    refreshScriptVideoAssetPlan(episode, project.assets)
  }

  return {
    mode,
    sourceAssetId: source.id,
    targetAssetId: target.id,
    targetName: target.name,
    removedAssetId: source.id,
    reboundCards,
    aliases: target.aliases ?? [],
  }
}
