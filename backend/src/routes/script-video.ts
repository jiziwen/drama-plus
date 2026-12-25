import { registerScriptVideoQueueRoutes } from './script-video-queue.js'
import { registerScriptVideoSceneBatchRoutes } from './script-video-batch-handler.js'
import { createSceneBatchCoordinator } from '../services/script-video-scene-batch.js'
import {
  AUTO_BLOCKING_FRAME_ID,
  resolveAutoBlockingFrameInstruction,
  selectNonBlackPanoramicTailTimestamp,
} from '../utils/video-blocking-frame.js'
import { areCardsSameSceneContinuation } from '../services/script-video-tail-blocking.js'
import { registerScriptVideoProjectExportRoutes } from './script-video-project-export.js'
import { registerScriptVideoPackImportRoutes } from './script-video-pack-import.js'
import {
  buildScriptVideoExtractionExistingAssets,
  mergeProjectAssets,
  registerScriptVideoAssetExtractionRoutes,
} from './script-video-asset-extraction.js'
import { extractScriptVideoAssets } from '../services/script-video-asset-extraction.js'
import { episodeAssetSourceDigest, scriptVideoAssetBelongsToEpisode, scriptVideoEpisodeAssetScript, scriptVideoEpisodeAssetsReady } from '../services/script-video-episode-assets.js'
import { hasScriptVideoStoryboard } from '../services/script-video-episode-progress.js'
import { onVideoTaskSettled } from '../services/video-task-events.js'
import { createScriptVideoAssetImages } from './script-video-asset-images.js'
import { registerScriptVideoVoiceGenerationRoutes } from './script-video-voice-generation.js'
import { registerScriptVideoCrossProjectImageRoutes } from './script-video-cross-project-images.js'
import { listCrossProjectAudio } from '../services/script-video-cross-project-audio.js'
import { ProjectPlaybackMeter } from '../services/script-video-playback-duration.js'
import { listGalleryHomeMediaByScriptProject, resolveGalleryDramaForScriptProject, softDeleteGalleryForScriptProject } from './asset-gallery.js'
import { Hono } from 'hono'
import { randomUUID, createHash } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { scriptVideoCharacterName, scriptVideoCharacterBase } from '../services/script-video-asset-identity.js'
import { isAicostHost } from '../agents/openai-model.js'
import { db, schema } from '../db/index.js'
import { success, created } from '../utils/response.js'
import {
  ScriptVideoStore,
  getDefaultScriptVideoStore,
  ScriptVideoStoreError,
  OUTLINE_DURATION_POLICY,
  assertOutlineDurationPolicy,
  hasResumableStoryboardCheckpoint,
  publicScriptVideoJob,
  scriptVideoSession,
  scriptVideoReferencedAssetIds,
  scriptVideoVisualAssetInput,
  refreshScriptVideoAssetPlan,
  type ScriptVideoJob,
  type ScriptVideoProject,
} from '../services/script-video-store.js'
import { cancelDispatchedVideoTask, cancelUnsubmittedVideoTask, recoverVideoTask } from '../services/generation.js'
import { canAccessAiConfigRow, getActiveConfig, getConfigById, getGlobalDefaultModel, getTextProviderBaseUrl } from '../services/ai.js'
import { resolveScriptVideoTextSelection } from '../services/script-video-text-selection.js'
import { getVideoPromptMode } from '../services/app-settings.js'
import { isVideoPromptMode, type ScriptVideoPromptMode } from '../services/video-prompt-mode.js'
import { requireJimengPrivateAccess } from './jimeng.js'
import { denyUpdreamAccess, hasUpdreamAccess } from './updream-config.js'
import { readUpdreamApiKey } from '../services/updream-config.js'
import { hasLoopbackAccess, hasPrivateGatewayAccess, trustedSiteUser } from '../utils/private-access.js'
import { withApiCallContext } from '../services/api-call-log.js'
import {
  AccessControlError,
  canAccessResource,
  canListResource,
  resolveAccessContext,
  resolveCreateOwner,
} from '../services/user-access.js'
import {
  startScriptVideoGeneration,
  getScriptVideoGeneration,
  getScriptVideoSubmissionPrompt,
  prepareScriptVideoArchiveImages,
  prepareScriptVideoDeliveryReferences,
  scriptVideoOpeningImage,
  ScriptVideoGenerationValidationError,
  previewScriptVideoPrompt,
  scriptVideoMissingVoicesMessage,
  type ScriptVideoGenerationInput,
  type ScriptVideoGenerationStatus,
} from '../services/script-video-generation.js'
import { getScriptVideoMissingVoices, getScriptVideoVoiceInputs } from '../services/script-video-delivery.js'
import { resolveScriptVideoCardDuration, scriptVideoCapabilities, scriptVideoDurationOverride, scriptVideoModelDuration } from '../services/script-video-capabilities.js'
import { resolveScriptVideoResolution, scriptVideoModelResolutions } from '../services/script-video-resolution.js'
import { resolveScriptVideoAspectRatio, scriptVideoModelAspectRatios } from '../services/script-video-aspect-ratio.js'
import { isSeedance25Model } from '../services/seedance-models.js'
import { assertScriptVideoFormal, getScriptVideoContentWarnings, ScriptVideoAIError, type ScriptVideoCard, type ScriptVideoInput } from '../services/script-video-types.js'
import { scriptVideoAssetBindingIssues } from '../services/script-video-asset-bindings.js'
import { planScriptVideoEpisodeAssets } from '../services/script-video-asset-plan.js'
import { annotateScriptVideoAssets } from '../services/script-video-mentions.js'
import { hasScriptVideoPromptBody, isScriptVideoCustomStyleId, isScriptVideoStylePreset, scriptVideoPromptStylePrefix, type ScriptVideoStylePreset } from '../services/script-video-style.js'
import { getCurrentScriptVideoStylePresets } from '../services/script-video-style-source.js'
import { stylePresetSeeds } from '../db/sqlite-schema.js'
import {
  customStoryboardTemplateId,
  DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE,
  isCustomScriptVideoStoryboardMode,
  isScriptVideoStoryboardMode,
  type ScriptVideoStoryboardMode,
  type ScriptVideoStoryboardTemplate,
} from '../services/script-video-storyboard-mode.js'
import {
  customCombatTemplateId,
  DEFAULT_SCRIPT_VIDEO_COMBAT_MODE,
  isScriptVideoCombatMode,
  type ScriptVideoCombatMode,
  type ScriptVideoCombatTemplate,
} from '../services/script-video-combat-mode.js'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  isScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionMode,
} from '../services/script-video-asset-extraction-mode.js'
import { legacyScriptVideoInnerOs } from '../services/script-video-inner-os.js'
import {
  buildNextEpisodeTailBlockingHint,
  extractScriptFirstSceneName,
  resolveCardSceneSpan,
} from '../services/script-video-tail-blocking.js'
import {
  generateScriptVideoOutline,
  generateScriptVideoCards,
  reviseScriptVideoCard,
} from '../services/script-video-ai.js'
import { getScriptVideoContinuationScene } from '../services/script-video-scene-boundary.js'
import { manualScriptVideoContinuationSource, previousScriptVideoCard, previousScriptVideoEpisode, previousScriptVideoRender } from '../services/script-video-predecessor.js'
import { fallbackScriptVideoLightingRange, planScriptVideoLighting, prepareScriptVideoLighting, reviewScriptVideoLighting, selectedScriptVideoRenders, type RenderLightingRange } from '../services/script-video-lighting.js'
import { extractVideoReferenceFrame } from '../utils/video-reference-frame.js'
import { scriptVideoReferenceSourceUrl, validScriptVideoFrameId, validScriptVideoFrameTime, validScriptVideoReferenceCardId, type ScriptVideoReferenceFrameRow, type ScriptVideoReferenceFrames } from '../services/script-video-reference-settings.js'
import { safeTaskError } from '../services/video-download.js'
import { holdVideoCliSubmission } from '../services/video-cli-tasks.js'
import { resolveVideoCliAccountId } from '../services/video-cli-accounts.js'
import { getScriptVideoMerge, mergeScriptVideoClips } from '../services/ffmpeg-merge.js'
import { resolveStoredVideo } from '../utils/video-poster.js'
import { logTaskWarn } from '../utils/task-logger.js'
import { latestScriptVideoTaskUrls, listScriptVideoVersions, officialScriptVideoUrl, selectScriptVideoPlayback, type ScriptVideoVersion } from '../services/script-video-versions.js'

type Action = 'outline' | 'storyboard' | 'revisions'
const SESSION_HEADER = 'X-Script-Video-Session'
const safeError = (error: unknown) =>
  error instanceof ScriptVideoStoreError
    ? error
    : new ScriptVideoStoreError('任务执行失败，请检查配置并重试', 500, 'FAILED')
function respondError(c: any, error: unknown) {
  if (error instanceof AccessControlError) {
    return c.json({ code: error.status, message: error.message, errorCode: error.code }, error.status)
  }
  const e = safeError(error)
  if ((error as any)?.constructor?.name === 'ScriptVideoAIError') {
    const source = error as any
    return c.json(
      {
        code: source.status || 422,
        message: source.message,
        errorCode: source.code,
        issues: source.issues,
      },
      source.status || 422,
    )
  }
  return c.json(
    { code: e.status, message: e.message, errorCode: e.code },
    e.status,
  )
}
function episodeOf(project: ScriptVideoProject, episodeId: string) {
  const episode = project.episodes.find((item) => item.id === episodeId)
  if (!episode) throw new ScriptVideoStoreError('分集不存在', 404, 'NOT_FOUND')
  return episode
}
function deliveryEpisodeAssetIds(project: ScriptVideoProject, episode: ScriptVideoProject['episodes'][number]): string[] | undefined {
  const planned = episode.assetPlan?.assetIds ?? episode.allowedAssetIds
  if (planned) return [...planned]
  const hasEpisodeTags = project.assets.some(asset => Array.isArray(asset.sourceEpisodes) && asset.sourceEpisodes.length > 0)
  if (!hasEpisodeTags) return undefined
  const cardIds = new Set((episode.cards ?? []).flatMap((card: any) => [...(card.assetIds ?? []), ...(card.manualAssetIds ?? []), ...(card.manualReferenceAssetIds ?? [])]))
  return project.assets
    .filter(asset => cardIds.has(asset.id) || asset.sourceEpisodes?.includes(episode.number))
    .map(asset => asset.id)
}

function episodeVideoResolution(project: ScriptVideoProject, episode: {
  modelProvider?: string | null; modelName?: string | null; resolution?: string; videoResolutions?: Record<string, string>
}, options: { cardId?: string; model?: string; provider?: string } = {}) {
  return resolveScriptVideoResolution({
    override: options.cardId ? episode.videoResolutions?.[options.cardId] : undefined,
    projectDefault: project.settings?.defaultVideoResolution,
    legacy: episode.resolution,
    supported: scriptVideoModelResolutions(options.provider ?? episode.modelProvider, options.model ?? episode.modelName),
  })
}
function episodeVideoAspectRatio(project: ScriptVideoProject, episode: {
  modelProvider?: string | null; modelName?: string | null; aspectRatio?: string; aspectRatioOverride?: string
}, options: { model?: string; provider?: string } = {}) {
  return resolveScriptVideoAspectRatio({
    override: episode.aspectRatioOverride,
    projectDefault: project.settings?.defaultVideoAspectRatio,
    legacy: episode.aspectRatio,
    supported: scriptVideoModelAspectRatios(options.provider ?? episode.modelProvider, options.model ?? episode.modelName),
  })
}
function readVideoPromptMode(value: unknown) {
  if (value === undefined || isVideoPromptMode(value)) return value
  throw new ScriptVideoStoreError('请选择有效的视频提示词入参模式')
}
function projectVideoPromptMode(project: ScriptVideoProject, requested?: ScriptVideoPromptMode) {
  return requested ?? (isVideoPromptMode(project.settings?.videoPromptMode) ? project.settings.videoPromptMode : undefined)
}
function digest(
  project: ScriptVideoProject,
  episodeId: string,
  action: Action | 'video',
  cardId?: string,
  video?: Pick<ScriptVideoJob, 'videoDigestVersion' | 'videoModel' | 'videoProvider' | 'videoPromptMode' | 'videoIgnoresPredecessor'>,
  legacyText = false,
) {
  const ep = episodeOf(project, episodeId)
  const perCard = action === 'revisions' || action === 'video'
  const cardIndex =
    perCard
      ? ep.cards.findIndex((item: any) => item.id === cardId)
      : -1
  const card = cardIndex >= 0 ? ep.cards[cardIndex] : undefined
  const previousCard = cardIndex > 0 ? ep.cards[cardIndex - 1]
    : (video?.videoDigestVersion ?? 0) >= 9 && cardId ? previousScriptVideoCard(project, episodeId, cardId)?.card : undefined
  if (perCard && !card)
    throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
  // Downloading a result changes the display state, not the inputs to this submission.
  const digestVersion = video?.videoDigestVersion ?? 0
  const scopedVoices = digestVersion >= 3
  // Retain the original default for renders submitted before the new opt-in default.
  const legacyVoiceMode = digestVersion === 4 || digestVersion === 7 ? 'model' : 'reference'
  const voiceAssets = scopedVoices && digestVersion < 8 ? project.assets.map(asset =>
    (asset.kind === 'character' || asset.kind === 'creature') && asset.voiceMode === undefined ? { ...asset, voiceMode: legacyVoiceMode } : asset,
  ) : project.assets
  const legacyVideoPrompt = (prompt: string) => {
    const style = ep.production?.stylePreset || project.settings?.stylePreset
    // Existing render digests used the former OS spelling. Keep that hash
    // representation while display and submission retain the short marker.
    return legacyScriptVideoInnerOs(prompt, {
      protectedPrefix: style && scriptVideoPromptStylePrefix(style),
      speakers: [...project.assets.filter(asset => asset.kind === 'character' || asset.kind === 'creature').map(asset => asset.name),
        ...(ep.production?.characters?.map((role: { name: string }) => role.name) ?? [])],
      referenceAudioNames: project.assets.filter(asset => asset.kind === 'audio').map(asset => asset.name),
    })
  }
  const videoInput = (value: typeof card, predecessor = false) => {
    if (!value) return value
    const { status: _status, videoUrl: _videoUrl, videoVersions: _videoVersions, referenceFrameSettings: _nextFrames, ...fields } = value
    // A predecessor's voice-only revision does not change the tail frame that
    // was selected for this submission. Its actual shot fields still matter.
    if (scopedVoices && predecessor) delete fields.version
    if (action === 'video' && digestVersion <= 10 && typeof fields.prompt === 'string') {
      fields.prompt = legacyVideoPrompt(fields.prompt)
    }
    return fields
  }
  if (digestVersion >= 6) {
    // The submission already owns its provider/model settings. A subsequent
    // picker change or an unrelated edit must not send this render to history.
    const stylePreset = ep.production?.stylePreset || project.settings?.stylePreset
    const cast = ep.production?.characters?.map(({ name }: { name: string }) => ({ name }))
    const voiceInputs = getScriptVideoVoiceInputs(card, voiceAssets, {
      model: video?.videoModel, provider: video?.videoProvider, promptMode: video?.videoPromptMode, cast, stylePreset,
    }, digestVersion >= 10)
    const assetIds = new Set([...scriptVideoReferencedAssetIds(card, project.assets), ...voiceInputs.keys()])
    const assets = project.assets.filter(asset => assetIds.has(asset.id))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(asset => [scriptVideoVisualAssetInput(asset), voiceInputs.get(asset.id)])
    const predecessor = !video?.videoIgnoresPredecessor && previousCard && getScriptVideoContinuationScene(previousCard, card, project.assets)
      ? videoInput(previousCard, true)
      : undefined
    // Keep the confirmation value used by existing video digests. Changes to
    // the editable draft do not change the saved source or the render inputs.
    const snapshot = { card: videoInput(card), predecessor, assets, cast, stylePreset,
      confirmedScript: ep.confirmedScript, confirmed: true, outlineConfirmed: ep.outlineConfirmed }
    return createHash('sha256').update(JSON.stringify(snapshot, (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
        : value,
    )).digest('hex')
  }
  let assets = project.assets
  if (scopedVoices) {
    const model = video?.videoModel ?? ep.modelName
    const voiceInputs = getScriptVideoVoiceInputs(card, voiceAssets, {
      model, provider: model === ep.modelName ? ep.modelProvider : undefined,
      cast: ep.production?.characters, stylePreset: ep.production?.stylePreset || project.settings?.stylePreset,
    }, false)
    assets = project.assets.map(({ voiceAudio, voiceMode, ...asset }) => {
      const input = voiceInputs.get(asset.id)
      if (input === 'model' || input === 'reference') {
        return digestVersion >= 4 ? { ...asset, voiceMode: input } : asset
      }
      return input ? { ...asset, voiceAudio: input } : asset
    })
  }
  const textInput = action !== 'video' && !video && !legacyText
  if (textInput) {
    assets = action === 'storyboard'
      ? storyboardTextDigestAssets(project, ep)
      : assets.map(asset => ({ id: asset.id, name: asset.name, kind: asset.kind,
          ...(asset.assetIdentity && { assetIdentity: asset.assetIdentity }),
          ...(asset.aliases?.length && { aliases: asset.aliases }),
          ...(asset.occurrences?.length && { occurrences: asset.occurrences }),
          ...(asset.kind === 'character' && { nameInScript: scriptVideoCharacterName(asset), base: scriptVideoCharacterBase(asset),
            hasVoiceReference: !!asset.voiceAudio?.url }),
          ...(asset.kind === 'creature' && { hasVoiceReference: !!asset.voiceAudio?.url }) }))
  }
  const selectedCards = perCard ? [previousCard, card] : ep.cards
  const digestCards = action === 'video' ? [videoInput(previousCard, true), videoInput(card)]
    : textInput ? selectedCards.map(textDigestCard) : selectedCards.map((card: any) => {
      if (!card) return card
      const { videoVersions, referenceFrameSettings, ...fields } = card
      // Version-zero video jobs used the revisions-shaped snapshot. Ordinary
      // text jobs keep their authored short OS spelling in their own digests.
      if (video && digestVersion <= 8 && typeof fields.prompt === 'string') fields.prompt = legacyVideoPrompt(fields.prompt)
      return fields
    })
  const input = {
    title: project.title,
    assets,
    script: ep.script,
    confirmedScript: ep.confirmedScript,
    confirmed: ep.confirmed,
    outlineConfirmed: ep.outlineConfirmed,
    outlineDurationPolicy: ep.outlineDurationPolicy,
    ...(action === 'storyboard' && { allowedAssetIds: ep.allowedAssetIds, assetSourceDigest: ep.assetSourceDigest }),
    characterAppearanceNotes: ep.characterAppearanceNotes,
    production: ep.production,
    cards: digestCards,
    settings: action === 'storyboard' ? storyboardDigestSettings(project.settings) : project.settings,
    textConfigId: ep.textConfigId,
    textModel: ep.textModel,
    modelKey: ep.modelKey,
    modelConfigId: ep.modelConfigId,
    modelName: ep.modelName,
    aspectRatio: ep.aspectRatio,
    resolution: ep.resolution,
  }
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}
function storyboardTextDigestAssets(project: ScriptVideoProject, ep: ScriptVideoProject['episodes'][number]) {
  const allowed = ep.allowedAssetIds?.length ? new Set<string>(ep.allowedAssetIds) : undefined
  const scopedAssets = project.assets.filter(asset => allowed?.has(asset.id) || scriptVideoAssetBelongsToEpisode(asset, ep.number))
  return scopedAssets.map(asset => {
    const occurrences = asset.occurrences?.length
      ? asset.occurrences.filter((item: { episodeNumber?: number }) => item.episodeNumber === undefined || item.episodeNumber === ep.number)
      : asset.occurrences
    return { id: asset.id, name: asset.name, kind: asset.kind,
      ...(asset.assetIdentity && { assetIdentity: asset.assetIdentity }),
      ...(asset.aliases?.length && { aliases: asset.aliases }),
      ...(occurrences?.length && { occurrences }),
      ...(asset.kind === 'character' && { nameInScript: scriptVideoCharacterName(asset), base: scriptVideoCharacterBase(asset),
        hasVoiceReference: !!asset.voiceAudio?.url }),
      ...(asset.kind === 'creature' && { hasVoiceReference: !!asset.voiceAudio?.url }) }
  })
}
function textDigestCard(card: any) {
  if (!card) return card
  const { status, version, videoUrl, videoVersions, referenceFrameSettings, ...input } = card
  return input
}
function storyboardDigestSettings(settings: Record<string, any> | undefined) {
  if (!settings) return undefined
  const {
    textSelection: _textSelection,
    storyboardMode: _storyboardMode,
    defaultVideoResolution: _defaultVideoResolution,
    defaultVideoAspectRatio: _defaultVideoAspectRatio,
    videoPromptMode: _videoPromptMode,
    jimengDraftOnly: _jimengDraftOnly,
    customStylePresets: _customStylePresets,
    combatEnabled: _combatEnabled,
    combatMode: _combatMode,
    assetExtractionMode: _assetExtractionMode,
    systemPrompt,
    ...rest
  } = settings
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) normalized[key] = value
  }
  if (typeof systemPrompt === 'string' && systemPrompt.trim()) normalized.systemPrompt = systemPrompt.trim()
  return Object.keys(normalized).length ? normalized : undefined
}
const STORYBOARD_RESUME_PART_LABELS = [
  ['script', '本集剧本'],
  ['assets', '本集素材'],
  ['storyboardMode', '分镜模式'],
  ['customTemplate', '自定义分镜模板'],
  ['textModel', '文字模型'],
  ['style', '画面风格'],
  ['combat', '高燃打斗设置'],
  ['systemPrompt', '附加说明'],
  ['appearance', '人物造型设置'],
  ['outline', '分镜草稿或大纲'],
  ['videoSpecs', '视频模型或画幅规格'],
  ['textConfigs', '文字模型服务配置'],
  ['projectSettings', '项目设置'],
] as const
function shortHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}
/** Bind a checkpoint to the exact project snapshot and effective text options.
 * A change to any active text configuration invalidates reuse conservatively.
 * API keys only contribute through the final digest and are never stored. */
