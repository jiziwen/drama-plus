import { randomUUID } from 'node:crypto'
import { setImmediate as yieldToRequests } from 'node:timers/promises'
import { ScriptVideoDatabase, SCRIPT_VIDEO_WORKSPACE_SUBDIRECTORY, type ScriptVideoRecord, type ProjectRow } from './script-video-database.js'
import { ScriptVideoLockManager } from './script-video-locks.js'
import { buildReferenceFrameCatalogProject } from './script-video-reference-catalog.js'
import { ScriptVideoAssetExtractionJobs } from './script-video-asset-extraction-jobs.js'
import type { ScriptVideoAssetExtractionCheckpoint } from './script-video-asset-extraction.js'
import { ScriptVideoQueue } from './script-video-queue.js'
import { ScriptVideoMediaRetention } from './script-video-media-retention.js'
import { applyScriptVideoChanges, validateScriptVideoChanges, type ScriptVideoChange } from './script-video-sync.js'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import 'dotenv/config'
import { SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT, isScriptVideoCustomStyleId, isScriptVideoStylePreset, replaceScriptVideoFinalPromptStyle, scriptVideoPromptStylePrefix, styleVisualSpecs, type ScriptVideoStylePreset } from './script-video-style.js'
import { isGlobalSettingsStylePresetId } from './script-video-global-style.js'
import { getCurrentScriptVideoStyleRevision, resolveBuiltinStyleSnapshot } from './script-video-style-source.js'
import { annotateScriptVideoAssets, isScriptVideoGenericCharacterRole, scriptVideoAudioReferences, scriptVideoMaterialIds, withoutCameraOnlyScriptVideoAssets, withoutContradictedScriptVideoAssets, type MentionAsset } from './script-video-mentions.js'
import { annotateScriptVideoInnerOs } from './script-video-inner-os.js'
import { hasScriptVideoShotHeadings, plainScriptVideoCameraFields, scriptVideoCameraRanges } from './script-video-asset-scope.js'
import { replaceScriptVideoPromptStyle } from './script-video-format.js'
import { normalizeScriptVideoFinalPromptEdit, SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT, scriptVideoFinalPromptAssetIds, splitScriptVideoDeliveryPrefix } from './script-video-final-prompt-edit.js'
import { normalizeScriptVideoReferenceVideos } from './script-video-reference-videos.js'
import { getScriptVideoOutlineDurationIssues, scriptVideoAssetImageStatuses, scriptVideoVoiceAudioSchema, scriptVideoVoiceDescriptionSchema, type ScriptVideoCard, type ScriptVideoProduction, type ScriptVideoVoiceAudio, type ScriptVideoVoiceDescription } from './script-video-types.js'
import { confirmScriptVideoVoiceAge, scriptVideoVoiceProfileSchema, setScriptVideoProfileAudio } from './script-video-project-voices.js'
import { isScriptVideoVoiceAssetKind, scriptVideoVoiceAgeStageSchema, type ScriptVideoVoiceAgeStage } from './script-video-voice-profile.js'
import { scriptVideoAssetBindingRequirementSchema, scriptVideoAssetOccurrenceSchema } from './script-video-asset-scenes.js'
import { completeScriptVideoSceneReferences } from './script-video-asset-bindings.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import { planScriptVideoEpisodeAssets } from './script-video-asset-plan.js'
import { episodeAssetSourceDigest, scriptVideoEpisodeAssetScript, scriptVideoEpisodeAssetsReady } from './script-video-episode-assets.js'
import { createScriptVideoVoiceInputReader, getScriptVideoMaterialUse, getScriptVideoVoiceInputs, recoverManualAssetReferences, scriptVideoVoiceSource, type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard } from './script-video-delivery.js'
import { sceneGradedStyle } from './script-video-lighting-delivery.js'
import { buildScriptVideoEpisodeLightingPlan } from './script-video-lighting-plan.js'
import type { ScriptVideoStoryboardCheckpoint, ScriptVideoStoryboardProgress } from './script-video-ai.js'
import type { LightingCheck } from './script-video-lighting.js'
import type { ScriptVideoReferenceNames } from './script-video-generation.js'
import { isVideoPromptMode, NEW_PROJECT_VIDEO_PROMPT_MODE, type ScriptVideoPromptMode } from './video-prompt-mode.js'
import { isScriptVideoGenerationDuration } from './script-video-capabilities.js'
import { normalizeScriptVideoResolution } from './script-video-resolution.js'
import {
  normalizeScriptVideoAspectRatio,
  normalizeScriptVideoEpisodeAspectRatio,
  type ScriptVideoAspectRatio,
} from './script-video-aspect-ratio.js'
import { listScriptVideoVersions, type ScriptVideoVersion } from './script-video-versions.js'
import { scriptVideoReferenceSettings, type ScriptVideoReferenceSettings } from './script-video-reference-settings.js'
import type { ScriptVideoStoryboardMode, ScriptVideoStoryboardTemplate } from './script-video-storyboard-mode.js'
import type { ScriptVideoCombatTemplate } from './script-video-combat-mode.js'
import type { ScriptVideoAssetExtractionTemplate } from './script-video-asset-extraction-mode.js'
import { previousScriptVideoRender } from './script-video-predecessor.js'
import { isScriptVideoEpisodeProgress } from './script-video-episode-progress.js'
import { scriptVideoAssetImagePrompt } from './script-video-asset-image-prompt.js'
import { resolveCustomSegmentTitle } from './script-video-custom-template.js'
import { DATA_ROOT } from '../utils/paths.js'
import { isTestProcess, testStoragePath } from '../utils/test-storage.js'

export const OUTLINE_DURATION_POLICY = '30-except-tail-v1' as const

export type ScriptVideoJob = {
  id: string
  projectId: string
  episodeId: string
  action: 'outline' | 'storyboard' | 'revisions' | 'review' | 'video'
  storyboardMode?: ScriptVideoStoryboardMode
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled'
  createdAt: string
  updatedAt: string
  result?: unknown
  error?: string
  code?: string
  /** 服务端确认可继续查询原视频任务；不发起新的生成提交。 */
  canRecover?: boolean
  resumable?: boolean
  issues?: { code: string; message: string }[]
  cardId?: string
  cardVersion?: number
  ownerSession?: string
  requestId?: string
  taskId?: number
  baseDigest?: string
  videoDigestVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
  videoIgnoresPredecessor?: true
  videoModel?: string
  videoProvider?: string
  videoPromptMode?: ScriptVideoPromptMode
  videoDuration?: number
  videoWaitingForCardId?: string
  videoWaitingForEpisodeId?: string
  staleResult?: boolean
  staleCardCount?: number
  lightingChecks?: LightingCheck[]
  videoReferenceNames?: ScriptVideoReferenceNames
  progress?: ScriptVideoStoryboardProgress
  /** Server-owned resume data; stripped from public job responses. */
  checkpoint?: ScriptVideoStoryboardCheckpoint
  assetExtractionCheckpoint?: ScriptVideoAssetExtractionCheckpoint
  resumeKey?: string
  resumeParts?: Record<string, string>
}
export function hasResumableStoryboardCheckpoint(
  job: Pick<ScriptVideoJob, 'action' | 'status' | 'code' | 'checkpoint' | 'assetExtractionCheckpoint'>,
) {
  if (job.action !== 'storyboard' || job.code === 'STORYBOARD_SKILL_CHANGED') return false
  if (job.status === 'failed') return Boolean(job.checkpoint || job.assetExtractionCheckpoint)
  if (job.status === 'canceled') return Boolean(job.checkpoint?.cards?.length || job.assetExtractionCheckpoint)
  return false
}
export function publicScriptVideoJob(job: ScriptVideoJob): ScriptVideoJob {
  const { ownerSession: _ownerSession, requestId: _requestId, checkpoint: _checkpoint, assetExtractionCheckpoint: _assetCheckpoint, resumeKey: _resumeKey, resumeParts: _resumeParts, lightingChecks: _lightingChecks, videoReferenceNames: _videoReferenceNames, ...visible } = job
  const resumable = job.action === 'storyboard' && (job.status === 'failed' || job.status === 'canceled')
    ? hasResumableStoryboardCheckpoint(job)
    : undefined
  const staleCardCount = job.staleResult
    ? (typeof job.staleCardCount === 'number'
      ? job.staleCardCount
      : Array.isArray((job.result as { cards?: unknown[] } | undefined)?.cards)
        ? (job.result as { cards: unknown[] }).cards.length
        : undefined)
    : undefined
  return {
    ...visible,
    ...(resumable !== undefined && { resumable }),
    ...(staleCardCount !== undefined && { staleCardCount }),
  }
}
export type ScriptVideoProject = {
  id: string
  title: string
  revision: number
  assets: any[]
  episodes: any[]
  episodeId: string
  settings?: {
    defaultVideoResolution?: string
    defaultVideoAspectRatio?: ScriptVideoAspectRatio
    videoPromptMode?: ScriptVideoPromptMode
    jimengDraftOnly?: boolean
    [key: string]: any
  }
  [key: string]: any
}

export function refreshScriptVideoAssetPlan(episode: ScriptVideoProject['episodes'][number], assets: ScriptVideoProject['assets']) {
  const { cards, ...episodePlan } = planScriptVideoEpisodeAssets({
    script: episode.confirmedScript || episode.script || '', episodeNumber: episode.number, assets,
    cards: episode.cards, allowedAssetIds: episode.allowedAssetIds,
  })
  const byCard = new Map(cards.map(card => [card.cardId, card]))
  for (const card of episode.cards) card.assetPlan = byCard.get(card.id)
  episode.assetPlan = episodePlan
}

function collectEpisodeReferencedAssetIds(episodes: readonly ScriptVideoProject['episodes'][number][]): Set<string> {
  const ids = new Set<string>()
  for (const episode of episodes) {
    for (const id of episode.allowedAssetIds ?? []) ids.add(id)
    for (const card of episode.cards ?? []) {
      for (const id of card.assetIds ?? []) ids.add(id)
      for (const id of card.manualAssetIds ?? []) ids.add(id)
      for (const id of card.manualReferenceAssetIds ?? []) ids.add(id)
      for (const id of card.openingAssetIds ?? []) ids.add(id)
      for (const item of card.assetOverrides ?? []) if (item?.assetId) ids.add(item.assetId)
      for (const req of card.assetBindingRequirements ?? []) {
        if (req?.assetId) ids.add(req.assetId)
      }
      for (const shot of card.shots ?? []) {
        for (const id of shot.visualAssetIds ?? []) ids.add(id)
        for (const id of shot.speakerAssetIds ?? []) ids.add(id)
        for (const id of shot.audioAssetIds ?? []) ids.add(id)
      }
      for (const ref of card.finalPromptEdit?.references ?? []) {
        const match = /^(?:image|audio):(.+)$/u.exec(ref?.key ?? '')
        if (match?.[1]) ids.add(match[1])
      }
    }
  }
  return ids
}

function episodeSourceTitleCandidates(episode: { title?: string; number?: number }): string[] {
  const out: string[] = []
  const title = episode.title?.trim()
  if (title) out.push(title)
  if (episode.number !== undefined && Number.isSafeInteger(episode.number) && episode.number > 0) {
    out.push(`第 ${episode.number} 集`, `第${episode.number}集`)
  }
  return out
}

export function cleanupScriptVideoAssetsForDeletedEpisodes(
  assets: ScriptVideoProject['assets'],
  removedEpisodes: readonly ScriptVideoProject['episodes'][number][],
  remainingEpisodes: readonly ScriptVideoProject['episodes'][number][],
): ScriptVideoProject['assets'] {
  if (!removedEpisodes.length || !assets.length) return assets
  const remainingNumbers = new Set(
    remainingEpisodes.map(ep => ep.number).filter((n): n is number => Number.isSafeInteger(n) && n > 0),
  )
  const removedNumbers = new Set(
    removedEpisodes
      .map(ep => ep.number)
      .filter((n): n is number => Number.isSafeInteger(n) && n > 0 && !remainingNumbers.has(n)),
  )
  const remainingTitles = new Set(remainingEpisodes.flatMap(episodeSourceTitleCandidates))
  const removedOnlyTitles = new Set(
    removedEpisodes.flatMap(episodeSourceTitleCandidates).filter(title => !remainingTitles.has(title)),
  )
  if (!removedNumbers.size && !removedOnlyTitles.size) return assets
  const referencedIds = collectEpisodeReferencedAssetIds(remainingEpisodes)

  const nextAssets: ScriptVideoProject['assets'] = []
  for (const asset of assets) {
    const prevEpisodes: number[] = Array.isArray(asset.sourceEpisodes) ? asset.sourceEpisodes : []
    const prevTitles: string[] = Array.isArray(asset.sourceTitles) ? asset.sourceTitles : []
    const prevOccurrences: Array<{ episodeNumber?: number; sourceTitle?: string }> = Array.isArray(asset.occurrences) ? asset.occurrences : []

    const hadProvenance = prevEpisodes.length > 0 || prevOccurrences.length > 0
    const nextEpisodes = prevEpisodes.filter(n => !removedNumbers.has(n))
    const nextTitles = prevTitles.filter(title => !removedOnlyTitles.has(title.trim()))
    const nextOccurrences = prevOccurrences.filter(occ => {
      if (occ.episodeNumber !== undefined && Number.isSafeInteger(occ.episodeNumber)) {
        return !removedNumbers.has(occ.episodeNumber)
      }
      return !(occ.sourceTitle && removedOnlyTitles.has(occ.sourceTitle.trim()))
    })

    const provenanceChanged =
      nextEpisodes.length !== prevEpisodes.length
      || nextTitles.length !== prevTitles.length
      || nextOccurrences.length !== prevOccurrences.length

    const exclusiveToRemoved = hadProvenance
      && provenanceChanged
      && nextEpisodes.length === 0
      && nextOccurrences.length === 0
      && !referencedIds.has(asset.id)

    const hasMediaOrInFlight = Boolean(
      asset.image?.trim()
      || asset.voiceAudio?.url
      || asset.imageStatus === 'generating'
      || asset.imageStatus === 'delivery_pending',
    )

    // Automatically remove un-imaged, unreferenced exclusive orphans from deleted episodes;
    // keep assets with generated/uploaded media while clearing stale episode provenance.
    if (exclusiveToRemoved && !hasMediaOrInFlight) {
      continue
    }

    if (!provenanceChanged) {
      nextAssets.push(asset)
      continue
    }

    const cleaned = { ...asset }
    if (nextEpisodes.length) cleaned.sourceEpisodes = nextEpisodes
    else delete cleaned.sourceEpisodes
    if (nextTitles.length) cleaned.sourceTitles = nextTitles
    else delete cleaned.sourceTitles
    if (nextOccurrences.length) cleaned.occurrences = nextOccurrences
    else delete cleaned.occurrences
    nextAssets.push(cleaned)
  }
  return nextAssets
}
type RecordFile = ScriptVideoRecord

function completeLegacyAssetImagePrompts(assets: ScriptVideoProject['assets']) {
  return assets.map(asset => {
    if (typeof asset?.imagePrompt !== 'string' || !asset.imagePrompt.trim()) return asset
    const imagePrompt = scriptVideoAssetImagePrompt(asset.kind, asset.imagePrompt, asset.name, asset.isCrowd)
    return imagePrompt !== asset.imagePrompt && imagePrompt.length <= 16000 ? { ...asset, imagePrompt } : asset
  })
}

type Mutation<T> = { result: T; documentChanged?: boolean; recordChanged?: boolean; onCommit?: () => boolean | void }
type MutateRecord<T> = (record: RecordFile) => Mutation<T> | Promise<Mutation<T>>

export function scriptVideoSession(value: string | undefined): string | null {
  if (!value) return null
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    throw new ScriptVideoStoreError('制作会话无效，请重新打开页面', 400, 'INVALID_SESSION')
  return value.toLowerCase()
}

export class ScriptVideoStoreError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = 'INVALID',
  ) {
    super(message)
  }
}
export function assertOutlineDurationPolicy(cards: Array<{ duration: number }>) {
  const issues = getScriptVideoOutlineDurationIssues(cards)
  if (issues.length) throw new ScriptVideoStoreError(issues.map(issue => issue.message).join('；') + '。请重新编排大纲，保持剧情自然衔接。', 422, 'OUTLINE_DURATION')
}
const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id)

function assertChangedReferenceSources(
  next: ScriptVideoProject, before: ScriptVideoProject, order: readonly string[],
  loadEpisode?: (id: string) => ScriptVideoProject['episodes'][number],
) {
  const currentEpisodes = new Map(next.episodes.map(episode => [episode.id, episode]))
  const priorEpisodes = new Map(before.episodes.map(episode => [episode.id, episode]))
  const frameChoices = (settings?: ScriptVideoReferenceSettings) => ({ ...settings?.lighting, ...settings?.frames, tail: settings?.tail })
  for (const episode of next.episodes) {
    const priorCards = new Map<string, { referenceFrameSettings?: ScriptVideoReferenceSettings }>(
      priorEpisodes.get(episode.id)?.cards.map((card: { id: string }) => [card.id, card]),
    )
    for (const card of episode.cards) {
      if (!card.referenceFrameSettings) continue
      const old = frameChoices(priorCards.get(card.id)?.referenceFrameSettings)
      for (const [key, choice] of Object.entries(frameChoices(card.referenceFrameSettings))) {
        if (choice?.mode !== 'manual' || !choice.sourceCardId || isDeepStrictEqual(choice, old[key as keyof typeof old])) continue
        const candidates = choice.sourceEpisodeId ? order.filter(id => id === choice.sourceEpisodeId) : order
        const valid = candidates.some(id => {
          if (!currentEpisodes.has(id)) currentEpisodes.set(id, loadEpisode?.(id))
          const source = currentEpisodes.get(id)
          if (!source) return false
          const context = { episodes: source.id === episode.id ? [episode] : [source, episode] }
          return !!previousScriptVideoRender(context, episode.id, card.id, choice.videoUrl, choice.sourceCardId, choice.sourceEpisodeId)
        })
        if (!valid)
          throw new ScriptVideoStoreError('参考来源成片已更新，请重新打开选帧。', 409, 'REFERENCE_FRAME_SOURCE_CHANGED')
      }
    }
  }
}

function assertId(id: unknown): asserts id is string {
  if (!validId(id)) throw new ScriptVideoStoreError('无效的标识')
}
const styleKeys = ['id', 'name', 'prefix'] as const
function validStyle(value: unknown): value is ScriptVideoStylePreset {
  if (!isScriptVideoStylePreset(value)) return false
  if (Object.keys(value).length !== styleKeys.length || Object.keys(value).some(key => !styleKeys.includes(key as typeof styleKeys[number]))) return false
  return value.id.length <= 64 && value.name.length <= 100 && value.prefix.length <= 20000
}

function validateProjectStyles(settings: Record<string, unknown>) {
  const { stylePreset, customStylePresets } = settings
  if (stylePreset !== undefined && !validStyle(stylePreset))
    throw new ScriptVideoStoreError('风格预设无效，请检查名称、字段或长度')
  if (customStylePresets !== undefined) {
    if (!customStylePresets || typeof customStylePresets !== 'object' || Array.isArray(customStylePresets))
      throw new ScriptVideoStoreError('自定义风格列表无效')
    const entries = Object.entries(customStylePresets)
    if (entries.length > SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT)
      throw new ScriptVideoStoreError(`每个项目最多保存 ${SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT} 个自定义风格`)
    if (entries.some(([id, preset]) => !isScriptVideoCustomStyleId(id) || !validStyle(preset) || preset.id !== id))
      throw new ScriptVideoStoreError('自定义风格无效，请检查名称和风格前缀')
  }
  if (stylePreset && isScriptVideoCustomStyleId(stylePreset.id) &&
      !isGlobalSettingsStylePresetId(stylePreset.id) &&
      !isDeepStrictEqual(stylePreset, (customStylePresets as Record<string, unknown> | undefined)?.[stylePreset.id]))
    throw new ScriptVideoStoreError('所选自定义风格已更新或删除，请重新选择后保存', 409, 'STYLE_PRESET_CHANGED')
}

