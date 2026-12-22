import { randomUUID } from 'node:crypto'
import { extractCustomTemplateShots } from './script-video-custom-template.js'
import {
  normalizeScriptVideoFinalPromptEdit,
  type ScriptVideoFinalPromptBinding,
  type ScriptVideoFinalPromptEdit,
} from './script-video-final-prompt-edit.js'
import {
  normalizePackKey,
  type DramaPack,
  type DramaPackAsset,
  type DramaPackSegment,
} from './script-video-pack-parser.js'
import {
  getScriptVideoStylePreset,
  isScriptVideoStylePreset,
  type ScriptVideoStylePreset,
} from './script-video-style.js'
import { listGlobalSettingsStylePresets, SKILL_NATIVE_STYLE_PRESETS } from './script-video-global-style.js'
import type { ScriptVideoAssetOverride } from './script-video-asset-plan.js'
import {
  resolveScriptVideoMentions,
  type ScriptVideoCard,
  type ScriptVideoVoiceAudio,
  type ScriptVideoVoiceDescription,
} from './script-video-types.js'
import { isScriptVideoVoiceAssetKind } from './script-video-voice-profile.js'

export function resolvePackStylePreset(
  raw: NonNullable<DramaPack['project']>['stylePreset'],
): ScriptVideoStylePreset | undefined {
  if (!raw) return undefined
  const globals = [...listGlobalSettingsStylePresets(), ...SKILL_NATIVE_STYLE_PRESETS]
  if (typeof raw === 'string') {
    const key = raw.trim()
    const hit = globals.find(g => g.id === key || g.value === key || g.name === key)
    if (hit) return { id: hit.id, name: hit.name, prefix: hit.prefix }
    const preset = getScriptVideoStylePreset(key)
    return preset ? { ...preset } : undefined
  }
  const byIdOrName = globals.find(g => g.id === raw.id || (raw.name?.trim() && g.name === raw.name.trim()))
  if (byIdOrName) {
    return { id: byIdOrName.id, name: byIdOrName.name, prefix: raw.prefix?.trim() || byIdOrName.prefix }
  }
  if (isScriptVideoStylePreset(raw)) {
    return { id: raw.id, name: raw.name, prefix: raw.prefix }
  }
  if (raw.name?.trim()) {
    return { id: 'custom', name: raw.name.trim(), prefix: raw.prefix }
  }
  return undefined
}

export function normalizePackVoiceDescription(
  raw: DramaPackAsset['voiceDescription'],
): ScriptVideoVoiceDescription | undefined {
  if (!raw) return undefined
  if (typeof raw === 'string') {
    const text = raw.trim()
    return text ? { text } : undefined
  }
  const text = raw.text.trim()
  if (!text) return undefined
  return { text, ...(raw.sourceLabel?.trim() && { sourceLabel: raw.sourceLabel.trim() }) }
}

export function applyPackVoiceFields(
  target: Record<string, any>,
  incoming: DramaPackAsset,
  bundledAudio: ScriptVideoVoiceAudio | undefined,
  overwriteExistingMedia: boolean,
): { uploadedAudio: boolean } {
  let uploadedAudio = false
  if (incoming.kind === 'audio') {
    if (bundledAudio && (!target.voiceAudio || overwriteExistingMedia)) {
      target.voiceAudio = {
        ...bundledAudio,
        ...(incoming.audioName && { name: incoming.audioName }),
        ...(incoming.audioDuration !== undefined && { duration: incoming.audioDuration }),
      }
      uploadedAudio = true
    }
    return { uploadedAudio }
  }
  if (!isScriptVideoVoiceAssetKind(target.kind)) return { uploadedAudio }

  const desc = normalizePackVoiceDescription(incoming.voiceDescription)
  if (desc && !target.voiceDescription) {
    target.voiceDescription = desc
  }
  if (incoming.voiceProfile && !target.voiceProfile) {
    target.voiceProfile = structuredClone(incoming.voiceProfile)
  }
  if (incoming.confirmedVoiceAge && !target.confirmedVoiceAge) {
    target.confirmedVoiceAge = incoming.confirmedVoiceAge
  }
  if (incoming.voiceMode && !target.voiceMode && !target.voiceAudio) {
    target.voiceMode = incoming.voiceMode
  }
  if (bundledAudio && (!target.voiceAudio || overwriteExistingMedia)) {
    target.voiceAudio = {
      ...bundledAudio,
      ...(incoming.audioName && { name: incoming.audioName }),
      ...(incoming.audioDuration !== undefined && { duration: incoming.audioDuration }),
    }
    target.voiceMode = 'reference'
    uploadedAudio = true
  }
  return { uploadedAudio }
}

