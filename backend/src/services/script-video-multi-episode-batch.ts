import { eq } from 'drizzle-orm'
import type { Context } from 'hono'
import { db, schema } from '../db/index.js'
import type { SceneBatchRouteWiring } from '../routes/script-video-batch-handler.js'
import { AUTO_BLOCKING_FRAME_ID } from '../utils/video-blocking-frame.js'
import { created, success } from '../utils/response.js'
import { canAccessAiConfigRow } from './ai.js'
import { getVideoPromptMode } from './app-settings.js'
import { scriptVideoAssetBindingIssues } from './script-video-asset-bindings.js'
import { resolveScriptVideoCardDuration, scriptVideoCapabilities } from './script-video-capabilities.js'
import { getScriptVideoMissingVoices } from './script-video-delivery.js'
import { scriptVideoMissingVoicesMessage } from './script-video-generation.js'
import { planEpisodeSameSceneChains, type QueuedSceneBatchEntry } from './script-video-scene-batch.js'
import { ScriptVideoStoreError, type ScriptVideoJob } from './script-video-store.js'
import { hasScriptVideoPromptBody } from './script-video-style.js'
import { officialScriptVideoUrl } from './script-video-versions.js'
import { resolveAccessContext } from './user-access.js'
import { resolveVideoCliAccountId } from './video-cli-accounts.js'
import { isVideoPromptMode } from './video-prompt-mode.js'

export interface EpisodeVideoBatchSummary {
  episodeId: string
  number: number
  title: string
  hasStoryboard: boolean
  totalCards: number
  completedCards: number
  runningCards: number
  pendingCards: number
  issueCards: number
  activeJobIds: string[]
}

export interface MultiEpisodeSkippedIssue {
  episodeId: string
  episodeNumber: number
  cardId: string
  cardNumber: number
  title: string
  reason: string
}

function inspectCardReadiness(params: {
  wiring: SceneBatchRouteWiring
  project: any
  episode: any
  card: any
  promptMode: any
  allowMissingReferences: boolean
  maxDuration?: number
  hasUncertainPrevJob: boolean
}): string | null {
  const { wiring, project, episode, card, promptMode, allowMissingReferences, maxDuration, hasUncertainPrevJob } = params
  if (hasUncertainPrevJob) {
    return '上次提交结果待确认，请进该集单独确认后再重试'
  }
  const stylePreset = episode.production?.stylePreset || project.settings?.stylePreset
  const cast = episode.production?.characters
  const epAssetIds = wiring.deliveryEpisodeAssetIds(project, episode)

  if (card.finalPromptEdit && !card.finalPromptEdit.text.trim()) {
    return '视频提示词为空'
  }
  if (card.manuallyAdded) {
    if (!hasScriptVideoPromptBody(card.finalPromptEdit?.text ?? card.prompt, stylePreset)) {
      return '请先填写本段视频提示词'
    }
  } else {
    try {
      if (!card.preservePromptFormat) wiring.requireStoryboardSource(episode)
      wiring.requireSynchronized([card])
      wiring.assertScriptVideoFormal({
        production: episode.production,
        script: episode.confirmedScript,
        assets: project.assets,
        cards: [card],
        scope: 'card',
      })
    } catch (err: any) {
      return err?.message || '分镜尚未同步确认'
    }
  }

  if (!allowMissingReferences) {
    const bindingIssues = card.assetPlan ? card.assetPlan.issues : scriptVideoAssetBindingIssues(card, project.assets)
    if (bindingIssues.length) {
      return bindingIssues[0]?.message || '存在未绑定的参考图资产'
    }
    if (!card.manuallyAdded) {
      const missingVoices = getScriptVideoMissingVoices(card, project.assets, {
        cast,
        stylePreset,
        promptMode,
        episodeAssetIds: epAssetIds,
      })
      if (missingVoices.length) {
        return scriptVideoMissingVoicesMessage(missingVoices)
      }
    }
  }

  const dur = resolveScriptVideoCardDuration(card)
  if (maxDuration && dur > maxDuration) {
    return `片段时长 ${dur} 秒超过当前模型上限 ${maxDuration} 秒`
  }

  return null
}