function initialProjectStyle(stylePreset?: ScriptVideoStylePreset) {
  if (stylePreset === undefined) return {}
  return {
    stylePreset,
    ...(isScriptVideoCustomStyleId(stylePreset?.id) && !isGlobalSettingsStylePresetId(stylePreset.id) && { customStylePresets: { [stylePreset.id]: stylePreset } }),
  }
}
function validateAsset(asset: any) {
  if (
    !asset ||
    typeof asset !== 'object' ||
    !validId(asset.id) ||
    typeof asset.name !== 'string' ||
    !asset.name.trim() ||
    !['character', 'scene', 'prop', 'creature', 'audio'].includes(asset.kind)
  )
    throw new ScriptVideoStoreError('资产信息无效')
  if ((asset.subjectId !== undefined && (typeof asset.subjectId !== 'string' || !asset.subjectId.trim() || asset.subjectId.length > 180)) ||
      (asset.versionLabel !== undefined && (typeof asset.versionLabel !== 'string' || !asset.versionLabel.trim() || asset.versionLabel.length > 180)))
    throw new ScriptVideoStoreError('资产主体或版本信息无效')
  if (asset.isCrowd !== undefined && (asset.kind !== 'character' || typeof asset.isCrowd !== 'boolean'))
    throw new ScriptVideoStoreError('群众标记无效')
  if (asset.imagePrompt !== undefined && (typeof asset.imagePrompt !== 'string' || asset.imagePrompt.length > 16000))
    throw new ScriptVideoStoreError('资产生图提示词无效或过长')
  if (asset.baseAssetId !== undefined && (asset.kind === 'audio' || !validId(asset.baseAssetId) || asset.baseAssetId === asset.id))
    throw new ScriptVideoStoreError('资产关联底图无效')
  if (asset.imageStatus !== undefined && !scriptVideoAssetImageStatuses.includes(asset.imageStatus))
    throw new ScriptVideoStoreError('资产生图状态无效')
  if ((asset.assetIdentity !== undefined && (typeof asset.assetIdentity !== 'string' || !asset.assetIdentity.trim())) ||
      [asset.aliases, asset.sourceTitles].some(values => values !== undefined &&
        (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim()))) ||
      (asset.sourceEpisodes !== undefined && (!Array.isArray(asset.sourceEpisodes) ||
        asset.sourceEpisodes.some((value: number) => !Number.isSafeInteger(value) || value < 1))))
    throw new ScriptVideoStoreError('资产提取记录无效')
  if (asset.occurrences !== undefined && (!Array.isArray(asset.occurrences) ||
      asset.occurrences.some((item: unknown) => !scriptVideoAssetOccurrenceSchema.safeParse(item).success)))
    throw new ScriptVideoStoreError('资产场次来源无效')
  if (asset.voiceMode !== undefined && (!isScriptVideoVoiceAssetKind(asset.kind) || !['model', 'reference'].includes(asset.voiceMode))) {
    throw new ScriptVideoStoreError('角色或生物配音设置无效')
  }
  if (asset.voiceDescription !== undefined && (!isScriptVideoVoiceAssetKind(asset.kind) || !scriptVideoVoiceDescriptionSchema.safeParse(asset.voiceDescription).success))
    throw new ScriptVideoStoreError('角色或生物声音描述无效')
  if (asset.voiceProfile !== undefined && (!isScriptVideoVoiceAssetKind(asset.kind) || !scriptVideoVoiceProfileSchema.safeParse(asset.voiceProfile).success))
    throw new ScriptVideoStoreError('角色或生物音色信息无效')
  if (asset.confirmedVoiceAge !== undefined && (!isScriptVideoVoiceAssetKind(asset.kind) || asset.confirmedVoiceAge === 'unknown' ||
      !scriptVideoVoiceAgeStageSchema.safeParse(asset.confirmedVoiceAge).success))
    throw new ScriptVideoStoreError('角色或生物音色年龄无效')
  if (asset.voiceAudio !== undefined) {
    if (!['character', 'creature', 'audio'].includes(asset.kind) || !scriptVideoVoiceAudioSchema.safeParse(asset.voiceAudio).success) {
      throw new ScriptVideoStoreError('参考音频信息无效，请重新上传音频')
    }
  }
  if (asset.image === '' && (asset.kind === 'audio' || typeof asset.imagePrompt === 'string')) return
  if (
    typeof asset.image !== 'string' ||
    !asset.image.startsWith('/static/') ||
    /[?#\\]/.test(asset.image)
  )
    throw new ScriptVideoStoreError('资产图片必须先上传并使用本地静态文件地址')
  try {
    const decoded = decodeURIComponent(asset.image)
    if (
      decoded.includes('\\') ||
      decoded
        .split('/')
        .some((segment: string) => segment === '..' || segment === '.')
    )
      throw new Error()
  } catch {
    throw new ScriptVideoStoreError('资产图片地址无效')
  }
}

const imageJobFields = ['imageStatus', 'imageError', 'imageTaskId', 'imageRequestId', 'imageBatchId'] as const

function preserveServerAssetFields(input: any, previous: ScriptVideoProject) {
  if (!Array.isArray(input?.assets)) return input
  const priorAssets = new Map(previous.assets.map(asset => [asset.id, asset]))
  const assets = input.assets.map((asset: any) => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset
    const prior = priorAssets.get(asset.id)
    const next = { ...asset }
    delete next.occurrences
    if (prior?.kind === asset.kind && prior.occurrences) next.occurrences = prior.occurrences
    for (const field of ['voiceDescription', 'voiceProfile', 'confirmedVoiceAge']) {
      delete next[field]
      if (isScriptVideoVoiceAssetKind(asset.kind) && prior?.[field] !== undefined) next[field] = prior[field]
    }
    if (isScriptVideoVoiceAssetKind(asset.kind) && prior?.voiceProfile) {
      if (prior.voiceAudio) next.voiceAudio = prior.voiceAudio
      else delete next.voiceAudio
    }
    for (const field of imageJobFields) {
      delete next[field]
      if (prior && prior.image === asset.image && prior[field] !== undefined) next[field] = prior[field]
    }
    if (prior && prior.image !== asset.image && typeof next.imagePrompt === 'string')
      next.imageStatus = next.image ? 'completed' : 'pending'
    return next
  })
  return { ...input, assets }
}
function withoutCardMetadata(card: any) {
  const { status, version, videoUrl, videoVersions, promptNeedsSync, referenceFrameSettings, ...rest } = card
  return rest
}

function sameJson(a: unknown, b: unknown) {
  // Compare what can be persisted, without treating object key order or undefined fields as edits.
  if (a === undefined || b === undefined) return a === b
  return isDeepStrictEqual(a, b) || isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)))
}

function withoutShotReferences(shots: unknown) {
  if (!Array.isArray(shots)) return shots
  return shots.map(shot => {
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) return shot
    const { visualAssetIds, speakerAssetIds, ...content } = shot
    return content
  })
}

export function scriptVideoVisualAssetInput(asset: ScriptVideoDeliveryAsset | undefined) {
  if (asset) return [asset.id, asset.name, asset.kind, asset.image, asset.originalName, asset.sourcePath]
}

export function scriptVideoReferencedAssetIds(
  card: Partial<ScriptVideoDeliveryCard> | undefined,
  assets: readonly MentionAsset[] = [],
) {
  if (!card) return []
  const ids = (value?: readonly string[]) => Array.isArray(value) ? value : []
  return [
    ...ids(card.assetIds),
    ...ids(card.openingAssetIds),
    ...ids(card.assetPlan?.assetIds),
    ...(Array.isArray(card.shots) ? card.shots.flatMap(shot =>
      [...ids(shot?.visualAssetIds), ...ids(shot?.speakerAssetIds)]) : []),
    ...(card.finalPromptEdit ? scriptVideoFinalPromptAssetIds(card.finalPromptEdit, assets) : []),
  ]
}

function changedVisualAssetIds(before: ScriptVideoDeliveryAsset[], after: ScriptVideoDeliveryAsset[]) {
  const oldAssets = new Map(before.map(asset => [asset.id, scriptVideoVisualAssetInput(asset)]))
  const newAssets = new Map(after.map(asset => [asset.id, scriptVideoVisualAssetInput(asset)]))
  return new Set([...new Set([...oldAssets.keys(), ...newAssets.keys()])]
    .filter(id => !isDeepStrictEqual(oldAssets.get(id), newAssets.get(id))))
}

function changedVoiceAssetIds(before: ScriptVideoDeliveryAsset[], after: ScriptVideoDeliveryAsset[]) {
  const previousAudio = new Map(before.map(asset => [asset.id, scriptVideoVoiceSource(asset)]))
  return after.filter(asset => previousAudio.has(asset.id) && previousAudio.get(asset.id) !== scriptVideoVoiceSource(asset)).map(asset => asset.id)
}

function scanCardReferences(
  card: ScriptVideoDeliveryCard,
  prompt: string,
  assets: MentionAsset[],
  cast?: { name: string }[],
  protectedPrefix?: string,
  assetNameCache?: WeakMap<MentionAsset, string[]>,
) {
  return annotateScriptVideoAssets(prompt, assets, card.assetIds, {
    card, characters: card.characters, cast, excludedIds: card.excludedAssetIds, protectedPrefix, autoBind: true, assetNameCache,
  })
}

function editedPromptReferenceIds(card: ScriptVideoDeliveryCard, prompt: string, assets: MentionAsset[]) {
  return new Set(scanCardReferences(card, prompt, assets).mentions
    .filter(hit => hit.explicit && !hit.literal && hit.usage !== 'context').map(hit => hit.id))
}

function missingExplicitCardAssets(card: ScriptVideoDeliveryCard, prompt: string, scan: ReturnType<typeof scanCardReferences>) {
  const bound = new Set(card.assetIds)
  const excluded = new Set(card.excludedAssetIds)
  const explicit = new Set(scan.mentions.filter(hit => hit.explicit && (hit.usage !== 'context' || !hit.literal) &&
    !bound.has(hit.id) && !excluded.has(hit.id)).map(hit => hit.id))
  if (!explicit.size) return []
  const { imageIds, speakerIds } = scriptVideoMaterialIds({
    ...card, shots: Array.isArray(card.shots) ? card.shots : [],
  }, prompt, scan)
  const audioIds = scan.mentions.filter(hit => hit.usage === 'audio').map(hit => hit.id)
  const characterReferenceIds = scan.mentions.filter(hit => hit.usage === 'context' && !hit.literal).map(hit => hit.id)
  return [...new Set([...imageIds, ...speakerIds, ...audioIds, ...characterReferenceIds])].filter(id => explicit.has(id))
}

// 旧版在空剧本直接进入视频制作时丢失了手动标记。只认编辑器 addCard
// 生成的片段和初始镜头的配对 ID，不能仅凭标题或缺少剧本推断来源。
function isLegacyManualCard(card: ScriptVideoCard) {
  return !card.manuallyAdded && !card.preservePromptFormat && !card.storyboardTemplateId &&
    /^card-\d{13}-\d+-[a-z0-9]{1,8}$/.test(card.id) &&
    Array.isArray(card.shots) && card.shots.some(shot => shot?.id === `${card.id}-shot`)
}

// 通用的自动标注也会补 @，不能让它在重新保存时改写已有成片的手写片段。
function preserveManualReferences(card?: ScriptVideoDeliveryCard) {
  return !!(card?.manuallyAdded && (card.videoUrl || card.videoVersions?.length))
}

// 手贴清单按整个项目查找。先修复实际发送的正文，再同步本段绑定，不能只把图加到原稿。
function restoreManualAssetReferences(card: ScriptVideoCard, assets: readonly ScriptVideoDeliveryAsset[], edited = false) {
  if (!card.manuallyAdded || !assets.length || !Array.isArray(card.assetIds)) return
  // 直接编辑已出片的正文时，新的内容按草稿匹配，旧视频和版本留在原片段上。
  const restored = recoverManualAssetReferences(edited ? { ...card, status: 'draft', videoUrl: undefined, videoVersions: undefined } : card, assets)
  if (!restored) return
  if (card.finalPromptEdit) card.finalPromptEdit = { ...card.finalPromptEdit, text: restored }
  else card.prompt = restored
  const { imageIds, audioIds } = getScriptVideoMaterialUse(
    Array.isArray(card.shots) ? card : { ...card, shots: [] }, assets,
  )
  card.assetIds = [...new Set([...card.assetIds, ...imageIds, ...audioIds])]
}

// Old drafts can already contain a valid @ token that was saved without its
// binding. Expose the same effective bindings to reads and edits.
function restoreSavedPromptReferences(project: ScriptVideoProject, episodes = project.episodes) {
  const characters = new Map(project.assets.filter(asset => asset.kind === 'character').map(asset => [asset.id, asset]))
  const assetNameCache = new WeakMap<MentionAsset, string[]>()
  for (const episode of episodes) {
    const directEntry = !episode.production && !episode.outlineConfirmed && !episode.storyboardMode && !episode.confirmedScript?.trim()
    const style = episode.production?.stylePreset || project.settings?.stylePreset
    const prefix = validStyle(style) ? scriptVideoPromptStylePrefix(style) : undefined
    const speakers = project.assets.filter(asset => isScriptVideoVoiceAssetKind(asset.kind)).map(asset => asset.name)
      .concat(episode.production?.characters?.map((role: { name: string }) => role.name) ?? [])
    for (const card of episode.cards || []) {
      if (directEntry && isLegacyManualCard(card)) card.manuallyAdded = true
      if (card.preservePromptFormat && !card.manuallyAdded && typeof card.title === 'string') {
        const resolvedTitle = resolveCustomSegmentTitle(card.title, card.prompt, card.summary)
        if (resolvedTitle !== card.title) card.title = resolvedTitle
      }
      if (card.assetPlan || card.preservePromptFormat || preserveManualReferences(card)) continue
      restoreManualAssetReferences(card, project.assets)
      const { prompt: savedPrompt } = card
      if (typeof savedPrompt !== 'string' || !savedPrompt.trim()) continue
      const referenceAudioNames = [...scriptVideoAudioReferences(project.assets, savedPrompt).keys()]
      const prompt = annotateScriptVideoInnerOs(savedPrompt, { protectedPrefix: prefix, speakers, referenceAudioNames, preserveExplicitInnerOs: true })
      card.prompt = prompt
      if (!project.assets.length || !Array.isArray(card.assetIds)) continue
      const scan = scanCardReferences(card, prompt, project.assets, episode.production?.characters, prefix, assetNameCache)
      if (Array.isArray(card.shots)) Object.assign(card, withoutCameraOnlyScriptVideoAssets(card, project.assets, scan))
      if (Array.isArray(card.shots) && !card.videoUrl && card.status !== 'ready') {
        Object.assign(card, withoutContradictedScriptVideoAssets(card, prompt, scan))
      }
      const { assetIds } = card
      const missing = missingExplicitCardAssets(card, prompt, scan)
      const excluded = new Set(card.excludedAssetIds)
      const references = scan.mentions.filter(hit => !hit.literal && characters.has(hit.id) && !excluded.has(hit.id))
      // Normalize live character references on reads without changing stored
      // revisions, quoted dialogue, historical prompts or other asset prose.
      if (references.length) {
        let cursor = 0, output = ''
        const uploadOffsets = new Set<number>()
        const replacements = new Set(references)
        for (const hit of scan.mentions) {
          if (!hit.cameraUpload && !replacements.has(hit)) continue
          output += prompt.slice(cursor, hit.start)
          if (hit.cameraUpload) uploadOffsets.add(output.length)
          output += '@' + hit.name
          cursor = hit.end
        }
        card.prompt = plainScriptVideoCameraFields(output + prompt.slice(cursor), undefined, uploadOffsets)
      }
      if (missing.length || references.length) card.assetIds = [...new Set([...assetIds, ...missing, ...references.map(hit => hit.id)])]
      if (!card.manuallyAdded && !card.promptNeedsSync && !card.videoUrl && card.status !== 'ready' && Array.isArray(card.shots)) {
        const completed = completeScriptVideoSceneReferences(card, { script: episode.confirmedScript, assets: project.assets })
        if (completed !== card) Object.assign(card, completed)
      }
    }
  }
}

// A stored, edited prompt is authoritative. Add identity markers in place so
// opening a legacy project never regenerates its shots or overwrites revisions.
function cardReferences(card: any, assets: MentionAsset[], production: any, style?: ScriptVideoStylePreset) {
  if (card.preservePromptFormat || !Array.isArray(card.assetIds) || typeof card.prompt !== 'string' || !card.prompt.trim()) return card
  const protectedPrefix = style && scriptVideoPromptStylePrefix(style)
  const prompt = annotateScriptVideoInnerOs(card.prompt, {
    protectedPrefix,
    preserveExplicitInnerOs: true,
    referenceAudioNames: [...scriptVideoAudioReferences(assets, card.prompt).keys()],
    speakers: [...assets.filter(asset => isScriptVideoVoiceAssetKind(asset.kind)).map(asset => asset.name),
      ...(production?.characters?.map((role: { name: string }) => role.name) ?? [])],
  })
  if (!assets.length) return { ...card, prompt }
  const result = scanCardReferences(card, prompt, assets, production?.characters, protectedPrefix)
  if (Array.isArray(card.shots)) {
    card = withoutCameraOnlyScriptVideoAssets({ ...card, prompt }, assets, result)
    if (!card.videoUrl && card.status !== 'ready') card = withoutContradictedScriptVideoAssets(card, prompt, result)
  }
  const explicit = new Set(missingExplicitCardAssets(card, prompt, result))
  const references = result.mentions.filter(mention => (mention.usage !== 'context' || !mention.literal) &&
    (!mention.explicit || explicit.has(mention.id))).map(mention => mention.id)
  const used = new Set(result.assetIds)
  const contextual = new Set(result.contextAssetIds)
  const assigned = hasScriptVideoShotHeadings(prompt)
    ? card.assetIds
    : card.assetIds.filter((id: string) => !contextual.has(id) || used.has(id))
  return { ...card, prompt: plainScriptVideoCameraFields(result.text, undefined, result.cameraUploadOffsets),
    assetIds: [...new Set([...assigned, ...references])] }
}

export function normalizeStoredScriptVideoCard(card: ScriptVideoCard, assets: ScriptVideoProject['assets'],
  production?: ScriptVideoProduction, style?: ScriptVideoStylePreset, allowedAssetIds?: ReadonlySet<string>) {
  if (card.preservePromptFormat || preserveManualReferences(card)) return
  if (validStyle(style) && typeof card.prompt === 'string' && card.prompt.trim())
    card.prompt = replaceScriptVideoPromptStyle(card.prompt, style, style, production)
  restoreManualAssetReferences(card, assets)
  if (allowedAssetIds) {
    // Only intentional bindings may extend a formal episode's reference scope.
    const manualIds = new Set([
      ...(card.manualAssetIds ?? (card.manuallyAdded ? card.assetIds : [])), ...(card.manualReferenceAssetIds ?? []),
      ...(card.assetOverrides ?? []).map(override => override.assetId),
      ...(card.assetBindingRequirements ?? []).flatMap(binding => binding.confirmed && binding.assetId ? [binding.assetId] : []),
    ])
    assets = assets.filter(asset => allowedAssetIds.has(asset.id) || manualIds.has(asset.id))
  }
  Object.assign(card, cardReferences(card, assets, production, validStyle(style) ? style : undefined))
}

function finalPromptStyleUpdates(
  project: ScriptVideoProject, episodeId: string, style: ScriptVideoStylePreset, oldStyle?: ScriptVideoStylePreset,
) {
  let lightingPlan: ReturnType<typeof buildScriptVideoEpisodeLightingPlan> | undefined
  return (card: Pick<ScriptVideoCard, 'id' | 'finalPromptEdit' | 'preservePromptFormat'>) => {
    const edit = card.finalPromptEdit
    if (card.preservePromptFormat || !edit || typeof edit.text !== 'string') return edit
    lightingPlan ??= buildScriptVideoEpisodeLightingPlan(project, episodeId)
    const ranges = (lightingPlan[card.id] ?? []).map(range => ({
      startShot: range.firstShot, endShot: range.lastShot, sceneName: range.sceneName, lighting: range.lighting,
    }))
    const text = replaceScriptVideoFinalPromptStyle(edit.text, style, oldStyle, prefix => sceneGradedStyle(prefix, ranges))
    return text === edit.text || text.length > SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT ? edit : { ...edit, text }
  }
}

/** Built-in presets follow the source; authored custom snapshots and archived
 * generation inputs remain untouched. Only current prompt prefixes are replaced. */