function storyboardResumeSnapshot(
  project: ScriptVideoProject,
  episodeId: string,
  body: any,
  mode: ScriptVideoStoryboardMode,
  customTemplate?: Pick<ScriptVideoStoryboardTemplate, 'id' | 'content'>,
  customCombatTemplate?: Pick<ScriptVideoCombatTemplate, 'id' | 'content'>,
): {
  key: string
  parts: Record<string, string>
} {
  const ep = episodeOf(project, episodeId)
  const configs = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.serviceType, 'text')).all()
    .filter(row => canAccessAiConfigRow(row))
    .sort((a, b) => a.id - b.id)
  const effectiveRequestedText = resolveScriptVideoTextSelection({
    configId: body.configId ?? ep.textConfigId,
    model: body.model ?? ep.textModel,
  })
  const requestedConfigId = effectiveRequestedText.configId
  const requestedModel = effectiveRequestedText.model
  const defaultText = requestedConfigId === undefined && requestedModel === undefined
    ? getGlobalDefaultModel('text')
    : null
  const rawSystemPrompt = body.systemPrompt ?? project.settings?.systemPrompt
  const effectiveSystemPrompt = typeof rawSystemPrompt === 'string' && rawSystemPrompt.trim() ? rawSystemPrompt.trim() : undefined
  const effectiveCombat = (body.combatEnabled ?? project.settings?.combatEnabled) !== false
  const rawCombatMode = body.combatMode ?? project.settings?.combatMode
  const effectiveCombatMode: ScriptVideoCombatMode = isScriptVideoCombatMode(rawCombatMode)
    ? rawCombatMode
    : DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
  const textOptions = {
    configId: requestedConfigId ?? defaultText?.configId,
    model: requestedModel ?? defaultText?.model,
    systemPrompt: effectiveSystemPrompt,
    combatEnabled: effectiveCombat,
    ...(effectiveCombat && effectiveCombatMode !== DEFAULT_SCRIPT_VIDEO_COMBAT_MODE ? { combatMode: effectiveCombatMode } : {}),
    ...(effectiveCombat && customCombatTemplate ? { customCombatTemplateContent: customCombatTemplate.content } : {}),
    autoSelectCharacterBases: body.autoSelectCharacterBases ?? project.settings?.autoSelectCharacterBases,
    storyboardMode: mode,
    ...(customTemplate ? { customTemplateContent: customTemplate.content } : {}),
    configs,
  }
  const key = createHash('sha256').update(JSON.stringify({
    schema: 'script-video-direct-storyboard-v1',
    projectDigest: digest(project, episodeId, 'storyboard'),
    textOptions,
  })).digest('hex')
  const normalizedSettings = storyboardDigestSettings(project.settings)
  const { stylePreset, systemPrompt, autoSelectCharacterBases, ...otherSettings } = normalizedSettings ?? {}
  const parts: Record<string, string> = {
    script: shortHash({ script: ep.script, confirmedScript: ep.confirmedScript, confirmed: ep.confirmed }),
    assets: shortHash({
      assets: storyboardTextDigestAssets(project, ep),
      allowedAssetIds: ep.allowedAssetIds,
      assetSourceDigest: ep.assetSourceDigest,
    }),
    storyboardMode: shortHash({ storyboardMode: mode }),
    ...(customTemplate ? { customTemplate: shortHash({ id: customTemplate.id, content: customTemplate.content }) } : {}),
    textModel: shortHash({
      configId: textOptions.configId,
      model: textOptions.model,
      epTextConfigId: ep.textConfigId,
      epTextModel: ep.textModel,
    }),
    style: shortHash({ stylePreset }),
    combat: shortHash({
      effective: effectiveCombat,
      mode: effectiveCombat ? effectiveCombatMode : undefined,
      ...(effectiveCombat && customCombatTemplate ? { template: { id: customCombatTemplate.id, content: customCombatTemplate.content } } : {}),
    }),
    systemPrompt: shortHash({ effective: effectiveSystemPrompt, settings: systemPrompt }),
    appearance: shortHash({
      characterAppearanceNotes: ep.characterAppearanceNotes,
      effective: textOptions.autoSelectCharacterBases,
      settings: autoSelectCharacterBases,
    }),
    outline: shortHash({
      outlineConfirmed: ep.outlineConfirmed,
      outlineDurationPolicy: ep.outlineDurationPolicy,
      production: ep.production,
      cards: (ep.cards ?? []).map(textDigestCard),
    }),
    videoSpecs: shortHash({
      modelKey: ep.modelKey,
      modelConfigId: ep.modelConfigId,
      modelName: ep.modelName,
      aspectRatio: ep.aspectRatio,
      resolution: ep.resolution,
    }),
    textConfigs: shortHash({ configs }),
    projectSettings: shortHash({
      title: project.title,
      hasSettings: project.settings !== undefined,
      otherSettings,
    }),
  }
  return { key, parts }
}
function formatResumeChangedLabels(previousParts: Record<string, string> | undefined, currentParts: Record<string, string>): string | undefined {
  if (!previousParts) return undefined
  const changed = STORYBOARD_RESUME_PART_LABELS
    .filter(([key]) => (previousParts[key] !== undefined || currentParts[key] !== undefined) && previousParts[key] !== currentParts[key])
    .map(([, label]) => label)
  if (!changed.length) return undefined
  return changed.length > 3 ? `${changed.slice(0, 3).join('、')}等` : changed.join('、')
}
function describeStoryboardResumeMismatch(options: {
  requested: ScriptVideoJob | undefined
  previous: ScriptVideoJob | undefined
  lastResume: ScriptVideoJob | undefined
  current: { key: string; parts: Record<string, string> }
  retryCurrentSegment: boolean
}): string {
  const { requested, previous, lastResume, current, retryCurrentSegment } = options
  if (requested?.code === 'STORYBOARD_SKILL_CHANGED') {
    return '分镜规则已更新，旧断点无法继续，请重新生成整集。'
  }
  if (!requested || !hasResumableStoryboardCheckpoint(requested)) {
    return '该断点任务已不存在或状态已更新，请刷新状态或重新生成整集。'
  }
  if (requested.resumeKey === current.key) {
    if (previous?.id === requested.id && previous.code === 'STORYBOARD_REPAIRS_EXHAUSTED' && !retryCurrentSegment) {
      return '当前失败片段修复次数已用尽，请选择继续修复该段或重新生成整集。'
    }
    if ((lastResume?.status === 'canceled' && !hasResumableStoryboardCheckpoint(lastResume)) || (previous && previous.id !== requested.id)) {
      return '该断点之后已有更新的任务或取消记录，请刷新状态或重新生成整集。'
    }
  }
  if (!requested.resumeParts) {
    return '旧断点未记录细项指纹（可能因代码升级或设置变化失效），请重新生成整集。'
  }
  const changed = formatResumeChangedLabels(requested.resumeParts, current.parts)
  if (changed) return `${changed}已变化，无法从断点继续，请重新生成整集。`
  return '断点校验版本或运行环境已变化，无法从断点继续，请重新生成整集。'
}
async function storyboardBatchSize(configId: number | undefined, job: ScriptVideoJob) {
  const { checkpoint, progress } = job
  const partial = checkpoint?.partialRaw
  // A legacy attempt can use the current batching rule when it stopped before receiving any draft.
  if (checkpoint && (
    progress?.batchSize !== undefined || progress?.phase === 'repairing' || progress?.phase === 'validating' || progress?.completed ||
    progress?.repairAttempts || progress?.segmentRepairAttempts ||
    checkpoint.cards.length || checkpoint.production || checkpoint.timingPlan || checkpoint.candidate ||
    partial?.cards.length || partial?.production !== undefined || partial?.placement?.length ||
    checkpoint.repairAttempts || checkpoint.segmentRepairAttempts || checkpoint.repairFeedback?.length ||
    checkpoint.reviewRepairs || checkpoint.repairIssues?.length || checkpoint.reviewDrafts?.length || checkpoint.reviewed
  )) return progress?.batchSize

  const effectiveBatchConfigId = resolveScriptVideoTextSelection({ configId }).configId
  const config = effectiveBatchConfigId == null
    ? await getActiveConfig('text')
    : Number.isSafeInteger(effectiveBatchConfigId) && effectiveBatchConfigId > 0 ? await getConfigById(effectiveBatchConfigId) : undefined
  if (!config) return
  const provider = config.provider.toLowerCase()
  if (provider === 'gemini') return
  const baseUrl = getTextProviderBaseUrl(config)
  const host = URL.parse(baseUrl)?.hostname
  if (provider === '302ai' || host === 'api.302.ai' || host === 'api.302ai.com' || isAicostHost(baseUrl)) return 1
}
function requireStoryboardSource(ep: { confirmedScript?: string }) {
  if (!ep.confirmedScript?.trim()) throw new ScriptVideoStoreError('请先确认剧本')
}
function requireConfirmed(ep: { confirmed: boolean; confirmedScript?: string }) {
  if (!ep.confirmed)
    throw new ScriptVideoStoreError('请先确认剧本')
  requireStoryboardSource(ep)
}
function requireSynchronized(cards: any[]) {
  if (cards.some(card => card.promptNeedsSync)) throw new ScriptVideoStoreError('镜头已修改，请先同步视频提示词后再交付或生成', 422, 'PROMPT_NEEDS_SYNC')
}
function reconcileRejectedVideoSubmission(
  episode: ScriptVideoProject['episodes'][number],
  job: ScriptVideoJob,
  state: ScriptVideoGenerationStatus | null,
) {
  if (
    job.status !== 'failed' ||
    job.code !== 'SUBMISSION_UNKNOWN' ||
    state?.status !== 'failed' ||
    state.code !== 'VIDEO_FAILED'
  ) return false
  job.code = state.code
  job.error = state.error || '视频生成失败，请检查模型配置后重试'
  job.updatedAt = new Date().toISOString()
  const task = episode.tasks?.find((item: any) => item.id === job.id)
  if (!task) return false
  task.code = job.code
  task.error = job.error
  return true
}
function errorInfo(error: any) {
  // Only the explicit AI validation error is safe to present; provider errors can include credentials.
  if (error instanceof ScriptVideoStoreError)
    return { message: error.message, code: error.code, issues: [] }
  if (
    error?.name === 'ScriptVideoAIError' ||
    error?.constructor?.name === 'ScriptVideoAIError'
  )
    return {
      message: String(error.message || '生成失败').slice(0, 500),
      code: String(error.code || 'AI_FAILED'),
      issues: Array.isArray(error.issues)
        ? error.issues
            .slice(0, 20)
            .map((issue: any) => ({
              code: String(issue.code || '').slice(0, 80),
              message: String(issue.message || '').slice(0, 500),
            }))
        : [],
    }
  return {
    message: '生成失败，请检查文字模型配置后重试',
    code: 'AI_FAILED',
    issues: [],
  }
}

type ScriptVideoDependencies = {
  extractScriptVideoAssets?: typeof extractScriptVideoAssets
  generateScriptVideoOutline: typeof generateScriptVideoOutline
  generateScriptVideoCards: typeof generateScriptVideoCards
  reviseScriptVideoCard: typeof reviseScriptVideoCard
  assertScriptVideoFormal: typeof assertScriptVideoFormal
  startScriptVideoGeneration: typeof startScriptVideoGeneration
  getScriptVideoGeneration: typeof getScriptVideoGeneration
  recoverVideoTask: typeof recoverVideoTask
  selectTailTimestamp?: typeof selectNonBlackPanoramicTailTimestamp
  extractReferenceFrame?: typeof extractVideoReferenceFrame
}
const defaultDependencies: ScriptVideoDependencies = {
  extractScriptVideoAssets,
  generateScriptVideoOutline,
  generateScriptVideoCards,
  reviseScriptVideoCard,
  assertScriptVideoFormal,
  startScriptVideoGeneration,
  getScriptVideoGeneration,
  recoverVideoTask,
}
type VideoCheck = { job: ScriptVideoJob; state: ScriptVideoGenerationStatus }

function needsVideoReconciliation({ job, state }: VideoCheck) {
  if (job.status === 'completed' || job.status === 'canceled' || job.code?.endsWith('_ACKNOWLEDGED')) return false
  if (job.status === 'failed') {
    return state.status !== 'failed' || Boolean(job.canRecover) !== Boolean(state.canRecover) ||
      Boolean(state.code && job.code !== state.code) || Boolean(state.error && job.error !== state.error)
  }
  return state.status !== 'processing'
}

