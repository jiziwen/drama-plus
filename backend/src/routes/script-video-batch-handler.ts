import { eq } from 'drizzle-orm'
import type { Context, Hono } from 'hono'
import { db, schema } from '../db/index.js'
import { getVideoPromptMode } from '../services/app-settings.js'
import { scriptVideoAssetBindingIssues } from '../services/script-video-asset-bindings.js'
import { scriptVideoCapabilities, scriptVideoDurationOverride } from '../services/script-video-capabilities.js'
import { getScriptVideoMissingVoices } from '../services/script-video-delivery.js'
import { scriptVideoMissingVoicesMessage } from '../services/script-video-generation.js'
import { handleScriptVideoCardUpload } from '../services/script-video-card-upload.js'
import {
  handleListProjectVideoBatchEpisodes,
  handleSubmitMultiEpisodeVideoBatch,
} from '../services/script-video-multi-episode-batch.js'
import type { ScriptVideoQueue } from '../services/script-video-queue.js'
import {
  createSceneBatchCoordinator,
  planEpisodeSameSceneChains,
  type QueuedSceneBatchEntry,
} from '../services/script-video-scene-batch.js'
import { ScriptVideoStoreError, type ScriptVideoJob, type ScriptVideoProject, type ScriptVideoStore } from '../services/script-video-store.js'
import { hasScriptVideoPromptBody } from '../services/script-video-style.js'
import { officialScriptVideoUrl } from '../services/script-video-versions.js'
import { AUTO_BLOCKING_FRAME_ID } from '../utils/video-blocking-frame.js'
import { resolveVideoCliAccountId } from '../services/video-cli-accounts.js'
import { isVideoPromptMode, type ScriptVideoPromptMode } from '../services/video-prompt-mode.js'
import { canAccessAiConfigRow } from '../services/ai.js'
import { resolveAccessContext } from '../services/user-access.js'
import { created } from '../utils/response.js'

export interface SceneBatchRouteWiring {
  store: ScriptVideoStore
  queue: ScriptVideoQueue
  coordinator: ReturnType<typeof createSceneBatchCoordinator>
  respondError: (c: Context, error: unknown) => Response
  assertScriptVideoFormal: (input: any) => void
  episodeOf: (project: ScriptVideoProject, episodeId: string) => any
  requireStoryboardSource: (episode: any) => void
  requireSynchronized: (cards: any[]) => void
  deliveryEpisodeAssetIds: (project: ScriptVideoProject, episode: any) => string[] | undefined
  episodeVideoResolution: (project: ScriptVideoProject, episode: any, opts: any) => string
  projectVideoPromptMode: (project: ScriptVideoProject, requested?: ScriptVideoPromptMode) => ScriptVideoPromptMode | undefined
  scriptVideoSession: (header?: string) => string | null
  sessionHeader: string
  isVideoRequestId: (val: unknown) => val is string
  hasLoopbackAccess: (c: Context) => boolean
  hasPrivateGatewayAccess: (c: Context) => boolean
  hasUpdreamAccess: (c: Context) => boolean
  denyUpdreamAccess: (c: Context) => Response
  readUpdreamApiKey: (ctx: any, key: string | null) => unknown
  requireJimengPrivateAccess: (c: Context) => void
}