export function resolveAssetIdByNameOrIdentity(
  nameOrIdentity: string,
  packNameToId: ReadonlyMap<string, string>,
  projectAssets: readonly any[],
  preferredKind?: string,
): string | undefined {
  const key = normalizePackKey(nameOrIdentity)
  if (!key) return undefined
  if (preferredKind) {
    const byKind = packNameToId.get(`${preferredKind}:${key}`)
    if (byKind) return byKind
  }
  const direct = packNameToId.get(key)
  if (direct) return direct
  const byProjectName = projectAssets.find(asset =>
    (!preferredKind || asset.kind === preferredKind) && normalizePackKey(String(asset.name || '')) === key,
  )
  if (byProjectName) return byProjectName.id
  const byIdentity = projectAssets.find(asset =>
    (!preferredKind || asset.kind === preferredKind) &&
    typeof asset.assetIdentity === 'string' &&
    normalizePackKey(asset.assetIdentity) === key,
  )
  return byIdentity?.id
}

export function linkPackBaseAssets(
  incomingAssets: readonly DramaPackAsset[],
  packNameToId: ReadonlyMap<string, string>,
  projectAssets: readonly any[],
  warnings: string[],
) {
  for (const incoming of incomingAssets) {
    if (!incoming.baseAssetName || incoming.kind === 'audio') continue
    const targetId = packNameToId.get(`${incoming.kind}:${normalizePackKey(incoming.name)}`)
      ?? packNameToId.get(normalizePackKey(incoming.name))
    const target = targetId ? projectAssets.find(item => item.id === targetId) : undefined
    if (!target || target.kind === 'audio') continue
    const baseId = resolveAssetIdByNameOrIdentity(incoming.baseAssetName, packNameToId, projectAssets, incoming.kind)
    if (!baseId) {
      warnings.push(`资产「${incoming.name}」的关联底图「${incoming.baseAssetName}」未找到，已忽略底图关联`)
      continue
    }
    const baseAsset = projectAssets.find(item => item.id === baseId)
    if (!baseAsset || baseAsset.kind === 'audio' || baseId === target.id) continue
    target.baseAssetId = baseId
  }
}

export function restorePackFinalPromptEdit(
  incomingEdit: DramaPackSegment['finalPromptEdit'],
  packNameToId: ReadonlyMap<string, string>,
  projectAssets: readonly any[],
  warnings: string[],
  cardLabel: string,
): ScriptVideoFinalPromptEdit | undefined {
  if (!incomingEdit) return undefined
  const references: ScriptVideoFinalPromptBinding[] = []
  for (const ref of incomingEdit.references) {
    if (ref.kind === 'image' || ref.kind === 'audio') {
      const lookupName = ref.assetName || ref.name
      const resolvedId = resolveAssetIdByNameOrIdentity(
        lookupName,
        packNameToId,
        projectAssets,
        ref.kind === 'audio' ? undefined : undefined,
      )
      if (!resolvedId) {
        warnings.push(`${cardLabel}的最终提示词引用「${lookupName}」未匹配到资产，已跳过该条引用`)
        continue
      }
      references.push({
        tag: ref.tag,
        key: `${ref.kind}:${resolvedId}`,
        name: ref.name,
        ...(ref.named === true && { named: true as const }),
      })
      continue
    }
    if (!ref.key) continue
    references.push({
      tag: ref.tag,
      key: ref.key,
      name: ref.name,
      ...(ref.named === true && { named: true as const }),
    })
  }
  try {
    return normalizeScriptVideoFinalPromptEdit({
      text: incomingEdit.text,
      references,
      ...(incomingEdit.promptMode && { promptMode: incomingEdit.promptMode }),
      ...(incomingEdit.bodyOnly === true && { bodyOnly: true }),
    })
  } catch {
    warnings.push(`${cardLabel}的最终提示词编辑格式未能恢复，已回退默认提示词`)
    return undefined
  }
}