export async function handleListProjectVideoBatchEpisodes(
  c: Context,
  wiring: SceneBatchRouteWiring,
  projectId: string,
) {
  const [project, allJobs] = await Promise.all([
    wiring.store.get(projectId),
    wiring.store.listJobs(projectId),
  ])
  const promptMode = wiring.projectVideoPromptMode(project) ?? getVideoPromptMode()
  const sortedEpisodes = [...project.episodes].sort((a, b) => a.number - b.number)

  const episodes: EpisodeVideoBatchSummary[] = sortedEpisodes.map((ep) => {
    const cards: any[] = ep.cards || []
    const epVideoJobs = allJobs.filter(j => j.action === 'video' && j.episodeId === ep.id)
    const activeJobs = epVideoJobs.filter(j => j.status === 'queued' || j.status === 'running')
    const activeCardSet = new Set(activeJobs.map(j => j.cardId).filter((v): v is string => Boolean(v)))

    let completedCards = 0
    let pendingCards = 0
    let issueCards = 0

    for (const card of cards) {
      const hasVideo = Boolean(officialScriptVideoUrl(card))
      const isRunning = activeCardSet.has(card.id)
      if (hasVideo) completedCards++
      if (!hasVideo && !isRunning) pendingCards++
      if (!isRunning) {
        const uncertain = epVideoJobs.some(
          j => j.cardId === card.id && (j.code === 'SUBMISSION_UNKNOWN' || j.code === 'DELIVERY_FAILED'),
        )
        const issue = inspectCardReadiness({
          wiring,
          project,
          episode: ep,
          card,
          promptMode,
          allowMissingReferences: false,
          hasUncertainPrevJob: uncertain,
        })
        if (issue) issueCards++
      }
    }

    return {
      episodeId: ep.id,
      number: ep.number,
      title: ep.title || `第 ${ep.number} 集`,
      hasStoryboard: cards.length > 0,
      totalCards: cards.length,
      completedCards,
      runningCards: activeCardSet.size,
      pendingCards,
      issueCards,
      activeJobIds: activeJobs.map(j => j.id),
    }
  })

  return success(c, {
    episodes,
    totals: {
      totalEpisodes: episodes.length,
      storyboardEpisodes: episodes.filter(e => e.hasStoryboard).length,
      totalCards: episodes.reduce((s, e) => s + e.totalCards, 0),
      completedCards: episodes.reduce((s, e) => s + e.completedCards, 0),
      runningCards: episodes.reduce((s, e) => s + e.runningCards, 0),
      pendingCards: episodes.reduce((s, e) => s + e.pendingCards, 0),
    },
  })
}