export function registerScriptVideoSceneBatchRoutes(app: Hono, wiring: SceneBatchRouteWiring) {
  app.get('/projects/:id/video-batch/episodes', async (c) => {
    try {
      c.header('Cache-Control', 'no-store')
      return await handleListProjectVideoBatchEpisodes(c, wiring, c.req.param('id'))
    } catch (error) {
      return wiring.respondError(c, error)
    }
  })

  app.post('/projects/:id/video-batch', async (c) => {
    try {
      return await handleSubmitMultiEpisodeVideoBatch(c, wiring, c.req.param('id'))
    } catch (error) {
      return wiring.respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/cards/:cardId/video-upload', async (c) => {
    try {
      const { id, episodeId, cardId } = c.req.param()
      return await handleScriptVideoCardUpload(c, wiring, id, episodeId, cardId)
    } catch (error) {
      return wiring.respondError(c, error)
    }
  })

  app.post('/projects/:id/episodes/:episodeId/video-batch', async (c) => {
    try {
      const projectId = c.req.param('id')
      const episodeId = c.req.param('episodeId')
      const body = await c.req.json().catch(() => null)
      if (
        !body
        || typeof body !== 'object'
        || !Array.isArray(body.items)
        || body.items.length === 0
        || body.items.length > 200
        || !Number.isSafeInteger(body.configId)
        || body.configId <= 0
        || typeof body.model !== 'string'
        || !body.model.trim()
        || typeof body.aspectRatio !== 'string'
      ) {
        throw new ScriptVideoStoreError('批量视频生成参数无效')
      }

      const model = body.model.trim()
      const requestedPromptMode = isVideoPromptMode(body.promptMode) ? body.promptMode : undefined
      const allowMissingReferences = body.allowMissingReferences === true
      const skipCompleted = body.skipCompleted === true
      const requestId = body.requestId !== undefined ? String(body.requestId) : undefined
      if (requestId !== undefined && !wiring.isVideoRequestId(requestId)) {
        throw new ScriptVideoStoreError('视频请求标识无效')
      }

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
      if (config && !canAccessAiConfigRow(config, ctx)) {
        throw new ScriptVideoStoreError('所选视频模型配置不存在或无权使用', 404, 'NOT_FOUND')
      }
      if (config?.provider === 'updream') {
        if (!wiring.hasUpdreamAccess(c)) return wiring.denyUpdreamAccess(c)
        wiring.readUpdreamApiKey(ctx, config.apiKey)
      }
      if (config?.provider === 'jimeng') {
        try { wiring.requireJimengPrivateAccess(c) }
        catch (err) { throw new ScriptVideoStoreError((err as Error).message, 403, 'FORBIDDEN') }
      }

      const wholeSeconds = config?.provider ? scriptVideoCapabilities(config.provider, model)?.wholeSeconds : undefined
      const videoCliAccountId = config?.provider === 'jimeng' || config?.provider === 'libtv'
        ? resolveVideoCliAccountId(config.provider, config.videoCliAccountId ?? undefined)
        : undefined
      const session = wiring.scriptVideoSession(c.req.header(wiring.sessionHeader))
      const allowLibTV = wiring.hasLoopbackAccess(c) || wiring.hasPrivateGatewayAccess(c)

      const itemByCardId = new Map<string, {
        cardId: string
        expectedCardVersion: number
        duration?: number
        resolution?: string
        confirmRetryAfterUnknown?: boolean
      }>()

      for (const rawItem of body.items) {
        if (!rawItem || typeof rawItem.cardId !== 'string' || !Number.isSafeInteger(rawItem.expectedCardVersion)) {
          throw new ScriptVideoStoreError('批量分镜项参数无效')
        }
        const dur = rawItem.duration !== undefined ? scriptVideoDurationOverride(rawItem.duration) : undefined
        if (rawItem.duration !== undefined && dur === undefined) {
          throw new ScriptVideoStoreError('生成时长须为 1–30 的整数秒')
        }
        itemByCardId.set(rawItem.cardId, {
          cardId: rawItem.cardId,
          expectedCardVersion: rawItem.expectedCardVersion,
          duration: dur,
          resolution: typeof rawItem.resolution === 'string' ? rawItem.resolution : undefined,
          confirmRetryAfterUnknown: rawItem.confirmRetryAfterUnknown === true,
        })
      }

      const requestedIds = [...itemByCardId.keys()]
      const catalogProject = await wiring.store.referenceFrameCatalogSnapshot(projectId, episodeId).catch(() => null)
      const catalogIdx = catalogProject?.episodes.findIndex(ep => ep.id === episodeId) ?? -1
      const nextEpHint = catalogProject && catalogIdx >= 0 ? catalogProject.episodes[catalogIdx + 1] : undefined

      const planned = await wiring.store.mutateEpisode<{
        immediateEntries: QueuedSceneBatchEntry[]
        queuedFollowers: QueuedSceneBatchEntry[]
        skippedCompleted: number
        jimengDraftOnly: boolean
      }>(projectId, episodeId, (record) => {
        const episode = wiring.episodeOf(record.project, episodeId)
        const promptMode = wiring.projectVideoPromptMode(record.project, requestedPromptMode) ?? getVideoPromptMode()
        const jimengDraftOnly = config?.provider === 'jimeng' && record.project.settings?.jimengDraftOnly === true
        const cast = episode.production?.characters
        const stylePreset = episode.production?.stylePreset || record.project.settings?.stylePreset
        const epAssetIds = wiring.deliveryEpisodeAssetIds(record.project, episode)
        const eligibleIds: string[] = []
        let skippedCompleted = 0

        for (const cid of requestedIds) {
          wiring.queue.assertCanSubmit(projectId, episodeId, cid, session, requestId)
          const active = record.jobs.some((j: ScriptVideoJob) =>
            j.action === 'video' && j.episodeId === episodeId && j.cardId === cid && (j.status === 'queued' || j.status === 'running'),
          )
          if (active) throw new ScriptVideoStoreError('部分所选分镜已有视频任务正在处理中', 409, 'VIDEO_ACTIVE')

          const card = episode.cards.find((item: any) => item.id === cid)
          const spec = itemByCardId.get(cid)!
          if (!card) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')
          if (skipCompleted && officialScriptVideoUrl(card)) {
            skippedCompleted++
            continue
          }
          if (!card.manuallyAdded && !card.preservePromptFormat) wiring.requireStoryboardSource(episode)
          if (card.version !== spec.expectedCardVersion) {
            throw new ScriptVideoStoreError('分镜已更新，请刷新后重试', 409, 'CONFLICT')
          }
          if (!allowMissingReferences) {
            const bindingIssues = card.assetPlan ? card.assetPlan.issues : scriptVideoAssetBindingIssues(card, record.project.assets)
            if (bindingIssues.length) {
              throw new ScriptVideoStoreError(bindingIssues.map((i: { message: string }) => i.message).join('\n'), 422, 'ASSET_BINDING_REQUIRED')
            }
          }
          if (card.finalPromptEdit && !card.finalPromptEdit.text.trim()) {
            throw new ScriptVideoStoreError('请先输入本段视频提示词', 422, 'PROMPT_REQUIRED')
          }
          if (card.manuallyAdded) {
            if (!hasScriptVideoPromptBody(card.finalPromptEdit?.text ?? card.prompt, stylePreset)) {
              throw new ScriptVideoStoreError('请先输入本段视频提示词', 422, 'PROMPT_REQUIRED')
            }
          } else {
            wiring.requireSynchronized([card])
            if (!allowMissingReferences) {
              const missingVoices = getScriptVideoMissingVoices(card, record.project.assets, {
                cast, stylePreset, promptMode, episodeAssetIds: epAssetIds,
              })
              if (missingVoices.length) {
                throw new ScriptVideoStoreError(scriptVideoMissingVoicesMessage(missingVoices), 422, 'VOICE_REFERENCE_REQUIRED')
              }
            }
            wiring.assertScriptVideoFormal({
              production: episode.production,
              script: episode.confirmedScript,
              assets: record.project.assets,
              cards: [card],
              scope: 'card',
            })
          }

          const prevJobs = record.jobs.filter((j: ScriptVideoJob) => j.action === 'video' && j.episodeId === episodeId && j.cardId === cid)
          const uncertain = prevJobs.find((j: ScriptVideoJob) => j.code === 'SUBMISSION_UNKNOWN' || j.code === 'DELIVERY_FAILED')
          if (uncertain && !spec.confirmRetryAfterUnknown) {
            throw new ScriptVideoStoreError(
              uncertain.code === 'DELIVERY_FAILED' ? '视频已生成，本地保存失败。可恢复原任务并重新下载。' : '上次提交未收到结果。重新提交可能重复计费。',
              409,
              uncertain.code,
            )
          }
          if (spec.confirmRetryAfterUnknown) {
            for (const item of prevJobs) {
              if (item.code === 'SUBMISSION_UNKNOWN' || item.code === 'DELIVERY_FAILED' || item.canRecover === true) {
                if (item.code === 'SUBMISSION_UNKNOWN' || item.code === 'DELIVERY_FAILED') item.code = `${item.code}_ACKNOWLEDGED`
                item.canRecover = undefined
                const t = episode.tasks?.find((entry: any) => entry.id === item.id)
                if (t) { t.code = item.code; t.canRecover = undefined }
              }
            }
          }
          eligibleIds.push(cid)
        }

        if (!eligibleIds.length) {
          return {
            result: { immediateEntries: [], queuedFollowers: [], skippedCompleted, jimengDraftOnly },
            recordChanged: false,
            documentChanged: false,
          }
        }

        const chains = planEpisodeSameSceneChains(record.project, episodeId, eligibleIds, record.jobs, nextEpHint)
        const immediateEntries: QueuedSceneBatchEntry[] = []
        const queuedFollowers: QueuedSceneBatchEntry[] = []
        episode.tasks ||= []

        for (const step of chains) {
          const card = step.card
          const spec = itemByCardId.get(card.id)!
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

          const videoJob = wiring.coordinator.createBatchJobRecord({
            projectId,
            episodeId,
            card,
            model,
            provider: episode.modelName === model ? episode.modelProvider : config?.provider ?? undefined,
            promptMode,
            durationOverride: spec.duration,
            wholeSeconds,
            requestId,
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
            modelLabel: body.model,
            configId: body.configId,
            duration: videoJob.videoDuration,
            ...(jimengDraftOnly && { jimengDraftOnly: true }),
            createdAt: videoJob.createdAt,
          })

          const entry: QueuedSceneBatchEntry = {
            jobId: videoJob.id,
            projectId,
            episodeId,
            episodeNumber: episode.number,
            cardId: card.id,
            waitForCardId: step.waitForCardId,
            ...(step.waitForEpisodeId ? { waitForEpisodeId: step.waitForEpisodeId } : {}),
            immediatePredecessor: step.immediatePredecessor,
            hasSameSceneFollower: step.hasSameSceneFollower,
            configId: body.configId,
            model,
            provider: config?.provider ?? undefined,
            aspectRatio: body.aspectRatio,
            resolution: spec.resolution ?? wiring.episodeVideoResolution(record.project, episode, {
              cardId: card.id, model, provider: config?.provider ?? undefined,
            }),
            duration: spec.duration,
            promptMode,
            allowMissingReferences,
            allowJimeng: config?.provider === 'jimeng',
            ...(jimengDraftOnly && { jimengDraftOnly: true }),
            allowLibTV,
            allowUpdream: config?.provider === 'updream',
            videoCliAccountId,
          }

          if (step.waitForCardId) queuedFollowers.push(entry)
          else immediateEntries.push(entry)
        }

        return {
          result: { immediateEntries, queuedFollowers, skippedCompleted, jimengDraftOnly },
          recordChanged: true,
          documentChanged: true,
        }
      }, true)

      for (const cid of requestedIds) {
        wiring.queue.submitted(projectId, episodeId, cid, session, requestId)
      }

      if (planned.immediateEntries.length || planned.queuedFollowers.length) {
        await wiring.coordinator.registerAndDispatchBatch(planned.immediateEntries, planned.queuedFollowers)
      }

      return created(c, {
        startedCount: planned.immediateEntries.length,
        queuedCount: planned.queuedFollowers.length,
        skippedCompleted: planned.skippedCompleted,
        startedCardIds: planned.immediateEntries.map(e => e.cardId),
        queuedCardIds: planned.queuedFollowers.map(e => e.cardId),
        ...(planned.jimengDraftOnly && { jimengDraftOnly: true }),
      })
    } catch (error) {
      return wiring.respondError(c, error)
    }
  })
}