function syncBuiltinStyleSnapshots(project: ScriptVideoProject, updateVersions = false): ScriptVideoProject {
  const previousStyle = project.settings?.stylePreset
  const latestStyle = resolveBuiltinStyleSnapshot(previousStyle)
  const settingsChanged = latestStyle && !isDeepStrictEqual(previousStyle, latestStyle)
  const settings = settingsChanged ? { ...project.settings, stylePreset: latestStyle } : project.settings
  let changed = !!settingsChanged
  const episodes = project.episodes.map(episode => {
    if (!episode || !Array.isArray(episode.cards)) return episode
    const oldStyle = episode.production?.stylePreset || previousStyle
    const style = resolveBuiltinStyleSnapshot(oldStyle)
    if (!style || isDeepStrictEqual(style, oldStyle)) return episode
    const updateFinalPrompt = finalPromptStyleUpdates(project, episode.id, style, oldStyle)
    const cards = episode.cards.map((card: any) => {
      if (!card || card.preservePromptFormat) return card
      const result = typeof card.prompt === 'string' && card.prompt.trim()
        ? replaceScriptVideoPromptStyle(card.prompt, style, oldStyle, episode.production) : card.prompt
      const finalPromptEdit = updateFinalPrompt(card)
      if (result === card.prompt && finalPromptEdit === card.finalPromptEdit) return card
      return { ...card, prompt: result, ...(finalPromptEdit && { finalPromptEdit }),
        ...(result !== card.prompt && { promptVersions: [...(card.promptVersions || []), {
          id: 'prompt-' + randomUUID(), prompt: card.prompt, assetIds: [...(card.assetIds || [])],
          ...(card.excludedAssetIds?.length && { excludedAssetIds: [...card.excludedAssetIds] }),
          createdAt: new Date().toISOString(), instruction: '同步内置风格预设', summary: '更新风格前的提示词',
        }] }),
        ...(updateVersions && { version: (Number(card.version) || 0) + 1, status: 'draft' }),
      }
    })
    if (!episode.production && cards.every((card: any, index: number) => card === episode.cards[index])) return episode
    changed = true
    return { ...episode, cards,
      ...(episode.production && { production: { ...episode.production, stylePreset: style,
        visualSpecs: styleVisualSpecs(style, { aspectRatio: episode.aspectRatio, resolution: episode.resolution, videoModel: episode.modelName }),
      } }),
    }
  })
  return changed ? { ...project, settings, episodes } : project
}

function sanitizeProject(input: any, previous?: ScriptVideoProject, partialWrite = false): ScriptVideoProject {
  const steps = sanitizeProjectSteps(input, previous, partialWrite)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

// Run the same validation as the synchronous write paths. Yield between cards
// so a shared-asset edit cannot hold up episode reads and the rest of the API.
async function sanitizeProjectInBatches(
  input: unknown, previous: ScriptVideoProject, partialWrite = false, imageChanges?: ReadonlySet<string>,
) {
  await yieldToRequests()
  const steps = sanitizeProjectSteps(input, previous, partialWrite, imageChanges)
  let deadline = performance.now() + 16
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() >= deadline) {
      await yieldToRequests()
      deadline = performance.now() + 16
    }
  }
}

function* sanitizeProjectSteps(
  input: any,
  previous?: ScriptVideoProject,
  partialWrite = false,
  imageChanges?: ReadonlySet<string>,
): Generator<void, ScriptVideoProject> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ScriptVideoStoreError('项目数据无效')
  assertId(input.id)
  if (
    typeof input.title !== 'string' ||
    !input.title.trim() ||
    !Array.isArray(input.assets) ||
    !Array.isArray(input.episodes)
  )
    throw new ScriptVideoStoreError('项目字段无效')
  if (input.settings !== undefined && (!input.settings || typeof input.settings !== 'object' || Array.isArray(input.settings))) throw new ScriptVideoStoreError('项目设置无效')
  let settings = partialWrite ? input.settings || {} : { ...(previous?.settings || {}), ...(input.settings || {}) }
  validateProjectStyles(settings)
  if (settings.defaultVideoResolution !== undefined) {
    const resolution = normalizeScriptVideoResolution(settings.defaultVideoResolution)
    if (!resolution) throw new ScriptVideoStoreError('项目默认视频分辨率无效')
    settings = { ...settings, defaultVideoResolution: resolution }
  }
  if (settings.defaultVideoAspectRatio !== undefined) {
    const aspectRatio = normalizeScriptVideoAspectRatio(settings.defaultVideoAspectRatio)
    if (!aspectRatio) throw new ScriptVideoStoreError('项目默认视频比例无效')
    settings = { ...settings, defaultVideoAspectRatio: aspectRatio }
  }
  if (settings.videoPromptMode !== undefined && !isVideoPromptMode(settings.videoPromptMode)) {
    throw new ScriptVideoStoreError('请选择有效的视频提示词入参模式')
  }
  if (settings.jimengDraftOnly !== undefined && typeof settings.jimengDraftOnly !== 'boolean') {
    throw new ScriptVideoStoreError('即梦仅推草稿设置无效')
  }
  input = syncBuiltinStyleSnapshots({ ...input, settings })
  settings = input.settings
  const reuseValidatedAssets = partialWrite && !!previous && input.assets === previous.assets
  const assetIds = new Set<string>()
  if (reuseValidatedAssets) {
    for (const asset of input.assets) assetIds.add(asset.id)
  } else {
    for (const asset of input.assets) {
      validateAsset(asset)
      if (assetIds.has(asset.id)) throw new ScriptVideoStoreError('资产标识重复')
      assetIds.add(asset.id)
    }
  }
  const episodes = new Set<string>()
  const oldAssetIds = reuseValidatedAssets ? assetIds : new Set(previous?.assets.map(asset => asset.id))
  const assets = input.assets as ScriptVideoDeliveryAsset[]
  const changedAssets = reuseValidatedAssets ? new Set<string>() : changedVisualAssetIds(previous?.assets || [], assets)
  const changedVoices = reuseValidatedAssets ? [] : (previous ? changedVoiceAssetIds(previous.assets, assets) : [])
  const assetPlanInputs = (items: ScriptVideoProject['assets']) => items.map(({ id, kind, name, originalName, sourcePath,
    assetIdentity, aliases, sourceEpisodes, occurrences, subjectId, versionLabel, image }: any) =>
    [id, kind, name, originalName, sourcePath, assetIdentity, aliases, sourceEpisodes, occurrences, subjectId, versionLabel, Boolean(image)])
  const matchingAssetsChanged = reuseValidatedAssets ? false : (previous && !sameJson(assetPlanInputs(previous.assets), assetPlanInputs(assets)))
  const assetNameCache = changedVoices.length ? new WeakMap<MentionAsset, string[]>() : undefined
  const sanitizedEpisodes = []
  for (const episode of input.episodes) {
    if (
      !episode ||
      typeof episode !== 'object' ||
      !validId(episode.id) ||
      episodes.has(episode.id) ||
      !Array.isArray(episode.cards) ||
      typeof episode.script !== 'string' ||
      typeof episode.confirmedScript !== 'string'
    )
      throw new ScriptVideoStoreError('分集数据无效')
    episodes.add(episode.id)
    if (episode.production?.stylePreset !== undefined && !validStyle(episode.production.stylePreset)) throw new ScriptVideoStoreError('制作规格中的风格预设无效')
    const old = previous?.episodes.find((item) => item.id === episode.id)
    const incomingProgress = episode.progressOverride === undefined && !partialWrite
      ? old?.progressOverride : episode.progressOverride
    const progressOverride = incomingProgress === '制作中-大纲' ? '制作中-分镜' : incomingProgress
    if (progressOverride != null && !isScriptVideoEpisodeProgress(progressOverride))
      throw new ScriptVideoStoreError('分集状态无效')
    const incomingNotes = episode.characterAppearanceNotes
    if (incomingNotes !== undefined && (typeof incomingNotes !== 'string' || incomingNotes.length > 1500))
      throw new ScriptVideoStoreError('本集角色造型备注须为 1500 字以内的文本')
    const characterAppearanceNotes = incomingNotes === undefined
      ? (partialWrite ? undefined : old?.characterAppearanceNotes)
      : incomingNotes.trim()
    const outlineDurationPolicy = old?.outlineDurationPolicy
    if (outlineDurationPolicy === OUTLINE_DURATION_POLICY && !old?.outlineConfirmed && episode.outlineConfirmed)
      assertOutlineDurationPolicy(episode.cards)
    const production = episode.production ?? old?.production
    // “直接进入视频制作”只改变前端视图，不会确认大纲或把分集 stage 改为 production。
    const directEntry = !old?.outlineConfirmed && !episode.outlineConfirmed && !old?.storyboardMode && !production
    const productionEntry = old?.outlineConfirmed === true && (old.stage === 'production' || episode.stage === 'production' || !!old.production)
    const style = production?.stylePreset || settings.stylePreset
    const previousStyle = old?.production?.stylePreset || previous?.settings?.stylePreset
    const ids = new Set<string>()
    const cards: (ScriptVideoCard & { videoVersions?: ScriptVideoVersion[] })[] = []
    for (let card of episode.cards) {
      if (
        !card ||
        typeof card !== 'object' ||
        !validId(card.id) ||
        ids.has(card.id)
      )
        throw new ScriptVideoStoreError('分镜标识无效或重复')
      ids.add(card.id)
      if (card.excludedAssetIds !== undefined &&
          (!Array.isArray(card.excludedAssetIds) || !card.excludedAssetIds.every(validId))) {
        throw new ScriptVideoStoreError('分镜的已移除参考素材标识无效')
      }
      if (card.excludeBlackVideoReference !== undefined && typeof card.excludeBlackVideoReference !== 'boolean') {
        throw new ScriptVideoStoreError('分镜的黑屏占位视频排除设置无效')
      }
      if (card.manualAssetIds !== undefined && (!Array.isArray(card.manualAssetIds) || !card.manualAssetIds.every(validId)))
        throw new ScriptVideoStoreError('分镜的手选参考素材标识无效')
      if (card.assetOverrides !== undefined && (!Array.isArray(card.assetOverrides) || card.assetOverrides.length > 1000 ||
          card.assetOverrides.some((item: any) => !item || !validId(item.shotId) || !validId(item.assetId) || !assetIds.has(item.assetId) ||
            !['shot', 'until-change'].includes(item.scope) || (item.usage !== undefined && !['visual', 'speaker', 'audio'].includes(item.usage)))))
        throw new ScriptVideoStoreError('逐镜手选素材无效')
      if ((card.sourceSceneIds !== undefined && (!Array.isArray(card.sourceSceneIds) ||
          card.sourceSceneIds.some((id: unknown) => typeof id !== 'string' || !id || id.length > 80))) ||
          (card.assetBindingRequirements !== undefined && (!Array.isArray(card.assetBindingRequirements) ||
           card.assetBindingRequirements.some((item: unknown) => !scriptVideoAssetBindingRequirementSchema.safeParse(item).success))))
        throw new ScriptVideoStoreError('分镜场次素材绑定无效')
      if (card.stylePreset !== undefined && !validStyle(card.stylePreset)) throw new ScriptVideoStoreError('分镜的风格预设无效')
      const prior = old?.cards?.find((item: any) => item.id === card.id)
      const preserveFormat = prior?.preservePromptFormat === true
      const storyboardTemplateId = prior?.storyboardTemplateId
      if (prior?.assetBindingRequirements?.length && card.assetBindingRequirements === undefined)
        card = { ...card, assetBindingRequirements: prior.assetBindingRequirements, sourceSceneIds: card.sourceSceneIds ?? prior.sourceSceneIds }
      const normalizedPrompt = !preserveFormat && style && typeof card.prompt === 'string' && card.prompt.trim()
        ? replaceScriptVideoPromptStyle(card.prompt, style, previousStyle, production)
        : card.prompt
      const normalizedPriorPrompt = !preserveFormat && style && typeof prior?.prompt === 'string' && prior.prompt.trim()
        ? replaceScriptVideoPromptStyle(prior.prompt, style, previousStyle, production)
        : prior?.prompt
      // 已保存的片段沿用原有来源，不允许通过修改标记将正式分镜改成手写片段。
      const { manuallyAdded, preservePromptFormat: _incomingPreserve, storyboardTemplateId: _incomingTemplateId, videoVersions: _incomingVersions, assetPlan: _incomingAssetPlan,
        manualReferenceAssetIds: _incomingManualReferences, referenceFrameSettings, manualAssetIds, finalPromptEdit, excludeBlackVideoReference, referenceVideos, ...cardContent } = card
      if (excludeBlackVideoReference === true) cardContent.excludeBlackVideoReference = true as const
      const manualImages = (manualAssetIds ?? (partialWrite ? undefined : prior?.manualAssetIds))?.filter((id: string) =>
        card.assetIds?.includes(id) && !card.excludedAssetIds?.includes(id))
      if (manualImages?.length) cardContent.manualAssetIds = [...new Set(manualImages)]
      const incomingReferences = referenceFrameSettings === undefined && !partialWrite
        ? prior?.referenceFrameSettings : referenceFrameSettings
      try {
        const references = scriptVideoReferenceSettings(incomingReferences)
        if (references) cardContent.referenceFrameSettings = references
      } catch {
        throw new ScriptVideoStoreError('分镜参考帧设置无效')
      }
      try {
        const videos = normalizeScriptVideoReferenceVideos(referenceVideos === undefined && !partialWrite ? prior?.referenceVideos : referenceVideos)
        if (videos.length) cardContent.referenceVideos = videos
        const edit = normalizeScriptVideoFinalPromptEdit(finalPromptEdit === undefined && !partialWrite ? prior?.finalPromptEdit : finalPromptEdit)
        if (edit && (normalizedPrompt === normalizedPriorPrompt || !sameJson(prior?.finalPromptEdit, edit)))
          cardContent.finalPromptEdit = edit
      } catch (error) {
        throw new ScriptVideoStoreError(error instanceof Error ? error.message : '最终提示词编辑内容无效')
      }
      const manual = prior?.manuallyAdded === true || !prior && manuallyAdded === true && (directEntry || productionEntry)
      const resolvedTitle = preserveFormat && !manual && typeof cardContent.title === 'string'
        ? resolveCustomSegmentTitle(cardContent.title, normalizedPrompt, cardContent.summary)
        : cardContent.title
      const normalizedCard = {
        ...cardContent,
        title: resolvedTitle,
        ...(manual && { manuallyAdded: true }),
        ...(preserveFormat && { preservePromptFormat: true as const }),
        ...(storyboardTemplateId && { storyboardTemplateId }),
        prompt: normalizedPrompt,
      }
      const hasHistory = preserveManualReferences(prior)
      const keepReferences = old?.storyboardMode || preserveFormat || (hasHistory &&
        normalizedPrompt === normalizedPriorPrompt && sameJson(prior.finalPromptEdit, normalizedCard.finalPromptEdit))
      if (manual && !keepReferences) restoreManualAssetReferences(normalizedCard, assets, hasHistory)
      if (previous) {
        const oldReferences = new Set(scriptVideoReferencedAssetIds(prior, previous.assets))
        if (scriptVideoReferencedAssetIds(normalizedCard, assets).some(id => !assetIds.has(id) && (!oldReferences.has(id) || oldAssetIds.has(id))))
          throw new ScriptVideoStoreError('引用的素材已移除，请更新本地草稿后再保存', 409, 'ASSET_REMOVED')
      }
      if (old?.storyboardMode && typeof normalizedPrompt === 'string') {
        const saved = new Set<string>(prior?.manualReferenceAssetIds ?? [])
        const references = normalizedPrompt !== normalizedPriorPrompt
          ? editedPromptReferenceIds(normalizedCard, normalizedPrompt, input.assets) : saved
        const oldReferences = prior && normalizedPrompt !== normalizedPriorPrompt
          ? editedPromptReferenceIds(prior, normalizedPriorPrompt ?? '', previous?.assets ?? input.assets) : new Set<string>()
        const ids = [...references].filter(id => (saved.has(id) || !oldReferences.has(id)) &&
          assetIds.has(id) && !card.excludedAssetIds?.includes(id))
        if (ids.length) normalizedCard.manualReferenceAssetIds = ids
      }
      if (Array.isArray(normalizedCard.assetOverrides)) {
        const shotIds = new Set((card.shots || []).map((shot: any) => shot.id))
        normalizedCard.assetOverrides = normalizedCard.assetOverrides.filter((item: any) => shotIds.has(item.shotId))
      }
      const annotated = keepReferences ? normalizedCard : cardReferences(normalizedCard, input.assets, production, style)
      const shotsChanged = prior && !sameJson(
        { shots: withoutShotReferences(prior.shots) },
        { shots: withoutShotReferences(card.shots) },
      )
      const promptChanged = prior && normalizedPriorPrompt !== annotated.prompt
      const promptNeedsSync = !manual && (!!card.promptNeedsSync || (!!prior && !promptChanged && (!!shotsChanged || !!prior.promptNeedsSync)))
      const visualAssetChanged = changedAssets.size > 0 &&
        (scriptVideoReferencedAssetIds(prior, previous?.assets).some(id => changedAssets.has(id)) ||
          scriptVideoReferencedAssetIds(annotated, assets).some(id => changedAssets.has(id)))
      let voiceChanged = false
      // A completed render keeps its inputs. Check the next submission's voice
      // sources only for unfinished cards after a voice setting changes.
      if (prior && previous && !(prior.status === 'ready' && prior.videoUrl) && changedVoices.length > 0) {
        const delivery = { model: episode.modelName, provider: episode.modelProvider, cast: production?.characters, stylePreset: style, assetNameCache }
        const before = getScriptVideoVoiceInputs(annotated, previous.assets, delivery)
        const after = getScriptVideoVoiceInputs(annotated, assets, delivery)
        voiceChanged = changedVoices.some(id => before.get(id) !== after.get(id))
      }
      const priorForCompare = prior && preserveFormat && !manual && typeof prior.title === 'string'
        ? { ...prior, title: resolveCustomSegmentTitle(prior.title, prior.prompt, prior.summary) }
        : prior
      const changed =
        !prior || promptNeedsSync !== !!prior.promptNeedsSync ||
        visualAssetChanged || voiceChanged ||
        !sameJson(withoutCardMetadata(priorForCompare), withoutCardMetadata({ ...annotated, ...(prior?.assetPlan && { assetPlan: prior.assetPlan }) }))
      const videoVersions = prior?.videoVersions ??
        (changed && prior?.status === 'ready' && prior.videoUrl ? listScriptVideoVersions(prior) : undefined)
      cards.push({
        ...annotated,
        promptNeedsSync,
        videoUrl: prior?.videoUrl,
        ...(videoVersions && { videoVersions }),
        version: prior ? (Number(prior.version) || 0) + (changed ? 1 : 0) : 1,
        status: !prior || changed ? 'draft' : prior.status,
      })
      yield
    }
    // The client cannot replace task records. Removing a segment removes its
    // finished tasks from the episode view, while active work must finish first.
    const remainingTasks = (old?.tasks || []).filter((task: { cardId: string; status: string }) => {
      if (ids.has(task.cardId)) return true
      if (task.status === 'processing' && old?.cards.some((card: { id: string }) => card.id === task.cardId)) {
        throw new ScriptVideoStoreError('片段正在生成，请等待完成后再删除。', 409, 'VIDEO_RUNNING')
      }
      return false
    })
    const { production: _incomingProduction, outlineDurationPolicy: _incomingPolicy, characterAppearanceNotes: _incomingNotes,
      storyboardMode: _incomingMode, assetSourceDigest: _incomingAssetSource, assetPlan: _incomingAssetPlan,
      assetExtractionReady: _incomingAssetReadiness,
      progressOverride: _incomingProgressOverride,
      aspectRatioOverride: incomingAspectRatioOverride,
      videoDurations: incomingDurations, videoResolutions: incomingResolutions, ...episodeFields } = episode
    let aspectRatioOverride: string | undefined
    if (incomingAspectRatioOverride !== undefined && incomingAspectRatioOverride !== null && incomingAspectRatioOverride !== '') {
      const validOverride = normalizeScriptVideoEpisodeAspectRatio(incomingAspectRatioOverride)
      if (!validOverride) throw new ScriptVideoStoreError('分集视频比例覆盖无效')
      aspectRatioOverride = validOverride
    } else if (incomingAspectRatioOverride === undefined && !partialWrite) {
      aspectRatioOverride = normalizeScriptVideoEpisodeAspectRatio(old?.aspectRatioOverride)
    }
    if (incomingDurations !== undefined && (!incomingDurations || typeof incomingDurations !== 'object' || Array.isArray(incomingDurations)))
      throw new ScriptVideoStoreError('视频生成时长设置无效')
    const videoDurations = Object.entries(incomingDurations ?? (partialWrite ? {} : old?.videoDurations) ?? {}).filter(([cardId, duration]) => ids.has(cardId) && isScriptVideoGenerationDuration(duration))
    if (incomingResolutions !== undefined && (!incomingResolutions || typeof incomingResolutions !== 'object' || Array.isArray(incomingResolutions)))
      throw new ScriptVideoStoreError('片段视频分辨率设置无效')
    const videoResolutions = Object.entries(incomingResolutions ?? (partialWrite ? {} : old?.videoResolutions) ?? {}).flatMap(([cardId, value]) => {
      const resolution = normalizeScriptVideoResolution(value)
      return ids.has(cardId) && resolution ? [[cardId, resolution]] : []
    })
    if (episode.allowedAssetIds !== undefined && (!Array.isArray(episode.allowedAssetIds) || !episode.allowedAssetIds.every((id: unknown) => typeof id === 'string' && assetIds.has(id))))
      throw new ScriptVideoStoreError('本集可用素材标识无效')
    const normalized = { ...episodeFields, ...(old?.storyboardMode && { storyboardMode: old.storyboardMode }),
      ...(old?.assetSourceDigest && { assetSourceDigest: old.assetSourceDigest }),
      ...(production === undefined ? {} : { production }), ...(outlineDurationPolicy === undefined ? {} : { outlineDurationPolicy }), ...(characterAppearanceNotes ? { characterAppearanceNotes } : {}),
      ...(progressOverride !== undefined && { progressOverride }),
      ...(aspectRatioOverride !== undefined && { aspectRatioOverride }),
      ...(videoDurations.length ? { videoDurations: Object.fromEntries(videoDurations) } : {}),
      ...(videoResolutions.length ? { videoResolutions: Object.fromEntries(videoResolutions) } : {}),
      cards, tasks: remainingTasks, generationsHistory: old?.generationsHistory || [], busy: false }
    if (normalized.storyboardMode || old?.assetPlan || cards.some((card: any) => card.assetPlan)) {
      const oldCards = new Map<string, any>((old?.cards ?? []).map((card: any) => [card.id, card]))
      const cardPlansChanged = cards.length !== (old?.cards?.length ?? 0) || cards.some((card: any, index: number) => {
        const prior = old?.cards?.[index]
        if (card.id !== prior?.id || !prior.assetPlan) return true
        return !sameJson(withoutCardMetadata(prior), withoutCardMetadata({ ...card, assetPlan: prior.assetPlan }))
      })
      // A new image changes missing-image issues and image references. An existing
      // plan records their asset IDs, including choices that have no image yet.
      const planImagesMayChange = !imageChanges || !Array.isArray(old.assetPlan?.assetIds) ||
        old.assetPlan.assetIds.some((id: string) => imageChanges.has(id)) ||
        old.cards.some((card: any) => !card.assetPlan || card.finalPromptEdit ||
          scriptVideoReferencedAssetIds(card).some(id => imageChanges.has(id)) ||
          card.assetPlan.issues?.some((issue: { candidateIds: string[] }) => issue.candidateIds.some(id => imageChanges.has(id))))
      if ((matchingAssetsChanged && planImagesMayChange) || cardPlansChanged || !old.assetPlan || normalized.confirmedScript !== old.confirmedScript ||
          normalized.number !== old.number || !sameJson(normalized.allowedAssetIds, old.allowedAssetIds)) {
        refreshScriptVideoAssetPlan(normalized, input.assets)
      } else {
        normalized.assetPlan = old.assetPlan
        for (const card of cards) card.assetPlan = oldCards.get(card.id).assetPlan
      }
      for (const card of cards) {
        const previousCard = oldCards.get(card.id)
        if (previousCard && card.version === previousCard.version && !sameJson(previousCard.assetPlan, card.assetPlan)) {
          if (previousCard.status === 'ready' && previousCard.videoUrl && !card.videoVersions?.length)
            card.videoVersions = listScriptVideoVersions(previousCard)
          card.version++
          card.status = 'draft'
        }
      }
    }
    sanitizedEpisodes.push(normalized)
    yield
  }
  if (input.episodeId && !episodes.has(input.episodeId))
    throw new ScriptVideoStoreError('当前分集不存在')
  return {
    ...input,
    id: input.id,
    title: input.title,
    settings,
    assets: input.assets,
    assetPackage: reuseValidatedAssets && previous?.assetPackage ? previous.assetPackage : buildScriptVideoAssetPackage(input.assets),
    episodes: sanitizedEpisodes,
    episodeId: input.episodeId || '',
    revision: previous?.revision || 0,
  }
}
function escapeRegExpForRewrite(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function quotedSpansForRewrite(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const match of text.matchAll(/“[^”\r\n]*”|「[^」\r\n]*」|『[^』\r\n]*』|"[^"\r\n]*"/gu)) {
    spans.push([match.index!, match.index! + match[0].length])
  }
  return spans
}