export function createScriptVideoRoutes(
  store = new ScriptVideoStore(),
  dependencies: ScriptVideoDependencies = defaultDependencies,
  options: { listenForSettledVideos?: boolean } = {},
) {
  const app = new Hono()
  const queue = store.queue

  async function ensureAutoSameSceneBlockingFrame(
    project: ScriptVideoProject,
    episodeId: string,
    cardId: string,
  ): Promise<boolean> {
    const episode = project.episodes.find(ep => ep.id === episodeId)
    const card = episode?.cards.find((item: ScriptVideoCard) => item.id === cardId)
    if (!episode || !card) return false
    const adjacent = previousScriptVideoCard(project, episodeId, cardId)
    if (!adjacent || adjacent.episode.id !== episodeId || !areCardsSameSceneContinuation(adjacent.card, card, project.assets)) return false
    const predVideoUrl = scriptVideoReferenceSourceUrl(officialScriptVideoUrl(adjacent.card))
    if (!predVideoUrl) return false
    const settings = card.referenceFrameSettings
    if (settings?.autoBlockingDismissed === predVideoUrl) return false
    const existingAuto = settings?.frames?.[AUTO_BLOCKING_FRAME_ID]
    if (existingAuto?.mode === 'manual' && existingAuto.videoUrl === predVideoUrl) {
      const nextInstruction = resolveAutoBlockingFrameInstruction(existingAuto.instruction)
      if (existingAuto.instruction === nextInstruction) return false
      const upgraded = await store.mutateEpisode(project.id, episodeId, (record) => {
        const liveEp = record.project.episodes.find(ep => ep.id === episodeId)
        const liveCard = liveEp?.cards.find((item: ScriptVideoCard) => item.id === cardId)
        if (!liveCard) return { result: null, recordChanged: false }
        const liveSettings = liveCard.referenceFrameSettings
        const liveAuto = liveSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]
        if (liveAuto?.mode !== 'manual' || liveAuto.videoUrl !== predVideoUrl) {
          return { result: null, recordChanged: false }
        }
        const resolved = resolveAutoBlockingFrameInstruction(liveAuto.instruction)
        if (liveAuto.instruction === resolved) return { result: liveSettings, recordChanged: false }
        const nextSettings = {
          ...liveSettings,
          frames: {
            ...(liveSettings?.frames ?? {}),
            [AUTO_BLOCKING_FRAME_ID]: {
              ...liveAuto,
              instruction: resolved,
            },
          },
        }
        liveCard.referenceFrameSettings = nextSettings
        return { result: nextSettings, recordChanged: true, documentChanged: true }
      }, false)
      if (upgraded) {
        card.referenceFrameSettings = upgraded
        return true
      }
      return false
    }
    if (!existingAuto && (settings?.tail || settings?.lighting || (settings?.frames && Object.keys(settings.frames).length > 0))) {
      return false
    }
    const readable = await resolveStoredVideo(predVideoUrl).catch(() => null)
    if (!readable) return false
    const selectTail = dependencies.selectTailTimestamp ?? selectNonBlackPanoramicTailTimestamp
    const picked = await selectTail(predVideoUrl, adjacent.card.duration)
    if (!picked.imageUrl) return false
    const autoFrame = {
      mode: 'manual' as const,
      videoUrl: predVideoUrl,
      seconds: picked.seconds,
      sourceCardId: adjacent.card.id,
      instruction: resolveAutoBlockingFrameInstruction(existingAuto?.instruction),
    }
    const persisted = await store.mutateEpisode(project.id, episodeId, (record) => {
      const liveEp = record.project.episodes.find(ep => ep.id === episodeId)
      const liveCard = liveEp?.cards.find((item: ScriptVideoCard) => item.id === cardId)
      if (!liveCard) return { result: null, recordChanged: false }
      const liveSettings = liveCard.referenceFrameSettings
      if (liveSettings?.autoBlockingDismissed === predVideoUrl) return { result: null, recordChanged: false }
      const liveAuto = liveSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]
      if (liveAuto?.mode === 'manual' && liveAuto.videoUrl === predVideoUrl) {
        const resolved = resolveAutoBlockingFrameInstruction(liveAuto.instruction)
        if (liveAuto.instruction === resolved) return { result: liveSettings, recordChanged: false }
        const upgradedSettings = {
          ...liveSettings,
          frames: {
            ...(liveSettings?.frames ?? {}),
            [AUTO_BLOCKING_FRAME_ID]: {
              ...liveAuto,
              instruction: resolved,
            },
          },
        }
        liveCard.referenceFrameSettings = upgradedSettings
        return { result: upgradedSettings, recordChanged: true, documentChanged: true }
      }
      if (!liveAuto && (liveSettings?.tail || liveSettings?.lighting || (liveSettings?.frames && Object.keys(liveSettings.frames).length > 0))) {
        return { result: null, recordChanged: false }
      }
      const nextSettings = {
        ...liveSettings,
        frames: {
          ...(liveSettings?.frames ?? {}),
          [AUTO_BLOCKING_FRAME_ID]: {
            ...autoFrame,
            instruction: resolveAutoBlockingFrameInstruction(liveAuto?.instruction ?? autoFrame.instruction),
          },
        },
      }
      delete nextSettings.autoBlockingDismissed
      liveCard.referenceFrameSettings = nextSettings
      return { result: nextSettings, recordChanged: true, documentChanged: true }
    }, false)
    if (persisted) {
      card.referenceFrameSettings = persisted
      return true
    }
    return false
  }

  // Enforce group/user isolation across every /projects/:id and nested sub-route (queue, export, extraction, images, voice, video).
  const requireProjectAccess = async (c: any, next: () => Promise<void>) => {
    const id = c.req.param('id')
    if (!id) return next()
    try {
      const ctx = resolveAccessContext(c)
      const owner = await store.projectOwner(id)
      if (!owner) {
        return c.json({ code: 404, message: '项目不存在', errorCode: 'NOT_FOUND' }, 404)
      }
      if (!canAccessResource(ctx, owner)) {
        return c.json({ code: 404, message: '项目不存在', errorCode: 'NOT_FOUND' }, 404)
      }
      return await withApiCallContext({
        ownerUsername: owner.ownerUsername ?? (ctx.username || null),
        ownerGroupId: owner.ownerGroupId ?? null,
      }, () => next())
    } catch (e) {
      return respondError(c, e)
    }
  }
  app.use('/projects/:id', requireProjectAccess)
  app.use('/projects/:id/*', requireProjectAccess)

  registerScriptVideoQueueRoutes(app, store, queue)
  registerScriptVideoProjectExportRoutes(app, store, respondError)
  registerScriptVideoPackImportRoutes(app, store, respondError)
  registerScriptVideoAssetExtractionRoutes(app, store, respondError, dependencies.extractScriptVideoAssets)
  const voiceWork = registerScriptVideoVoiceGenerationRoutes(app, store, respondError)
  registerScriptVideoCrossProjectImageRoutes(app, store, respondError)
  app.get('/asset-audio-library', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      return success(c, await listCrossProjectAudio(store, resolveAccessContext(c)))
    } catch (error) { return respondError(c, error) }
  })
  const assetImages = createScriptVideoAssetImages(store)
  app.route('/', assetImages.routes)
  const videoSubmissions = new Map<string, { controller: AbortController; taskId?: number }>()
  const canceledVideoRequests = new Map<string, number>()
  const videoRequestKey = (project: string, episode: string, session: string | null, request: string) =>
    `${project}/${episode}/${session}/${request}`
  const isVideoRequestId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value)
  const aiJobControllers = new Map<string, AbortController>()
  const DEFAULT_BATCH_STORYBOARD_CONCURRENCY = 3
  const MAX_BATCH_STORYBOARD_CONCURRENCY = 5
  class StoryboardConcurrencyPool {
    private running = 0
    private limit = DEFAULT_BATCH_STORYBOARD_CONCURRENCY
    private readonly waiters: Array<{ grant: () => void }> = []
    setLimit(limit?: number) {
      if (limit !== undefined && Number.isInteger(limit) && limit >= 1 && limit <= MAX_BATCH_STORYBOARD_CONCURRENCY) {
        this.limit = limit
        this.drain()
      }
    }
    private drain() {
      while (this.running < this.limit && this.waiters.length) {
        const next = this.waiters.shift()!
        this.running++
        next.grant()
      }
    }
    acquire(signal: AbortSignal): Promise<() => void> {
      if (signal.aborted) return Promise.reject(signal.reason ?? new Error('任务已取消'))
      const release = () => {
        let released = false
        return () => {
          if (released) return
          released = true
          this.running = Math.max(0, this.running - 1)
          this.drain()
        }
      }
      if (this.running < this.limit) {
        this.running++
        return Promise.resolve(release())
      }
      return new Promise<() => void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(entry)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(signal.reason ?? new Error('任务已取消'))
        }
        const entry = {
          grant: () => {
            signal.removeEventListener('abort', onAbort)
            if (signal.aborted) {
              this.running = Math.max(0, this.running - 1)
              this.drain()
              reject(signal.reason ?? new Error('任务已取消'))
              return
            }
            resolve(release())
          },
        }
        signal.addEventListener('abort', onAbort, { once: true })
        this.waiters.push(entry)
      })
    }
  }
  const storyboardPools = new Map<string, StoryboardConcurrencyPool>()
  const storyboardPoolFor = (projectId: string, concurrency?: number) => {
    let pool = storyboardPools.get(projectId)
    if (!pool) {
      pool = new StoryboardConcurrencyPool()
      storyboardPools.set(projectId, pool)
    }
    if (concurrency !== undefined) pool.setLimit(concurrency)
    return pool
  }
  async function listLatestStoryboardJobs(projectId: string) {
    const all = await store.listJobs(projectId)
    const latestByEpisode = new Map<string, ScriptVideoJob>()
    for (const job of all) {
      if (job.action !== 'storyboard' || !job.episodeId) continue
      latestByEpisode.set(job.episodeId, job)
    }
    return [...latestByEpisode.values()]
  }

  async function reconcileVideoResults(projectId: string, checks: VideoCheck[]) {
    const updates = checks.filter(needsVideoReconciliation)
    if (!updates.length) return
    const lightingReviews = new Map<string, number[]>()
    for (const { job, state } of updates) {
      if (state.status === 'completed' && state.videoUrl && job.lightingChecks?.length) {
        const shots = await reviewScriptVideoLighting(state.videoUrl, job.lightingChecks).catch(() => [])
        if (shots.length) lightingReviews.set(job.id, shots)
      }
    }
    await store.mutate(projectId, (record) => {
      let recordChanged = false
      let documentChanged = false
      const currentJobs = new Map(record.jobs.map(job => [job.id, job]))
      const latestVideoJobs = new Map(record.jobs.filter(job => job.action === 'video')
        .map(job => [`${job.episodeId}/${job.cardId}`, job.id]))
      const completedCards: { card: any; version: ScriptVideoVersion }[] = []
      const acceptedRenders = new Map<string, { videoUrl: string; taskId?: number }>()
      const cardOrder = new Map<string, number>(record.project.episodes.flatMap(episode =>
        episode.cards.map((card: ScriptVideoCard) => `${episode.id}/${card.id}`),
      ).map((key, index) => [key, index]))
      // A source and its successor may finish in the same poll. Validate the
      // successor against the source that this batch will actually promote.
      const ordered = updates.slice().sort((a, b) =>
        (cardOrder.get(`${a.job.episodeId}/${a.job.cardId}`) ?? Infinity) -
        (cardOrder.get(`${b.job.episodeId}/${b.job.cardId}`) ?? Infinity))
      for (const { job, state } of ordered) {
        const current = currentJobs.get(job.id)
        if (!current || current.status !== job.status || current.updatedAt !== job.updatedAt || current.code !== job.code) continue
        const episode = record.project.episodes.find(item => item.id === job.episodeId)
        current.status = state.status === 'processing' ? 'running' : state.status
        current.updatedAt = new Date().toISOString()
        current.canRecover = undefined
        if (state.status === 'failed') {
          current.error = state.error || '视频生成失败，请检查模型配置后重试'
          current.code = state.code || 'VIDEO_FAILED'
          current.canRecover = state.canRecover === true ? true : undefined
        } else {
          current.code = state.status === 'canceled' ? 'CANCELED' : undefined
          current.error = undefined
        }
        const card = episode?.cards?.find((item: any) => item.id === job.cardId)
        const task = episode?.tasks?.find((item: any) => item.id === job.id)
        if (state.status === 'completed' && state.videoUrl) {
          const handoff = task?.continuation
          const adjacent = episode && previousScriptVideoCard(record.project, episode.id, job.cardId!)
          const selected = episode && new Map([
            ...(adjacent ? selectedScriptVideoRenders(adjacent.episode, record.jobs) : []),
            ...selectedScriptVideoRenders(episode, record.jobs),
            ...acceptedRenders,
          ])
          const previous = handoff && selected?.get(handoff.previousCardId)
          const hasManualSource = (sourceCardId: string, videoUrl?: string, sourceEpisodeId?: string) => !videoUrl || !!episode && !!job.cardId &&
            previousScriptVideoRender(record.project, episode.id, job.cardId, videoUrl, sourceCardId, sourceEpisodeId)?.cardId === sourceCardId
          const sameTailSource = !handoff || (handoff.manualSeconds !== undefined
            ? hasManualSource(handoff.previousCardId, handoff.previousVideoUrl, handoff.previousEpisodeId)
            : !!previous && (handoff.previousVideoUrl ? previous.videoUrl === handoff.previousVideoUrl : previous.taskId === handoff.previousTaskId))
          const sameLightingSources = (task?.lightingRanges || []).every(({ imageUrl, source }: RenderLightingRange) =>
            !imageUrl || !source || (source.manualSeconds !== undefined
              ? hasManualSource(source.cardId, source.videoUrl, source.sourceEpisodeId) : selected?.get(source.cardId)?.videoUrl === source.videoUrl))
          if (latestVideoJobs.get(`${job.episodeId}/${job.cardId}`) === job.id &&
              card && card.version === job.cardVersion && sameTailSource && sameLightingSources &&
              digest(record.project, job.episodeId, job.videoDigestVersion ? 'video' : 'revisions', job.cardId, job) === job.baseDigest) {
            completedCards.push({ card, version: {
              url: state.videoUrl,
              ...(task?.modelLabel && { modelLabel: task.modelLabel }),
              ...(task?.duration && { duration: task.duration }),
            } })
            acceptedRenders.set(card.id, { videoUrl: state.videoUrl, taskId: current.taskId })
          } else {
            // A regenerated video can be stale while the same-version old render stays ready.
            current.staleResult = true
          }
        }
        if (task) {
          if (current.taskId) task.taskId = current.taskId
          task.status = state.status
          task.videoUrl = state.videoUrl
          task.error = current.error
          task.code = current.code
          task.canRecover = current.canRecover
          if (lightingReviews.has(job.id)) task.lightingReviewShots = lightingReviews.get(job.id)
          if (current.staleResult) task.staleResult = true
          documentChanged = true
        }
        recordChanged = true
      }
      // Legacy video digests include the previous card's result URL.
      for (const { card, version } of completedCards) {
        const archive = listScriptVideoVersions(card)
        if (!archive.some(item => item.url === version.url)) archive.push(version)
        card.videoVersions = archive
        card.videoUrl = version.url
        card.status = 'ready'
        documentChanged = true
      }
      return { result: null, recordChanged, documentChanged }
    }, updates.every(check => check.job.episodeId === updates[0].job.episodeId) ? updates[0].job.episodeId : undefined, true)
    await sceneBatchCoordinator.onProjectReconciled(projectId)
  }

  async function refreshPendingVideos(projectId: string, episodeId?: string, resumeOriginal = false) {
    const jobs = await store.listPendingVideoJobs(projectId, episodeId, resumeOriginal)
    const checks = (await Promise.all(jobs.map(async (job): Promise<VideoCheck | null> => {
      // A read failure cannot tell us that a previously failed job has resumed.
      const state = await dependencies.getScriptVideoGeneration(job.taskId, { resumeOriginal }).catch(() =>
        job.status === 'failed' ? null : { taskId: job.taskId, status: 'processing' as const, stage: 'submitting' })
      return state ? { job, state } : null
    }))).filter((check): check is VideoCheck => check !== null)
    await reconcileVideoResults(projectId, checks)
    return checks.map(({ state }) => state)
  }

  const episodeVideoRefreshes = new Map<string, Promise<ScriptVideoGenerationStatus[]>>()
  function refreshEpisodeVideos(projectId: string, episodeId: string, background = false) {
    const key = `${projectId}/${episodeId}`
    const existing = episodeVideoRefreshes.get(key)
    if (existing) return existing
    const refresh = new Promise<void>(resolve => setImmediate(resolve))
      .then(() => refreshPendingVideos(projectId, episodeId, true))
      .finally(() => episodeVideoRefreshes.delete(key))
    episodeVideoRefreshes.set(key, refresh)
    if (background) void refresh.catch(error => {
      logTaskWarn('ScriptVideo', 'background-video-refresh', { projectId, episodeId, error: safeTaskError(error) })
    })
    return refresh
  }

  const projectVideoRefreshes = new Map<string, Promise<ScriptVideoGenerationStatus[]>>()
  const projectVideoRefreshAt = new Map<string, number>()
  function refreshProjectPendingVideos(projectId: string) {
    const existing = projectVideoRefreshes.get(projectId)
    if (existing) return existing
    const last = projectVideoRefreshAt.get(projectId) ?? 0
    if (Date.now() - last < 2000) return Promise.resolve([])
    const refresh = (async () => {
      if (!await store.hasPendingVideoJobs(projectId)) return []
      projectVideoRefreshAt.set(projectId, Date.now())
      return await refreshPendingVideos(projectId, undefined, false)
    })().finally(() => {
      projectVideoRefreshes.delete(projectId)
    })
    projectVideoRefreshes.set(projectId, refresh)
    return refresh
  }

  if (options.listenForSettledVideos) {
    onVideoTaskSettled(taskId => {
      void store.findVideoJobLocation(taskId).then(location => {
        if (!location) return
        projectVideoRefreshAt.delete(location.projectId)
        return refreshEpisodeVideos(location.projectId, location.episodeId, true)
      }).catch(error => {
        logTaskWarn('ScriptVideo', 'settled-video-reconcile', { taskId, error: safeTaskError(error) })
      })
    })
  }

  const sceneBatchCoordinator = createSceneBatchCoordinator({
    store,
    startScriptVideoGeneration: dependencies.startScriptVideoGeneration,
    refreshEpisodeVideos: (pid, eid) => refreshEpisodeVideos(pid, eid, true),
    selectTailTimestamp: dependencies.selectTailTimestamp,
    extractReferenceFrame: dependencies.extractReferenceFrame,
    holdSubmission: holdVideoCliSubmission,
    registerSubmissionController: (jobId, entry) => videoSubmissions.set(jobId, entry),
    unregisterSubmissionController: jobId => { videoSubmissions.delete(jobId) },
    computeJobDigest: (proj, epId, cId, vJob) => digest(proj, epId, 'video', cId, vJob),
    deliveryEpisodeAssetIds,
  })
  registerScriptVideoSceneBatchRoutes(app, {
    store,
    queue,
    coordinator: sceneBatchCoordinator,
    respondError,
    assertScriptVideoFormal: dependencies.assertScriptVideoFormal,
    episodeOf,
    requireStoryboardSource,
    requireSynchronized,
    deliveryEpisodeAssetIds,
    episodeVideoResolution,
    projectVideoPromptMode,
    scriptVideoSession,
    sessionHeader: SESSION_HEADER,
    isVideoRequestId,
    hasLoopbackAccess,
    hasPrivateGatewayAccess,
    hasUpdreamAccess,
    denyUpdreamAccess,
    readUpdreamApiKey,
    requireJimengPrivateAccess,
  })

  const legacySeedStyleValues = new Set(stylePresetSeeds.map(item => item.value))
  function settingsStylePresetId(value: string): `custom-${string}` {
    const hex = createHash('sha256').update(`settings-style-preset:${value}`).digest('hex')
    return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
  }

  function loadGlobalSettingsStylePresets(): ScriptVideoStylePreset[] {
    const rows = db.select().from(schema.stylePresets).all()
      .filter(row => row.isActive)
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.id - b.id)
    const list: ScriptVideoStylePreset[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      const candidate: ScriptVideoStylePreset = {
        id: settingsStylePresetId(row.value),
        name: row.name.trim(),
        prefix: row.prompt ?? '',
      }
      if (isScriptVideoStylePreset(candidate) && !seen.has(candidate.id)) {
        seen.add(candidate.id)
        list.push(candidate)
      }
    }
    const emptyPreset = getCurrentScriptVideoStylePresets().find(p => p.id === 'empty')
    if (emptyPreset) list.push(emptyPreset)
    return list
  }

  app.get('/style-presets', (c) => {
    c.header('Cache-Control', 'no-store')
    return success(c, loadGlobalSettingsStylePresets())
  })
  app.get('/custom-style-presets', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      const ctx = resolveAccessContext(c)
      const globalIds = new Set(loadGlobalSettingsStylePresets().map(p => p.id))
      const byId = new Map<string, ScriptVideoStylePreset>()
      for (const item of await store.listCustomStylePresets()) {
        if (!canListResource(ctx, item)) continue
        if (globalIds.has(item.preset.id)) continue
        if (!byId.has(item.preset.id)) byId.set(item.preset.id, item.preset)
      }
      return success(c, [...byId.values()])
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.delete('/custom-style-presets/:presetId', async (c) => {
    try {
      const presetId = c.req.param('presetId')
      const globalIds = new Set(loadGlobalSettingsStylePresets().map(p => p.id))
      if (!isScriptVideoCustomStyleId(presetId) || globalIds.has(presetId)) {
        throw new ScriptVideoStoreError('全局风格预设请前往「设置 → 风格预设」统一管理')
      }
      const ctx = resolveAccessContext(c)
      const { removedFromProjects, updatedProjectIds } = await store.deleteCustomStylePreset(
        presetId,
        owner => canAccessResource(ctx, owner),
      )
      return success(c, {
        deleted: true,
        id: presetId,
        removedFromProjects,
        removedFromSettings: 0,
        updatedProjectIds,
      })
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.get('/projects', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const view = c.req.query('view')
      if (view === 'summary') {
        const summaries = (await store.listSummaries())
          .filter(item => canListResource(ctx, item))
          .map(({ id, title, revision }) => ({ id, title, revision }))
        return success(c, summaries)
      }
      if (view === 'home') {
        const projects = (await store.listHomeProjects()).filter(item => canListResource(ctx, item))
        for (const project of projects) {
          resolveGalleryDramaForScriptProject(project, false)
        }
        const galleryMedia = listGalleryHomeMediaByScriptProject()
        const enriched = projects.map(project => {
          const extra = galleryMedia.get(project.id)
          if (!extra) return project
          return {
            ...project,
            characters: [...project.characters, ...extra.characters],
            scenes: [...project.scenes, ...extra.scenes],
          }
        })
        return success(c, enriched)
      }
      const allowedIds = new Set(
        (await store.listSummaries())
          .filter(item => canListResource(ctx, item))
          .map(item => item.id),
      )
      const projects = await store.list()
      return success(c, projects.filter(item => allowedIds.has(item.id)))
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post('/projects', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const body = await c.req.json()
      const owner = resolveCreateOwner(ctx, body?.ownerGroupId)
      return created(c, await store.create(body.title, body.stylePreset, owner))
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.get('/projects/:id', async (c) => {
    try {
      const id = c.req.param('id')
      if (c.req.query('view') === 'summary') {
        await refreshProjectPendingVideos(id).catch(() => {})
        const knownAssetsDigest = c.req.query('assetsDigest')?.trim() || undefined
        const first = await store.summaryWithDigest(id, knownAssetsDigest)
        const assetSnapshot = first.assetsOmitted ? await store.imageAssetSnapshot(id) : first.summary
        const refreshed = await assetImages.refresh(id, assetSnapshot)
          ? await store.summaryWithDigest(id, knownAssetsDigest)
          : first
        c.header('X-Script-Video-Assets-Digest', refreshed.assetsDigest)
        if (c.req.query('includeAssetsDigest') === '1') {
          return success(c, { ...refreshed.summary, assetsDigest: refreshed.assetsDigest })
        }
        return success(c, refreshed.summary)
      }
      const project = await store.get(id)
      const imagesChanged = await assetImages.refresh(id, project)
      const tasks = await refreshPendingVideos(id, undefined, true)
      return success(c, imagesChanged || tasks.length ? await store.get(id) : project)
    } catch (e) {
      return respondError(c, e)
    }
  })
  const playbackMeter = new ProjectPlaybackMeter()
  app.get('/projects/:id/playback-duration', async c => {
    try {
      const id = c.req.param('id')
      c.header('Cache-Control', 'no-store')
      const { urls, estimatedSeconds } = await store.playbackInputs(id)
      return success(c, { ...playbackMeter.read(id, urls), estimatedSeconds })
    } catch (e) { return respondError(c, e) }
  })
  app.get('/projects/:id/episodes/:episodeId', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      const id = c.req.param('id'), eid = c.req.param('episodeId')
      const view = c.req.query('view')
      const background = c.req.query('refresh') === 'background'
      // The workbench reads the saved episode and tracks recovered jobs via activity.
      if (view !== 'snapshot' && !background) await refreshEpisodeVideos(id, eid)
      const data = await store.episode(id, eid)
      if (background && view !== 'snapshot') void refreshEpisodeVideos(id, eid, true)
      return success(c, data)
    } catch (e) { return respondError(c, e) }
  })
  app.get('/projects/:id/episodes/:episodeId/activity', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      const id = c.req.param('id'), eid = c.req.param('episodeId')
      const background = c.req.query('refresh') === 'background'
      if (!background) await refreshEpisodeVideos(id, eid)
      const activity = await store.activity(id, eid)
      if (background) void refreshEpisodeVideos(id, eid, true)
      const queuedSet = new Set<string>([
        ...queue.list(id, eid).map(item => item.cardId),
        ...sceneBatchCoordinator.listQueuedCardIds(id, eid),
      ])
      const taskIds = activity.jobs.flatMap(job =>
        job.action === 'video' && typeof job.taskId === 'number' ? [job.taskId] : [],
      )
      const sysTaskStateById = new Map<number, { status: string | null; stage: string | null }>()
      if (taskIds.length) {
        const rows = db.select({
          id: schema.sysTask.id,
          status: schema.sysTask.status,
          stage: schema.sysTask.stage,
        }).from(schema.sysTask).where(inArray(schema.sysTask.id, taskIds)).all()
        for (const row of rows) sysTaskStateById.set(row.id, { status: row.status, stage: row.stage })
      }
      for (const job of activity.jobs) {
        if (job.action !== 'video' || !job.cardId) continue
        if (typeof job.taskId === 'number') {
          const st = sysTaskStateById.get(job.taskId)
          if (st && (st.status === 'pending' || st.stage === 'queued')) queuedSet.add(job.cardId)
        } else if (job.status === 'queued' && !videoSubmissions.has(job.id)) {
          queuedSet.add(job.cardId)
        }
      }
      const queuedCardIds = [...queuedSet]
      return success(c, { ...activity, voiceWork: voiceWork.snapshot(id), queuedCardIds, activeCardIds: [...new Set([...activity.activeCardIds, ...queuedCardIds])] })
    } catch (e) { return respondError(c, e) }
  })
  app.patch('/projects/:id/changes', async c => {
    try {
      const body = await c.req.json().catch(() => null)
      const user = trustedSiteUser(c)
      if (body?.expectedUser !== undefined && body.expectedUser !== user)
        throw new ScriptVideoStoreError('当前账号已切换，请用原账号打开草稿', 403, 'DRAFT_ACCOUNT_CHANGED')
      return success(c, await store.applyChanges(c.req.param('id'), body, user, scriptVideoSession(c.req.header(SESSION_HEADER))))
    } catch (e) { return respondError(c, e) }
  })
  app.put('/projects/:id', async (c) => {
    try {
      const body = await c.req.json()
      return success(
        c,
        await store.update(
          c.req.param('id'),
          body.project,
          body.expectedRevision,
          scriptVideoSession(c.req.header(SESSION_HEADER)),
        ),
      )
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.patch('/projects/:id/episodes/:episodeId/assets/:assetId/voice', async (c) => {
    try {
      const body = await c.req.json().catch(() => null)
      const field = body?.field
      if ((field !== 'voiceAudio' && field !== 'voiceMode') || !Object.hasOwn(body, 'expected') || !Object.hasOwn(body, 'value'))
        throw new ScriptVideoStoreError('角色声音参数无效')
      return success(c, await store.updateCharacterVoice(
        c.req.param('id'), c.req.param('episodeId'), c.req.param('assetId'),
        scriptVideoSession(c.req.header(SESSION_HEADER)), field, body.expected, body.value,
      ))
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.delete('/projects/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const session = scriptVideoSession(c.req.header(SESSION_HEADER))
      await refreshPendingVideos(id)
      await store.delete(id, session)
      softDeleteGalleryForScriptProject(id)
      return success(c, { id })
    } catch (e) {
      return respondError(c, e)
    }
  })
  // Already open pages from the previous release can finish their requests.
  app.get('/projects/:id/episode-locks', c => success(c, {}))
  app.post('/projects/:id/episodes/:episodeId/lock', c => success(c, { expiresAt: Date.now() }))
  app.delete('/projects/:id/episodes/:episodeId/lock', c => success(c))
  app.get('/projects/:id/jobs', async (c) => {
    try {
      return success(c, await store.listJobs(c.req.param('id'), c.req.query('episodeId'), c.req.query('view') === 'restore'))
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.get('/projects/:id/jobs/:jobId', async (c) => {
    try {
      return success(
        c,
        await store.getJob(c.req.param('id'), c.req.param('jobId')),
      )
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post('/projects/:id/jobs/:jobId/cancel', async (c) => {
    try {
      const job = await store.cancelTextJob(
        c.req.param('id'), c.req.param('jobId'), scriptVideoSession(c.req.header(SESSION_HEADER)),
      )
      if (job.status === 'canceled') aiJobControllers.get(job.id)?.abort()
      return success(c, job)
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post('/projects/:id/jobs/:jobId/apply-stale', async (c) => {
    try {
      const id = c.req.param('id'), jobId = c.req.param('jobId')
      const existing = await store.getJob(id, jobId)
      if (!existing.episodeId) throw new ScriptVideoStoreError('该任务缺少分集信息', 409, 'STALE_RESULT_UNAVAILABLE')
      const applied = await store.mutateEpisode(id, existing.episodeId, (record) => {
        const current = record.jobs.find(item => item.id === jobId)
        if (!current) throw new ScriptVideoStoreError('任务不存在', 404, 'NOT_FOUND')
        if ((current.action !== 'storyboard' && current.action !== 'outline') ||
            current.status !== 'failed' || current.code !== 'STALE' || !current.staleResult ||
            !Array.isArray((current.result as { cards?: unknown[] } | undefined)?.cards) ||
            !(current.result as { cards: unknown[] }).cards.length) {
          throw new ScriptVideoStoreError('该任务没有可采用的保留分镜结果', 409, 'STALE_RESULT_UNAVAILABLE')
        }
        if (record.jobs.some(item =>
          item.episodeId === current.episodeId && item.action !== 'video' &&
          (item.status === 'queued' || item.status === 'running'))) {
          throw new ScriptVideoStoreError('该分集已有文字生成任务正在执行，请等待完成后再采用', 409, 'AI_ACTIVE')
        }
        const target = episodeOf(record.project, current.episodeId)
        const savedResult = current.result as { cards: any[]; production?: any; skillReads?: string[]; attempts?: number; warnings?: any[] }
        const proposed = new Set(savedResult.cards.map(card => card.id))
        if (queue.list(id, current.episodeId).some(item => !proposed.has(item.cardId))) {
          throw new ScriptVideoStoreError('采用该结果会移除等待生成的视频分镜，请先取消或等待视频任务完成', 409, 'VIDEO_ACTIVE')
        }
        commitStoryboardOrOutlineResult(record, target, current, savedResult)
        delete current.code
        delete current.error
        delete current.issues
        delete current.staleResult
        delete current.staleCardCount
        return {
          result: { job: publicScriptVideoJob(current), cardCount: target.cards.length, episodeId: current.episodeId },
          documentChanged: true,
        }
      })
      return success(c, applied)
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/cards/:cardId/reference-frames', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      const { id, episodeId, cardId } = c.req.param()
      const body = await c.req.json().catch(() => null)
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ScriptVideoStoreError('无效的选帧参数')
      const fields = Object.keys(body)
      const selectedOnly = fields.length === 1 && (body.scope === 'selected' || body.scope === 'automatic')
      const seek = fields.length > 0 && !selectedOnly
      if (seek && (!['tail', 'lighting', 'frame'].includes(body.kind) || !validScriptVideoFrameTime(body.seconds) ||
          (body.kind === 'frame' ? !validScriptVideoFrameId(body.frameId) || !body.sourceCardId : body.frameId !== undefined) ||
          (body.kind === 'lighting' ? !Number.isSafeInteger(body.startShot) || body.startShot < 1 : body.startShot !== undefined) ||
          (body.expectedVideoUrl !== undefined && typeof body.expectedVideoUrl !== 'string') ||
          (body.sourceCardId !== undefined && (!validScriptVideoReferenceCardId(body.sourceCardId) ||
            !scriptVideoReferenceSourceUrl(body.expectedVideoUrl))) ||
          (body.sourceEpisodeId !== undefined && (!body.sourceCardId || !validScriptVideoReferenceCardId(body.sourceEpisodeId))) ||
          Object.keys(body).some(key => !['kind', 'frameId', 'startShot', 'seconds', 'expectedVideoUrl', 'sourceCardId', 'sourceEpisodeId'].includes(key)))) {
        throw new ScriptVideoStoreError('无效的参考帧或时间点')
      }
      const project = selectedOnly
        ? (await store.episodeSnapshot(id, episodeId, true)).project
        : await store.referenceFrameCatalogSnapshot(id, episodeId)
      const episode = episodeOf(project, episodeId)
      const card = episode.cards.find((item: ScriptVideoCard) => item.id === cardId)
      if (!card) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
      const adjacent = previousScriptVideoCard(project, episodeId, cardId)
      const previousEpisode = previousScriptVideoEpisode(project, episodeId, cardId)
      type SourceEntry = { card: ScriptVideoCard; index: number; episode: ScriptVideoProject['episodes'][number]; episodeIndex: number }
      const sourceCards: SourceEntry[] = project.episodes.flatMap((episode, episodeIndex) =>
        episode.cards.map((card: ScriptVideoCard, index: number) => ({ card, index, episode, episodeIndex })))
      const sourceLabel = (source: SourceEntry) => `第 ${source.episode.number ?? source.episodeIndex + 1} 集 · 第 ${source.index + 1} 段` +
        (source.card.title ? ' · ' + source.card.title : '')
      const sourceVersions = (source: SourceEntry) => [...new Set([
        officialScriptVideoUrl(source.card),
        selectScriptVideoPlayback(source.card, latestScriptVideoTaskUrls(source.episode.tasks).get(source.card.id))?.url,
        ...listScriptVideoVersions(source.card, source.episode.tasks).reverse().map(version => version.url),
      ].map(scriptVideoReferenceSourceUrl).filter((url): url is string => !!url))]
      const sourceInfo = (id: string | undefined, selectedUrl?: string, sourceEpisodeId?: string):
        Pick<ScriptVideoReferenceFrameRow, 'sourceLabel' | 'videoUrl' | 'sourceCardId' | 'sourceEpisodeId'> => {
        // Legacy choices without a source episode use the adjacent context.
        const candidates = sourceCards.filter(source => source.card.id === id && (sourceEpisodeId
          ? source.episode.id === sourceEpisodeId : source.episode.id === episodeId || source.episode.id === adjacent?.episode.id))
        const normalizedUrl = scriptVideoReferenceSourceUrl(selectedUrl)
        const source = normalizedUrl ? candidates.find(source => sourceVersions(source).includes(normalizedUrl)) :
          candidates.find(source => source.episode.id === adjacent?.episode.id) ?? candidates[0]
        if (!source) return {}
        const videoUrl = scriptVideoReferenceSourceUrl(selectedUrl ?? officialScriptVideoUrl(source.card))
        const segmentLabel = '第 ' + (source.index + 1) + ' 段'
        const label = sourceEpisodeId || source.episode.id !== episodeId && source.episode.id !== previousEpisode?.id
          ? sourceLabel(source) : source.episode.id === previousEpisode?.id ? '上一集 · ' + segmentLabel : segmentLabel
        return { sourceLabel: label, sourceCardId: source.card.id, sourceEpisodeId: source.episode.id, ...(videoUrl && { videoUrl }) }
      }
      // Include historical takes for manual selection without promoting them to the official result.
      const readable = new Map<string, ReturnType<typeof resolveStoredVideo>>()
      const playableSource = async (options: ReturnType<typeof sourceInfo>[]) => {
        for (const option of options) {
          const url = option.videoUrl
          if (!url) continue
          let file = readable.get(url)
          if (!file) {
            file = resolveStoredVideo(url).catch(() => null)
            readable.set(url, file)
          }
          if (await file) return option
        }
      }
      const previousEntry = adjacent && sourceCards.find(source => source.episode.id === adjacent.episode.id && source.index === adjacent.index)
      const adjacentCandidate = !selectedOnly && previousEntry
        ? await playableSource(sourceVersions(previousEntry).map(url => sourceInfo(previousEntry.card.id, url)))
        : undefined
      if (!seek) await ensureAutoSameSceneBlockingFrame(project, episodeId, cardId)
      const plans = planScriptVideoLighting(project, episodeId)[cardId] || []
      const tailChoice = card.referenceFrameSettings?.tail
      const selectedTail = manualScriptVideoContinuationSource(project, episodeId, cardId, tailChoice)
      const frames: ScriptVideoReferenceFrameRow[] = []
      const result: ScriptVideoReferenceFrames = { lighting: [], frames }
      if (!selectedOnly) {
        const projectSources = await Promise.all(sourceCards.map(async source => {
          const info = await playableSource(sourceVersions(source).map(url => sourceInfo(source.card.id, url, source.episode.id)))
          if (info?.videoUrl) return { cardId: source.card.id, sourceEpisodeId: source.episode.id,
            videoUrl: info.videoUrl, sourceLabel: sourceLabel(source) }
        }))
        const currentIndex = sourceCards.findIndex(source => source.episode.id === episodeId && source.card.id === cardId)
        const precedingSources = projectSources.slice(0, currentIndex).reverse().filter(source => source !== undefined)
        result.previousPlayableSource = precedingSources[0]
        result.projectSources = [...precedingSources, ...projectSources.slice(currentIndex).filter(source => source !== undefined)]
      }
      if (!selectedOnly && previousEpisode) {
        const sources = await Promise.all(previousEpisode.cards.map(async (card: ScriptVideoCard) => {
          const entry = sourceCards.find(source => source.episode.id === previousEpisode.id && source.card.id === card.id)!
          const info = await playableSource(sourceVersions(entry).map(url => sourceInfo(card.id, url)))
          if (info?.videoUrl && info.sourceLabel) return { cardId: card.id, videoUrl: info.videoUrl, sourceLabel: info.sourceLabel }
        }))
        result.previousEpisodeSources = sources.filter(source => source !== undefined)
      }
      type EditablePlan = Pick<(typeof plans)[number], 'range' | 'choice' | 'source'>
      const editablePlans: EditablePlan[] = [...plans]
      if (!plans.some(plan => !plan.range.frameId)) editablePlans.unshift({
        range: fallbackScriptVideoLightingRange(card.shots?.length ?? 0),
      })
      for (const plan of editablePlans) {
        const { startShot, endShot, sceneName } = plan.range
        const { source } = plan
        const mode = plan.choice?.mode ?? 'off'
        const info = mode === 'manual'
          ? await playableSource([sourceInfo(source?.cardId, source?.videoUrl, source?.sourceEpisodeId)])
          : adjacentCandidate
        const frameId = plan.range.frameId
        if (frameId) {
          if (plan.choice?.mode === 'image') {
            frames.push({
              kind: 'frame',
              frameId,
              mode: 'image',
              state: 'missing',
              imageUrl: plan.choice.imageUrl,
              sourceLabel: plan.choice.imageName || '自定义图片',
              instruction: card.referenceFrameSettings?.frames?.[frameId]?.instruction,
            })
            continue
          }
          frames.push({ kind: 'frame', frameId, mode, state: 'missing', ...info,
            seconds: source?.manualSeconds, instruction: card.referenceFrameSettings?.frames?.[frameId]?.instruction })
          continue
        }
        result.lighting.push({ kind: 'lighting', startShot, ...(card.shots?.length && { endShot }), sceneName, mode,
          state: mode === 'off' ? 'off' : 'missing',
          ...info, ...(info && { seconds: source?.manualSeconds }) })
      }
      const tailMode = tailChoice?.mode ?? 'off'
      const tailInfo = tailMode === 'manual'
        ? await playableSource([sourceInfo(selectedTail?.previousCardId, selectedTail?.videoUrl, selectedTail?.sourceEpisodeId)])
        : adjacentCandidate
      result.tail = { kind: 'tail', mode: tailMode, state: tailMode === 'off' ? 'off' : 'missing',
        ...tailInfo, ...(tailInfo && { seconds: selectedTail?.manualSeconds }) }
      const framesById = new Map(frames.map(row => [row.frameId, row]))
      if (seek) {
        const row: ScriptVideoReferenceFrameRow | undefined = body.kind === 'tail' ? result.tail :
          body.kind === 'frame' ? framesById.get(body.frameId) ??
            { kind: 'frame', mode: 'off', state: 'off' } :
          result.lighting.find(range => range.startShot === body.startShot)
        const explicit = body.sourceCardId !== undefined
        const listed = result.projectSources?.find(source => source.cardId === body.sourceCardId && source.videoUrl === body.expectedVideoUrl &&
          (body.sourceEpisodeId === undefined || source.sourceEpisodeId === body.sourceEpisodeId))
        const saved = row?.mode === 'manual' && row.sourceCardId === body.sourceCardId &&
          (body.sourceEpisodeId === undefined || row.sourceEpisodeId === body.sourceEpisodeId) ? row.videoUrl : undefined
        const videoUrl = explicit ? [listed?.videoUrl, saved].find(url => url === body.expectedVideoUrl) : row?.videoUrl
        if (body.expectedVideoUrl !== undefined && videoUrl !== body.expectedVideoUrl) {
          throw new ScriptVideoStoreError('参考来源成片已更新，请重新打开选帧。', 409, 'REFERENCE_FRAME_SOURCE_CHANGED')
        }
        const owner = videoUrl && previousScriptVideoRender(project, episodeId, cardId, videoUrl, body.sourceCardId, body.sourceEpisodeId)
        if (!row || !videoUrl || !owner) {
          throw new ScriptVideoStoreError('没有可用的来源成片', 422, 'REFERENCE_FRAME_UNAVAILABLE')
        }
        const seconds = Number(body.seconds.toFixed(3))
        const imageUrl = await extractVideoReferenceFrame(videoUrl, seconds)
        if (!imageUrl) throw new ScriptVideoStoreError('来源视频在该时间点没有可读取的帧', 422, 'REFERENCE_FRAME_TIME')
        result.candidate = { imageUrl, videoUrl, seconds, ...(explicit && { sourceCardId: body.sourceCardId,
          ...(body.sourceEpisodeId && { sourceEpisodeId: body.sourceEpisodeId }) }) }
      }
      const [prepared, tailImage] = await Promise.all([
        prepareScriptVideoLighting(plans),
        selectedTail ? scriptVideoOpeningImage(selectedTail).catch(() => null) : undefined,
      ])
      for (const range of prepared.ranges) {
        if (!range.imageUrl) continue
        const row = range.frameId ? framesById.get(range.frameId)
          : result.lighting.find(item => item.startShot === range.startShot)
        if (row) { row.imageUrl = range.imageUrl; row.state = 'ready' }
      }
      if (result.tail && tailImage) { result.tail.imageUrl = tailImage; result.tail.state = 'ready' }
      return success(c, result)
    } catch (error) { return respondError(c, error) }
  })

  app.post('/projects/:id/episodes/:episodeId/final-prompt', async (c) => {
    try {
      c.header('Cache-Control', 'no-store')
      const id = c.req.param('id'), episodeId = c.req.param('episodeId')
      const body = await c.req.json().catch(() => null)
      if (typeof body?.cardId !== 'string' || !body.cardId) {
        throw new ScriptVideoStoreError('无效的分镜')
      }
      const promptMode = readVideoPromptMode(body.promptMode)
      if (body.jobId !== undefined) {
        if (typeof body.jobId !== 'string' || !body.jobId) throw new ScriptVideoStoreError('无效的视频任务')
        const { project, jobs } = await store.episodeSnapshot(id, episodeId)
        const episode = episodeOf(project, episodeId)
        const job = jobs.find(item => item.id === body.jobId && item.projectId === id && item.episodeId === episodeId &&
          item.cardId === body.cardId && item.action === 'video')
        if (!job) throw new ScriptVideoStoreError('视频任务不属于本段', 404, 'NOT_FOUND')
        const card = episode.cards?.find((item: any) => item.id === body.cardId)
        const task = episode.tasks?.find((item: any) => item.id === job.id && item.taskId === job.taskId)
        const result = job.taskId && getScriptVideoSubmissionPrompt(job.taskId, project.assets,
          job.videoReferenceNames, task?.continuation, task?.lightingRanges,
          episode.production?.stylePreset || project.settings?.stylePreset,
          card?.preservePromptFormat === true)
        if (!result) throw new ScriptVideoStoreError('该任务暂无可查看的提交提示词', 404, 'VIDEO_PROMPT_UNAVAILABLE')
        return success(c, result)
      }
      const hasSelection = body.configId != null || body.model != null
      if (!Number.isSafeInteger(body.cardVersion) || hasSelection &&
          (!Number.isSafeInteger(body.configId) || body.configId <= 0 || typeof body.model !== 'string' || !body.model.trim() ||
          typeof body.aspectRatio !== 'string' || (body.resolution !== undefined && typeof body.resolution !== 'string'))) {
        throw new ScriptVideoStoreError('视频模型配置或分镜版本无效')
      }
      const duration = scriptVideoDurationOverride(body.duration)
      if (body.duration !== undefined && duration === undefined) {
        throw new ScriptVideoStoreError('生成时长须为 1–30 的整数秒')
      }
      const { project } = await store.episodeSnapshot(id, episodeId, true)
      const episode = episodeOf(project, episodeId)
      const card = episode.cards.find((item: any) => item.id === body.cardId)
      if (!card) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
      if (card.version !== body.cardVersion) throw new ScriptVideoStoreError('分镜已更新，请刷新后重试', 409, 'CONFLICT')
      const stylePreset = episode.production?.stylePreset || project.settings?.stylePreset
      if (card.manuallyAdded) {
        if (!card.finalPromptEdit && !hasScriptVideoPromptBody(card.prompt, stylePreset))
          throw new ScriptVideoStoreError('请先输入本段视频提示词', 422, 'PROMPT_REQUIRED')
      } else {
        requireSynchronized([card])
        if (!card.prompt?.trim() || !Array.isArray(card.shots) || !card.shots.length)
          throw new ScriptVideoStoreError('请先生成本段提示词和分镜脚本', 422, 'STORYBOARD_REQUIRED')
      }
      const cast = episode.production?.characters
      const warnings = new Set<string>()
      if (hasSelection) {
        if (!card.manuallyAdded && !card.preservePromptFormat) requireStoryboardSource(episode)
        if (!card.manuallyAdded) {
          try {
            dependencies.assertScriptVideoFormal({ production: episode.production, script: episode.confirmedScript,
              assets: project.assets, cards: [card], scope: 'card' })
          } catch (error) {
            if (!(error instanceof ScriptVideoAIError)) throw error
            for (const message of error.issues.length ? error.issues.map(issue => issue.message) : [error.message]) warnings.add(message)
          }
        }
      }
      const lightingPlan = planScriptVideoLighting(project, episodeId)[card.id] || []
      try {
        const tailChoice = card.referenceFrameSettings?.tail
        const source = manualScriptVideoContinuationSource(project, episodeId, card.id, tailChoice)
        if (!source && tailChoice?.mode === 'manual')
          warnings.add('手选尾帧的来源成片已不可用，请重新选帧或移除该参考。')
        const lighting = await prepareScriptVideoLighting(lightingPlan)
        for (const warning of lighting.warnings) warnings.add(warning)
        const result = await previewScriptVideoPrompt({ card, assets: project.assets, episodeAssetIds: deliveryEpisodeAssetIds(project, episode), cast, stylePreset, projectId: id, episodeId,
          selection: hasSelection ? {
            configId: body.configId, model: body.model, aspectRatio: body.aspectRatio,
            resolution: body.resolution ?? episodeVideoResolution(project, episode, { cardId: card.id, model: body.model }),
          } : undefined,
          duration,
          promptMode: projectVideoPromptMode(project, promptMode),
          continuationSource: source,
          lightingRanges: lighting.ranges.map(({ source, sceneKey, ...range }) => range),
        })
        for (const warning of result.warnings ?? []) warnings.add(warning)
        return success(c, { ...result, ...(warnings.size && { warnings: [...warnings] }) })
      } catch (error) {
        throw new ScriptVideoStoreError(safeTaskError(error), 422, 'VIDEO_PROMPT_PREVIEW')
      }
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/continuations', async (c) => {
    try {
      const { cardIds, configId, model, promptMode: requestedPromptMode } = await c.req.json()
      const promptMode = readVideoPromptMode(requestedPromptMode)
      const hasSelection = configId !== undefined || model !== undefined
      if (!Array.isArray(cardIds) || cardIds.some(cardId => typeof cardId !== 'string') ||
          hasSelection && (!Number.isSafeInteger(configId) || configId <= 0 || typeof model !== 'string' || !model.trim())) {
        throw new ScriptVideoStoreError('视频模型配置或分镜无效')
      }
      const id = c.req.param('id'), episodeId = c.req.param('episodeId')
      const { project } = await store.episodeSnapshot(id, episodeId, true)
      const episode = episodeOf(project, episodeId)
      const lightingPlans = Object.entries(planScriptVideoLighting(project, episodeId))
        .filter(([cardId]) => cardIds.includes(cardId))
      const inputs = episode.cards.filter((card: ScriptVideoCard) => cardIds.includes(card.id))
        .map((card: ScriptVideoCard) => {
          const choice = card.referenceFrameSettings?.tail
          const source = manualScriptVideoContinuationSource(project, episodeId, card.id, choice)
          if (!source && choice?.mode === 'manual')
            throw new ScriptVideoStoreError('手选尾帧的来源成片已不可用，请重新选帧或移除该参考。', 422, 'REFERENCE_FRAME_UNAVAILABLE')
          return { card, source }
        })
      const options = { configId, model, promptMode: projectVideoPromptMode(project, promptMode), cast: episode.production?.characters,
        stylePreset: episode.production?.stylePreset || project.settings?.stylePreset }
      try {
        const lightingRanges = Object.create(null)
        for (const [cardId, plans] of lightingPlans) {
          const prepared = await prepareScriptVideoLighting(plans)
          if (prepared.warnings.length) throw new ScriptVideoStoreError(prepared.warnings[0], 422, 'REFERENCE_FRAME_UNAVAILABLE')
          lightingRanges[cardId] = prepared.ranges.map(({ source, sceneKey, ...range }) => range)
        }
        return success(c, await prepareScriptVideoDeliveryReferences(inputs, project.assets, options, lightingRanges))
      } catch (error) {
        throw new ScriptVideoStoreError(error instanceof Error ? error.message : '上一段尾帧准备失败', 422, 'CONTINUATION_FRAME')
      }
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/validate', async (c) => {
    try {
      const { project } = await store.episodeSnapshot(c.req.param('id'), c.req.param('episodeId'))
      const episode = episodeOf(project, c.req.param('episodeId'))
      requireStoryboardSource(episode)
      const body = await c.req.json()
      const promptMode = readVideoPromptMode(body.promptMode)
      if (
        body.expectedRevision !== undefined &&
        body.expectedRevision !== project.revision
      )
        throw new ScriptVideoStoreError(
          '项目已更新，请刷新后重试',
          409,
          'CONFLICT',
        )
      if (body.cardIds === undefined) {
        requireSynchronized(episode.cards)
        dependencies.assertScriptVideoFormal({
          production: episode.production,
          script: episode.confirmedScript,
          assets: project.assets,
          cards: episode.cards,
          scope: 'episode',
        })
      } else {
        if (
          !Array.isArray(body.cardIds) ||
          !body.cardIds.length ||
          new Set(body.cardIds).size !== body.cardIds.length
        )
          throw new ScriptVideoStoreError('请选择要校验的分镜')
        for (const id of body.cardIds) {
          const card = episode.cards.find((item: any) => item.id === id)
          if (!card)
            throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
          requireSynchronized([card])
          dependencies.assertScriptVideoFormal({
            production: episode.production,
            script: episode.confirmedScript,
            assets: project.assets,
            cards: [card],
            scope: 'card',
          })
        }
      }
      const selectedCards = body.cardIds
        ? episode.cards.filter((card: ScriptVideoCard) => body.cardIds.includes(card.id))
        : episode.cards
      const warnings = getScriptVideoContentWarnings({
        production: episode.production, script: episode.confirmedScript, episodeNumber: episode.number,
        // Validate the delivery selection, including when the user has trimmed the timeline.
        assets: project.assets, cards: selectedCards, scope: 'card',
      })
      if (body.prepareReferenceImages && (!episode.modelName || isSeedance25Model(episode.modelName))) {
        const selected = body.cardIds && new Set<string>(body.cardIds)
        const cards: ScriptVideoCard[] = selected ? episode.cards.filter((card: ScriptVideoCard) => selected.has(card.id)) : episode.cards
        const model = episode.modelName || 'doubao-seedance-2-5-260628'
        try {
          const referenceImages = await prepareScriptVideoArchiveImages(cards, project.assets, {
            model: episode.modelName, provider: episode.modelProvider, promptMode: projectVideoPromptMode(project, promptMode), cast: episode.production?.characters,
            stylePreset: episode.production?.stylePreset || project.settings?.stylePreset,
          }, card => episodeVideoResolution(project, episode, { cardId: card.id, model, provider: 'volcengine' }))
          return success(c, { ok: true, warnings, referenceImages })
        } catch (error) {
          throw new ScriptVideoStoreError(error instanceof Error ? error.message : '交付参考图准备失败', 422, 'REFERENCE_IMAGE')
        }
      }
      return success(c, { ok: true, warnings })
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post(
    '/projects/:id/episodes/:episodeId/:action{outline|storyboard|revisions}',
    async (c) => {
      try {
        const id = c.req.param('id'),
          episodeId = c.req.param('episodeId'),
          action = c.req.param('action') as Action
        const session = scriptVideoSession(c.req.header(SESSION_HEADER))
        const body = await c.req.json()
        const requestedMode = action === 'storyboard'
          ? body.storyboardMode ?? DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE
          : undefined
        if (requestedMode !== undefined && !isScriptVideoStoryboardMode(requestedMode))
          throw new ScriptVideoStoreError('分镜模式无效，请选择内置模式或有效的自定义分镜模板')
        const accessCtx = resolveAccessContext(c)
        const requestedTemplateId = customStoryboardTemplateId(requestedMode)
        const requestedCustomTemplate = requestedTemplateId
          ? await store.getStoryboardTemplate(requestedTemplateId)
          : undefined
        if (requestedTemplateId && (!requestedCustomTemplate || !canAccessResource(accessCtx, requestedCustomTemplate)))
          throw new ScriptVideoStoreError('所选自定义分镜模板不存在，请重新选择或先创建模板', 404, 'TEMPLATE_NOT_FOUND')
        if (body.combatMode !== undefined && !isScriptVideoCombatMode(body.combatMode))
          throw new ScriptVideoStoreError('打斗提示词模式无效，请选择内置打斗或有效的自定义打斗模板')
        const combatTemplatesById = new Map((await store.listCombatTemplates()).map(item => [item.id, item]))
        const requestedCombatTemplateId = customCombatTemplateId(body.combatMode)
        if (body.combatEnabled !== false && requestedCombatTemplateId && !combatTemplatesById.has(requestedCombatTemplateId))
          throw new ScriptVideoStoreError('所选自定义打斗模板不存在，请重新选择或先创建模板', 404, 'COMBAT_TEMPLATE_NOT_FOUND')
        if (body.assetExtractionMode !== undefined && !isScriptVideoAssetExtractionMode(body.assetExtractionMode))
          throw new ScriptVideoStoreError('资产提取模板模式无效，请选择内置模板或有效的自定义资产提取模板')
        const requestedAssetExtractionTemplateId = customAssetExtractionTemplateId(body.assetExtractionMode)
        const requestedAssetExtractionTemplate = requestedAssetExtractionTemplateId
          ? await store.getAssetExtractionTemplate(requestedAssetExtractionTemplateId)
          : undefined
        if (requestedAssetExtractionTemplateId && (!requestedAssetExtractionTemplate || !canAccessResource(accessCtx, requestedAssetExtractionTemplate)))
          throw new ScriptVideoStoreError('所选自定义资产提取模板不存在，请重新选择或先创建模板', 404, 'ASSET_EXTRACTION_TEMPLATE_NOT_FOUND')
        if (
          action === 'revisions' &&
          (typeof body.cardId !== 'string' ||
            typeof body.instruction !== 'string' ||
            !body.instruction.trim() ||
            body.instruction.length > 10000)
        )
          throw new ScriptVideoStoreError(
            '请选择分镜并填写修改意见（最多 10000 字符）',
          )
        if (
          action === 'revisions' &&
          body.sourcePrompt !== undefined &&
          (typeof body.sourcePrompt !== 'string' ||
            !body.sourcePrompt.trim() ||
            body.sourcePrompt.length > 50000)
        )
          throw new ScriptVideoStoreError(
            '待调整提示词不能为空且不能超过 50000 字符',
          )
        const prepared = await store.mutateEpisode(id, episodeId, (record) => {
          const ep = episodeOf(record.project, episodeId)
          const storyboardMode = requestedMode ?? (action !== 'outline' && isScriptVideoStoryboardMode(ep.storyboardMode) ? ep.storyboardMode : undefined)

          if (action === 'revisions') requireStoryboardSource(ep)
          else requireConfirmed(ep)
          const autoSelectCharacterBases = body.autoSelectCharacterBases ?? record.project.settings?.autoSelectCharacterBases
          if (autoSelectCharacterBases !== undefined && (!Array.isArray(autoSelectCharacterBases) || autoSelectCharacterBases.length >= 100 || autoSelectCharacterBases.some((name: unknown) => typeof name !== 'string' || !name.trim() || name.length > 100)))
            throw new ScriptVideoStoreError('允许模型选择造型的人物名单无效')
          if (
            record.jobs.some(
              (item) =>
                item.episodeId === episodeId &&
                item.action !== 'video' &&
                (item.status === 'queued' || item.status === 'running'),
            )
          )
            throw new ScriptVideoStoreError(
              '该分集已有文字生成任务正在执行，请等待完成',
              409,
              'AI_ACTIVE',
            )
          const base = digest(record.project, episodeId, action, body.cardId)
          const effectiveCombat = (body.combatEnabled ?? record.project.settings?.combatEnabled) !== false
          const effectiveCombatMode = isScriptVideoCombatMode(body.combatMode ?? record.project.settings?.combatMode)
            ? (body.combatMode ?? record.project.settings?.combatMode) as ScriptVideoCombatMode
            : DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
          const effectiveCombatTemplateId = effectiveCombat ? customCombatTemplateId(effectiveCombatMode) : undefined
          const effectiveCustomCombatTemplate = effectiveCombatTemplateId ? combatTemplatesById.get(effectiveCombatTemplateId) : undefined
          if (action === 'storyboard' && effectiveCombatTemplateId && !effectiveCustomCombatTemplate) {
            throw new ScriptVideoStoreError('所选自定义打斗模板不存在，请重新选择或先创建模板', 404, 'COMBAT_TEMPLATE_NOT_FOUND')
          }
          const resumeSnapshot = action === 'storyboard' && storyboardMode
            ? storyboardResumeSnapshot(record.project, episodeId, body, storyboardMode, requestedCustomTemplate, effectiveCustomCombatTemplate)
            : undefined
          const resumeKey = resumeSnapshot?.key
          const resumable = resumeKey ? record.jobs.slice().reverse().filter(item =>
            item.action === 'storyboard' && item.episodeId === episodeId && item.resumeKey &&
            (item.status === 'canceled' || hasResumableStoryboardCheckpoint(item))) : []
          const lastResume = resumable.find(item => item.resumeKey === resumeKey)
          const previous = lastResume && hasResumableStoryboardCheckpoint(lastResume) ? lastResume : undefined
          const retryCurrentSegment = previous?.code === 'STORYBOARD_REPAIRS_EXHAUSTED' &&
            (previous.progress?.batchSize ?? 0) >= 1 &&
            (body.retryCurrentSegment === true || body.restartAfterRepairs === true)
          if (action === 'storyboard' && body.resumeFromJobId !== undefined &&
              (!previous || previous.id !== body.resumeFromJobId ||
                (previous.code === 'STORYBOARD_REPAIRS_EXHAUSTED' && !retryCurrentSegment))) {
            const requested = record.jobs.find(item => item.id === body.resumeFromJobId && item.action === 'storyboard' && item.episodeId === episodeId)
            const reason = resumeSnapshot
              ? describeStoryboardResumeMismatch({ requested, previous, lastResume, current: resumeSnapshot, retryCurrentSegment })
              : '当前剧本、素材或设置已变化，请重新生成整集。'
            throw new ScriptVideoStoreError(reason, 409, 'RESUME_MISMATCH')
          }
          if (body.retryCurrentSegment === true && !retryCurrentSegment)
            throw new ScriptVideoStoreError('当前没有可继续修复的失败片段，请刷新任务状态。', 409, 'RESUME_MISMATCH')
          const freshAfterFailure = body.restartFromScript === true || previous?.code === 'STORYBOARD_SKILL_CHANGED' ||
            previous?.code === 'STORYBOARD_REPAIRS_EXHAUSTED' && body.restartAfterRepairs === true && !retryCurrentSegment
          const checkpoint = previous?.checkpoint && !freshAfterFailure ? structuredClone(previous.checkpoint) : undefined
          if (checkpoint && retryCurrentSegment) {
            // Explicitly retry only the pending segment, retaining all accepted cards
            // and its candidate. Ordinary interruption/resume keeps the used budget.
            checkpoint.segmentRepairAttempts = 0
            delete checkpoint.repairCardId
            checkpoint.repairFeedback = []
          }
          const now = new Date().toISOString()
          const job: ScriptVideoJob & { action: Action } = {
            id: `job-${randomUUID()}`,
            projectId: id,
            episodeId,
            action,
            status: 'queued',
            ...(action === 'revisions' ? { cardId: body.cardId } : {}),
            createdAt: now,
            updatedAt: now,
            ...(storyboardMode && { storyboardMode }),
            ...(resumeSnapshot ? {
              resumeKey: resumeSnapshot.key,
              resumeParts: resumeSnapshot.parts,
              ...(checkpoint ? { checkpoint } : {}),
              ...(previous?.assetExtractionCheckpoint && !freshAfterFailure && { assetExtractionCheckpoint: structuredClone(previous.assetExtractionCheckpoint) }),
              progress: checkpoint && previous?.progress
                ? { ...structuredClone(previous.progress), ...(retryCurrentSegment && { segmentRepairAttempts: 0 }) }
                : { phase: dependencies.extractScriptVideoAssets && ep.assetSourceDigest !== episodeAssetSourceDigest(ep.confirmedScript)
                    ? 'extracting' as const
                    : isCustomScriptVideoStoryboardMode(storyboardMode)
                      ? 'generating' as const
                      : 'planning' as const, completed: 0, total: 0 },
            } : {}),
          }
          record.jobs.push(job)
          return {
            result: { job, project: structuredClone(record.project), base },
          }
        })
        const controller = new AbortController()
        aiJobControllers.set(prepared.job.id, controller)
        void runAIJob(
          prepared.job,
          prepared.project,
          prepared.base,
          body,
          controller.signal,
        ).finally(() => aiJobControllers.delete(prepared.job.id)).catch(() => {})
        return created(c, publicScriptVideoJob(prepared.job))
      } catch (e) {
        return respondError(c, e)
      }
    },
  )
  app.get('/projects/:id/storyboards/jobs', async (c) => {
    try {
      const id = c.req.param('id')
      c.header('Cache-Control', 'no-store')
      return success(c, {
        jobs: await listLatestStoryboardJobs(id),
        concurrency: DEFAULT_BATCH_STORYBOARD_CONCURRENCY,
      })
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post('/projects/:id/storyboards/batch', async (c) => {
    try {
      const id = c.req.param('id')
      const body = await c.req.json().catch(() => ({})) || {}
      const requestedMode = body.storyboardMode ?? DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE
      if (!isScriptVideoStoryboardMode(requestedMode))
        throw new ScriptVideoStoreError('分镜模式无效，请选择内置模式或有效的自定义分镜模板')
      const accessCtx = resolveAccessContext(c)
      const requestedTemplateId = customStoryboardTemplateId(requestedMode)
      const requestedCustomTemplate = requestedTemplateId
        ? await store.getStoryboardTemplate(requestedTemplateId)
        : undefined
      if (requestedTemplateId && (!requestedCustomTemplate || !canAccessResource(accessCtx, requestedCustomTemplate)))
        throw new ScriptVideoStoreError('所选自定义分镜模板不存在，请重新选择或先创建模板', 404, 'TEMPLATE_NOT_FOUND')
      if (body.combatMode !== undefined && !isScriptVideoCombatMode(body.combatMode))
        throw new ScriptVideoStoreError('打斗提示词模式无效，请选择内置打斗或有效的自定义打斗模板')
      const combatTemplatesById = new Map((await store.listCombatTemplates()).map(item => [item.id, item]))
      const requestedCombatTemplateId = customCombatTemplateId(body.combatMode)
      if (body.combatEnabled !== false && requestedCombatTemplateId && !combatTemplatesById.has(requestedCombatTemplateId))
        throw new ScriptVideoStoreError('所选自定义打斗模板不存在，请重新选择或先创建模板', 404, 'COMBAT_TEMPLATE_NOT_FOUND')
      if (body.assetExtractionMode !== undefined && !isScriptVideoAssetExtractionMode(body.assetExtractionMode))
        throw new ScriptVideoStoreError('资产提取模板模式无效，请选择内置模板或有效的自定义资产提取模板')
      const requestedAssetExtractionTemplateId = customAssetExtractionTemplateId(body.assetExtractionMode)
      const requestedAssetExtractionTemplate = requestedAssetExtractionTemplateId
        ? await store.getAssetExtractionTemplate(requestedAssetExtractionTemplateId)
        : undefined
      if (requestedAssetExtractionTemplateId && (!requestedAssetExtractionTemplate || !canAccessResource(accessCtx, requestedAssetExtractionTemplate)))
        throw new ScriptVideoStoreError('所选自定义资产提取模板不存在，请重新选择或先创建模板', 404, 'ASSET_EXTRACTION_TEMPLATE_NOT_FOUND')
      const rawConcurrency = body.concurrency
      const concurrency = Number.isInteger(rawConcurrency) && rawConcurrency >= 1 && rawConcurrency <= MAX_BATCH_STORYBOARD_CONCURRENCY
        ? rawConcurrency
        : DEFAULT_BATCH_STORYBOARD_CONCURRENCY
      const force = body.force === true
      const episodeFilter = Array.isArray(body.episodeIds) && body.episodeIds.length
        ? new Set(body.episodeIds.filter((value: unknown): value is string => typeof value === 'string' && value.length > 0))
        : undefined

      const project = await store.get(id)
      const extractionJobs = await store.assetExtractionJobsFor(id)
      const activeExtractionJobs = extractionJobs.list(id).filter(item => item.status === 'running')
      const projectWideExtracting = activeExtractionJobs.some(item => !item.episodeIds?.length)
      const extractingEpisodeIds = new Set(activeExtractionJobs.flatMap(item => item.episodeIds ?? []))
      const existingJobs = await store.listJobs(id)
      const activeStoryboardEpisodeIds = new Set(
        existingJobs
          .filter(item => item.action !== 'video' && (item.status === 'queued' || item.status === 'running'))
          .map(item => item.episodeId),
      )

      const sortedEpisodes = [...project.episodes].sort((a, b) => a.number - b.number)
      const targets: typeof sortedEpisodes = []
      let skippedUnextracted = 0
      let skippedExtracting = 0
      let skippedRunning = 0
      for (const episode of sortedEpisodes) {
        if (episodeFilter && !episodeFilter.has(episode.id)) continue
        const scriptText = scriptVideoEpisodeAssetScript(episode)
        if (!scriptText) continue
        if (!episodeFilter && !force && hasScriptVideoStoryboard(episode)) continue
        if (activeStoryboardEpisodeIds.has(episode.id)) {
          skippedRunning++
          continue
        }
        if (projectWideExtracting || extractingEpisodeIds.has(episode.id)) {
          skippedExtracting++
          continue
        }
        if (!scriptVideoEpisodeAssetsReady(episode)) {
          skippedUnextracted++
          continue
        }
        targets.push(episode)
      }

      if (!targets.length) {
        if (skippedRunning > 0) {
          return success(c, {
            status: 'running' as const,
            started: 0,
            concurrency,
            skippedUnextracted,
            skippedExtracting,
            jobs: await listLatestStoryboardJobs(id),
          })
        }
        if (skippedExtracting > 0) {
          throw new ScriptVideoStoreError('部分分集正在提取资产，请等资产提取完成后再一键生成分镜。', 409, 'EXTRACTION_ACTIVE')
        }
        if (skippedUnextracted > 0) {
          throw new ScriptVideoStoreError(`有 ${skippedUnextracted} 集尚未提取资产，请先「一键提取资产」后再生成分镜。`, 400, 'ASSETS_NOT_EXTRACTED')
        }
        if (!sortedEpisodes.some(scriptVideoEpisodeAssetScript)) {
          throw new ScriptVideoStoreError('请先导入或保存剧本。')
        }
        return success(c, {
          status: 'up-to-date' as const,
          started: 0,
          concurrency,
          skippedUnextracted: 0,
          skippedExtracting: 0,
          jobs: await listLatestStoryboardJobs(id),
        })
      }

      const pool = storyboardPoolFor(id, concurrency)
      let startedCount = 0
      const jobPayload = {
        ...body,
        storyboardMode: requestedMode,
      }
      for (const target of targets) {
        const prepared = await store.mutateEpisode(id, target.id, (record) => {
          const ep = episodeOf(record.project, target.id)
          if (record.jobs.some(item =>
            item.episodeId === target.id && item.action !== 'video' &&
            (item.status === 'queued' || item.status === 'running'))) {
            return { result: null, recordChanged: false }
          }
          const rawScript = ep.script?.trim() || ep.confirmedScript?.trim() || ''
          if (!rawScript) return { result: null, recordChanged: false }
          if (!ep.confirmed || (ep.script?.trim() && ep.confirmedScript.trim() !== ep.script.trim())) {
            ep.confirmedScript = ep.script?.trim() ? ep.script : ep.confirmedScript
            ep.confirmed = true
          }
          const autoSelectCharacterBases = body.autoSelectCharacterBases ?? record.project.settings?.autoSelectCharacterBases
          if (autoSelectCharacterBases !== undefined && (!Array.isArray(autoSelectCharacterBases) || autoSelectCharacterBases.length >= 100 || autoSelectCharacterBases.some((name: unknown) => typeof name !== 'string' || !name.trim() || name.length > 100)))
            throw new ScriptVideoStoreError('允许模型选择造型的人物名单无效')
          const effectiveCombat = (body.combatEnabled ?? record.project.settings?.combatEnabled) !== false
          const effectiveCombatMode = isScriptVideoCombatMode(body.combatMode ?? record.project.settings?.combatMode)
            ? (body.combatMode ?? record.project.settings?.combatMode) as ScriptVideoCombatMode
            : DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
          const effectiveCombatTemplateId = effectiveCombat ? customCombatTemplateId(effectiveCombatMode) : undefined
          const effectiveCustomCombatTemplate = effectiveCombatTemplateId ? combatTemplatesById.get(effectiveCombatTemplateId) : undefined
          if (effectiveCombatTemplateId && !effectiveCustomCombatTemplate) {
            throw new ScriptVideoStoreError('所选自定义打斗模板不存在，请重新选择或先创建模板', 404, 'COMBAT_TEMPLATE_NOT_FOUND')
          }
          const resumeSnapshot = storyboardResumeSnapshot(record.project, target.id, jobPayload, requestedMode, requestedCustomTemplate, effectiveCustomCombatTemplate)
          const resumeKey = resumeSnapshot.key
          const resumable = record.jobs.slice().reverse().filter(item =>
            item.action === 'storyboard' && item.episodeId === target.id && item.resumeKey &&
            (item.status === 'canceled' || hasResumableStoryboardCheckpoint(item)))
          const lastResume = resumable.find(item => item.resumeKey === resumeKey)
          const previous = lastResume && hasResumableStoryboardCheckpoint(lastResume) ? lastResume : undefined
          const freshAfterFailure = body.restartFromScript === true || previous?.code === 'STORYBOARD_SKILL_CHANGED' ||
            previous?.code === 'STORYBOARD_REPAIRS_EXHAUSTED'
          const checkpoint = previous?.checkpoint && !freshAfterFailure ? structuredClone(previous.checkpoint) : undefined
          const now = new Date().toISOString()
          const job: ScriptVideoJob & { action: Action } = {
            id: `job-${randomUUID()}`,
            projectId: id,
            episodeId: target.id,
            action: 'storyboard',
            status: 'queued',
            createdAt: now,
            updatedAt: now,
            storyboardMode: requestedMode,
            resumeKey: resumeSnapshot.key,
            resumeParts: resumeSnapshot.parts,
            ...(checkpoint ? { checkpoint } : {}),
            ...(previous?.assetExtractionCheckpoint && !freshAfterFailure && { assetExtractionCheckpoint: structuredClone(previous.assetExtractionCheckpoint) }),
            progress: checkpoint && previous?.progress
              ? structuredClone(previous.progress)
              : { phase: isCustomScriptVideoStoryboardMode(requestedMode) ? 'generating' as const : 'planning' as const, completed: 0, total: 0 },
          }
          record.jobs.push(job)
          return { result: { job } }
        })
        if (!prepared) continue
        startedCount++
        const controller = new AbortController()
        aiJobControllers.set(prepared.job.id, controller)
        void (async () => {
          let releaseSlot: (() => void) | undefined
          try {
            releaseSlot = await pool.acquire(controller.signal)
            controller.signal.throwIfAborted()
            const freshProject = await store.get(id)
            controller.signal.throwIfAborted()
            const freshBase = digest(freshProject, prepared.job.episodeId, 'storyboard')
            await runAIJob(prepared.job, freshProject, freshBase, jobPayload, controller.signal)
          } catch {
            // Aborted while waiting for a concurrency slot or handled inside runAIJob.
          } finally {
            releaseSlot?.()
            aiJobControllers.delete(prepared.job.id)
          }
        })()
      }

      return created(c, {
        status: 'running' as const,
        started: startedCount,
        concurrency,
        skippedUnextracted,
        skippedExtracting,
        jobs: await listLatestStoryboardJobs(id),
      })
    } catch (e) {
      return respondError(c, e)
    }
  })
  app.post('/projects/:id/storyboards/cancel-all', async (c) => {
    try {
      const id = c.req.param('id')
      const session = scriptVideoSession(c.req.header(SESSION_HEADER))
      const all = await store.listJobs(id)
      const active = all.filter(item => item.action === 'storyboard' && (item.status === 'queued' || item.status === 'running'))
      let canceledCount = 0
      for (const item of active) {
        try {
          const canceled = await store.cancelTextJob(id, item.id, session)
          if (canceled.status === 'canceled') {
            aiJobControllers.get(item.id)?.abort()
            canceledCount++
          }
        } catch {
          // Job may have already finished before cancel ran.
        }
      }
      return success(c, {
        canceledCount,
        jobs: await listLatestStoryboardJobs(id),
      })
    } catch (e) {
      return respondError(c, e)
    }
  })
  function commitStoryboardOrOutlineResult(
    record: { project: ScriptVideoProject },
    target: ScriptVideoProject['episodes'][number],
    current: ScriptVideoJob,
    result: { cards: any[]; production?: any; skillReads?: string[]; attempts?: number; warnings?: any[] },
  ) {
    const cards = result.cards
    const retimed = current.action === 'storyboard' && (
      cards.length !== target.cards.length ||
      cards.some((card, i) => card.id !== target.cards[i]?.id || card.duration !== target.cards[i]?.duration)
    )
    if (current.action === 'outline' || retimed) assertOutlineDurationPolicy(cards)
    // Keep the complete previously produced storyboard (including prompt
    // history and video references) before replacing it with AI output.
    if (current.action === 'storyboard' && !result.production) throw new ScriptVideoStoreError('正式分镜缺少制作规格和人物声音', 422, 'PRODUCTION_MISSING')
    if (current.action === 'storyboard') dependencies.assertScriptVideoFormal({ script: target.confirmedScript, assets: record.project.assets, cards, production: result.production })
    if (target.production || target.cards.some((card: any) => Array.isArray(card.shots) && card.shots.length && typeof card.prompt === 'string' && card.prompt.trim())) {
      target.generationsHistory ||= []
      target.generationsHistory.push({ id: `generation-${randomUUID()}`, createdAt: new Date().toISOString(), sourceRevision: record.project.revision, sourceScript: target.confirmedScript, production: structuredClone(target.production), cards: structuredClone(target.cards) })
    }
    target.cards = cards.map((card) => {
      const previous = target.cards.find(
        (item: any) => item.id === card.id,
      )
      const { manuallyAdded: _manualOrigin, referenceFrameSettings: _snapshotFrames, referenceVideos: _snapshotVideos, ...generated } = card
      const videoVersions = previous ? listScriptVideoVersions(previous) : []
      return {
        ...generated,
        ...(previous?.referenceFrameSettings && { referenceFrameSettings: previous.referenceFrameSettings }),
        ...(previous?.referenceVideos && { referenceVideos: previous.referenceVideos }),
        promptNeedsSync: false,
        videoUrl: retimed && (previous?.duration !== card.duration || previous?.prompt !== card.prompt)
          ? undefined : previous?.videoUrl,
        ...(videoVersions.length && { videoVersions }),
        status: 'draft',
        version: previous ? (Number(previous.version) || 0) + 1 : 1,
      }
    })
    if (target.videoResolutions) {
      const cardIds = new Set(cards.map(card => card.id))
      for (const id of Object.keys(target.videoResolutions)) if (!cardIds.has(id)) delete target.videoResolutions[id]
      if (!Object.keys(target.videoResolutions).length) delete target.videoResolutions
    }
    target.selectedCardId = target.cards[0]?.id || ''
    if (current.action === 'outline') {
      target.outlineDurationPolicy = OUTLINE_DURATION_POLICY
      target.outlineConfirmed = false
      target.stage = 'outline'
      delete target.production
    } else {
      target.production = structuredClone(result.production)
      target.storyboardMode = current.storyboardMode
      target.outlineConfirmed = true
      target.stage = 'production'
      refreshScriptVideoAssetPlan(target, record.project.assets)
      if (retimed) target.outlineDurationPolicy = OUTLINE_DURATION_POLICY
      current.progress = { phase: 'validating', completed: cards.length, total: cards.length, repairAttempts: current.progress?.repairAttempts || 0 }
    }
    current.result = {
      skillReads: result.skillReads,
      attempts: result.attempts,
      warnings: result.warnings ?? [],
      ...(retimed ? { timing: {
        segments: cards.length,
        seconds: Number(cards.reduce((sum, card) => sum + card.duration, 0).toFixed(3)),
      } } : {}),
    }
    current.status = 'completed'
    delete current.checkpoint
    current.updatedAt = new Date().toISOString()
  }

  async function runAIJob(
    job: ScriptVideoJob & { action: Action },
    project: ScriptVideoProject,
    base: string,
    body: any,
    signal: AbortSignal,
  ) {
    try {
      const started = await store.mutateEpisode(job.projectId, job.episodeId, (record) => {
        const current = record.jobs.find((item) => item.id === job.id)
        if (current?.status !== 'queued') return { result: false, recordChanged: false }
        current.status = 'running'
        current.updatedAt = new Date().toISOString()
        return { result: true }
      })
      if (!started || signal.aborted) return
      const ep = episodeOf(project, job.episodeId)
      const extract = dependencies.extractScriptVideoAssets
      if (job.action === 'storyboard' && extract && !job.checkpoint) {
        const sourceDigest = episodeAssetSourceDigest(ep.confirmedScript)
        if (ep.assetSourceDigest !== sourceDigest) {
          const rawAssetExtractionMode = body.assetExtractionMode ?? project.settings?.assetExtractionMode
          const effectiveAssetExtractionMode: ScriptVideoAssetExtractionMode = isScriptVideoAssetExtractionMode(rawAssetExtractionMode)
            ? rawAssetExtractionMode
            : DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
          const assetTemplateId = customAssetExtractionTemplateId(effectiveAssetExtractionMode)
          const assetTemplate = assetTemplateId ? await store.getAssetExtractionTemplate(assetTemplateId) : undefined
          if (assetTemplateId && !assetTemplate) {
            throw new ScriptVideoStoreError('所选自定义资产提取模板不存在，请重新选择或先创建模板', 404, 'ASSET_EXTRACTION_TEMPLATE_NOT_FOUND')
          }
          const extractSelection = resolveScriptVideoTextSelection({
            configId: body.configId ?? ep.textConfigId,
            model: body.model ?? ep.textModel,
          })
          const extracted = await extract({
            sources: [{ episodeId: ep.id, title: (ep.title || `第${ep.number}集`).slice(0, 400), script: ep.confirmedScript, episodeNumber: ep.number }],
            existingAssets: buildScriptVideoExtractionExistingAssets(project.assets),
            style: project.settings?.stylePreset?.prefix,
            configId: extractSelection.configId,
            model: extractSelection.model,
            ...(assetTemplate && { customTemplate: { id: assetTemplate.id, name: assetTemplate.name, content: assetTemplate.content } }),
            signal,
            checkpoint: job.assetExtractionCheckpoint,
            onCheckpoint: async checkpoint => {
              signal.throwIfAborted()
              await store.mutateEpisode(job.projectId, job.episodeId, record => {
                const current = record.jobs.find(item => item.id === job.id)
                if (current?.status !== 'running' || signal.aborted)
                  throw new ScriptVideoStoreError('文字任务已停止', 409, 'CANCELED')
                current.assetExtractionCheckpoint = checkpoint
                current.updatedAt = new Date().toISOString()
                return { result: null }
              })
            },
          })
          signal.throwIfAborted()
          const extractTemplateId = customStoryboardTemplateId(job.storyboardMode)
          const extractTemplate = extractTemplateId ? await store.getStoryboardTemplate(extractTemplateId) : undefined
          const extractCombatTemplates = new Map((await store.listCombatTemplates()).map(item => [item.id, item]))
          const resolveCombatTemplate = (proj: ScriptVideoProject) => {
            const enabled = (body.combatEnabled ?? proj.settings?.combatEnabled) !== false
            const mode = body.combatMode ?? proj.settings?.combatMode
            const cid = enabled ? customCombatTemplateId(mode) : undefined
            return cid ? extractCombatTemplates.get(cid) : undefined
          }
          const updated = await store.mutateEpisode(job.projectId, job.episodeId, record => {
            const current = record.jobs.find(item => item.id === job.id)
            if (current?.status !== 'running' || signal.aborted)
              throw new ScriptVideoStoreError('文字任务已停止', 409, 'CANCELED')
            const beforeCombatTemplate = resolveCombatTemplate(record.project)
            const beforeExtract = job.storyboardMode ? storyboardResumeSnapshot(record.project, job.episodeId, body, job.storyboardMode, extractTemplate, beforeCombatTemplate) : undefined
            if (digest(record.project, job.episodeId, 'storyboard') !== base || !beforeExtract || beforeExtract.key !== current.resumeKey) {
              const changed = beforeExtract ? formatResumeChangedLabels(current.resumeParts, beforeExtract.parts) : undefined
              throw new ScriptVideoStoreError(`提取期间${changed ?? '剧本、资产或模型设置'}已更新，请重新生成。`, 409, 'STALE')
            }
            const target = episodeOf(record.project, job.episodeId)
            record.project.assets = mergeProjectAssets(record.project.assets, extracted).assets
            target.assetSourceDigest = sourceDigest
            delete current.assetExtractionCheckpoint
            if (target.storyboardMode) refreshScriptVideoAssetPlan(target, record.project.assets)
            current.progress = {
              phase: isCustomScriptVideoStoryboardMode(job.storyboardMode) ? 'generating' : 'planning',
              completed: 0,
              total: 0,
            }
            const nextResume = storyboardResumeSnapshot(record.project, job.episodeId, body, job.storyboardMode!, extractTemplate, beforeCombatTemplate)
            current.resumeKey = nextResume.key
            current.resumeParts = nextResume.parts
            current.updatedAt = new Date().toISOString()
            return { result: { assets: record.project.assets, resumeKey: current.resumeKey, resumeParts: current.resumeParts,
              base: digest(record.project, job.episodeId, 'storyboard') }, documentChanged: true }
          })
          project.assets = updated.assets
          ep.assetSourceDigest = sourceDigest
          job.resumeKey = updated.resumeKey
          job.resumeParts = updated.resumeParts
          base = updated.base
        }
      }
      const defaultVideo = ep.modelKey === '' ? await getActiveConfig('video') : undefined
      const videoModel = defaultVideo?.model ?? ep.modelName
      const episodeAssetIds = planScriptVideoEpisodeAssets({
        script: ep.confirmedScript, episodeNumber: ep.number, assets: project.assets, allowedAssetIds: ep.allowedAssetIds,
      }).assetIds
      const revisionCard: ScriptVideoCard | undefined = job.action === 'revisions'
        ? ep.cards.find((card: ScriptVideoCard) => card.id === body.cardId) : undefined
      if (job.action === 'revisions' && !revisionCard) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
      const explicitRefs = (prompt?: string) => prompt?.includes('@')
        ? annotateScriptVideoAssets(prompt, project.assets, [], { autoBind: true }).mentions
          .filter(hit => hit.explicit && !hit.literal).map(hit => hit.id)
        : []
      const priorReferences = revisionCard && body.sourcePrompt !== undefined ? new Set(explicitRefs(revisionCard.prompt)) : undefined
      const editedReferences = revisionCard && body.sourcePrompt !== undefined && body.sourcePrompt !== revisionCard.prompt
        ? explicitRefs(body.sourcePrompt).filter(id => !priorReferences?.has(id)) : []
      const revisionReferenceIds = revisionCard
        ? [...new Set([...(revisionCard.manualReferenceAssetIds ?? []), ...editedReferences, ...explicitRefs(body.instruction.trim())])]
        : []
      const intentionalAssets = revisionCard ? [
        ...(revisionCard.manualAssetIds ?? (revisionCard.manuallyAdded ? revisionCard.assetIds : [])), ...(revisionCard.manualReferenceAssetIds ?? []),
        ...(revisionCard.assetBindingRequirements ?? []).flatMap(item => item.confirmed && item.assetId ? [item.assetId] : []),
        ...(revisionCard.assetOverrides ?? []).map(item => item.assetId),
      ] : []
      const activeTemplateId = customStoryboardTemplateId(job.storyboardMode)
        ?? (job.action === 'revisions' ? revisionCard?.storyboardTemplateId : undefined)
      const activeCustomTemplate = activeTemplateId ? await store.getStoryboardTemplate(activeTemplateId) : undefined
      if (job.action === 'storyboard' && activeTemplateId && !activeCustomTemplate) {
        throw new ScriptVideoStoreError('所选自定义分镜模板已被删除，请重新选择模板后再试', 404, 'TEMPLATE_NOT_FOUND')
      }
      const effectiveCombatEnabled = (body.combatEnabled ?? project.settings?.combatEnabled) !== false
      const rawEffectiveCombatMode = body.combatMode ?? project.settings?.combatMode
      const effectiveCombatMode: ScriptVideoCombatMode = isScriptVideoCombatMode(rawEffectiveCombatMode)
        ? rawEffectiveCombatMode
        : DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
      const activeCombatTemplateId = effectiveCombatEnabled ? customCombatTemplateId(effectiveCombatMode) : undefined
      const activeCustomCombatTemplate = activeCombatTemplateId ? await store.getCombatTemplate(activeCombatTemplateId) : undefined
      if (job.action === 'storyboard' && activeCombatTemplateId && !activeCustomCombatTemplate) {
        throw new ScriptVideoStoreError('所选自定义打斗模板已被删除，请重新选择打斗模板后再试', 404, 'COMBAT_TEMPLATE_NOT_FOUND')
      }
      const jobTextSelection = resolveScriptVideoTextSelection({
        configId: body.configId ?? ep.textConfigId,
        model: body.model ?? ep.textModel,
      })
      const baseSystemPrompt = body.systemPrompt ?? project.settings?.systemPrompt
      let effectiveSystemPrompt = baseSystemPrompt
      if (job.action === 'storyboard') {
        const epPos = project.episodes.findIndex((item: any) => item.id === ep.id)
        const nextEp = project.episodes.find((item: any) => item.number === ep.number + 1)
          ?? (epPos >= 0 ? project.episodes[epPos + 1] : undefined)
        const nextEpFirstCardScene = nextEp?.cards?.[0]
          ? resolveCardSceneSpan(nextEp.cards[0], project.assets).openingSceneLabel
          : ''
        const nextEpOpeningScene = nextEpFirstCardScene
          || extractScriptFirstSceneName(nextEp?.confirmedScript || nextEp?.script)
        const crossEpHint = buildNextEpisodeTailBlockingHint(ep.number, nextEpOpeningScene)
        effectiveSystemPrompt = [baseSystemPrompt?.trim(), crossEpHint].filter(Boolean).join('\n\n')
      }
      const input: ScriptVideoInput = {
        projectTitle: project.title,
        episodeNumber: ep.number,
        script: ep.confirmedScript,
        assets: project.assets,
        episodeAssetIds: [...new Set([...episodeAssetIds, ...intentionalAssets, ...revisionReferenceIds])],
        signal,
        configId: jobTextSelection.configId,
        model: jobTextSelection.model,
        production: ep.production,
        stylePreset: job.action === 'revisions' ? ep.production?.stylePreset : project.settings?.stylePreset,
        deliverySpecs: {
          aspectRatio: episodeVideoAspectRatio(project, ep, { model: videoModel, provider: defaultVideo?.provider }), videoModel,
          resolution: episodeVideoResolution(project, ep, { cardId: job.cardId, model: videoModel, provider: defaultVideo?.provider }),
        },
        systemPrompt: effectiveSystemPrompt,
        storyboardMode: job.storyboardMode,
        ...(activeCustomTemplate && { customTemplate: activeCustomTemplate }),
        combatEnabled: effectiveCombatEnabled,
        combatMode: effectiveCombatMode,
        ...(activeCustomCombatTemplate && { customCombatTemplate: activeCustomCombatTemplate }),
        autoSelectCharacterBases: body.autoSelectCharacterBases ?? project.settings?.autoSelectCharacterBases,
        characterAppearanceNotes: ep.characterAppearanceNotes,
      }
      const result =
        job.action === 'outline'
          ? await dependencies.generateScriptVideoOutline(input)
          : job.action === 'storyboard'
            ? await dependencies.generateScriptVideoCards(input, undefined, {
                batchSize: await storyboardBatchSize(input.configId, job),
                checkpoint: job.checkpoint,
                onProgress: async (progress, checkpoint) => {
                  signal.throwIfAborted()
                  await store.mutateEpisode(job.projectId, job.episodeId, (record) => {
                    const current = record.jobs.find(item => item.id === job.id)
                    if (!current || current.status !== 'running')
                      throw new ScriptVideoStoreError('文字任务已停止', 409, 'CANCELED')
                    // Commit checkpoints against the job snapshot. The final write checks for concurrent edits.
                    current.progress = structuredClone(progress)
                    current.checkpoint = structuredClone(checkpoint)
                    current.updatedAt = new Date().toISOString()
                    return { result: null }
                  })
                },
              })
            : await dependencies.reviseScriptVideoCard({
                ...input,
                card: {
                  ...revisionCard!,
                  ...(revisionReferenceIds.length && { manualReferenceAssetIds: revisionReferenceIds }),
                  ...(body.sourcePrompt !== undefined
                    ? { prompt: body.sourcePrompt }
                    : {}),
                },
                previousCard:
                  ep.cards[
                    ep.cards.findIndex((item: any) => item.id === body.cardId) -
                      1
                  ],
                instruction: body.instruction.trim(),
              })
      const finalTemplateId = customStoryboardTemplateId(job.storyboardMode)
      const finalCustomTemplate = finalTemplateId ? await store.getStoryboardTemplate(finalTemplateId) : undefined
      const finalCombatTemplates = new Map((await store.listCombatTemplates()).map(item => [item.id, item]))
      await store.mutateEpisode(job.projectId, job.episodeId, (record) => {
        const current = record.jobs.find((item) => item.id === job.id)
        if (current?.status !== 'running' || signal.aborted) return { result: null, recordChanged: false }
        const target = episodeOf(record.project, job.episodeId)
        const removedTarget = job.action === 'revisions' && !target.cards.some((card: { id: string }) => card.id === body.cardId)
        let removesPendingCard = false
        if (job.action === 'outline' || job.action === 'storyboard') {
          const proposed = new Set((result as { cards: {id:string}[] }).cards.map(card => card.id))
          // Submitted renders retain their own task record through a re-outline.
          // A browser-owned batch reservation still needs the card to exist.
          removesPendingCard = queue.list(job.projectId, job.episodeId).some(item => !proposed.has(item.cardId))
        }
        const finalCombatEnabled = (body.combatEnabled ?? record.project.settings?.combatEnabled) !== false
        const finalCombatMode = body.combatMode ?? record.project.settings?.combatMode
        const finalCombatTemplateId = finalCombatEnabled ? customCombatTemplateId(finalCombatMode) : undefined
        const finalCustomCombatTemplate = finalCombatTemplateId ? finalCombatTemplates.get(finalCombatTemplateId) : undefined
        const currentResume = job.action === 'storyboard'
          ? storyboardResumeSnapshot(record.project, job.episodeId, body, job.storyboardMode ?? DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE, finalCustomTemplate, finalCustomCombatTemplate)
          : undefined
        const storyboardCommitStale = job.action === 'storyboard' && currentResume && job.resumeParts
          ? job.resumeParts.script !== currentResume.parts.script || job.resumeParts.outline !== currentResume.parts.outline
          : digest(record.project, job.episodeId, job.action, body.cardId) !== base ||
            (currentResume !== undefined && job.resumeKey !== currentResume.key)
        if (removedTarget || removesPendingCard || storyboardCommitStale) {
          const changed = currentResume ? formatResumeChangedLabels(job.resumeParts, currentResume.parts) : undefined
          const savedCards = Array.isArray((result as { cards?: unknown[] } | undefined)?.cards)
            ? (result as { cards: unknown[] }).cards.length
            : undefined
          current.status = 'failed'
          current.code = 'STALE'
          current.staleResult = true
          if (savedCards !== undefined) current.staleCardCount = savedCards
          current.result = result
          current.error = removesPendingCard
            ? '编排结果会移除等待生成的分镜，本次结果已保留'
            : `${changed ?? '输入'}已更新，本次结果已保留，可直接采用或重新生成`
          current.updatedAt = new Date().toISOString()
          return { result: null }
        }
        if (job.action === 'revisions') {
          current.result = {
            ...result,
            card: { ...(result as any).card, promptNeedsSync: false },
            baseCardVersion: ep.cards.find(
              (item: any) => item.id === body.cardId,
            )?.version,
          }
          current.status = 'completed'
          delete current.checkpoint
          current.updatedAt = new Date().toISOString()
        } else {
          commitStoryboardOrOutlineResult(record, target, current, result as any)
        }
        return { result: null, documentChanged: job.action === 'outline' || job.action === 'storyboard' }
      })
    } catch (error) {
      if (signal.aborted) return
      const info = errorInfo(error)
      await store
        .mutateEpisode(job.projectId, job.episodeId, (record) => {
          const current = record.jobs.find((item) => item.id === job.id)
          if (current?.status !== 'running' && current?.status !== 'queued') return { result: null, recordChanged: false }
          current.status = 'failed'
          current.error = info.message
          current.code = info.code
          current.issues = info.issues
          current.updatedAt = new Date().toISOString()
          return { result: null }
        })
        .catch(() => {})
    }
  }
  // The reservation is persisted before calling a provider. An interrupted submission
  // with no task ID is ambiguous and cannot be silently retried.
  app.post('/projects/:id/episodes/:episodeId/cards/:cardId/video',
    async (c) => {
      let job: ScriptVideoJob | undefined
      let releaseSubmission: (() => void) | undefined
      let registeredVideoJob: string | undefined
      const submission: { controller: AbortController; taskId?: number } = { controller: new AbortController() }
      try {
        const id = c.req.param('id'),
          episodeId = c.req.param('episodeId'),
          cardId = c.req.param('cardId')
        const body = await c.req.json()
        if (
          !Number.isSafeInteger(body.expectedCardVersion) ||
          !Number.isSafeInteger(body.configId) ||
          body.configId <= 0 ||
          typeof body.model !== 'string' ||
          !body.model.trim() ||
          typeof body.aspectRatio !== 'string' ||
          (body.resolution !== undefined && typeof body.resolution !== 'string')
        )
          throw new ScriptVideoStoreError('视频模型配置或分镜版本无效')
        const duration = scriptVideoDurationOverride(body.duration)
        if (body.duration !== undefined && duration === undefined) {
          throw new ScriptVideoStoreError('生成时长须为 1–30 的整数秒')
        }
        const requestedPromptMode = readVideoPromptMode(body.promptMode)
        const allowMissingReferences = body.allowMissingReferences === true
        const configs = schema.aiServiceConfigs
        const config = db.select({
          id: configs.id,
          provider: configs.provider,
          apiKey: configs.apiKey,
          videoCliAccountId: configs.videoCliAccountId,
          ownerUsername: configs.ownerUsername,
          ownerGroupId: configs.ownerGroupId,
        })
          .from(configs).where(eq(configs.id, body.configId)).get()
        const ctx = resolveAccessContext(c)
        if (config && !canAccessAiConfigRow(config, ctx)) {
          throw new ScriptVideoStoreError('所选视频模型配置不存在或无权使用', 404, 'NOT_FOUND')
        }
        if (config?.provider === 'updream') {
          if (!hasUpdreamAccess(c)) return denyUpdreamAccess(c)
          readUpdreamApiKey(ctx, config.apiKey)
        }
        const wholeSeconds = config?.provider ? scriptVideoCapabilities(config.provider, body.model.trim())?.wholeSeconds : undefined
        if (config?.provider === 'jimeng') {
          try { requireJimengPrivateAccess(c) }
          catch (error) { throw new ScriptVideoStoreError((error as Error).message, 403, 'FORBIDDEN') }
        }
        const videoCliAccountId = config?.provider === 'jimeng' || config?.provider === 'libtv'
          ? resolveVideoCliAccountId(config.provider, config.videoCliAccountId ?? undefined) : undefined
        releaseSubmission = holdVideoCliSubmission(config?.provider, videoCliAccountId)
        const session = scriptVideoSession(c.req.header(SESSION_HEADER))
        if (body.requestId !== undefined && !isVideoRequestId(body.requestId))
          throw new ScriptVideoStoreError('视频请求标识无效')
        const snapshot = await store.episodeSnapshot(id, episodeId, true)
        const active = (job: ScriptVideoJob) => job.action === 'video' && job.episodeId === episodeId && job.cardId === cardId &&
          (job.status === 'queued' || job.status === 'running')
        const rejectActive = () => new ScriptVideoStoreError('此分镜已有视频任务正在提交或处理中', 409, 'VIDEO_ACTIVE')
        queue.assertCanSubmit(id, episodeId, cardId, session, body.requestId)
        if (snapshot.jobs.some(active)) throw rejectActive()
        await ensureAutoSameSceneBlockingFrame(snapshot.project, episodeId, cardId)
        const rejected = await Promise.all(snapshot.jobs.filter(job =>
          job.episodeId === episodeId && job.cardId === cardId && job.status === 'failed' && job.code === 'SUBMISSION_UNKNOWN' && job.taskId,
        ).map(async job => ({ job, state: await dependencies.getScriptVideoGeneration(job.taskId!).catch(() => null) })))
        const prepared = await store.mutateEpisode<Pick<ScriptVideoGenerationInput, 'card' | 'assets' | 'episodeAssetIds' | 'episodeNumber' | 'cast' | 'stylePreset' | 'continuationSource' | 'resolution' | 'promptMode' | 'jimengDraftOnly'> & {
          job: ScriptVideoJob
          lightingPlan: ReturnType<typeof planScriptVideoLighting>[string]
        }>(id, episodeId, (record) => {
          const episode = episodeOf(record.project, episodeId)

          queue.assertCanSubmit(id, episodeId, cardId, session, body.requestId)
          if (body.requestId && (canceledVideoRequests.get(videoRequestKey(id, episodeId, session, body.requestId)) || 0) > Date.now()) {
            throw new ScriptVideoStoreError('视频生成已取消', 409, 'CANCELED')
          }
          if (record.jobs.some(active)) throw rejectActive()
          const card = episode.cards.find((item: any) => item.id === cardId)
          if (!card)
            throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
          if (!card.manuallyAdded && !card.preservePromptFormat) requireStoryboardSource(episode)
          if (card.version !== body.expectedCardVersion)
            throw new ScriptVideoStoreError(
              '分镜已更新，请刷新后重试',
              409,
              'CONFLICT',
            )
          const manualTail = card.referenceFrameSettings?.tail
          const source = manualScriptVideoContinuationSource(record.project, episodeId, cardId, manualTail)
          if (!source && manualTail?.mode === 'manual') {
            throw new ScriptVideoStoreError('手选尾帧的来源成片已不可用，请重新选帧或移除该参考。', 422, 'REFERENCE_FRAME_UNAVAILABLE')
          }
          const cast = episode.production?.characters
          const stylePreset = episode.production?.stylePreset || record.project.settings?.stylePreset
          const promptMode = projectVideoPromptMode(record.project, requestedPromptMode) ?? getVideoPromptMode()
          if (!allowMissingReferences) {
            const assetBindingIssues = card.assetPlan
              ? card.assetPlan.issues
              : scriptVideoAssetBindingIssues(card, record.project.assets)
            if (assetBindingIssues.length)
              throw new ScriptVideoStoreError(assetBindingIssues.map((issue: { message: string }) => issue.message).join('\n'), 422, 'ASSET_BINDING_REQUIRED')
          }
          if (card.finalPromptEdit && !card.finalPromptEdit.text.trim())
            throw new ScriptVideoStoreError('请先输入本段视频提示词', 422, 'PROMPT_REQUIRED')
          if (card.manuallyAdded) {
            if (!hasScriptVideoPromptBody(card.finalPromptEdit?.text ?? card.prompt, stylePreset))
              throw new ScriptVideoStoreError('请先输入本段视频提示词', 422, 'PROMPT_REQUIRED')
          } else {
            requireSynchronized([card])
            if (!allowMissingReferences) {
              const missingVoices = getScriptVideoMissingVoices(card, record.project.assets, { cast, stylePreset, promptMode, episodeAssetIds: deliveryEpisodeAssetIds(record.project, episode) })
              if (missingVoices.length)
                throw new ScriptVideoStoreError(scriptVideoMissingVoicesMessage(missingVoices), 422, 'VOICE_REFERENCE_REQUIRED')
            }
            dependencies.assertScriptVideoFormal({
              production: episode.production,
              script: episode.confirmedScript,
              assets: record.project.assets,
              cards: [card],
              scope: 'card',
            })
          }
          const previous = record.jobs.filter(
            (item) =>
              item.action === 'video' &&
              item.episodeId === episodeId &&
              item.cardId === cardId,
          )
          for (const { job, state } of rejected) {
            const current = previous.find(item => item.id === job.id && item.updatedAt === job.updatedAt)
            if (current) reconcileRejectedVideoSubmission(episode, current, state)
          }
          const uncertain = previous.find(
            (item) =>
              item.code === 'SUBMISSION_UNKNOWN' ||
              item.code === 'DELIVERY_FAILED',
          )
          if (uncertain && body.confirmRetryAfterUnknown !== true)
            throw new ScriptVideoStoreError(
              uncertain.code === 'DELIVERY_FAILED'
                ? '视频已生成，本地保存失败。可恢复原任务并重新下载。'
                : '上次提交未收到结果。重新提交可能重复计费。',
              409,
              uncertain.code,
            )
          const lightingPlan = planScriptVideoLighting(record.project, episodeId)[cardId] || []
          const jimengDraftOnly = config?.provider === 'jimeng' && record.project.settings?.jimengDraftOnly === true
          const generation = {
            card: structuredClone(card), assets: structuredClone(record.project.assets),
            episodeAssetIds: deliveryEpisodeAssetIds(record.project, episode),
            episodeNumber: episode.number,
            ...(jimengDraftOnly && { jimengDraftOnly: true }),
            cast: structuredClone(cast),
            stylePreset: structuredClone(stylePreset), continuationSource: source, lightingPlan,
            resolution: body.resolution ?? episodeVideoResolution(record.project, episode, {
              cardId, model: body.model.trim(), provider: config?.provider ?? undefined,
            }),
            promptMode,
          }
          if (body.confirmRetryAfterUnknown === true)
            for (const item of previous)
              if (
                item.code === 'SUBMISSION_UNKNOWN' ||
                item.code === 'DELIVERY_FAILED' ||
                item.canRecover === true
              ) {
                if (item.code === 'SUBMISSION_UNKNOWN' || item.code === 'DELIVERY_FAILED') {
                  item.code = `${item.code}_ACKNOWLEDGED`
                }
                item.canRecover = undefined
                const task = episode.tasks?.find((entry: any) => entry.id === item.id)
                if (task) {
                  task.code = item.code
                  task.canRecover = undefined
                }
              }
          const time = new Date().toISOString()
          const videoJob: ScriptVideoJob = {
            id: `job-${randomUUID()}`,
            projectId: id,
            episodeId,
            cardId,
            cardVersion: card.version,
            ...(body.requestId && { requestId: body.requestId, ownerSession: session || undefined }),
            videoDigestVersion: 10,
            videoIgnoresPredecessor: true,
            videoModel: body.model.trim(),
            videoProvider: episode.modelName === body.model.trim() ? episode.modelProvider : undefined,
            videoPromptMode: promptMode,
            videoDuration: scriptVideoModelDuration(duration ?? resolveScriptVideoCardDuration(card), wholeSeconds),
            action: 'video',
            status: 'queued',
            createdAt: time,
            updatedAt: time,
          }
          videoJob.baseDigest = digest(record.project, episodeId, 'video', cardId, videoJob)
          registeredVideoJob = videoJob.id
          videoSubmissions.set(videoJob.id, submission)
          record.jobs.push(videoJob)
          episode.tasks ||= []
          episode.tasks.push({
            id: videoJob.id,
            cardId,
            cardVersion: card.version,
            title: card.title,
            status: 'processing',
            modelLabel: body.model,
            configId: body.configId,
            duration: videoJob.videoDuration,
            ...(jimengDraftOnly && { jimengDraftOnly: true }),
            createdAt: time,
          })
          return {
            result: { ...generation, job: videoJob },
            documentChanged: true,
          }
        }, true)
        job = prepared.job
        queue.submitted(id, episodeId, cardId, session, body.requestId)
        const lighting = await prepareScriptVideoLighting(prepared.lightingPlan)
        if (lighting.warnings.length) throw new ScriptVideoGenerationValidationError(lighting.warnings[0])
        const generationInput = {
          projectId: id,
          episodeId,
          episodeNumber: prepared.episodeNumber,
          card: prepared.card,
          assets: prepared.assets,
          episodeAssetIds: prepared.episodeAssetIds,
          stylePreset: prepared.stylePreset,
          cast: prepared.cast,
          configId: body.configId,
          model: body.model,
          aspectRatio: body.aspectRatio,
          resolution: prepared.resolution,
          duration,
          promptMode: prepared.promptMode,
          allowMissingReferences,
          allowJimeng: config?.provider === 'jimeng',
          ...(prepared.jimengDraftOnly && { jimengDraftOnly: true }),
          allowLibTV: hasLoopbackAccess(c) || hasPrivateGatewayAccess(c),
          allowUpdream: config?.provider === 'updream',
          videoCliAccountId,
          continuationSource: prepared.continuationSource,
          lightingRanges: lighting.ranges.map(({ source, sceneKey, ...range }) => range),
        }
        submission.controller.signal.throwIfAborted()
        const submitted = await dependencies.startScriptVideoGeneration(generationInput, {
          signal: submission.controller.signal,
          onTaskCreated: taskId => {
            submission.taskId = taskId
            store.attachVideoTask(id, job!.id, taskId)
          },
        })
        const committed = await store.mutateEpisode(id, episodeId, (record) => {
          const current = record.jobs.find((item) => item.id === job!.id)!
          if (current.status === 'canceled') return { result: false, recordChanged: false }
          current.status = 'running'
          current.taskId = submitted.taskId
          if (submitted.referenceNames) current.videoReferenceNames = submitted.referenceNames
          current.updatedAt = new Date().toISOString()
          const task = record.project.episodes
            .find((ep) => ep.id === episodeId)
            ?.tasks?.find((item: any) => item.id === job!.id)
          if (task) {
            task.taskId = submitted.taskId
            if (submitted.jimengDraft) {
              task.jimengDraftOnly = true
              task.jimengCanvasUrl = submitted.jimengDraft.canvasUrl
              task.jimengNodeId = submitted.jimengDraft.nodeId
            }
            if (submitted.continuation) task.continuation = submitted.continuation
            if (submitted.lightingRanges?.length) {
              task.lightingRanges = submitted.lightingRanges.map(range => {
                const planned = lighting.ranges.find(item => item.frameId === range.frameId && item.startShot === range.startShot && item.endShot === range.endShot)!
                return { ...range, sceneKey: planned.sceneKey, ...(range.imageUrl && { source: planned.source }) }
              })
            }
          }
          return { result: true, documentChanged: !!task }
        })
        if (!committed) throw new ScriptVideoStoreError('视频生成已取消', 409, 'CANCELED')
        return created(c, {
          jobId: job.id,
          taskId: submitted.taskId,
          status: submitted.status,
          duration: job.videoDuration,
          continuation: submitted.continuation,
          ...(submitted.jimengDraft && { jimengDraft: submitted.jimengDraft }),
        })
      } catch (error) {
        if (job) {
          if (submission.controller.signal.aborted || error instanceof ScriptVideoStoreError && error.code === 'CANCELED') {
            return respondError(c, new ScriptVideoStoreError('视频生成已取消', 409, 'CANCELED'))
          }
          const validation =
            (error as any)?.code === 'VALIDATION' &&
            (error as any)?.name === 'ScriptVideoGenerationValidationError'
          const code = validation ? 'VALIDATION' : 'SUBMISSION_UNKNOWN'
          const message = validation
            ? String((error as Error).message)
            : '提交未收到结果。重新提交可能重复计费。'
          await store
            .mutateEpisode(job.projectId, job.episodeId, (record) => {
              const current = record.jobs.find((item) => item.id === job!.id)
              if (current?.status === 'canceled') return { result: null, recordChanged: false }
              if (current) {
                current.status = 'failed'
                current.code = code
                current.error = message
                current.updatedAt = new Date().toISOString()
              }
              const task = record.project.episodes
                .find((ep) => ep.id === job!.episodeId)
                ?.tasks?.find((item: any) => item.id === job!.id)
              if (task) {
                task.status = 'failed'
                task.code = code
                task.error = message
              }
              return { result: null, documentChanged: !!task }
            })
            .catch(() => {})
          return c.json(
            { code: validation ? 400 : 502, errorCode: code, message },
            validation ? 400 : 502,
          )
        }
        return respondError(c, error)
      } finally {
        if (registeredVideoJob) videoSubmissions.delete(registeredVideoJob)
        releaseSubmission?.()
      }
    },
  )

  app.post('/projects/:id/episodes/:episodeId/video-cancel', async (c) => {
    try {
      const id = c.req.param('id'), episodeId = c.req.param('episodeId')
      const session = scriptVideoSession(c.req.header(SESSION_HEADER))
      const body = await c.req.json().catch(() => null)
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          (body.requestId !== undefined && !isVideoRequestId(body.requestId)) ||
          (body.cardId !== undefined && !isVideoRequestId(body.cardId)) ||
          (body.jobIds !== undefined && (!Array.isArray(body.jobIds) || !body.jobIds.length || !body.jobIds.every(isVideoRequestId)))) {
        throw new ScriptVideoStoreError('取消的视频任务标识无效')
      }
      if (!body.requestId && !body.jobIds?.length) throw new ScriptVideoStoreError('请选择要取消的生成请求或任务')
      const jobIds = body.jobIds ? new Set<string>(body.jobIds) : undefined
      const canceled = await store.mutateEpisode(id, episodeId, (record) => {
        const episode = episodeOf(record.project, episodeId)

        if (body.requestId) {
          if (session) queue.release(id, episodeId, session, body.requestId)
          const now = Date.now()
          for (const [key, expiresAt] of canceledVideoRequests) if (expiresAt <= now) canceledVideoRequests.delete(key)
          canceledVideoRequests.set(videoRequestKey(id, episodeId, session, body.requestId), now + 10 * 60_000)
        }
        const targets = record.jobs.filter(job => job.episodeId === episodeId && job.action === 'video' &&
          (job.status === 'queued' || job.status === 'running') &&
          (!body.requestId || job.requestId === body.requestId && (job.ownerSession ?? null) === session) &&
          (!jobIds || jobIds.has(job.id)) && (!body.cardId || job.cardId === body.cardId))
        const time = new Date().toISOString()
        return {
          result: targets.map(job => {
            const pending = videoSubmissions.get(job.id)
            const taskId = job.taskId ?? pending?.taskId
            const stopped = taskId ? cancelUnsubmittedVideoTask(taskId) : (!!pending || job.status === 'queued')
            if (stopped) pending?.controller.abort()
            job.status = 'canceled'
            if (taskId) job.taskId = taskId
            job.code = stopped ? 'CANCELED' : 'SUBMISSION_UNKNOWN'
            job.error = stopped ? undefined : '已停止站内等待。服务商可能仍在生成或已计费。'
            job.updatedAt = time
            const task = episode.tasks?.find((entry: any) => entry.id === job.id)
            if (task) Object.assign(task, { status: 'canceled', taskId, code: job.code, error: job.error })
            return { jobId: job.id, taskId, stopped }
          }),
          recordChanged: targets.length > 0,
          documentChanged: targets.length > 0,
        }
      })
      sceneBatchCoordinator.onEpisodeCanceled(id, episodeId, canceled.map(item => item.jobId))
      const confirmed = (await Promise.all(canceled.flatMap(task =>
        !task.stopped && task.taskId ? [cancelDispatchedVideoTask(task.taskId).then(stopped => stopped ? task.jobId : undefined)] : [],
      ))).filter(Boolean)
      if (confirmed.length) await store.mutateEpisode(id, episodeId, (record) => {
        const episode = episodeOf(record.project, episodeId)
        const time = new Date().toISOString()
        for (const job of record.jobs) {
          if (!confirmed.includes(job.id) || job.status !== 'canceled' || job.code !== 'SUBMISSION_UNKNOWN') continue
          Object.assign(job, { code: 'CANCELED', error: undefined, updatedAt: time })
          const task = episode.tasks?.find((entry: any) => entry.id === job.id)
          if (task) Object.assign(task, { code: 'CANCELED', error: undefined })
        }
        return { result: null, documentChanged: true }
      })
      return success(c, { canceled: canceled.length,
        upstreamUnconfirmed: canceled.filter(task => !task.stopped && !confirmed.includes(task.jobId)).length })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/video/:taskId/recover', async (c) => {
    const id = c.req.param('id'),
      taskId = Number(c.req.param('taskId'))
    let job: ScriptVideoJob | undefined
    let originalRecovery = false
    try {
      if (!Number.isSafeInteger(taskId) || taskId <= 0)
        throw new ScriptVideoStoreError('任务标识无效')
      // Resolve project ownership before reading the underlying task. A stale
      // display flag alone never authorizes an original-task query.
      const previous = await store.getVideoJob(id, taskId)
      if (previous.status === 'failed' && !previous.code?.endsWith('_ACKNOWLEDGED')) {
        const state = await dependencies.getScriptVideoGeneration(taskId)
        if (state.status === 'completed') {
          await reconcileVideoResults(id, [{ job: previous, state }])
          return success(c, state)
        }
        originalRecovery = previous.code !== 'DELIVERY_FAILED' && state.status === 'failed' && state.canRecover === true
      }
      const session = scriptVideoSession(c.req.header(SESSION_HEADER))
      job = await store.mutate(id, (record) => {
        const match = record.jobs.find(
          (item) => item.action === 'video' && item.taskId === taskId,
        )
        if (!match)
          throw new ScriptVideoStoreError('任务不属于此项目', 404, 'NOT_FOUND')

        if (match.status !== 'failed' || match.code !== 'DELIVERY_FAILED' && !originalRecovery)
          throw new ScriptVideoStoreError(
            '该任务当前无需或无法恢复',
            409,
            'RECOVERY_UNAVAILABLE',
          )
        match.status = 'running'
        match.code = undefined
        match.error = undefined
        match.canRecover = undefined
        match.updatedAt = new Date().toISOString()
        const task = record.project.episodes
          .find((ep) => ep.id === match.episodeId)
          ?.tasks?.find((item: any) => item.id === match.id)
        if (task) {
          task.status = 'processing'
          task.code = undefined
          task.error = undefined
          task.canRecover = undefined
        }
        return { result: structuredClone(match), documentChanged: !!task }
      })
      await dependencies.recoverVideoTask(taskId)
      return success(c, { taskId, status: 'processing' })
    } catch (error) {
      if (job)
        await store
          .mutate(id, (record) => {
            const current = record.jobs.find((item) => item.id === job!.id)
            if (current) {
              current.status = 'failed'
              current.code = originalRecovery ? 'SUBMISSION_UNKNOWN' : 'DELIVERY_FAILED'
              current.error = originalRecovery ? safeTaskError(error) : '恢复失败，请检查原视频服务配置后重试。'
              current.canRecover = originalRecovery ? true : undefined
              current.updatedAt = new Date().toISOString()
            }
            const task = record.project.episodes
              .find((ep) => ep.id === job!.episodeId)
              ?.tasks?.find((item: any) => item.id === job!.id)
            if (task) {
              task.status = 'failed'
              task.code = current?.code
              task.error = current?.error
              task.canRecover = current?.canRecover
            }
            return { result: null, documentChanged: !!task }
          })
          .catch(() => {})
      return job
        ? c.json(
            {
              code: 409,
              errorCode: originalRecovery ? 'SUBMISSION_UNKNOWN' : 'DELIVERY_FAILED',
              message: originalRecovery ? safeTaskError(error) : '恢复失败，请检查原视频服务配置后重试。',
            },
            409,
          )
        : respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/cards/:cardId/video-version', async (c) => {
    try {
      const { id, episodeId, cardId } = c.req.param()
      const body = await c.req.json().catch(() => null)
      if (typeof body?.url !== 'string' || !body.url.trim()) throw new ScriptVideoStoreError('请选择要设为正片的视频版本。')
      const { url } = body
      await store.mutateEpisode(id, episodeId, async ({ project, jobs }) => {
        const episode = episodeOf(project, episodeId)
        const card = episode.cards.find((item: any) => item.id === cardId)
        if (!card) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
        const active = jobs.some(job => job.action === 'video' && job.cardId === cardId &&
          (job.status === 'queued' || job.status === 'running'))
        if (active || store.queue.list(id, episodeId).some(item => item.cardId === cardId))
          throw new ScriptVideoStoreError('请等本段生成完成后再设置正片。', 409, 'VIDEO_ACTIVE')
        const versions = listScriptVideoVersions(card, episode.tasks)
        if (!versions.some(version => version.url === url) || !await resolveStoredVideo(url).catch(() => null)) {
          throw new ScriptVideoStoreError('该片段的视频版本已不可用。', 404, 'VIDEO_VERSION_UNAVAILABLE')
        }
        if (card.status === 'ready' && card.videoUrl === url) return { result: null, recordChanged: false }
        card.videoVersions = versions
        card.videoUrl = url
        card.status = 'ready'
        return { result: null, documentChanged: true }
      })
      return success(c, { url })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/projects/:id/episodes/:episodeId/video-export', async (c) => {
    try {
      const { project } = await store.episodeSnapshot(c.req.param('id'), c.req.param('episodeId'))
      const episode = episodeOf(project, c.req.param('episodeId'))
      const requestedId = c.req.query('id')
      const mergeId = requestedId === undefined ? undefined : Number(requestedId)
      if (mergeId !== undefined && (!Number.isSafeInteger(mergeId) || mergeId <= 0)) {
        throw new ScriptVideoStoreError('导出任务标识无效。')
      }
      const merge = getScriptVideoMerge(`script-video:${project.id}/${episode.id}`, mergeId)
      c.header('Cache-Control', 'no-store')
      return success(c, { merge: merge && {
        id: merge.id,
        status: merge.status,
        videoUrl: merge.mergedUrl ? '/' + merge.mergedUrl : undefined,
        error: merge.errorMsg || undefined,
      } })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/video-export', async (c) => {
    try {
      const { project } = await store.episodeSnapshot(c.req.param('id'), c.req.param('episodeId'))
      const episode = episodeOf(project, c.req.param('episodeId'))
      const body = await c.req.json().catch(() => null)
      const requested: unknown = body?.cardIds
      if (!Array.isArray(requested) || !requested.length || requested.length > episode.cards.length ||
          requested.some(id => typeof id !== 'string') || new Set(requested).size !== requested.length) {
        throw new ScriptVideoStoreError('请选择要导出的已生成片段。')
      }
      const ids = new Set<string>(requested)
      const clips: string[] = []
      const completed = latestScriptVideoTaskUrls(episode.tasks)
      for (const [index, card] of episode.cards.entries()) {
        if (!ids.delete(card.id)) continue
        // Use the same available version as the preview for this segment.
        const url = selectScriptVideoPlayback(card, completed.get(card.id))?.url
        if (!url) {
          throw new ScriptVideoStoreError(`第 ${index + 1} 段还没有可导出的成片。`)
        }
        const source = await resolveStoredVideo(url).catch(() => null)
        if (!source) {
          throw new ScriptVideoStoreError(`第 ${index + 1} 段的视频文件无法读取，请重新选择。`)
        }
        clips.push(source.input)
      }
      if (ids.size) throw new ScriptVideoStoreError('所选片段已变更，请重新选择。', 409, 'CLIPS_CHANGED')
      try {
        const id = await mergeScriptVideoClips(`script-video:${project.id}/${episode.id}`, clips)
        return created(c, { id, status: 'processing' })
      } catch (error) {
        throw new ScriptVideoStoreError(safeTaskError(error))
      }
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/projects/:id/episodes/:episodeId/video-status', async (c) => {
    try {
      c.header('Cache-Control', 'no-store')
      const tasks = await refreshEpisodeVideos(c.req.param('id'), c.req.param('episodeId'))
      return success(c, { tasks })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.get('/storyboard-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      c.header('Cache-Control', 'no-store')
      const templates = (await store.listStoryboardTemplates()).filter(tpl => canListResource(ctx, tpl))
      return success(c, { templates })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.post('/storyboard-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const body = await c.req.json()
      const owner = resolveCreateOwner(ctx, body?.ownerGroupId)
      const template = await store.createStoryboardTemplate(body ?? {}, owner)
      return created(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.put('/storyboard-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getStoryboardTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('分镜模板不存在', 404, 'NOT_FOUND')
      }
      const body = await c.req.json()
      const template = await store.updateStoryboardTemplate(templateId, body ?? {})
      return success(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.delete('/storyboard-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getStoryboardTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('分镜模板不存在', 404, 'NOT_FOUND')
      }
      await store.deleteStoryboardTemplate(templateId)
      return success(c, { deleted: true })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.get('/combat-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      c.header('Cache-Control', 'no-store')
      const templates = (await store.listCombatTemplates()).filter(tpl => canListResource(ctx, tpl))
      return success(c, { templates })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.post('/combat-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const body = await c.req.json()
      const owner = resolveCreateOwner(ctx, body?.ownerGroupId)
      const template = await store.createCombatTemplate(body ?? {}, owner)
      return created(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.put('/combat-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getCombatTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('打斗模板不存在', 404, 'NOT_FOUND')
      }
      const body = await c.req.json()
      const template = await store.updateCombatTemplate(templateId, body ?? {})
      return success(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.delete('/combat-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getCombatTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('打斗模板不存在', 404, 'NOT_FOUND')
      }
      await store.deleteCombatTemplate(templateId)
      return success(c, { deleted: true })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.get('/asset-extraction-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      c.header('Cache-Control', 'no-store')
      const templates = (await store.listAssetExtractionTemplates()).filter(tpl => canListResource(ctx, tpl))
      return success(c, { templates })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.post('/asset-extraction-templates', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const body = await c.req.json()
      const owner = resolveCreateOwner(ctx, body?.ownerGroupId)
      const template = await store.createAssetExtractionTemplate(body ?? {}, owner)
      return created(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.put('/asset-extraction-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getAssetExtractionTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('资产提取模板不存在', 404, 'NOT_FOUND')
      }
      const body = await c.req.json()
      const template = await store.updateAssetExtractionTemplate(templateId, body ?? {})
      return success(c, { template })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.delete('/asset-extraction-templates/:templateId', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const templateId = c.req.param('templateId')
      const existing = await store.getAssetExtractionTemplate(templateId)
      if (!existing || !canAccessResource(ctx, existing)) {
        throw new ScriptVideoStoreError('资产提取模板不存在', 404, 'NOT_FOUND')
      }
      await store.deleteAssetExtractionTemplate(templateId)
      return success(c, { deleted: true })
    } catch (e) {
      return respondError(c, e)
    }
  })

  app.get('/projects/:id/video/:taskId', async (c) => {
    try {
      const id = c.req.param('id'),
        taskId = Number(c.req.param('taskId'))
      if (!Number.isSafeInteger(taskId) || taskId <= 0)
        throw new ScriptVideoStoreError('任务标识无效')
      c.header('Cache-Control', 'no-store')
      const job = await store.getVideoJob(id, taskId)
      if (job.status === 'canceled') return success(c, { taskId, status: 'canceled', stage: 'canceled' })
      const state = await dependencies.getScriptVideoGeneration(taskId, { resumeOriginal: job.status === 'queued' || job.status === 'running' })
      await reconcileVideoResults(id, [{ job, state }])
      if (state.status !== 'processing' && (await store.getVideoJob(id, taskId)).status === 'canceled')
        return success(c, { taskId, status: 'canceled', stage: 'canceled' })
      return success(c, state)
    } catch (e) {
      return respondError(c, e)
    }
  })
  return app
}

export const scriptVideoStore = getDefaultScriptVideoStore()
export default createScriptVideoRoutes(scriptVideoStore, defaultDependencies, { listenForSettledVideos: true })