export function buildImportedPackCard(
  seg: DramaPackSegment,
  idx: number,
  episodeNumber: number,
  packNameToId: ReadonlyMap<string, string>,
  projectAssets: readonly any[],
  resolveAssetIdsByNames: (names?: readonly string[]) => string[],
  warnings: string[],
): ScriptVideoCard {
  const extracted = extractCustomTemplateShots(seg.prompt, seg.duration)
  const mentioned = resolveScriptVideoMentions(seg.prompt, projectAssets).mentions.map(hit => hit.id)
  const explicit = resolveAssetIdsByNames(seg.assetNames)
  const manualAssetIds = resolveAssetIdsByNames(seg.manualAssetNames)
  const manualReferenceAssetIds = resolveAssetIdsByNames(seg.manualReferenceAssetNames)
  const excludedAssetIds = resolveAssetIdsByNames(seg.excludedAssetNames)
  const cardLabel = `第${episodeNumber}集「${seg.title || `分镜${idx + 1}`}」`

  const assetOverrides: ScriptVideoAssetOverride[] = []
  for (const override of seg.assetOverrides || []) {
    const shot = extracted.shots[override.shotIndex]
    const assetId = resolveAssetIdByNameOrIdentity(override.assetName, packNameToId, projectAssets)
    if (!shot || !assetId) continue
    assetOverrides.push({
      shotId: shot.id,
      assetId,
      ...(override.usage && { usage: override.usage }),
      scope: override.scope,
    })
  }

  const finalPromptEdit = restorePackFinalPromptEdit(
    seg.finalPromptEdit,
    packNameToId,
    projectAssets,
    warnings,
    cardLabel,
  )

  const overrideAssetIds = assetOverrides.map(item => item.assetId)
  const cardAssetIds = [...new Set([...mentioned, ...explicit, ...manualAssetIds, ...manualReferenceAssetIds, ...overrideAssetIds])]
  const preservePromptFormat = seg.preservePromptFormat !== false

  return {
    id: `card-${randomUUID()}`,
    title: seg.title || `分镜${idx + 1}`,
    duration: extracted.duration,
    summary: seg.summary?.trim() || seg.title,
    assetIds: cardAssetIds,
    combat: Boolean(seg.combat),
    shots: extracted.shots,
    prompt: seg.prompt,
    ...(preservePromptFormat && { preservePromptFormat: true as const }),
    promptNeedsSync: seg.promptNeedsSync === true,
    ...(manualAssetIds.length && { manualAssetIds }),
    ...(manualReferenceAssetIds.length && { manualReferenceAssetIds }),
    ...(excludedAssetIds.length && { excludedAssetIds }),
    ...(seg.excludeBlackVideoReference && { excludeBlackVideoReference: true as const }),
    ...(seg.manuallyAdded && { manuallyAdded: true as const }),
    ...(seg.storyboardTemplateId && { storyboardTemplateId: seg.storyboardTemplateId }),
    ...(assetOverrides.length && { assetOverrides }),
    ...(finalPromptEdit && { finalPromptEdit }),
    status: 'draft',
    version: 1,
  }
}