function insideQuotedSpans(offset: number, spans: readonly [number, number][]) {
  for (const [start, end] of spans) {
    if (offset < start) return false
    if (offset < end) return true
  }
  return false
}

function protectedPrefixLength(text: string, protectedPrefix?: string): number {
  const prefix = protectedPrefix?.trim().replace(/\r\n?/gu, '\n')
  if (!prefix) return 0
  const match = new RegExp('^' + prefix.split('\n').map(escapeRegExpForRewrite).join('(?:\\r\\n|\\r|\\n)')).exec(text)
  return match?.[0].length || 0
}

function collectCameraExplicitMentions(
  value: string,
  beforeAssets: readonly MentionAsset[],
  beforeAudioNames: ReadonlyMap<string, MentionAsset>,
  preferredIds: ReadonlySet<string>,
  excludedIds: ReadonlySet<string>,
  protectedEnd: number,
  dialogue: boolean,
): Array<{ id: string; name: string; start: number; end: number; usage: 'audio' | 'visual' }> {
  if (dialogue || !value.includes('@')) return []
  const cameraRanges = scriptVideoCameraRanges(value)
  if (!cameraRanges.length) return []
  const visualByName = new Map<string, MentionAsset[]>()
  const addVisual = (raw: string | undefined, asset: MentionAsset) => {
    const trimmed = raw?.trim()
    if (!trimmed) return
    const list = visualByName.get(trimmed)
    if (!list) visualByName.set(trimmed, [asset])
    else if (!list.some(item => item.id === asset.id)) list.push(asset)
  }
  for (const asset of beforeAssets) {
    if (asset.kind === 'audio') continue
    addVisual(asset.name, asset)
    for (const alias of asset.aliases ?? []) addVisual(alias, asset)
  }
  const allNames = [...new Set([...beforeAudioNames.keys(), ...visualByName.keys()])]
    .sort((a, b) => b.length - a.length)
  if (!allNames.length) return []
  const quoted = quotedSpansForRewrite(value)
  const matcher = new RegExp(`(?<![A-Za-z0-9_.-])@(${allNames.map(escapeRegExpForRewrite).join('|')})`, 'gu')
  const hits: Array<{ id: string; name: string; start: number; end: number; usage: 'audio' | 'visual' }> = []
  for (const range of cameraRanges) {
    const from = Math.max(range.start, protectedEnd)
    if (from >= range.end) continue
    matcher.lastIndex = from
    for (let match: RegExpExecArray | null; (match = matcher.exec(value));) {
      const start = match.index
      const end = matcher.lastIndex
      if (start >= range.end) break
      if (end > range.end || insideQuotedSpans(start, quoted)) continue
      const rawName = match[1]!
      const nextChar = value[end] || ''
      if ((/[A-Za-z0-9_-]$/u.test(rawName) && /[A-Za-z0-9_-]/u.test(nextChar)) ||
          (rawName.startsWith('音色[') && nextChar === '-' && /[0-9]/u.test(value[end + 1] || ''))) {
        continue
      }
      const audioAsset = beforeAudioNames.get(rawName)
      if (audioAsset && !excludedIds.has(audioAsset.id)) {
        hits.push({ id: audioAsset.id, name: audioAsset.name, start, end, usage: 'audio' })
        continue
      }
      const candidates = visualByName.get(rawName)?.filter(asset => !excludedIds.has(asset.id))
      if (!candidates?.length) continue
      const exact = candidates.filter(asset => asset.name === rawName)
      let pool = exact.length ? exact : candidates
      if (pool.length > 1) {
        const preferred = pool.filter(asset => preferredIds.has(asset.id))
        if (preferred.length === 1) pool = preferred
      }
      if (pool.length === 1) {
        hits.push({ id: pool[0]!.id, name: pool[0]!.name, start, end, usage: 'visual' })
      }
    }
  }
  return hits
}

function restoreRenamedBareAssetNames(
  text: string,
  restorables: ReadonlyMap<string, string>,
  blockingNames: readonly string[],
  startOffset = 0,
): { text: string; restoredIds: Set<string> } {
  const restoredIds = new Set<string>()
  if (!restorables.size || startOffset >= text.length) return { text, restoredIds }
  const patterns = [...new Set([...restorables.keys(), ...blockingNames])]
    .sort((a, b) => b.length - a.length)
  if (!patterns.length) return { text, restoredIds }
  const quoted = quotedSpansForRewrite(text)
  const matcher = new RegExp(patterns.map(escapeRegExpForRewrite).join('|'), 'gu')
  matcher.lastIndex = startOffset
  let result = text.slice(0, startOffset)
  let cursor = startOffset
  for (let match: RegExpExecArray | null; (match = matcher.exec(text));) {
    const start = match.index
    const end = matcher.lastIndex
    const matched = match[0]!
    const assetId = restorables.get(matched)
    if (!assetId) continue
    if (insideQuotedSpans(start, quoted)) continue
    const prev = text[start - 1] || ''
    const next = text[end] || ''
    if (prev === '@') continue
    if (/[_\-－＿]/u.test(prev) || (/[_\-－＿]/u.test(next) && /[\p{L}\p{N}]/u.test(text[end + 1] || ''))) continue
    if (/[A-Za-z0-9_-]/u.test(prev) && /^[A-Za-z0-9_-]/u.test(matched)) continue
    if (/[A-Za-z0-9_-]$/u.test(matched) && /[A-Za-z0-9_-]/u.test(next)) continue
    if (/(?:@图片|图|<Picture )\d+$/u.test(text.slice(Math.max(0, start - 16), start))) continue
    result += text.slice(cursor, start) + '@' + matched
    cursor = end
    restoredIds.add(assetId)
  }
  if (!restoredIds.size) return { text, restoredIds }
  return { text: result + text.slice(cursor), restoredIds }
}

// Resolve mentions against the old asset index before replacing or deleting the name.
async function propagateSharedEdits(before: ScriptVideoProject, after: ScriptVideoProject, reapplyStyle = false) {
  const beforeAssetsById = new Map<string, MentionAsset>(before.assets.map(asset => [asset.id, asset]))
  const nextAssets = new Map<string, MentionAsset>(after.assets.map(asset => [asset.id, asset]))
  const renamed = new Map<string, string>()
  const removed = new Set<string>()
  for (const asset of before.assets) {
    const next = nextAssets.get(asset.id)
    if (!next) removed.add(asset.id)
    else if (next.name !== asset.name) renamed.set(asset.id, next.name)
  }
  const beforeAudioNames = scriptVideoAudioReferences(before.assets)
  const voiceNames = (assets: MentionAsset[]) => new Map([...scriptVideoAudioReferences(assets)]
    .filter(([, asset]) => isScriptVideoVoiceAssetKind(asset.kind)).map(([name, asset]) => [asset.id, name]))
  const nextVoices = voiceNames(after.assets)
  const changedVoices = new Map([...voiceNames(before.assets)].flatMap(([id, name]) => {
    const next = nextVoices.get(id)
    return name === next ? [] : [[id, next ?? null] as const]
  }))
  // 资产被改名为唯一精确全名时（如删掉提取资产后将导入资产改名为同名），恢复提示词里对应的裸名 @
  const afterVisualNameCount = new Map<string, number>()
  for (const asset of after.assets) {
    if (asset.kind === 'audio') continue
    const trimmed = asset.name.trim()
    if (trimmed) afterVisualNameCount.set(trimmed, (afterVisualNameCount.get(trimmed) ?? 0) + 1)
  }
  const restorableRenamedByName = new Map<string, string>()
  for (const [id, nextName] of renamed) {
    const asset = nextAssets.get(id)
    const trimmed = nextName.trim()
    if (!asset || asset.kind === 'audio') continue
    if ([...trimmed].length < 2 || isScriptVideoGenericCharacterRole(trimmed)) continue
    if (afterVisualNameCount.get(trimmed) !== 1) continue
    restorableRenamedByName.set(trimmed, id)
  }
  const restoreBlockingNames = restorableRenamedByName.size
    ? [...new Set(after.assets.flatMap(asset => [asset.name, ...(asset.aliases ?? [])])
        .map(name => name?.trim() ?? '')
        .filter(name => name && !restorableRenamedByName.has(name) &&
          [...restorableRenamedByName.keys()].some(target => name.length > target.length && name.includes(target))))]
    : []
  const style = after.settings?.stylePreset
  const applyStyle = validStyle(style) && (reapplyStyle || !isDeepStrictEqual(style, before.settings?.stylePreset))
  const rewriteMentions = renamed.size || removed.size || changedVoices.size
  if (!rewriteMentions && !applyStyle) return
  const assetNameCache = new WeakMap<MentionAsset, string[]>()
  for (const episode of after.episodes) {
    await yieldToRequests()
    if (removed.size && Array.isArray(episode.allowedAssetIds))
      episode.allowedAssetIds = episode.allowedAssetIds.filter((id: string) => !removed.has(id))
    const oldStyle = episode.production?.stylePreset || before.settings?.stylePreset
    const styleChanged = applyStyle && !isDeepStrictEqual(style, oldStyle)
    const updateFinalPrompt = styleChanged ? finalPromptStyleUpdates(before, episode.id, style, oldStyle) : undefined
    for (const card of episode.cards) {
      const ids: string[] = card.assetIds || []
      const preferredIds = new Set<string>(ids)
      const excludedIds = new Set<string>(card.excludedAssetIds || [])
      const cardRestorables = new Map<string, string>()
      for (const [name, id] of restorableRenamedByName) {
        if (!excludedIds.has(id)) cardRestorables.set(name, id)
      }
      const restoredCardAssetIds = new Set<string>()
      const rewrite = (value: unknown, dialogue = false, restoreBare = true, bareStartOffset?: number) => {
        if (typeof value !== 'string' || !rewriteMentions) return value
        const protectedPrefix = oldStyle ? scriptVideoPromptStylePrefix(oldStyle) : undefined
        const protectedEnd = protectedPrefixLength(value, protectedPrefix)
        let rewritten = value
        if (value.includes('@')) {
          const { mentions } = annotateScriptVideoAssets(value, before.assets, ids, {
            dialogue, cast: episode.production?.characters, characters: card.characters, assetNameCache,
            protectedPrefix, excludedIds: card.excludedAssetIds,
          })
          const primaryMentions = mentions
            .filter(mention => mention.explicit && !mention.spoken)
            .map(mention => ({
              id: mention.id,
              name: mention.name,
              start: mention.start,
              end: mention.end,
              usage: mention.usage,
            }))
          const cameraMentions = collectCameraExplicitMentions(
            value, before.assets, beforeAudioNames, preferredIds, excludedIds, protectedEnd, dialogue,
          )
          const merged = [...primaryMentions]
          for (const hit of cameraMentions) {
            if (!merged.some(existing => existing.start < hit.end && existing.end > hit.start)) merged.push(hit)
          }
          merged.sort((a, b) => a.start - b.start)
          let result = '', last = 0
          for (const mention of merged) {
            const voice = mention.usage === 'audio' ? changedVoices.get(mention.id) : undefined
            const name = renamed.get(mention.id)
            if (voice === undefined && !name && !removed.has(mention.id)) continue
            const replacement = voice === null ? '' : voice !== undefined ? '@' + voice : name ? '@' + name : mention.name
            result += value.slice(last, mention.start) + replacement
            last = mention.end
          }
          rewritten = result + value.slice(last)
        }
        if (restoreBare && cardRestorables.size) {
          const offset = bareStartOffset ?? protectedPrefixLength(rewritten, protectedPrefix)
          const restored = restoreRenamedBareAssetNames(rewritten, cardRestorables, restoreBlockingNames, offset)
          rewritten = restored.text
          for (const id of restored.restoredIds) restoredCardAssetIds.add(id)
        }
        return rewritten
      }
      for (const key of ['prompt', 'openingRecap', 'opening', 'scene', 'characters', 'independentGeneration', 'ending']) {
        if (typeof card[key] === 'string') card[key] = rewrite(card[key], false, key !== 'openingRecap')
      }
      if (card.finalPromptEdit && typeof card.finalPromptEdit.text === 'string' && rewriteMentions) {
        const edit = card.finalPromptEdit
        const bodyStart = edit.bodyOnly
          ? 0
          : splitScriptVideoDeliveryPrefix(edit.text, { stylePreset: oldStyle }).bodyStart
        const nextText = rewrite(edit.text, false, true, bodyStart) as string
        const usedTags = new Set<string>()
        const nextReferences = edit.references.flatMap((reference: { tag: string; key: string; name: string; named?: true }) => {
          const sep = reference.key.indexOf(':')
          const kind = sep >= 0 ? reference.key.slice(0, sep) : ''
          const id = sep >= 0 ? reference.key.slice(sep + 1) : ''
          if ((kind === 'image' || kind === 'audio') && removed.has(id)) return []
          let tag = reference.tag
          let name = reference.name
          if (kind === 'image' && renamed.has(id)) {
            const oldName = beforeAssetsById.get(id)?.name
            const newName = renamed.get(id)!
            name = newName
            if (reference.named && oldName && tag === '@' + oldName) tag = '@' + newName
          } else if (kind === 'audio') {
            if (changedVoices.has(id)) {
              const nextVoice = changedVoices.get(id)
              if (nextVoice === null) return []
              if (reference.named) {
                name = nextVoice!
                tag = '@' + nextVoice!
              }
            } else if (renamed.has(id)) {
              const oldName = beforeAssetsById.get(id)?.name
              const newName = renamed.get(id)!
              name = newName
              if (reference.named && oldName && tag === '@' + oldName) tag = '@' + newName
            }
          }
          if (usedTags.has(tag)) return []
          usedTags.add(tag)
          return [{ ...reference, tag, name }]
        })
        if (nextText.length <= SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT &&
            (nextText !== edit.text || !isDeepStrictEqual(nextReferences, edit.references))) {
          card.finalPromptEdit = { ...edit, text: nextText, references: nextReferences }
        }
      }
      for (const key of ['assetIds', 'openingAssetIds', 'manualAssetIds', 'excludedAssetIds']) {
        if (removed.size && Array.isArray(card[key])) card[key] = card[key].filter((id: string) => !removed.has(id))
      }
      if (restoredCardAssetIds.size) {
        card.assetIds = [...new Set([...(Array.isArray(card.assetIds) ? card.assetIds : []), ...restoredCardAssetIds])]
      }
      if (removed.size && Array.isArray(card.assetOverrides))
        card.assetOverrides = card.assetOverrides.filter((item: { assetId: string }) => !removed.has(item.assetId))
      for (const shot of card.shots || []) {
        for (const key of ['camera', 'action', 'dialogue']) if (typeof shot[key] === 'string') shot[key] = rewrite(shot[key], key === 'dialogue')
        for (const key of ['visualAssetIds', 'speakerAssetIds']) {
          if (removed.size && Array.isArray(shot[key])) shot[key] = shot[key].filter((id: string) => !removed.has(id))
        }
      }
      if (!card.preservePromptFormat && updateFinalPrompt && card.finalPromptEdit) card.finalPromptEdit = updateFinalPrompt(card)
      if (!card.preservePromptFormat && styleChanged && typeof card.prompt === 'string' && card.prompt.trim()) {
        const prompt = replaceScriptVideoPromptStyle(card.prompt, style, oldStyle, episode.production)
        if (prompt !== card.prompt) {
          card.promptVersions = [...(card.promptVersions || []), {             id: 'prompt-' + randomUUID(), prompt: card.prompt,
            assetIds: [...ids], ...(card.excludedAssetIds?.length && { excludedAssetIds: [...card.excludedAssetIds] }),
            createdAt: new Date().toISOString(), instruction: '更新项目统一风格', summary: '更新风格前的提示词'           }]
          card.prompt = prompt
        }
      }
    }
    if (styleChanged && episode.production) {
      episode.production.stylePreset = style
      episode.production.visualSpecs = styleVisualSpecs(style, { aspectRatio: episode.aspectRatio, resolution: episode.resolution, videoModel: episode.modelName })
    }
  }
}

export function makeScriptVideoEpisode(id = `episode-${randomUUID()}`) {
  return {
    id,
    number: 1,
    title: '未命名分集',
    script: '',
    confirmedScript: '',
    confirmed: false,
    outlineConfirmed: false,
    stage: 'materials',
    cards: [],
    selectedCardId: '',
    tasks: [],
    outlineSummaries: {},
    busy: false,
    modelKey: '',
    modelLabel: '',
    modelMaxDuration: 15,
    aspectRatio: '16:9',
    resolution: '480P',
  }
}
export function defaultScriptVideoStoreDirectory() {
  if (isTestProcess) {
    const sqlite = process.env.SQLITE_PATH === ':memory:' ? undefined : testStoragePath(process.env.SQLITE_PATH)
    return path.join(sqlite ? path.dirname(sqlite) : DATA_ROOT, SCRIPT_VIDEO_WORKSPACE_SUBDIRECTORY)
  }
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..',
  )
  const dbPath =
    process.env.SQLITE_PATH || path.join(repoRoot, 'data/huobao.sqlite3')
  return path.join(path.dirname(path.resolve(dbPath)), SCRIPT_VIDEO_WORKSPACE_SUBDIRECTORY)
}
let defaultStore: ScriptVideoStore | undefined
export function getDefaultScriptVideoStore(): ScriptVideoStore {
  return defaultStore ??= new ScriptVideoStore()
}
type VoiceWrite = {
  apply: (assets: ScriptVideoProject['assets']) => { assets?: ScriptVideoProject['assets']; result: unknown }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
}