export async function handleSubmitMultiEpisodeVideoBatch(
  c: Context,
  wiring: SceneBatchRouteWiring,
  projectId: string,
) {
  const body = await c.req.json().catch(() => null)
  if (
    !body
    || typeof body !== 'object'
    || !Array.isArray(body.episodeIds)
    || body.episodeIds.length === 0
    || body.episodeIds.length > 200
    || !body.episodeIds.every((id: unknown) => typeof id === 'string' && id.trim().length > 0)
    || !Number.isSafeInteger(body.configId)
    || body.configId <= 0
    || typeof body.model !== 'string'
    || !body.model.trim()
    || typeof body.aspectRatio !== 'string'
  ) {
    throw new ScriptVideoStoreError('多集批量视频生成参数无效')
  }

  const mode: 'pending' | 'all' = body.mode === 'all' ? 'all' : 'pending'
  const model = body.model.trim()
  const requestedPromptMode = isVideoPromptMode(body.promptMode) ? body.promptMode : undefined
  const allowMissingReferences = body.allowMissingReferences === true
  const explicitResolution = typeof body.resolution === 'string' && body.resolution.trim()
    ? body.resolution.trim()
    : undefined

  const configs = schema.aiServiceConfigs
  const config = db.select({
    id: configs.id,
    provider: configs.provider,
    apiKey: configs.apiKey,
    videoCliAccountId: configs.videoCliAccountId,
    ownerUsername: configs.ownerUsername,
    ownerGroupId: configs.ownerGroupId,
  }).from(configs).where(eq(configs.id, body.configId)).get()

  const ctx = resolveAccessContext(c)
  if (!config || !canAccessAiConfigRow(config, ctx)) {
    throw new ScriptVideoStoreError('所选视频模型配置不存在或无权使用', 404, 'NOT_FOUND')
  }
  if (config.provider === 'updream') {
    if (!wiring.hasUpdreamAccess(c)) return wiring.denyUpdreamAccess(c)
    wiring.readUpdreamApiKey(ctx, config.apiKey)
  }
  if (config.provider === 'jimeng') {
    try { wiring.requireJimengPrivateAccess(c) }
    catch (err) { throw new ScriptVideoStoreError((err as Error).message, 403, 'FORBIDDEN') }
  }

  const caps = config.provider ? scriptVideoCapabilities(config.provider, model) : null
  const wholeSeconds = caps?.wholeSeconds
  const videoCliAccountId = config.provider === 'jimeng' || config.provider === 'libtv'
    ? resolveVideoCliAccountId(config.provider, config.videoCliAccountId ?? undefined)
    : undefined
  const session = wiring.scriptVideoSession(c.req.header(wiring.sessionHeader))
  const allowLibTV = wiring.hasLoopbackAccess(c) || wiring.hasPrivateGatewayAccess(c)

  const requestedSet = new Set<string>(body.episodeIds.map((s: string) => s.trim()))
  const fullProject = await wiring.store.get(projectId)
  const sortedAllEpisodes = [...fullProject.episodes].sort((a, b) => a.number - b.number)
  const targetEpisodes = sortedAllEpisodes.filter(ep => requestedSet.has(ep.id))
  if (!targetEpisodes.length) {
    throw new ScriptVideoStoreError('未找到所选分集', 404, 'NOT_FOUND')
  }

  const allImmediate: QueuedSceneBatchEntry[] = []
  const allQueued: QueuedSceneBatchEntry[] = []
  const skippedIssues: MultiEpisodeSkippedIssue[] = []
  let skippedCompleted = 0
  let skippedRunning = 0
  let scheduledEpisodeCount = 0

  for (const targetEp of targetEpisodes) {
    const allIdx = sortedAllEpisodes.findIndex(e => e.id === targetEp.id)
    const nextEpHint = allIdx >= 0 ? sortedAllEpisodes[allIdx + 1] : undefined

    const epPlanned = await wiring.store.mutateEpisode<{
      immediate: QueuedSceneBatchEntry[]
      queued: QueuedSceneBatchEntry[]
      jimengDraftOnly: boolean
    }>(projectId, targetEp.id, (record) => {
      const episode = wiring.episodeOf(record.project, targetEp.id)
      const jimengDraftOnly = config.provider === 'jimeng' && record.project.settings?.jimengDraftOnly === true
      const cards: any[] = episode.cards || []
      if (!cards.length) {
        return { result: { immediate: [], queued: [], jimengDraftOnly }, recordChanged: false }
      }
      const promptMode = wiring.projectVideoPromptMode(record.project, requestedPromptMode) ?? getVideoPromptMode()
      const eligibleIds: string[] = []

      cards.forEach((card: any, idx: number) => {
        const active = record.jobs.some((j: ScriptVideoJob) =>
          j.action === 'video' && j.episodeId === targetEp.id && j.cardId === card.id && (j.status === 'queued' || j.status === 'running'),
        )
        if (active) {
          skippedRunning++
          return
        }
        if (mode === 'pending' && officialScriptVideoUrl(card)) {
          skippedCompleted++
          return
        }
        const uncertain = record.jobs.some((j: ScriptVideoJob) =>
          j.action === 'video' && j.episodeId === targetEp.id && j.cardId === card.id
          && (j.code === 'SUBMISSION_UNKNOWN' || j.code === 'DELIVERY_FAILED'),
        )
        const issue = inspectCardReadiness({
          wiring,
          project: record.project,
          episode,
          card,
          promptMode,
          allowMissingReferences,
          maxDuration: caps?.maxDuration,
          hasUncertainPrevJob: uncertain,
        })
        if (issue) {
          skippedIssues.push({
            episodeId: targetEp.id,
            episodeNumber: episode.number,
            cardId: card.id,
            cardNumber: idx + 1,
            title: card.title || `第 ${idx + 1} 段`,
            reason: issue,
          })
          return
        }
        eligibleIds.push(card.id)
      })

      if (!eligibleIds.length) {
        return { result: { immediate: [], queued: [], jimengDraftOnly }, recordChanged: false }
      }

      const chains = planEpisodeSameSceneChains(record.project, targetEp.id, eligibleIds, record.jobs, nextEpHint)
      const immediate: QueuedSceneBatchEntry[] = []
      const queued: QueuedSceneBatchEntry[] = []
      episode.tasks ||= []

      for (const step of chains) {
        const card = step.card
        if (step.clearStaleAutoBlocking && card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]) {
          const nextFrames = { ...card.referenceFrameSettings.frames }
          delete nextFrames[AUTO_BLOCKING_FRAME_ID]
          if (Object.keys(nextFrames).length > 0) {
            card.referenceFrameSettings = { ...card.referenceFrameSettings, frames: nextFrames }
          } else {
            const { frames: _f, ...rest } = card.referenceFrameSettings
            card.referenceFrameSettings = Object.keys(rest).length ? rest : undefined
          }
        }

        const durOverride = episode.videoDurations?.[card.id]
        const videoJob = wiring.coordinator.createBatchJobRecord({
          projectId,
          episodeId: targetEp.id,
          card,
          model,
          provider: config.provider ?? undefined,
          promptMode,
          durationOverride: typeof durOverride === 'number' ? durOverride : undefined,
          wholeSeconds,
          session,
          waitForCardId: step.waitForCardId,
          waitForEpisodeId: step.waitForEpisodeId,
          project: record.project,
        })
        record.jobs.push(videoJob)
        episode.tasks.push({
          id: videoJob.id,
          cardId: card.id,
          cardVersion: card.version,
          title: card.title,
          status: 'processing',
          modelLabel: model,
          configId: body.configId,
          duration: videoJob.videoDuration,
          ...(jimengDraftOnly && { jimengDraftOnly: true }),
          createdAt: videoJob.createdAt,
        })

        const entry: QueuedSceneBatchEntry = {
          jobId: videoJob.id,
          projectId,
          episodeId: targetEp.id,
          episodeNumber: episode.number,
          cardId: card.id,
          waitForCardId: step.waitForCardId,
          ...(step.waitForEpisodeId ? { waitForEpisodeId: step.waitForEpisodeId } : {}),
          immediatePredecessor: step.immediatePredecessor,
          hasSameSceneFollower: step.hasSameSceneFollower,
          configId: body.configId,
          model,
          provider: config.provider ?? undefined,
          aspectRatio: body.aspectRatio,
          resolution: explicitResolution ?? wiring.episodeVideoResolution(record.project, episode, {
            cardId: card.id,
            model,
            provider: config.provider ?? undefined,
          }),
          duration: typeof durOverride === 'number' ? durOverride : undefined,
          promptMode,
          allowMissingReferences,
          allowJimeng: config.provider === 'jimeng',
          ...(jimengDraftOnly && { jimengDraftOnly: true }),
          allowLibTV,
          allowUpdream: config.provider === 'updream',
          videoCliAccountId,
        }

        if (step.waitForCardId) queued.push(entry)
        else immediate.push(entry)
      }

      return {
        result: { immediate, queued, jimengDraftOnly },
        recordChanged: true,
        documentChanged: true,
      }
    }, true)

    if (epPlanned.immediate.length || epPlanned.queued.length) {
      scheduledEpisodeCount++
      allImmediate.push(...epPlanned.immediate)
      allQueued.push(...epPlanned.queued)
    }
  }

  if (!allImmediate.length && !allQueued.length && skippedIssues.length > 0 && !skippedRunning && !skippedCompleted) {
    const first = skippedIssues[0]!
    throw new ScriptVideoStoreError(
      `所选分集暂无可提交的片段（共 ${skippedIssues.length} 段需先处理素材或状态；例如第 ${first.episodeNumber} 集第 ${first.cardNumber} 段：${first.reason}）`,
      422,
      'MULTI_BATCH_BLOCKED',
    )
  }

  if (allImmediate.length || allQueued.length) {
    await wiring.coordinator.registerAndDispatchBatch(allImmediate, allQueued)
  }

  return created(c, {
    scheduledEpisodeCount,
    startedCount: allImmediate.length,
    queuedCount: allQueued.length,
    skippedCompleted,
    skippedRunning,
    skippedIssues,
    ...(config.provider === 'jimeng' && fullProject.settings?.jimengDraftOnly === true && { jimengDraftOnly: true }),
  })
}