export class ScriptVideoStore {
  private voiceWrites = new Map<string, VoiceWrite[]>()
  private lockManager = new ScriptVideoLockManager()
  private builtinStyleVersions = new Map<string, { source: string; storage: number; hasBuiltin: boolean }>()
  private normalizedEpisodeCache = new Map<string, { rawDocument: string; assetsToken: number; sharedToken: number; normalizedJson: string }>()
  private init: Promise<void>
  private generationQueue?: ScriptVideoQueue
  get queue() { return this.generationQueue ??= new ScriptVideoQueue(this.directory) }
  constructor(public directory = defaultScriptVideoStoreDirectory()) {
    this.init = this.initialize()
    void this.init.catch(() => { })
  }
  private catalog!: ScriptVideoDatabase
  private assetExtractionJobs!: ScriptVideoAssetExtractionJobs
  private media!: ScriptVideoMediaRetention
  private corruptLegacy = new Set<string>()
  private async initialize() {
    await fs.mkdir(this.directory, { recursive: true })
    this.catalog = new ScriptVideoDatabase(this.directory)
    const db = this.catalog.db
    this.assetExtractionJobs = new ScriptVideoAssetExtractionJobs(db)
    this.media = new ScriptVideoMediaRetention(db)
    for (const name of await fs.readdir(this.directory)) {
      const id = name.slice(0, -5)
      if (!name.endsWith('.json') || !validId(id) || db.prepare('SELECT 1 FROM imported_files WHERE id=?').get(id)) continue
      let record: RecordFile
      try {
        record = JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8'))
        if (record.project?.id !== id || typeof record.project.title !== 'string' || !Number.isSafeInteger(record.project.revision) ||
          !Array.isArray(record.project.assets) || !Array.isArray(record.jobs) || !Array.isArray(record.project.episodes) ||
          record.jobs.some(job => !validId(job?.episodeId) || typeof job?.action !== 'string' || typeof job?.status !== 'string') ||
          [record.jobs, record.project.episodes].some(items => items.some(item => !validId(item?.id)) ||
            new Set(items.map(item => item.id)).size !== items.length)) throw Error()
        db.transaction(() => {
          if (!this.catalog.project(id)) {
            record.project.assets = completeLegacyAssetImagePrompts(record.project.assets)
            this.writeRecord(record)
          }
          db.prepare('INSERT OR IGNORE INTO imported_files(id) VALUES(?)').run(id)
        }).immediate()
      } catch (error) {
        // Disk/SQLite errors must surface instead of misclassifying a healthy legacy file.
        if (error && typeof error === 'object' && 'code' in error) throw error
        this.corruptLegacy.add(id)
        continue
      }
    }
    this.migrateAssetImagePrompts()
    this.migrateStoryboardOnlyPacks()
    // Submitted video tasks survive restarts. Unsubmitted work has no live worker.
    const interrupted = db.prepare<[], { project_id: string }>(`
      SELECT DISTINCT project_id FROM jobs WHERE status IN ('queued','running') AND (action<>'video' OR task_id IS NULL)
    `).all()
    for (const { project_id: id } of interrupted) {
      const record = this.readRecord(id)
      let changed = false
      for (const job of record.jobs) {
        if (job.status !== 'queued' && job.status !== 'running') continue
        // Submitted video tasks can still be polled after restart. An interrupted
        // submission without a task ID is ambiguous and must not auto-retry.
        if (job.action === 'video' && job.taskId) continue
        const wasQueuedFollower = job.action === 'video' && job.status === 'queued' && Boolean(job.videoWaitingForCardId)
        job.status = 'failed'
        job.error =
          wasQueuedFollower
            ? '服务重启，排队中的视频任务已停止，可直接重新生成'
            : job.action === 'video'
              ? '服务重启时未收到提交结果。重新提交可能重复计费。'
              : '服务重启，任务未完成，请重试'
        job.code =
          wasQueuedFollower ? 'INTERRUPTED' : job.action === 'video' ? 'SUBMISSION_UNKNOWN' : 'INTERRUPTED'
        job.videoWaitingForCardId = undefined
        job.videoWaitingForEpisodeId = undefined
        job.updatedAt = new Date().toISOString()
        if (job.action === 'video') {
          const task = record.project.episodes
            .find((ep) => ep.id === job.episodeId)
            ?.tasks?.find((t: any) => t.id === job.id)
          if (task) {
            task.status = 'failed'
            task.error = job.error
            task.code = job.code
            record.project.revision++
          }
        }
        changed = true
      }
      if (changed) this.writeRecord(record)
    }
    if (!this.corruptLegacy.size) this.media.startCleanup()
  }

  private migrateAssetImagePrompts() {
    const db = this.catalog.db
    if (db.pragma('user_version', { simple: true }) !== 0) return
    db.transaction(() => {
      if (db.pragma('user_version', { simple: true }) !== 0) return
      const rows = db.prepare<[], Pick<ProjectRow, 'id' | 'assets'>>('SELECT id,assets FROM projects').all()
      const updateProject = db.prepare('UPDATE projects SET assets=?,revision=revision+1,version=version+1 WHERE id=?')
      for (const { id, assets } of rows) {
        const before: ScriptVideoProject['assets'] = JSON.parse(assets)
        const after = completeLegacyAssetImagePrompts(before)
        if (after.every((item, index) => item === before[index])) continue
        updateProject.run(JSON.stringify(after), id)
      }
      db.pragma('user_version = 1')
    }).immediate()
  }

  private migrateStoryboardOnlyPacks() {
    const db = this.catalog.db
    if (db.pragma('user_version', { simple: true }) !== 1) return
    db.transaction(() => {
      if (db.pragma('user_version', { simple: true }) !== 1) return
      // Older pack imports wrote both a script digest and an empty allowlist
      // for episodes with segments but no assets. Keep real extraction results.
      const rows = db.prepare<[], { project_id: string; id: string }>(`
        SELECT project_id, id FROM episodes
        WHERE json_valid(document) AND json_type(document, '$.allowedAssetIds') = 'array'
          AND json_array_length(document, '$.allowedAssetIds') = 0
          AND json_array_length(document, '$.cards') > 0
          AND json_type(document, '$.assetSourceDigest') = 'text'
      `).all()
      const changed = new Set<string>()
      for (const { project_id, id } of rows) {
        const episode = this.catalog.episode(project_id, id)?.episode
        if (!episode || !scriptVideoEpisodeAssetScript(episode) || episode.assetPlan?.assetIds?.length) continue
        delete episode.allowedAssetIds
        delete episode.assetSourceDigest
        episode.assetExtractionReady = false
        this.catalog.putEpisode(project_id, episode)
        changed.add(project_id)
      }
      const bump = db.prepare('UPDATE projects SET revision=revision+1,version=version+1 WHERE id=?')
      for (const id of changed) bump.run(id)
      db.pragma('user_version = 2')
    }).immediate()
  }

  private projectRow(id: string): ProjectRow {
    assertId(id)
    const row = this.catalog.project(id)
    if (row) return row
    if (this.corruptLegacy.has(id)) throw new ScriptVideoStoreError('项目数据无法读取', 500, 'CORRUPT')
    throw new ScriptVideoStoreError('项目不存在', 404, 'NOT_FOUND')
  }

  private syncBuiltinStyles(row: ProjectRow): ProjectRow {
    const source = getCurrentScriptVideoStyleRevision()
    const cached = this.builtinStyleVersions.get(row.id)
    if (cached?.source === source && (cached.storage === row.version || (!cached.hasBuiltin && !row.shared.includes('冷色调') && !row.shared.includes('暖色调')))) {
      return row
    }
    const before = this.catalog.shared(row)
    const hasBuiltin = Boolean(resolveBuiltinStyleSnapshot(before.settings?.stylePreset) || this.catalog.db.prepare(`
      SELECT 1 FROM episodes WHERE project_id=? AND CASE WHEN json_valid(document) THEN
        (json_extract(document,'$.production.stylePreset.id')='cool' AND json_extract(document,'$.production.stylePreset.name')='冷色调') OR
        (json_extract(document,'$.production.stylePreset.id')='warm' AND json_extract(document,'$.production.stylePreset.name')='暖色调')
        ELSE 0 END LIMIT 1`).get(row.id))
    if (!hasBuiltin) {
      this.builtinStyleVersions.set(row.id, { source, storage: row.version, hasBuiltin: false })
      return row
    }
    before.episodes = this.catalog.allEpisodes(row)
    const project = syncBuiltinStyleSnapshots(before, true)
    if (project !== before) {
      project.revision = row.revision + 1
      this.catalog.putProject(project, JSON.parse(row.episode_order), row)
      for (const [index, episode] of project.episodes.entries()) {
        if (episode !== before.episodes[index]) this.catalog.putEpisode(project.id, episode)
      }
      row = this.projectRow(row.id)
    }
    this.builtinStyleVersions.set(row.id, { source, storage: row.version, hasBuiltin: true })
    return row
  }

  private readRecord(id: string, scope?: string, trackChanges = true, includePrevious = false, readonlyShared = false): RecordFile {
    const row = this.syncBuiltinStyles(this.projectRow(id))
    const project = readonlyShared ? this.catalog.sharedReadonly(row) : this.catalog.shared(row)
    let episodeRevision: number | undefined
    if (scope) {
      const episode = this.catalog.episode(id, scope)
      if (!episode) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
      episodeRevision = episode.episodeRevision
      project.episodes = [episode.episode]
      if (includePrevious) {
        const order: string[] = this.catalog.cache.getOrder(row.id, row.episode_order)
        const previousId = order[order.indexOf(scope) - 1]
        const requested = new Set([scope, ...(previousId ? [previousId] : [])])
        const legacyCardIds = new Set<string>()
        for (const card of episode.episode.cards) {
          const settings: ScriptVideoReferenceSettings | undefined = card.referenceFrameSettings
          for (const choice of [settings?.tail, ...Object.values(settings?.lighting ?? {}), ...Object.values(settings?.frames ?? {})]) {
            if (choice?.mode !== 'manual' || !choice.sourceCardId) continue
            if (choice.sourceEpisodeId) requested.add(choice.sourceEpisodeId)
            else legacyCardIds.add(choice.sourceCardId)
          }
        }
        if (legacyCardIds.size) {
          const matches = this.catalog.db.prepare<[string, string], { id: string }>(`
            SELECT id FROM episodes WHERE project_id=? AND EXISTS (
              SELECT 1 FROM json_each(document,'$.cards') card
              JOIN json_each(?) source ON json_extract(card.value,'$.id')=source.value
            )`).all(id, JSON.stringify([...legacyCardIds]))
          for (const source of matches) requested.add(source.id)
        }
        // Keep the real previous episode directly before the current one, while
        // loading explicit sources as read-only context in their project order.
        project.episodes = order.filter(id => requested.has(id)).flatMap(episodeId => {
          const selected = episodeId === scope ? episode : this.catalog.episode(id, episodeId)
          return selected ? [selected.episode] : []
        })
      }
    } else project.episodes = this.catalog.allEpisodes(row)
    const originalEpisodes = trackChanges ? new Map(project.episodes.map(episode => [episode.id, JSON.stringify(episode)])) : undefined
    restoreSavedPromptReferences(project)
    const jobs = scope && includePrevious ? project.episodes.flatMap(episode => this.catalog.jobs(id, episode.id)) : this.catalog.jobs(id, scope)
    const priorRow = { shared: row.shared, assets: row.assets, episode_order: row.episode_order, revision: row.revision }
    return { project, jobs, storageVersion: row.version, scope, episodeRevision, originalEpisodes, priorRow }
  }

  private normalizeRecord(record: RecordFile, episodes: ScriptVideoProject['episodes']) {
    // Older snapshots stored the preset's display heading and trailing blank
    // lines in the current prompt. Present its normalized form consistently
    // to reads, jobs and future writes, without touching historical versions.
    const completedJobs = new Map(record.jobs.filter(job =>
      job.action === 'video' && job.status === 'completed' && !job.staleResult && job.taskId,
    ).map(job => [job.id, job]))
    for (const episode of episodes) {
      const style = episode.production?.stylePreset || record.project.settings?.stylePreset
      const allowedAssetIds = episode.allowedAssetIds && new Set(episode.allowedAssetIds)
      const completedByCard = new Map<string, { cardVersion: number; videoUrl: string }>()
      for (const task of episode.tasks || []) {
        const job = completedJobs.get(task.id)
        if (job && job.episodeId === episode.id && job.cardId === task.cardId &&
          job.taskId === task.taskId && job.cardVersion === task.cardVersion &&
          Number.isSafeInteger(task.cardVersion) && task.cardVersion > 0 &&
          task.status === 'completed' && !task.staleResult && task.videoUrl) {
          completedByCard.set(task.cardId, task)
        }
      }
      for (const card of episode.cards || []) {
        normalizeStoredScriptVideoCard(card, record.project.assets, episode.production, style, allowedAssetIds)
        // Older snapshots can retain the result only on the task. Recover a
        // matching render without promoting results from a changed card.
        const completed = completedByCard.get(card.id)
        if (completed && !(card.status === 'ready' && card.videoUrl) && !card.promptNeedsSync && completed.cardVersion === card.version) {
          const archive = listScriptVideoVersions(card)
          if (archive.length && !archive.some(item => item.url === completed.videoUrl)) {
            card.videoVersions = [...archive, { url: completed.videoUrl }]
          }
          card.status = 'ready'
          card.videoUrl = completed.videoUrl
        }
      }
    }
  }

  private writeRecord(
    record: RecordFile,
    onCommit?: () => boolean | void,
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ) {
    const { project } = record
    // An adjacent episode can be loaded as read-only reference context.
    let jobs = record.scope ? record.jobs.filter(job => job.episodeId === record.scope) : record.jobs
    const db = this.catalog.db
    const cleanupNeeded = db.transaction(() => {
      const prior = this.catalog.project(project.id)
      if (record.storageVersion !== undefined && record.storageVersion !== prior?.version) {
        const episodeStillFresh = Boolean(
          record.scope && prior && record.priorRow && record.episodeRevision !== undefined &&
          prior.assets === record.priorRow.assets &&
          prior.shared === record.priorRow.shared &&
          prior.episode_order === record.priorRow.episode_order &&
          this.catalog.episodeRaw(project.id, record.scope)?.episodeRevision === record.episodeRevision,
        )
        if (!episodeStillFresh) throw new ScriptVideoStoreError('项目刚刚更新，请重试', 409, 'CONFLICT')
        project.revision = project.revision > record.priorRow!.revision ? prior!.revision + 1 : prior!.revision
      }
      if (onCommit && onCommit() === false) return false
      const writableEpisodes = record.scope ? project.episodes.filter(episode => episode.id === record.scope) : project.episodes
      const changedEpisodes = record.originalEpisodes ? writableEpisodes.filter(episode => record.originalEpisodes!.get(episode.id) !== JSON.stringify(episode)) : writableEpisodes
      this.normalizeRecord(record, changedEpisodes)
      const ids: string[] = record.scope && prior ? JSON.parse(prior.episode_order) : project.episodes.map(ep => ep.id)
      this.catalog.putProject(project, ids, prior, owner)
      if (!record.scope && prior) {
        const keep = new Set(ids)
        const removed = new Set((JSON.parse(prior.episode_order) as string[]).filter(id => !keep.has(id)))
        if (removed.size) {
          for (const id of removed) this.catalog.deleteEpisode(project.id, id)
          this.assetExtractionJobs.deleteForEpisodes(project.id, [...removed])
          jobs = jobs.filter(job => !removed.has(job.episodeId))
        }
      }
      for (const episode of changedEpisodes) this.catalog.putEpisode(project.id, episode)
      const assetsChanged = !prior || prior.assets !== JSON.stringify(project.assets)
      if (assetsChanged)
        this.media.replaceProjectAssets(project.id, prior ? JSON.parse(prior.assets) : [], project.assets)
      const heldSql = "SELECT id FROM jobs WHERE project_id=? AND action='video' AND status IN ('queued','running') AND task_id IS NULL"
      const held = db.prepare<unknown[], { id: string }>(heldSql + (record.scope ? ' AND episode_id=?' : ''))
        .all(...(record.scope ? [project.id, record.scope] : [project.id]))
      const next = new Set(jobs.filter(job => job.action === 'video' && !job.taskId && (job.status === 'queued' || job.status === 'running')).map(job => job.id))
      const released = held.filter(item => !next.delete(item.id))
      for (const item of released) this.media.releaseJob(item.id)
      for (const id of next) this.media.holdJob(id, project.assets)
      this.catalog.putJobs(project.id, jobs, record.scope)
      return assetsChanged || released.length > 0
    }).immediate()
    if (cleanupNeeded) this.media.scheduleCleanup()
  }
  private async exclusive<T>(
    id: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    assertId(id)
    await this.init
    return this.lockManager.exclusiveProject(id, operation)
  }
  private async exclusiveEpisode<T>(
    id: string,
    episodeId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    assertId(id)
    assertId(episodeId)
    await this.init
    return this.lockManager.exclusiveEpisode(id, episodeId, operation)
  }
  private readProject(id: string) {
    const row = this.syncBuiltinStyles(this.projectRow(id))
    const project = { ...this.catalog.shared(row), episodes: this.catalog.allEpisodes(row) }
    restoreSavedPromptReferences(project)
    for (const episode of project.episodes) {
      if (episode.assetSourceDigest) episode.assetExtractionReady = scriptVideoEpisodeAssetsReady(episode)
    }
    return project
  }
  async close() {
    await this.init
    this.media.dispose()
    this.generationQueue?.close()
    this.catalog.db.close()
  }
  async assetExtractionJobsFor(projectId: string) {
    await this.init
    assertId(projectId)
    this.projectRow(projectId)
    return this.assetExtractionJobs
  }
  async list(): Promise<ScriptVideoProject[]> {
    await this.init
    if (this.corruptLegacy.size) throw new ScriptVideoStoreError('部分旧项目无法读取，请检查原始存档', 500, 'CORRUPT')
    return this.catalog.db.transaction(() => this.catalog.directory().map(row => this.readProject(row.id)))()
  }
  async listCustomStylePresets() {
    await this.init
    return this.catalog.customStylePresets()
  }

  async deleteCustomStylePreset(
    presetId: string,
    canEdit?: (owner: { ownerUsername: string | null; ownerGroupId: string | null }) => boolean,
  ): Promise<{ removedFromProjects: number; updatedProjectIds: string[] }> {
    await this.init
    if (!isScriptVideoCustomStyleId(presetId)) {
      throw new ScriptVideoStoreError('内置风格预设不可删除')
    }
    const candidateIds: string[] = []
    const rows = this.catalog.db.prepare<[], { id: string; shared: string; owner_username: string | null; owner_group_id: string | null }>(
      'SELECT id, shared, owner_username, owner_group_id FROM projects ORDER BY id ASC',
    ).all()
    for (const row of rows) {
      if (canEdit && !canEdit({ ownerUsername: row.owner_username ?? null, ownerGroupId: row.owner_group_id ?? null })) {
        continue
      }
      if (!row.shared.includes(presetId)) continue
      candidateIds.push(row.id)
    }
    const updatedProjectIds: string[] = []
    for (const projectId of candidateIds) {
      const updated = await this.exclusive(projectId, async () => {
        return this.catalog.db.transaction(() => {
          const row = this.catalog.project(projectId)
          if (!row) return false
          let shared: Record<string, any>
          try { shared = JSON.parse(row.shared) || {} } catch { return false }
          const settings = shared.settings
          if (!settings || typeof settings !== 'object') return false
          let changed = false
          if (settings.customStylePresets && typeof settings.customStylePresets === 'object' && Object.hasOwn(settings.customStylePresets, presetId)) {
            delete settings.customStylePresets[presetId]
            if (Object.keys(settings.customStylePresets).length === 0) delete settings.customStylePresets
            changed = true
          }
          if (settings.stylePreset && typeof settings.stylePreset === 'object' && settings.stylePreset.id === presetId) {
            // Keep the project's active style snapshot valid without re-publishing the deleted reusable preset ID.
            settings.stylePreset = {
              id: 'custom',
              name: typeof settings.stylePreset.name === 'string' && settings.stylePreset.name.trim()
                ? settings.stylePreset.name
                : '自定义风格',
              prefix: typeof settings.stylePreset.prefix === 'string' ? settings.stylePreset.prefix : '',
            }
            changed = true
          }
          if (!changed) return false
          shared.updatedAt = new Date().toISOString()
          this.catalog.db.prepare('UPDATE projects SET revision=revision+1, version=version+1, shared=? WHERE id=?')
            .run(JSON.stringify(shared), projectId)
          return true
        }).immediate()
      })
      if (updated) updatedProjectIds.push(projectId)
    }
    return { removedFromProjects: updatedProjectIds.length, updatedProjectIds }
  }

  async listSummaries() {
    await this.init
    return [
      ...this.catalog.directory(),
      ...Array.from(this.corruptLegacy, id => ({ id, title: '存档待恢复 · ' + id, revision: 0, ownerUsername: null, ownerGroupId: null })),
    ]
  }
  async listHomeProjects() {
    await this.init
    return this.catalog.homeProjects()
  }
  async listProjectSkillRows() {
    await this.init
    return this.catalog.db.prepare<[], {
      id: string
      title: string
      shared: string
      episode_order: string
      owner_username: string | null
      owner_group_id: string | null
    }>('SELECT id,title,shared,episode_order,owner_username,owner_group_id FROM projects ORDER BY id').all().map((row) => {
      const shared = this.catalog.cache.getSharedEntry(row.id, row.shared).shared
      const order = this.catalog.cache.getOrder(row.id, row.episode_order)
      return {
        id: row.id,
        title: row.title,
        episodeCount: order.length,
        stylePreset: shared.settings?.stylePreset ?? null,
        ownerUsername: row.owner_username ?? null,
        ownerGroupId: row.owner_group_id ?? null,
      }
    })
  }
  async listProjectAssetRows() {
    await this.init
    return this.catalog.db.prepare<[], {
      id: string
      title: string
      revision: number
      shared: string
      assets: string
      owner_username: string | null
      owner_group_id: string | null
    }>('SELECT id,title,revision,shared,assets,owner_username,owner_group_id FROM projects ORDER BY id').all().map(row => ({
      id: row.id,
      title: row.title,
      revision: row.revision,
      shared: row.shared,
      assets: row.assets,
      ownerUsername: row.owner_username ?? null,
      ownerGroupId: row.owner_group_id ?? null,
    }))
  }
  async projectMeta(id: string) {
    await this.init
    assertId(id)
    const row = this.catalog.project(id)
    return row ? { id: row.id, title: row.title, revision: row.revision, ownerUsername: row.owner_username ?? null, ownerGroupId: row.owner_group_id ?? null } : null
  }
  async projectOwner(id: string) {
    await this.init
    assertId(id)
    return this.catalog.projectOwner(id)
  }
  async setProjectOwner(id: string, ownerGroupId: string | null, ownerUsername?: string | null) {
    await this.init
    assertId(id)
    return this.catalog.setProjectOwner(id, ownerGroupId, ownerUsername)
  }
  async setTemplateOwner(
    kind: 'storyboard_templates' | 'combat_templates' | 'asset_extraction_templates',
    id: string,
    ownerGroupId: string | null,
    ownerUsername?: string | null,
  ) {
    await this.init
    assertId(id)
    return this.catalog.setTemplateOwner(kind, id, ownerGroupId, ownerUsername)
  }
  async clearDeletedGroup(groupId: string) {
    await this.init
    return this.catalog.clearDeletedGroup(groupId)
  }
  async releaseGroupsNotIn(populatedGroupIds: string[]) {
    await this.init
    return this.catalog.releaseGroupsNotIn(populatedGroupIds)
  }
  async releasePersonalUngroupedResources(username: string) {
    await this.init
    return this.catalog.releasePersonalUngroupedResources(username)
  }
  async playbackInputs(id: string) {
    await this.init
    return this.catalog.db.transaction(() => this.catalog.playbackInputs(id))()
  }
  async imageAssetSnapshot(id: string): Promise<Pick<ScriptVideoProject, 'assets'>> {
    await this.init
    // 生图调度只需要资产，直接复用只读解析缓存。
    const row = this.projectRow(id)
    return { assets: this.catalog.cache.getAssetsEntry(row.id, row.assets).assets }
  }
  async summary(id: string) {
    await this.init
    return this.catalog.db.transaction(() => this.catalog.summary(this.syncBuiltinStyles(this.projectRow(id))))()
  }
  async summaryWithDigest(id: string, knownAssetsDigest?: string) {
    await this.init
    return this.catalog.db.transaction(() => {
      const row = this.syncBuiltinStyles(this.projectRow(id))
      const assetsDigest = this.catalog.assetsDigest(row)
      const assetsOmitted = Boolean(knownAssetsDigest && knownAssetsDigest === assetsDigest)
      return { summary: this.catalog.summary(row, { omitAssets: assetsOmitted }), assetsDigest, assetsOmitted }
    })()
  }
  async episode(id: string, episodeId: string) {
    await this.init
    assertId(episodeId)
    assertId(id)
    return this.catalog.db.transaction(() => {
      const row = this.syncBuiltinStyles(this.projectRow(id))
      const raw = this.catalog.episodeRaw(id, episodeId)
      if (!raw) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
      const { assetsToken, sharedToken } = this.catalog.cache.getTokens(row)
      const cacheKey = `${id}:${episodeId}`
      const cached = this.normalizedEpisodeCache.get(cacheKey)
      if (cached && cached.rawDocument === raw.document && cached.assetsToken === assetsToken && cached.sharedToken === sharedToken) {
        this.normalizedEpisodeCache.delete(cacheKey)
        this.normalizedEpisodeCache.set(cacheKey, cached)
        return { episode: JSON.parse(cached.normalizedJson), episodeRevision: raw.episodeRevision, revision: raw.revision }
      }
      const episode = JSON.parse(raw.document)
      restoreSavedPromptReferences(this.catalog.sharedReadonly(row), [episode])
      if (episode.assetSourceDigest) episode.assetExtractionReady = scriptVideoEpisodeAssetsReady(episode)
      this.normalizedEpisodeCache.set(cacheKey, {
        rawDocument: raw.document,
        assetsToken,
        sharedToken,
        normalizedJson: JSON.stringify(episode),
      })
      if (this.normalizedEpisodeCache.size > 64) {
        const oldest = this.normalizedEpisodeCache.keys().next().value
        if (oldest !== undefined) this.normalizedEpisodeCache.delete(oldest)
      }
      return { episode, episodeRevision: raw.episodeRevision, revision: raw.revision }
    })()
  }
  async activity(id: string, episodeId: string) {
    await this.init
    assertId(id)
    assertId(episodeId)
    return this.catalog.db.transaction(() => {
      this.syncBuiltinStyles(this.projectRow(id))
      const result = this.catalog.activity(id, episodeId)
      if (!result) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
      return result
    })()
  }
  async create(
    title: string,
    stylePreset?: ScriptVideoStylePreset,
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ): Promise<ScriptVideoProject> {
    if (typeof title !== 'string' || !title.trim())
      throw new ScriptVideoStoreError('项目名称必填')
    const episode = makeScriptVideoEpisode(),
      id = `project-${randomUUID()}`
    const project = sanitizeProject({
      id,
      title: title.trim(),
      revision: 0,
      assets: [],
      episodes: [episode],
      episodeId: episode.id,
      settings: { ...initialProjectStyle(stylePreset), videoPromptMode: NEW_PROJECT_VIDEO_PROMPT_MODE },
    })
    project.revision = 1
    await this.exclusive(id, async () => this.writeRecord({ project, jobs: [] }, undefined, owner))
    return project
  }
  /** Import an immutable source snapshot in one transaction. Repeating the same import opens the existing project. */
  async importScriptSnapshot(
    id: string,
    input: {
      title: string
      episodes: { title: string; script: string }[]
      assets: Pick<ScriptVideoDeliveryAsset, 'id' | 'kind' | 'name' | 'image'>[]
      stylePreset: ScriptVideoStylePreset
    },
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ): Promise<ScriptVideoProject> {
    assertId(id)
    return this.exclusive(id, async () => this.catalog.db.transaction(() => {
      if (this.catalog.project(id)) return this.readProject(id)
      const episodes = input.episodes.map(({ title, script }, index) => ({
        ...makeScriptVideoEpisode(), number: index + 1, title, script,
      }))
      const project = sanitizeProject({
        id, title: input.title, revision: 1, assets: input.assets, episodes,
        episodeId: episodes[0]?.id || '',
        settings: { ...initialProjectStyle(input.stylePreset), videoPromptMode: NEW_PROJECT_VIDEO_PROMPT_MODE },
      })
      this.writeRecord({ project, jobs: [] }, undefined, owner)
      return project
    }).immediate())
  }
  async get(id: string): Promise<ScriptVideoProject> {
    await this.init
    return this.catalog.db.transaction(() => this.readProject(id))()
  }

  private assertEpisodeDeletionAllowed(projectId: string, removed: readonly string[]) {
    if (removed.length && this.assetExtractionJobs.hasRunning(projectId, removed))
      throw new ScriptVideoStoreError('分集正在提取资产，请等任务结束后再删除分集', 409, 'PROJECT_BUSY')
  }

  private assertEpisodeNotDeleted(projectId: string, episodeId: string) {
    if (this.catalog.episodeWasDeleted(projectId, episodeId))
      throw new ScriptVideoStoreError('分集已被删除，草稿仍保留在本机', 409, 'CHANGE_CONFLICT')
  }

  private assertRemovalsAllowed(before: ScriptVideoProject, afterEpisodes: ScriptVideoProject['episodes']) {
    const next = new Map(afterEpisodes.map(episode => [episode.id, episode]))
    for (const episode of before.episodes) {
      const remaining = new Set<string>((next.get(episode.id)?.cards || []).map((card: any) => card.id))
      if (next.has(episode.id) && episode.cards.every((card: any) => remaining.has(card.id))) continue
      if (this.queue.list(before.id, episode.id).some(item => !remaining.has(item.cardId)))
        throw new ScriptVideoStoreError('分镜正在排队，请先取消生成或等待完成', 409, 'VIDEO_RUNNING')
      if (!next.has(episode.id) && (episode.tasks?.some((task: any) => task.status === 'processing') ||
        this.catalog.db.prepare("SELECT 1 FROM jobs WHERE project_id=? AND episode_id=? AND status IN ('queued','running') LIMIT 1").get(before.id, episode.id)))
        throw new ScriptVideoStoreError('分集还有任务在运行，请等任务结束后再删除', 409, 'PROJECT_BUSY')
    }
  }
  async delete(id: string, session?: string | null): Promise<void> {
    await this.exclusive(id, async () => {
      this.catalog.db.transaction(() => {
        const { project, jobs } = this.readRecord(id)
        const activeJob = jobs.some(job => job.status === 'queued' || job.status === 'running')
        const processingVideo = project.episodes.some(episode =>
          episode.tasks?.some((task: { status: string }) => task.status === 'processing'),
        )
        if (activeJob || processingVideo)
          throw new ScriptVideoStoreError('项目还有任务在运行，请等任务结束后再删除', 409, 'PROJECT_BUSY')
        this.assertRemovalsAllowed(project, [])
        this.media.replaceProjectAssets(id, project.assets, [])
        this.catalog.db.prepare('DELETE FROM projects WHERE id=?').run(id)
        this.catalog.cache.invalidate(id)
      }).immediate()
      this.media.scheduleCleanup()
    })
  }
  async update(
    id: string,
    input: unknown,
    expectedRevision: number,
    session: string | null = null,
  ): Promise<ScriptVideoProject> {
    return this.exclusive(id, async () => {
      const project = this.catalog.db.transaction(() => {
        const record = this.readRecord(id)
        if (
          !Number.isSafeInteger(expectedRevision) ||
          expectedRevision !== record.project.revision
        )
          throw new ScriptVideoStoreError(
            '项目已更新，请刷新后重试',
            409,
            'CONFLICT',
          )
        if ((input as any)?.id !== id)
          throw new ScriptVideoStoreError('项目标识不匹配')
        const project = sanitizeProject(preserveServerAssetFields(input, record.project), record.project)
        const nextIds = new Set<string>(project.episodes.map(episode => episode.id))
        const oldIds = new Set<string>(record.project.episodes.map(episode => episode.id))
        const removed = [...oldIds].filter(episodeId => !nextIds.has(episodeId))
        for (const episodeId of nextIds) if (!oldIds.has(episodeId)) this.assertEpisodeNotDeleted(id, episodeId)
        this.assertEpisodeDeletionAllowed(id, removed)
        assertChangedReferenceSources(project, record.project, [...nextIds])
        this.assertRemovalsAllowed(record.project, project.episodes)
        if (removed.length) {
          const removedSet = new Set(removed)
          const removedEpisodes = record.project.episodes.filter(ep => removedSet.has(ep.id))
          project.assets = cleanupScriptVideoAssetsForDeletedEpisodes(project.assets, removedEpisodes, project.episodes)
        }
        project.revision = record.project.revision + 1
        record.project = project
        this.writeRecord(record)
        for (const episode of project.episodes) {
          if (episode.assetSourceDigest) episode.assetExtractionReady = scriptVideoEpisodeAssetsReady(episode)
        }
        return project
      }).immediate()
      return project
    })
  }
  async applyChanges(
    id: string,
    body: { clientId: string; sequence: number; changes: ScriptVideoChange[]; loadedEpisodeIds?: string[]; knownAssetsDigest?: string },
    user = '',
    _session: string | null = null,
  ) {
    if (!body || !validId(body.clientId) || !Number.isSafeInteger(body.sequence) || body.sequence < 1)
      throw new ScriptVideoStoreError('保存请求标识无效')
    if (body.loadedEpisodeIds !== undefined && (!Array.isArray(body.loadedEpisodeIds) || !body.loadedEpisodeIds.every(validId)))
      throw new ScriptVideoStoreError('分集标识无效')
    try { validateScriptVideoChanges(body.changes) }
    catch (error) { throw new ScriptVideoStoreError((error as Error).message) }
    const { changes, sequence } = body
    const client = JSON.stringify([user, body.clientId])
    const edits = new Set<string>()
    for (const change of changes) {
      if ((change.target === 'card' || change.target === 'shot') && change.episodeId) edits.add(change.episodeId)
      if (change.target === 'episode' && change.id) edits.add(change.id)
    }
    const requested = new Set([...edits, ...(body.loadedEpisodeIds || [])])
    const voiceModesOnly = changes.every(change => change.target === 'asset' && !change.order && !change.remove && !change.value &&
      [...Object.keys(change.fields || {}), ...(change.unset || [])].every(field => field === 'voiceMode'))
    const imageFieldsOnly = changes.length > 0 && changes.every(change => change.target === 'asset' && !change.order && !change.remove && !change.value &&
      [...Object.keys(change.fields || {}), ...(change.unset || [])].every(field => field === 'image'))
    const isPromptScopedAssetAdd = (change: ScriptVideoChange) =>
      change.target === 'asset' && !change.order && !change.remove &&
      Boolean(change.value && typeof change.value === 'object' && (change.value as { requiresPromptMention?: boolean }).requiresPromptMention === true)
    const removingEpisode = changes.some(change => change.target === 'episode' && change.remove)
    const whole = !voiceModesOnly && !imageFieldsOnly && changes.some(change => {
      const fields = [...Object.keys(change.fields || {}), ...(change.unset || [])]
      if (change.target === 'asset') return !change.order && !isPromptScopedAssetAdd(change) && (change.value || change.remove ||
        fields.some(field => field !== 'description' && field !== 'imagePrompt' && field !== 'baseAssetId' &&
          field !== 'voiceDescription' && !field.startsWith('voiceDescription.')))
      return change.target === 'project' && fields.some(field =>
        field === 'settings' || field === 'settings.stylePreset' || field.startsWith('settings.stylePreset.'))
    })
    const touchesProjectOrAsset = changes.some(change => change.target === 'project' || change.target === 'asset')
    const touchesEpisodeStructureOrNumber = changes.some(change => change.target === 'episode' && (
      change.order || change.remove || change.value ||
      Boolean(change.fields && Object.hasOwn(change.fields, 'number')) ||
      Boolean(change.unset?.includes('number'))
    ))
    const isSingleEpisodeEdit = !whole && !voiceModesOnly && !imageFieldsOnly && !removingEpisode &&
      !touchesProjectOrAsset && !touchesEpisodeStructureOrNumber && edits.size === 1
    const singleEpisodeId = isSingleEpisodeEdit ? [...edits][0]! : undefined
    const runApply = async () => {
      const db = this.catalog.db
      const lastWrite = db.prepare<[string, string], { sequence: number }>('SELECT sequence FROM client_writes WHERE project_id=? AND client_id=?')
      const acknowledge = db.prepare('INSERT INTO client_writes VALUES(?,?,?) ON CONFLICT(project_id,client_id) DO UPDATE SET sequence=excluded.sequence')
      const result = () => {
        const latestRow = this.projectRow(id)
        const currentAssetsDigest = this.catalog.assetsDigest(latestRow)
        const omitAssets = typeof body.knownAssetsDigest === 'string' && body.knownAssetsDigest === currentAssetsDigest
        const project = this.catalog.summary(latestRow, { omitAssets })
        const episodes = [...requested].map(eid => this.catalog.episode(id, eid)?.episode).filter(Boolean)
        restoreSavedPromptReferences(omitAssets ? this.catalog.sharedReadonly(latestRow) : project, episodes)
        for (const episode of episodes) {
          if (episode.assetSourceDigest) episode.assetExtractionReady = scriptVideoEpisodeAssetsReady(episode)
        }
        return {
          project,
          episodes,
          revision: project.revision,
          sequence,
          ...(body.knownAssetsDigest !== undefined && { assetsDigest: currentAssetsDigest }),
        }
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        const snapshot = db.transaction(() => {
          const row = this.syncBuiltinStyles(this.projectRow(id))
          const previous = lastWrite.get(id, client)
          if ((previous && previous.sequence >= sequence) || !changes.length) {
            if (!previous || sequence > previous.sequence) acknowledge.run(id, client, sequence)
            return { saved: result() }
          }
          const before = isSingleEpisodeEdit ? this.catalog.sharedReadonly(row) : this.catalog.shared(row)
          const priorEpisodeRevision = singleEpisodeId ? this.catalog.episodeRaw(id, singleEpisodeId)?.episodeRevision : undefined
          for (const change of changes) {
            if (change.target === 'episode' && change.id && change.value) this.assertEpisodeNotDeleted(id, change.id)
          }
          const imageChangeIds = imageFieldsOnly
            ? new Set(changes.map(change => change.id).filter((cid): cid is string => typeof cid === 'string'))
            : undefined
          if (imageChangeIds) {
            const needles = new Set<string>(imageChangeIds)
            for (const asset of before.assets) {
              if (!imageChangeIds.has(asset.id)) continue
              if (!asset.image && asset.name) needles.add(asset.name)
            }
            const rows = db.prepare<[string], { id: string; document: string }>(
              'SELECT id, document FROM episodes WHERE project_id=?',
            ).all(id)
            const matchedIds = rows.filter(epRow => {
              if (edits.has(epRow.id)) return true
              for (const needle of needles) if (epRow.document.includes(needle)) return true
              return false
            }).map(epRow => epRow.id)
            before.episodes = matchedIds.map(eid => this.catalog.episode(id, eid)?.episode).filter(Boolean)
          } else {
            before.episodes = whole ? this.catalog.allEpisodes(row)
              : [...edits].map(eid => this.catalog.episode(id, eid)?.episode).filter(Boolean)
          }
          const voiceEpisodes = voiceModesOnly ? this.catalog.allEpisodes(row) : []
          const allEpisodesForRemoval = removingEpisode ? (whole ? before.episodes : this.catalog.allEpisodes(row)) : []
          return {
            row,
            before,
            order: this.catalog.cache.getOrder(row.id, row.episode_order),
            voiceEpisodes,
            allEpisodesForRemoval,
            imageChangeIds,
            priorEpisodeRevision,
          }
        }).immediate()
        if (snapshot.saved) return snapshot.saved
        const { row, before, order, imageChangeIds, priorEpisodeRevision } = snapshot
        const beforeEpisodeJson = (whole || imageFieldsOnly)
          ? new Map(before.episodes.map(episode => [episode.id, JSON.stringify(episode)]))
          : undefined
        const reapplyStyle = changes.some(change => change.target === 'project' && Object.entries(change.fields || {}).some(([field, value]) =>
          field === 'settings.stylePreset' || field.startsWith('settings.stylePreset.') ||
          field === 'settings' && value && typeof value === 'object' && Object.hasOwn(value, 'stylePreset')))
        const episodeStyleEdited = changes.some(change => change.target === 'episode' &&
          [...Object.keys(change.fields || {}), ...(change.unset || [])].some(field =>
            field === 'production' || field === 'production.stylePreset' || field.startsWith('production.stylePreset.')))
        if (reapplyStyle || episodeStyleEdited) this.builtinStyleVersions.delete(id)
        for (const episode of before.episodes) {
          restoreSavedPromptReferences(before, [episode])
          if (whole) await yieldToRequests()
        }
        let next: ScriptVideoProject
        try {
          if (isSingleEpisodeEdit) {
            const applied = applyScriptVideoChanges({ ...before, assets: [] }, changes)
            next = { ...applied, assets: before.assets }
          } else {
            next = applyScriptVideoChanges(before, changes)
          }
        } catch (error) {
          throw new ScriptVideoStoreError((error as Error).message, 409, 'CHANGE_CONFLICT')
        }
        for (const episode of next.episodes) if (!before.episodes.some(prior => prior.id === episode.id)) {
          const defaultRatio = normalizeScriptVideoAspectRatio(next.settings?.defaultVideoAspectRatio ?? before.settings?.defaultVideoAspectRatio)
          Object.assign(episode, { ...makeScriptVideoEpisode(), ...(defaultRatio ? { aspectRatio: defaultRatio } : {}), ...episode })
        }
        if (whole) await propagateSharedEdits(before, next, reapplyStyle)
        // Directory operations only need IDs, including when the new episode is inserted between unloaded ones.
        let nextOrder = order
        for (const change of changes) {
          if (change.target !== 'episode') continue
          if (change.order) {
            const known = new Set(nextOrder), listed = new Set(change.order)
            nextOrder = [...change.order.filter(id => known.has(id)), ...nextOrder.filter(id => !listed.has(id))]
          } else if (change.remove) nextOrder = nextOrder.filter(id => id !== change.id)
          else if (change.value && change.id && !nextOrder.includes(change.id)) nextOrder = [...nextOrder, change.id]
        }
        next.episodeId = ''
        const sanitizedInput = isSingleEpisodeEdit ? next : preserveServerAssetFields(next, before)
        next = await sanitizeProjectInBatches(sanitizedInput, before, true, imageChangeIds)
        if (voiceModesOnly) {
          // A persisted toggle only affects speakers that actually use the
          // fallback. With an uploaded recording there is no episode work.
          const changedVoices = changedVoiceAssetIds(before.assets, next.assets)
          const assetNameCache = new WeakMap<MentionAsset, string[]>()
          if (changedVoices.length) for (const episode of snapshot.voiceEpisodes) {
            const options = { model: episode.modelName, provider: episode.modelProvider,
              cast: episode.production?.characters, stylePreset: episode.production?.stylePreset || next.settings?.stylePreset, assetNameCache }
            let changed = false
            for (const card of episode.cards) {
              if (card.status === 'ready' && card.videoUrl) continue
              const voices = getScriptVideoVoiceInputs(card, next.assets, options)
              if (!changedVoices.some(id => voices.has(id))) continue
              card.version = (Number(card.version) || 0) + 1
              card.status = 'draft'
              changed = true
            }
            if (changed) next.episodes.push(episode)
            await yieldToRequests()
          }
        }
        next.episodeId = nextOrder.includes(before.episodeId) ? before.episodeId : nextOrder[0] || ''
        const removed = order.filter(eid => !nextOrder.includes(eid))
        if (removed.length) {
          const removedSet = new Set(removed)
          const removedEpisodes = snapshot.allEpisodesForRemoval.filter(ep => removedSet.has(ep.id))
          const remainingEpisodes = snapshot.allEpisodesForRemoval.filter(ep => !removedSet.has(ep.id))
          next.assets = cleanupScriptVideoAssetsForDeletedEpisodes(next.assets, removedEpisodes, remainingEpisodes)
        }
        const episodeNumberMap = new Map<number, number>()
        const editedEpisodeIds = new Set<string>()
        for (const afterEp of next.episodes) {
          const beforeEp = before.episodes.find(ep => ep.id === afterEp.id)
          if (beforeEp && typeof beforeEp.number === 'number' && typeof afterEp.number === 'number' && beforeEp.number !== afterEp.number) {
            episodeNumberMap.set(beforeEp.number, afterEp.number)
            editedEpisodeIds.add(afterEp.id)
          }
        }
        if (episodeNumberMap.size > 0) {
          const otherSummaryRows = db.prepare<[string], { id: string; summary: string }>(
            'SELECT id, summary FROM episodes WHERE project_id=?',
          ).all(id)
          const sharedByUntouched = new Set<number>()
          for (const epRow of otherSummaryRows) {
            if (editedEpisodeIds.has(epRow.id)) continue
            try {
              const summary = JSON.parse(epRow.summary)
              if (typeof summary?.number === 'number') sharedByUntouched.add(summary.number)
            } catch { /* ignore malformed summary */ }
          }
          for (const oldNum of [...episodeNumberMap.keys()]) {
            if (sharedByUntouched.has(oldNum)) episodeNumberMap.delete(oldNum)
          }
          if (episodeNumberMap.size > 0) {
            next.assets = next.assets.map((asset: any) => {
              let changed = false
              let sourceEpisodes = asset.sourceEpisodes
              if (Array.isArray(sourceEpisodes) && sourceEpisodes.some((n: number) => episodeNumberMap.has(n))) {
                sourceEpisodes = [...new Set<number>(sourceEpisodes.map((n: number) => episodeNumberMap.get(n) ?? n))].sort((a, b) => a - b)
                changed = true
              }
              let occurrences = asset.occurrences
              if (Array.isArray(occurrences) && occurrences.some((occ: any) => typeof occ?.episodeNumber === 'number' && episodeNumberMap.has(occ.episodeNumber))) {
                occurrences = occurrences.map((occ: any) => typeof occ?.episodeNumber === 'number' && episodeNumberMap.has(occ.episodeNumber)
                  ? { ...occ, episodeNumber: episodeNumberMap.get(occ.episodeNumber)! }
                  : occ)
                changed = true
              }
              return changed ? { ...asset, ...(sourceEpisodes !== undefined && { sourceEpisodes }), ...(occurrences !== undefined && { occurrences }) } : asset
            })
          }
        }
        const assetsChanged = next.assets !== before.assets && !isDeepStrictEqual(before.assets, next.assets)
        const saved = db.transaction(() => {
          const currentRow = this.projectRow(id)
          if (currentRow.version !== row.version) {
            const episodeStillFresh = Boolean(
              isSingleEpisodeEdit && singleEpisodeId &&
              currentRow.assets === row.assets &&
              currentRow.shared === row.shared &&
              currentRow.episode_order === row.episode_order &&
              this.catalog.episodeRaw(id, singleEpisodeId)?.episodeRevision === priorEpisodeRevision,
            )
            if (!episodeStillFresh) return
          }
          if ((lastWrite.get(id, client)?.sequence ?? 0) >= sequence) return result()
          assertChangedReferenceSources(next, before, nextOrder, eid => this.catalog.episode(id, eid)?.episode)
          this.assertEpisodeDeletionAllowed(id, removed)
          this.assertRemovalsAllowed(before, next.episodes)
          next.revision = currentRow.revision + 1
          this.catalog.putProject(next, nextOrder, currentRow, undefined, { assetsUnchanged: !assetsChanged })
          for (const eid of removed) this.catalog.deleteEpisode(id, eid)
          if (removed.length) this.assetExtractionJobs.deleteForEpisodes(id, removed)
          for (const episode of next.episodes) {
            if (beforeEpisodeJson && beforeEpisodeJson.get(episode.id) === JSON.stringify(episode)) continue
            this.catalog.putEpisode(id, episode)
          }
          if (assetsChanged) this.media.replaceProjectAssets(id, before.assets, next.assets)
          acknowledge.run(id, client, sequence)
          return result()
        }).immediate()
        if (!saved) continue
        if (assetsChanged) this.media.scheduleCleanup()
        return saved
      }
      throw new ScriptVideoStoreError('项目刚刚更新，请重试', 409, 'CONFLICT')
    }
    return singleEpisodeId ? this.exclusiveEpisode(id, singleEpisodeId, runApply) : this.exclusive(id, runApply)
  }
  async updateCharacterVoice(
    id: string, episodeId: string, assetId: string, session: string | null,
    field: 'voiceAudio' | 'voiceMode', expected: unknown, value: unknown,
  ): Promise<ScriptVideoProject> {
    return this.mutate(id, async (record) => {
      const project = record.project
      if (!project.episodes.some(episode => episode.id === episodeId)) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
      const index = project.assets.findIndex(asset => asset.id === assetId)
      const asset = project.assets[index]
      if (!asset || !isScriptVideoVoiceAssetKind(asset.kind))
        throw new ScriptVideoStoreError('请选择项目里的角色或生物资产')
      const current = asset[field] ?? null
      if (sameJson(current, value)) return { result: project, recordChanged: false }
      if (field === 'voiceAudio' && asset.voiceProfile && !sameJson(current, expected))
        throw new ScriptVideoStoreError('角色声音已更新，请刷新后重试', 409, 'CONFLICT')
      const next = { ...asset }
      if (value === null) delete next[field]
      else next[field] = value
      validateAsset(next)
      const assets = field === 'voiceAudio' && !asset.isCrowd
        ? setScriptVideoProfileAudio(project.assets, asset, value as ScriptVideoVoiceAudio | null)
        : project.assets.map((item, i) => i === index ? next : item)
      record.project = await sanitizeProjectInBatches({ ...project, assets }, project)
      return { result: record.project, documentChanged: true }
    })
  }
  confirmCharacterVoiceAge(projectId: string, assetId: string, ageStage: Exclude<ScriptVideoVoiceAgeStage, 'unknown'>) {
    return this.mutateAssets(projectId, assets => {
      const asset = assets.find(item => item.id === assetId && isScriptVideoVoiceAssetKind(item.kind))
      if (!asset) throw new ScriptVideoStoreError('角色或生物资产不存在', 404, 'NOT_FOUND')
      if (asset.confirmedVoiceAge === ageStage) return { result: { ageStage } }
      if (!asset.voiceProfile?.ageConflict?.includes(ageStage))
        throw new ScriptVideoStoreError('音色年龄选项已变化，请刷新后确认', 409, 'CONFLICT')
      if (asset.voiceAudio) throw new ScriptVideoStoreError('该造型已有参考音频，请先移除后确认年龄', 409, 'CONFLICT')
      return { assets: confirmScriptVideoVoiceAge(assets, asset, ageStage), result: { ageStage } }
    })
  }
  async saveCharacterVoiceDescription(
    projectId: string, assetId: string, description: ScriptVideoVoiceDescription,
  ): Promise<ScriptVideoVoiceDescription> {
    return this.mutateVoiceAssets(projectId, assets => {
      const index = assets.findIndex(asset => asset.id === assetId && isScriptVideoVoiceAssetKind(asset.kind))
      const asset = assets[index]
      if (!asset) throw new ScriptVideoStoreError('角色或生物资产不存在', 404, 'NOT_FOUND')
      const current: ScriptVideoVoiceDescription | undefined = asset.voiceDescription
      if (current && current.text === description.text && current.sourceLabel === description.sourceLabel) return { result: current }
      if (!description.text) return { result: description }
      const next = assets.slice()
      next[index] = { ...asset, voiceDescription: description }
      return { assets: next, result: description }
    })
  }
  // 仅供服务端音频、音色描述回填。回调不得修改原数组，版本冲突时会基于最新资产重算。
  mutateVoiceAssets<T>(id: string, apply: (assets: ScriptVideoProject['assets']) => {
    assets?: ScriptVideoProject['assets']; result: T
  }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let queue = this.voiceWrites.get(id)
      if (!queue) {
        this.voiceWrites.set(id, queue = [])
        setTimeout(() => void this.flushVoiceWrites(id), 180)
      }
      queue.push({ apply, resolve: value => resolve(value as T), reject })
    })
  }

  private async flushVoiceWrites(id: string) {
    const queue = this.voiceWrites.get(id)!
    while (queue.length) {
      const batch = queue.splice(0)
      try {
        await this.init
        const save = async (locked: boolean) => {
          const row = this.projectRow(id)
          const before = JSON.parse(row.assets) as ScriptVideoProject['assets']
          let assets = before
          const deliver = batch.map(item => {
            try {
              const next = item.apply(assets)
              if (next.assets) {
                for (const [index, asset] of next.assets.entries()) {
                  if (asset !== assets[index]) validateAsset(asset)
                }
                assets = next.assets
              }
              return () => item.resolve(next.result)
            } catch (error) {
              // 角色被删除或用户已换音，只拒绝这一条。
              return () => item.reject(error)
            }
          })
          const encoded = JSON.stringify(assets)
          if (encoded !== row.assets) {
            const updates = await this.changedVoiceEpisodes(row, before, assets)
            const commit = () => this.commitMediaAssets(row, before, assets, encoded, updates)
            if (locked) commit()
            else await this.exclusive(id, async () => commit())
          }
          for (const finish of deliver) finish()
        }
        // 耗时的分镜比对不占项目锁，让图片先保存。只在连续冲突后才串行重算，避免饿死。
        for (let attempt = 0; ; attempt++) {
          try {
            if (attempt < 2) await save(false)
            else await this.exclusive(id, () => save(true))
            break
          } catch (error) {
            if (!(error instanceof ScriptVideoStoreError) || error.code !== 'CONFLICT' || attempt >= 3) throw error
          }
        }
      } catch (error) {
        for (const item of batch) item.reject(error)
      }
    }
    this.voiceWrites.delete(id)
  }

  private async changedVoiceEpisodes(row: ProjectRow, before: ScriptVideoProject['assets'], assets: ScriptVideoProject['assets']) {
    const updates: ScriptVideoProject['episodes'] = []
    const ids = changedVoiceAssetIds(before, assets)
    if (!ids.length) return updates
    const changed = new Set(ids)
    const readBefore = createScriptVideoVoiceInputReader(before)
    const readAfter = createScriptVideoVoiceInputReader(assets)
    const style = JSON.parse(row.shared).settings?.stylePreset
    const names = assets.filter(a => changed.has(a.id)).flatMap(a =>
      [a.name, ...(a.aliases ?? [])].map((name: string) => name.trim()).filter(Boolean))
    let deadline = performance.now() + 12
    for (const episodeId of JSON.parse(row.episode_order) as string[]) {
      const episode = this.catalog.episode(row.id, episodeId)?.episode
      if (!episode) throw new ScriptVideoStoreError('分集刚刚更新，请重试', 409, 'CONFLICT')
      const options = { model: episode.modelName, provider: episode.modelProvider,
        cast: episode.production?.characters, stylePreset: episode.production?.stylePreset || style }
      let dirty = false
      for (const card of episode.cards) {
        if (performance.now() >= deadline) {
          await yieldToRequests()
          deadline = performance.now() + 12
        }
        if (card.status === 'ready' && card.videoUrl) continue
        // 原样提示词只从明示名称、音色和手选素材取声。编辑稿及旧格式保留完整解析。
        if (card.preservePromptFormat && !card.finalPromptEdit && !card.manuallyAdded &&
            !card.manualAssetIds?.some((id: string) => changed.has(id)) &&
            !names.some(name => card.prompt?.includes(name))) continue
        const previous = readBefore(card, options)
        const next = readAfter(card, options)
        if (!ids.some(id => previous.get(id) !== next.get(id))) continue
        card.version = (Number(card.version) || 0) + 1
        card.status = 'draft'
        dirty = true
      }
      if (dirty) updates.push(episode)
    }
    return updates
  }

  // 自定义分镜的绑定顺序由提示词和手动选择决定。图片到达只改变可用图片和缺图提示，
  // 不必重新匹配整剧的角色、场次和台词。其他分镜和旧数据沿用完整校验。
  private async updateBoundImages(row: ProjectRow, before: ScriptVideoProject['assets'],
    assets: ScriptVideoProject['assets'], changed: Set<string>, encoded: string) {
    const available = new Set<string>(assets.filter(a => a.image && a.kind !== 'audio').map(a => a.id))
    if ([...changed].some(id => !available.has(id))) return false
    type PlanIssue = NonNullable<ScriptVideoCard['assetPlan']>['issues'][number]
    const resolved = (issue: PlanIssue) => issue.code === 'ASSET_PLAN_MISSING' &&
      issue.usage === 'visual' && issue.candidateIds.length === 1 && changed.has(issue.candidateIds[0]!)
    const updates: ScriptVideoProject['episodes'] = []
    let deadline = performance.now() + 16
    for (const episodeId of JSON.parse(row.episode_order) as string[]) {
      if (performance.now() >= deadline) {
        await yieldToRequests()
        deadline = performance.now() + 16
      }
      const episode = this.catalog.episode(row.id, episodeId)?.episode
      if (!episode) return false
      let dirty = false
      for (const card of episode.cards as (ScriptVideoCard & { videoUrl?: string; videoVersions?: ScriptVideoVersion[] })[]) {
        const plan = card.assetPlan
        if (!card.preservePromptFormat || !plan || !episode.assetPlan) return false
        if (!scriptVideoReferencedAssetIds(card, assets).some(id => changed.has(id))) continue
        plan.imageAssetIds = plan.assetIds.filter(id => available.has(id))
        plan.issues = plan.issues.filter(issue => !resolved(issue))
        if (card.status === 'ready' && card.videoUrl && !card.videoVersions?.length) card.videoVersions = listScriptVideoVersions(card)
        card.version++
        card.status = 'draft'
        dirty = true
      }
      if (dirty) {
        episode.assetPlan.issues = episode.assetPlan.issues.filter((issue: PlanIssue) => !resolved(issue))
        updates.push(episode)
      }
    }
    this.commitMediaAssets(row, before, assets, encoded, updates)
    return true
  }

  private commitMediaAssets(row: ProjectRow, before: ScriptVideoProject['assets'], assets: ScriptVideoProject['assets'],
    encoded: string, updates: ScriptVideoProject['episodes']) {
    const db = this.catalog.db
    db.transaction(() => {
      const saved = db.prepare('UPDATE projects SET assets=?,revision=revision+1,version=version+1 WHERE id=? AND version=?')
        .run(encoded, row.id, row.version)
      if (!saved.changes) throw new ScriptVideoStoreError('项目刚刚更新，请重试', 409, 'CONFLICT')
      for (const episode of updates) this.catalog.putEpisode(row.id, episode)
      this.media.replaceProjectAssets(row.id, before, assets)
    }).immediate()
    const style = this.builtinStyleVersions.get(row.id)
    if (style?.storage === row.version) style.storage++
    this.media.scheduleCleanup()
  }

  // The image routes change job bookkeeping and image URLs only. Keep the same
  // project lock and storage-version check as ordinary edits. Never hold a SQLite
  // transaction while yielding to HTTP requests between affected episodes.
  mutateImageAssets<T>(id: string, update: (assets: ScriptVideoProject['assets']) => {
    assets: ScriptVideoProject['assets']; result: T
  }): Promise<T> {
    return this.exclusive(id, async () => {
      for (let attempt = 0; ; attempt++) {
        const snapshot = this.catalog.db.transaction(() => {
          const row = this.syncBuiltinStyles(this.projectRow(id))
          const before = JSON.parse(row.assets) as ScriptVideoProject['assets']
          const { assets, result } = update(before)
          const encoded = JSON.stringify(assets)
          if (encoded === row.assets) return { result }
          const imageChanges = new Set<string>()
          for (const [index, asset] of assets.entries()) {
            if (asset === before[index]) continue
            validateAsset(asset)
            if (asset.image !== before[index].image) imageChanges.add(asset.id)
          }
          if (imageChanges.size) return { result, assets, imageChanges, row, before, encoded }
          this.catalog.db.prepare('UPDATE projects SET assets=?,revision=revision+1,version=version+1 WHERE id=?').run(encoded, id)
          const style = this.builtinStyleVersions.get(id)
          if (style?.storage === row.version) style.storage++
          return { result }
        }).immediate()
        if (!snapshot.row) return snapshot.result
        const { row, before, assets, imageChanges, encoded } = snapshot
        try {
          if (await this.updateBoundImages(row, before, assets, imageChanges, encoded)) return snapshot.result
          const record = this.catalog.db.transaction(() => this.readRecord(id))()
          if (record.storageVersion !== row.version) throw new ScriptVideoStoreError('项目刚刚更新，请重试', 409, 'CONFLICT')
          record.project = await sanitizeProjectInBatches({ ...record.project, assets }, record.project, false, imageChanges)
          record.project.revision++
          this.writeRecord(record)
          return snapshot.result
        } catch (error) {
          if (!(error instanceof ScriptVideoStoreError) || error.code !== 'CONFLICT' || attempt >= 3) throw error
        }
      }
    })
  }
  mutateAssets<T>(id: string, update: (assets: ScriptVideoProject['assets'], project: ScriptVideoProject) => {
    assets?: ScriptVideoProject['assets']
    extractedSources?: readonly { episodeId?: string; episodeNumber?: number; script: string }[]
    onCommit?: () => boolean | void
    result: T
  }): Promise<T> {
    return this.mutate(id, async record => {
      const { assets, extractedSources, onCommit, result } = update(record.project.assets, record.project)
      const assetsChanged = !!assets && !isDeepStrictEqual(assets, record.project.assets)
      if (assetsChanged) record.project = await sanitizeProjectInBatches({ ...record.project, assets }, record.project)
      let extractionChanged = false
      if (extractedSources?.length) {
        const sourceByEpisodeId = new Map<string, string>()
        const sourceKeys = new Set<string>(), unnumberedDigests = new Set<string>()
        for (const source of extractedSources) {
          const digest = episodeAssetSourceDigest(source.script)
          if (source.episodeId) sourceByEpisodeId.set(source.episodeId, digest)
          else if (source.episodeNumber !== undefined) sourceKeys.add(`${source.episodeNumber}:${digest}`)
          else unnumberedDigests.add(digest)
        }
        const candidates = record.project.episodes.flatMap(episode => {
          const script = scriptVideoEpisodeAssetScript(episode)
          return script ? [{ episode, digest: episodeAssetSourceDigest(script) }] : []
        })
        const matchingCounts = new Map<string, number>()
        for (const { digest } of candidates) {
          if (unnumberedDigests.has(digest)) matchingCounts.set(digest, (matchingCounts.get(digest) ?? 0) + 1)
        }
        for (const { episode, digest } of candidates) {
          const matched = sourceByEpisodeId.get(episode.id) === digest ||
            sourceKeys.has(`${episode.number}:${digest}`) ||
            matchingCounts.get(digest) === 1
          if (episode.assetSourceDigest === digest || !matched) continue
          episode.assetSourceDigest = digest
          extractionChanged = true
        }
      }
      return assetsChanged || extractionChanged
        ? { result, documentChanged: true, onCommit }
        : { result, recordChanged: false, onCommit }
    })
  }
  /** Server-only mutation under the project or episode lock. Document changes bump revision;
   * pass recordChanged: false when a conditional mutation found nothing to write. */
  async mutate<T>(id: string, fn: MutateRecord<T>, episodeId?: string, includePrevious = false): Promise<T> {
    const run = async () => {
      const commit = (record: RecordFile, change: Mutation<T>) => {
        if (change.documentChanged) record.project.revision++
        if (change.documentChanged || change.recordChanged !== false) this.writeRecord(record, change.onCommit)
        else if (change.onCommit) this.catalog.db.transaction(() => { change.onCommit!() }).immediate()
        return change.result
      }
      // A reservation and an edit arriving in different server processes must
      // observe one another. Synchronous checks and writes share the SQLite writer.
      const state = this.catalog.db.transaction(() => {
        const record = this.readRecord(id, episodeId, true, includePrevious)
        const change = fn(record)
        if (change instanceof Promise) return { pending: change, record }
        return { result: commit(record, change) }
      }).immediate()
      // Legacy async callbacks run without a database transaction across await.
      // Their storageVersion check prevents a stale snapshot from being committed.
      if (state.pending) return commit(state.record, await state.pending)
      return state.result as T
    }
    return episodeId ? this.exclusiveEpisode(id, episodeId, run) : this.exclusive(id, run)
  }
  mutateEpisode<T>(id: string, episodeId: string, fn: MutateRecord<T>, includePrevious = false) {
    assertId(episodeId)
    return this.mutate(id, fn, episodeId, includePrevious)
  }

  async episodeSnapshot(id: string, episodeId: string, includePrevious = false) {
    await this.init
    assertId(episodeId)
    return this.catalog.db.transaction(() => this.readRecord(id, episodeId, false, includePrevious, true))()
  }

  async referenceFrameCatalogSnapshot(id: string, episodeId: string): Promise<ScriptVideoProject> {
    await this.init
    assertId(id)
    assertId(episodeId)
    return this.catalog.db.transaction(() => {
      const row = this.syncBuiltinStyles(this.projectRow(id))
      const project = buildReferenceFrameCatalogProject(this.catalog, row, episodeId, restoreSavedPromptReferences)
      if (!project) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
      return project
    })()
  }

  // sys_task has committed its exact input URLs before this synchronous callback.
  attachVideoTask(id: string, jobId: string, taskId: number) {
    const db = this.catalog.db
    db.transaction(() => {
      const result = db.prepare(`UPDATE jobs SET task_id=?,document=json_set(document,'$.taskId',?)
        WHERE project_id=? AND id=? AND action='video' AND task_id IS NULL`).run(taskId, taskId, id, jobId)
      if (!result.changes) return
      db.prepare('UPDATE projects SET version=version+1 WHERE id=?').run(id)
      this.media.releaseJob(jobId)
    }).immediate()
    this.media.scheduleCleanup()
  }

  async getVideoJob(projectId: string, taskId: number): Promise<ScriptVideoJob> {
    await this.init
    assertId(projectId)
    const row = this.catalog.db.prepare<[string, number], { document: string }>("SELECT document FROM jobs WHERE project_id=? AND task_id=? AND action='video'").get(projectId, taskId)
    if (!row) throw new ScriptVideoStoreError('任务不属于此项目', 404, 'NOT_FOUND')
    return JSON.parse(row.document)
  }
  async hasPendingVideoJobs(projectId: string) {
    await this.init
    assertId(projectId)
    return Boolean(this.catalog.db.prepare<[string]>(
      "SELECT 1 FROM jobs WHERE project_id=? AND action='video' AND task_id IS NOT NULL AND status IN ('queued','running') LIMIT 1",
    ).get(projectId))
  }
  async findVideoJobLocation(taskId: number): Promise<{ projectId: string; episodeId: string } | null> {
    await this.init
    if (!Number.isSafeInteger(taskId) || taskId <= 0) return null
    const row = this.catalog.db.prepare<[number], { project_id: string; episode_id: string }>(
      "SELECT project_id, episode_id FROM jobs WHERE action='video' AND task_id=? ORDER BY rowid DESC LIMIT 1",
    ).get(taskId)
    return row ? { projectId: row.project_id, episodeId: row.episode_id } : null
  }
  async listPendingVideoJobs(projectId: string, episodeId?: string, includeFailed = false) {
    await this.init
    assertId(projectId)
    if (episodeId && !this.catalog.db.prepare('SELECT 1 FROM episodes WHERE project_id=? AND id=?').get(projectId, episodeId))
      throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
    const failed = includeFailed ? `OR (jobs.status='failed'
      AND json_extract(jobs.document,'$.code') IN ('VIDEO_FAILED','SUBMISSION_UNKNOWN','DELIVERY_FAILED')
      AND json_extract(jobs.document,'$.cardId') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM jobs newer
        WHERE newer.project_id=jobs.project_id AND newer.episode_id=jobs.episode_id AND newer.action='video'
          AND newer.rowid>jobs.rowid AND json_extract(newer.document,'$.cardId')=json_extract(jobs.document,'$.cardId')))` : ''
    const sql = `SELECT document FROM jobs WHERE project_id=? AND action='video' AND task_id IS NOT NULL
      AND (status IN ('queued','running') ${failed})`
    const rows = this.catalog.db.prepare<unknown[], { document: string }>(sql + (episodeId ? ' AND episode_id=?' : '') + ' ORDER BY rowid')
      .all(...(episodeId ? [projectId, episodeId] : [projectId]))
    return rows.map(row => JSON.parse(row.document) as ScriptVideoJob & { taskId: number })
  }
  async listJobs(projectId: string, episodeId?: string, restore = false): Promise<ScriptVideoJob[]> {
    await this.init
    assertId(projectId)
    if (!this.catalog.db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId)) this.projectRow(projectId)
    if (restore) {
      assertId(episodeId)
      return this.catalog.restoreJobs(projectId, episodeId).map(publicScriptVideoJob)
    }
    return this.catalog.jobs(projectId, episodeId).map(publicScriptVideoJob)
  }
  async getJob(projectId: string, jobId: string) {
    await this.init
    assertId(projectId)
    assertId(jobId)
    const row = this.catalog.db.prepare<[string, string], { document: string }>('SELECT document FROM jobs WHERE project_id=? AND id=?').get(projectId, jobId)
    if (!row) throw new ScriptVideoStoreError('任务不存在', 404, 'NOT_FOUND')
    return publicScriptVideoJob(JSON.parse(row.document))
  }

  async cancelTextJob(projectId: string, jobId: string, session: string | null) {
    assertId(jobId)
    return this.mutate(projectId, record => {
      const job = record.jobs.find(item => item.id === jobId && item.action !== 'video')
      if (!job) throw new ScriptVideoStoreError('文字生成任务不存在', 404, 'NOT_FOUND')
      if (job.status !== 'queued' && job.status !== 'running') {
        return { result: publicScriptVideoJob(job), recordChanged: false }
      }
      job.status = 'canceled'
      job.code = 'CANCELED'
      job.updatedAt = new Date().toISOString()
      const savedCards = job.action === 'storyboard' ? (job.checkpoint?.cards?.length ?? 0) : 0
      if (savedCards > 0) {
        job.error = `生成已取消，已保存 ${savedCards} 段断点（可继续生成）`
        if (!job.progress || job.progress.completed < savedCards) {
          job.progress = {
            phase: job.progress?.phase ?? 'generating',
            completed: savedCards,
            total: job.progress?.total ?? 0,
            ...(job.progress?.batchSize !== undefined ? { batchSize: job.progress.batchSize } : {}),
          }
        }
      } else if (job.action === 'storyboard' && job.assetExtractionCheckpoint) {
        delete job.checkpoint
        job.error = '生成已取消，已保存断点（可继续生成）'
      } else {
        job.error = '生成已取消，现有内容已保留'
        delete job.checkpoint
      }
      return { result: publicScriptVideoJob(job) }
    })
  }

  async listStoryboardTemplates(): Promise<ScriptVideoStoryboardTemplate[]> {
    await this.init
    return this.catalog.listStoryboardTemplates()
  }

  async getStoryboardTemplate(templateId: string): Promise<ScriptVideoStoryboardTemplate | undefined> {
    await this.init
    assertId(templateId)
    return this.catalog.getStoryboardTemplate(templateId)
  }

  async createStoryboardTemplate(
    input: { name?: unknown; description?: unknown; content?: unknown },
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ): Promise<ScriptVideoStoryboardTemplate> {
    await this.init
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const description = typeof input.description === 'string' ? input.description.trim() : ''
    const content = typeof input.content === 'string' ? input.content.replace(/\r\n?/gu, '\n').trim() : ''
    if (!name || name.length > 80) throw new ScriptVideoStoreError('模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('模板提示词正文必填且不能超过 120000 字')
    if (this.catalog.countStoryboardTemplates() >= 50) throw new ScriptVideoStoreError('最多保存 50 套自定义分镜模板')
    const now = new Date().toISOString()
    const template: ScriptVideoStoryboardTemplate = {
      id: `tpl-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name,
      description,
      content,
      createdAt: now,
      updatedAt: now,
      ownerUsername: owner?.ownerUsername ?? null,
      ownerGroupId: owner?.ownerGroupId ?? null,
    }
    this.catalog.putStoryboardTemplate(template)
    return template
  }

  async updateStoryboardTemplate(
    templateId: string,
    patch: { name?: unknown; description?: unknown; content?: unknown },
  ): Promise<ScriptVideoStoryboardTemplate> {
    await this.init
    assertId(templateId)
    const existing = this.catalog.getStoryboardTemplate(templateId)
    if (!existing) throw new ScriptVideoStoreError('分镜模板不存在', 404, 'NOT_FOUND')
    const name = patch.name !== undefined
      ? (typeof patch.name === 'string' ? patch.name.trim() : '')
      : existing.name
    const description = patch.description !== undefined
      ? (typeof patch.description === 'string' ? patch.description.trim() : '')
      : existing.description
    const content = patch.content !== undefined
      ? (typeof patch.content === 'string' ? patch.content.replace(/\r\n?/gu, '\n').trim() : '')
      : existing.content
    if (!name || name.length > 80) throw new ScriptVideoStoreError('模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('模板提示词正文必填且不能超过 120000 字')
    const updated: ScriptVideoStoryboardTemplate = {
      ...existing,
      name,
      description,
      content,
      updatedAt: new Date().toISOString(),
    }
    this.catalog.putStoryboardTemplate(updated)
    return updated
  }

  async deleteStoryboardTemplate(templateId: string): Promise<void> {
    await this.init
    assertId(templateId)
    if (!this.catalog.deleteStoryboardTemplate(templateId)) {
      throw new ScriptVideoStoreError('分镜模板不存在', 404, 'NOT_FOUND')
    }
  }

  async listCombatTemplates(): Promise<ScriptVideoCombatTemplate[]> {
    await this.init
    return this.catalog.listCombatTemplates()
  }

  async getCombatTemplate(templateId: string): Promise<ScriptVideoCombatTemplate | undefined> {
    await this.init
    assertId(templateId)
    return this.catalog.getCombatTemplate(templateId)
  }

  async createCombatTemplate(
    input: { name?: unknown; description?: unknown; content?: unknown },
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ): Promise<ScriptVideoCombatTemplate> {
    await this.init
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const description = typeof input.description === 'string' ? input.description.trim() : ''
    const content = typeof input.content === 'string' ? input.content.replace(/\r\n?/gu, '\n').trim() : ''
    if (!name || name.length > 80) throw new ScriptVideoStoreError('打斗模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('打斗模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('打斗提示词正文必填且不能超过 120000 字')
    if (this.catalog.countCombatTemplates() >= 50) throw new ScriptVideoStoreError('最多保存 50 套自定义打斗模板')
    const now = new Date().toISOString()
    const template: ScriptVideoCombatTemplate = {
      id: `cbt-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name,
      description,
      content,
      createdAt: now,
      updatedAt: now,
      ownerUsername: owner?.ownerUsername ?? null,
      ownerGroupId: owner?.ownerGroupId ?? null,
    }
    this.catalog.putCombatTemplate(template)
    return template
  }

  async updateCombatTemplate(
    templateId: string,
    patch: { name?: unknown; description?: unknown; content?: unknown },
  ): Promise<ScriptVideoCombatTemplate> {
    await this.init
    assertId(templateId)
    const existing = this.catalog.getCombatTemplate(templateId)
    if (!existing) throw new ScriptVideoStoreError('打斗模板不存在', 404, 'NOT_FOUND')
    const name = patch.name !== undefined
      ? (typeof patch.name === 'string' ? patch.name.trim() : '')
      : existing.name
    const description = patch.description !== undefined
      ? (typeof patch.description === 'string' ? patch.description.trim() : '')
      : existing.description
    const content = patch.content !== undefined
      ? (typeof patch.content === 'string' ? patch.content.replace(/\r\n?/gu, '\n').trim() : '')
      : existing.content
    if (!name || name.length > 80) throw new ScriptVideoStoreError('打斗模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('打斗模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('打斗提示词正文必填且不能超过 120000 字')
    const updated: ScriptVideoCombatTemplate = {
      ...existing,
      name,
      description,
      content,
      updatedAt: new Date().toISOString(),
    }
    this.catalog.putCombatTemplate(updated)
    return updated
  }

  async deleteCombatTemplate(templateId: string): Promise<void> {
    await this.init
    assertId(templateId)
    if (!this.catalog.deleteCombatTemplate(templateId)) {
      throw new ScriptVideoStoreError('打斗模板不存在', 404, 'NOT_FOUND')
    }
  }

  async listAssetExtractionTemplates(): Promise<ScriptVideoAssetExtractionTemplate[]> {
    await this.init
    return this.catalog.listAssetExtractionTemplates()
  }

  async getAssetExtractionTemplate(templateId: string): Promise<ScriptVideoAssetExtractionTemplate | undefined> {
    await this.init
    assertId(templateId)
    return this.catalog.getAssetExtractionTemplate(templateId)
  }

  async createAssetExtractionTemplate(
    input: { name?: unknown; description?: unknown; content?: unknown },
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ): Promise<ScriptVideoAssetExtractionTemplate> {
    await this.init
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const description = typeof input.description === 'string' ? input.description.trim() : ''
    const content = typeof input.content === 'string' ? input.content.replace(/\r\n?/gu, '\n').trim() : ''
    if (!name || name.length > 80) throw new ScriptVideoStoreError('资产提取模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('资产提取模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('资产提取提示词正文必填且不能超过 120000 字')
    if (this.catalog.countAssetExtractionTemplates() >= 50) throw new ScriptVideoStoreError('最多保存 50 套自定义资产提取模板')
    const now = new Date().toISOString()
    const template: ScriptVideoAssetExtractionTemplate = {
      id: `aet-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name,
      description,
      content,
      createdAt: now,
      updatedAt: now,
      ownerUsername: owner?.ownerUsername ?? null,
      ownerGroupId: owner?.ownerGroupId ?? null,
    }
    this.catalog.putAssetExtractionTemplate(template)
    return template
  }

  async updateAssetExtractionTemplate(
    templateId: string,
    patch: { name?: unknown; description?: unknown; content?: unknown },
  ): Promise<ScriptVideoAssetExtractionTemplate> {
    await this.init
    assertId(templateId)
    const existing = this.catalog.getAssetExtractionTemplate(templateId)
    if (!existing) throw new ScriptVideoStoreError('资产提取模板不存在', 404, 'NOT_FOUND')
    const name = patch.name !== undefined
      ? (typeof patch.name === 'string' ? patch.name.trim() : '')
      : existing.name
    const description = patch.description !== undefined
      ? (typeof patch.description === 'string' ? patch.description.trim() : '')
      : existing.description
    const content = patch.content !== undefined
      ? (typeof patch.content === 'string' ? patch.content.replace(/\r\n?/gu, '\n').trim() : '')
      : existing.content
    if (!name || name.length > 80) throw new ScriptVideoStoreError('资产提取模板名称必填且不能超过 80 字')
    if (description.length > 300) throw new ScriptVideoStoreError('资产提取模板简介不能超过 300 字')
    if (!content || content.length > 120_000) throw new ScriptVideoStoreError('资产提取提示词正文必填且不能超过 120000 字')
    const updated: ScriptVideoAssetExtractionTemplate = {
      ...existing,
      name,
      description,
      content,
      updatedAt: new Date().toISOString(),
    }
    this.catalog.putAssetExtractionTemplate(updated)
    return updated
  }

  async deleteAssetExtractionTemplate(templateId: string): Promise<void> {
    await this.init
    assertId(templateId)
    if (!this.catalog.deleteAssetExtractionTemplate(templateId)) {
      throw new ScriptVideoStoreError('资产提取模板不存在', 404, 'NOT_FOUND')
    }
  }

  /** 只读任务看板快照：汇总项目/分集基础信息、进行中与近期分镜/视频作业、提取资产作业与视频排队队列。 */
  async readActiveTasksSnapshot(sinceIso: string) {
    await this.init
    const db = this.catalog.db
    const projectRows = db.prepare<[], {
      id: string
      title: string
      assets: string
      owner_username: string | null
      owner_group_id: string | null
    }>('SELECT id, title, assets, owner_username, owner_group_id FROM projects').all()

    const episodeRows = db.prepare<[], {
      project_id: string
      id: string
      document: string
    }>('SELECT project_id, id, document FROM episodes').all()

    const jobRows = db.prepare<[string], {
      project_id: string
      id: string
      episode_id: string
      action: string
      status: string
      task_id: number | null
      document: string
    }>(
      `SELECT project_id, id, episode_id, action, status, task_id, document
       FROM jobs
       WHERE status IN ('queued', 'running') OR json_extract(document, '$.updatedAt') >= ?`,
    ).all(sinceIso)

    const sinceMs = Date.parse(sinceIso) || 0
    const nowMs = Date.now()
    const extractionRows = db.prepare<[number], {
      project_id: string
      scope_key: string
      id: string
      status: string
      completed: number
      total: number
      stage: string | null
      added: number | null
      reused: number | null
      error: string | null
      episode_ids: string | null
      lease_until: number | null
      updated_at: number
    }>(
      `SELECT project_id, scope_key, id, status, completed, total, stage, added, reused, error, episode_ids, lease_until, updated_at
       FROM asset_extraction_jobs
       WHERE status = 'running' OR updated_at >= ?`,
    ).all(sinceMs)

    return {
      nowMs,
      projects: projectRows,
      episodes: episodeRows,
      jobs: jobRows,
      extractions: extractionRows,
      queuedCards: this.queue.listAll(),
    }
  }
}
