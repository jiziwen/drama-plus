import { randomUUID } from 'node:crypto'
import { extractVideoReferenceFrame } from '../utils/video-reference-frame.js'
import {
  AUTO_BLOCKING_FRAME_ID,
  resolveAutoBlockingFrameInstruction,
  selectNonBlackPanoramicTailTimestamp,
} from '../utils/video-blocking-frame.js'
import { resolveScriptVideoCardDuration, scriptVideoModelDuration } from './script-video-capabilities.js'
import type { ScriptVideoGenerationInput } from './script-video-generation.js'
import { planScriptVideoLighting, prepareScriptVideoLighting } from './script-video-lighting.js'
import { manualScriptVideoContinuationSource } from './script-video-predecessor.js'
import {
  planEpisodeSameSceneChains,
  type BatchCardRequestItem,
  type QueuedSceneBatchEntry,
} from './script-video-scene-batch-planner.js'
import type { ScriptVideoJob, ScriptVideoProject, ScriptVideoStore } from './script-video-store.js'
import { officialScriptVideoUrl } from './script-video-versions.js'
import type { ScriptVideoPromptMode } from './video-prompt-mode.js'

export { planEpisodeSameSceneChains, type BatchCardRequestItem, type QueuedSceneBatchEntry }

export interface SceneBatchCoordinatorDeps {
  store: ScriptVideoStore
  startScriptVideoGeneration: (
    input: ScriptVideoGenerationInput,
    control?: { signal: AbortSignal; onTaskCreated: (taskId: number) => void },
  ) => Promise<{
    taskId: number
    status: string
    continuation?: any
    lightingRanges?: any[]
    referenceNames?: any
    jimengDraft?: { projectId: string; nodeId: string; canvasUrl: string }
  }>
  refreshEpisodeVideos: (projectId: string, episodeId: string) => Promise<unknown>
  selectTailTimestamp?: typeof selectNonBlackPanoramicTailTimestamp
  extractReferenceFrame?: typeof extractVideoReferenceFrame
  holdSubmission?: (provider?: string, accountId?: string) => (() => void) | undefined
  registerSubmissionController: (jobId: string, entry: { controller: AbortController; taskId?: number }) => void
  unregisterSubmissionController: (jobId: string) => void
  computeJobDigest: (project: ScriptVideoProject, episodeId: string, cardId: string, job: ScriptVideoJob) => string
  deliveryEpisodeAssetIds: (project: ScriptVideoProject, episode: any) => string[] | undefined
}

export function createSceneBatchCoordinator(deps: SceneBatchCoordinatorDeps) {
  const waitingByJobId = new Map<string, QueuedSceneBatchEntry>()
  const launchingJobIds = new Set<string>()
  const settlingEpisodes = new Set<string>()
  let pollTimer: ReturnType<typeof setInterval> | null = null

  const selectTail = deps.selectTailTimestamp ?? selectNonBlackPanoramicTailTimestamp
  const extractFrame = deps.extractReferenceFrame ?? extractVideoReferenceFrame

  function ensureTicker() {
    if (waitingByJobId.size === 0) {
      if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      return
    }
    if (pollTimer) return
    pollTimer = setInterval(() => {
      if (waitingByJobId.size === 0) {
        ensureTicker()
        return
      }
      const refreshScopes = new Set<string>()
      const advanceScopes = new Set<string>()
      for (const item of waitingByJobId.values()) {
        refreshScopes.add(`${item.projectId}\0${item.episodeId}`)
        advanceScopes.add(`${item.projectId}\0${item.episodeId}`)
        if (item.waitForEpisodeId) {
          refreshScopes.add(`${item.projectId}\0${item.waitForEpisodeId}`)
        }
      }
      void Promise.allSettled(
        [...refreshScopes].map((sc) => {
          const [pid, eid] = sc.split('\0')
          return pid && eid ? deps.refreshEpisodeVideos(pid, eid) : Promise.resolve()
        }),
      ).then(() => {
        for (const sc of advanceScopes) {
          const [pid, eid] = sc.split('\0')
          if (pid && eid) void advanceEpisodeQueue(pid, eid).catch(() => {})
        }
      })
    }, 2500)
    pollTimer.unref?.()
  }

  async function launchBatchEntry(entry: QueuedSceneBatchEntry): Promise<void> {
    if (launchingJobIds.has(entry.jobId)) return
    launchingJobIds.add(entry.jobId)
    let releaseHold: (() => void) | undefined
    const submission: { controller: AbortController; taskId?: number } = { controller: new AbortController() }
    deps.registerSubmissionController(entry.jobId, submission)

    try {
      releaseHold = deps.holdSubmission?.(entry.provider, entry.videoCliAccountId)

      let autoFrameChoice: {
        videoUrl: string
        seconds: number
        sourceCardId: string
        sourceEpisodeId?: string
      } | null = null

      if (entry.immediatePredecessor) {
        const picked = await selectTail(entry.immediatePredecessor.videoUrl, entry.immediatePredecessor.duration)
        if (picked.imageUrl) {
          autoFrameChoice = {
            videoUrl: entry.immediatePredecessor.videoUrl,
            seconds: picked.seconds,
            sourceCardId: entry.immediatePredecessor.sourceCardId,
            ...(entry.immediatePredecessor.sourceEpisodeId && { sourceEpisodeId: entry.immediatePredecessor.sourceEpisodeId }),
          }
        }
      }

      const prepared = await deps.store.mutateEpisode(entry.projectId, entry.episodeId, (record) => {
        const currentJob = record.jobs.find(j => j.id === entry.jobId)
        if (!currentJob || currentJob.status !== 'queued') {
          return { result: null, recordChanged: false }
        }
        const episode = record.project.episodes.find((ep: any) => ep.id === entry.episodeId)
        const card = episode?.cards?.find((c: any) => c.id === entry.cardId)
        if (!episode || !card) {
          currentJob.status = 'failed'
          currentJob.code = 'NOT_FOUND'
          currentJob.error = '分镜已被删除'
          currentJob.videoWaitingForCardId = undefined
          currentJob.videoWaitingForEpisodeId = undefined
          return { result: null, recordChanged: true }
        }

        currentJob.status = 'running'
        currentJob.videoWaitingForCardId = undefined
        currentJob.videoWaitingForEpisodeId = undefined
        currentJob.updatedAt = new Date().toISOString()

        let documentChanged = false
        if (autoFrameChoice && card.referenceFrameSettings?.autoBlockingDismissed !== autoFrameChoice.videoUrl) {
          const prevSettings = card.referenceFrameSettings ?? {}
          const nextSettings = {
            ...prevSettings,
            frames: {
              ...(prevSettings.frames ?? {}),
              [AUTO_BLOCKING_FRAME_ID]: {
                mode: 'manual' as const,
                videoUrl: autoFrameChoice.videoUrl,
                seconds: autoFrameChoice.seconds,
                sourceCardId: autoFrameChoice.sourceCardId,
                ...(autoFrameChoice.sourceEpisodeId && { sourceEpisodeId: autoFrameChoice.sourceEpisodeId }),
                instruction: resolveAutoBlockingFrameInstruction(prevSettings.frames?.[AUTO_BLOCKING_FRAME_ID]?.instruction),
              },
            },
          }
          delete nextSettings.autoBlockingDismissed
          card.referenceFrameSettings = nextSettings
          documentChanged = true
        }

        const manualTail = card.referenceFrameSettings?.tail
        const continuationSource = manualScriptVideoContinuationSource(record.project, entry.episodeId, entry.cardId, manualTail)
        const lightingPlan = planScriptVideoLighting(record.project, entry.episodeId)[entry.cardId] || []
        const cast = episode.production?.characters
        const stylePreset = episode.production?.stylePreset || record.project.settings?.stylePreset

        return {
          result: {
            card: structuredClone(card),
            assets: structuredClone(record.project.assets),
            episodeAssetIds: deps.deliveryEpisodeAssetIds(record.project, episode),
            episodeNumber: episode.number,
            jimengDraftOnly: entry.allowJimeng && (entry.jimengDraftOnly ?? record.project.settings?.jimengDraftOnly === true),
            cast: structuredClone(cast),
            stylePreset: structuredClone(stylePreset),
            continuationSource,
            lightingPlan,
          },
          recordChanged: true,
          documentChanged,
        }
      }, Boolean(autoFrameChoice?.sourceEpisodeId))

      if (!prepared) return

      const lighting = await prepareScriptVideoLighting(prepared.lightingPlan, extractFrame)
      if (lighting.warnings.length) {
        const err = new Error(lighting.warnings[0])
        ;(err as any).code = 'VALIDATION'
        ;(err as any).name = 'ScriptVideoGenerationValidationError'
        throw err
      }

      submission.controller.signal.throwIfAborted()
      const submitted = await deps.startScriptVideoGeneration({
        projectId: entry.projectId,
        episodeId: entry.episodeId,
        episodeNumber: prepared.episodeNumber ?? entry.episodeNumber,
        card: prepared.card,
        assets: prepared.assets,
        episodeAssetIds: prepared.episodeAssetIds,
        stylePreset: prepared.stylePreset,
        cast: prepared.cast,
        configId: entry.configId,
        model: entry.model,
        aspectRatio: entry.aspectRatio,
        resolution: entry.resolution,
        duration: entry.duration,
        promptMode: entry.promptMode,
        allowMissingReferences: entry.allowMissingReferences,
        allowJimeng: entry.allowJimeng,
        ...(prepared.jimengDraftOnly && { jimengDraftOnly: true }),
        allowLibTV: entry.allowLibTV,
        allowUpdream: entry.allowUpdream,
        videoCliAccountId: entry.videoCliAccountId,
        continuationSource: prepared.continuationSource,
        lightingRanges: lighting.ranges.map(({ source: _s, sceneKey: _k, ...range }) => range),
        sameSceneTailBlocking: entry.hasSameSceneFollower,
      }, {
        signal: submission.controller.signal,
        onTaskCreated: (taskId) => {
          submission.taskId = taskId
          deps.store.attachVideoTask(entry.projectId, entry.jobId, taskId)
        },
      })

      await deps.store.mutateEpisode(entry.projectId, entry.episodeId, (record) => {
        const current = record.jobs.find(j => j.id === entry.jobId)
        if (!current || current.status === 'canceled') return { result: false, recordChanged: false }
        current.status = 'running'
        current.taskId = submitted.taskId
        if (submitted.referenceNames) current.videoReferenceNames = submitted.referenceNames
        current.updatedAt = new Date().toISOString()
        const task = record.project.episodes
          .find((ep: any) => ep.id === entry.episodeId)
          ?.tasks?.find((t: any) => t.id === entry.jobId)
        if (task) {
          task.taskId = submitted.taskId
          if (submitted.jimengDraft) {
            task.jimengDraftOnly = true
            task.jimengCanvasUrl = submitted.jimengDraft.canvasUrl
            task.jimengNodeId = submitted.jimengDraft.nodeId
          }
          if (submitted.continuation) task.continuation = submitted.continuation
          if (submitted.lightingRanges?.length) {
            task.lightingRanges = submitted.lightingRanges.map((range: any) => {
              const planned = lighting.ranges.find(item => item.frameId === range.frameId && item.startShot === range.startShot && item.endShot === range.endShot)
              return planned ? { ...range, sceneKey: planned.sceneKey, ...(range.imageUrl && { source: planned.source }) } : range
            })
          }
        }
        return { result: true, documentChanged: !!task }
      })
    } catch (error: any) {
      if (!submission.controller.signal.aborted) {
        const isVal = error?.code === 'VALIDATION' && error?.name === 'ScriptVideoGenerationValidationError'
        const code = isVal ? 'VALIDATION' : 'SUBMISSION_UNKNOWN'
        const msg = isVal ? String(error.message) : (error?.message || '提交未收到结果。重新提交可能重复计费。')
        await deps.store.mutateEpisode(entry.projectId, entry.episodeId, (record) => {
          const current = record.jobs.find(j => j.id === entry.jobId)
          if (!current || current.status === 'canceled') return { result: null, recordChanged: false }
          current.status = 'failed'
          current.code = code
          current.error = msg
          current.updatedAt = new Date().toISOString()
          const task = record.project.episodes
            .find((ep: any) => ep.id === entry.episodeId)
            ?.tasks?.find((t: any) => t.id === entry.jobId)
          if (task) {
            task.status = 'failed'
            task.code = code
            task.error = msg
          }
          return { result: null, documentChanged: !!task }
        }).catch(() => {})
      }
      const nextEpIds = new Set<string>([entry.episodeId])
      for (const w of waitingByJobId.values()) {
        if (w.projectId === entry.projectId && w.waitForEpisodeId === entry.episodeId) {
          nextEpIds.add(w.episodeId)
        }
      }
      for (const nextEpId of nextEpIds) {
        await advanceEpisodeQueue(entry.projectId, nextEpId)
      }
    } finally {
      launchingJobIds.delete(entry.jobId)
      deps.unregisterSubmissionController(entry.jobId)
      releaseHold?.()
    }
  }

  async function advanceEpisodeQueue(projectId: string, episodeId: string): Promise<void> {
    const scopeKey = `${projectId}/${episodeId}`
    if (settlingEpisodes.has(scopeKey)) return
    const episodeWaiters = [...waitingByJobId.values()].filter(w => w.projectId === projectId && w.episodeId === episodeId)
    if (!episodeWaiters.length) return

    settlingEpisodes.add(scopeKey)
    try {
      const needsPrev = episodeWaiters.some(w => Boolean(w.waitForEpisodeId))
      const snapshot = await deps.store.episodeSnapshot(projectId, episodeId, needsPrev).catch(() => null)
      if (!snapshot) return
      const episode = snapshot.project.episodes.find((ep: any) => ep.id === episodeId)
      if (!episode) return

      const toLaunch: QueuedSceneBatchEntry[] = []
      const toFail: Array<{ entry: QueuedSceneBatchEntry; reason: string }> = []

      for (const waiter of episodeWaiters) {
        const ownJob = snapshot.jobs.find(j => j.id === waiter.jobId)
        if (!ownJob || ownJob.status !== 'queued') {
          waitingByJobId.delete(waiter.jobId)
          continue
        }
        const predId = waiter.waitForCardId
        if (!predId) {
          waitingByJobId.delete(waiter.jobId)
          toLaunch.push(waiter)
          continue
        }
        const predEpId = waiter.waitForEpisodeId || episodeId
        const predEpisode = predEpId === episodeId
          ? episode
          : snapshot.project.episodes.find((ep: any) => ep.id === predEpId)
        const predJobs = snapshot.jobs.filter(j => j.action === 'video' && j.episodeId === predEpId && j.cardId === predId)
        const activePred = predJobs.some(j => j.status === 'queued' || j.status === 'running')
        if (activePred) continue

        const predCard = predEpisode?.cards?.find((c: any) => c.id === predId)
        const latestPredJob = predJobs[predJobs.length - 1]
        const predUrl = predCard ? officialScriptVideoUrl(predCard) : undefined

        if (latestPredJob && (latestPredJob.status === 'failed' || latestPredJob.status === 'canceled')) {
          waitingByJobId.delete(waiter.jobId)
          toFail.push({
            entry: waiter,
            reason: `前序同场景片段「${predCard?.title || predId}」未成功出片，已暂停本段自动抽卡以避免缺少站位参考穿帮`,
          })
          continue
        }

        if (predUrl) {
          waitingByJobId.delete(waiter.jobId)
          toLaunch.push({
            ...waiter,
            waitForCardId: null,
            waitForEpisodeId: undefined,
            immediatePredecessor: {
              videoUrl: predUrl,
              sourceCardId: predId,
              ...(predEpId !== episodeId ? { sourceEpisodeId: predEpId } : {}),
              duration: predCard?.duration,
            },
          })
        }
      }

      if (toFail.length > 0) {
        await deps.store.mutateEpisode(projectId, episodeId, (record) => {
          const ep = record.project.episodes.find((e: any) => e.id === episodeId)
          const now = new Date().toISOString()
          for (const { entry, reason } of toFail) {
            const j = record.jobs.find(item => item.id === entry.jobId)
            if (j && j.status === 'queued') {
              j.status = 'failed'
              j.code = 'PREDECESSOR_FAILED'
              j.error = reason
              j.updatedAt = now
            }
            const t = ep?.tasks?.find((item: any) => item.id === entry.jobId)
            if (t && t.status === 'processing') {
              t.status = 'failed'
              t.code = 'PREDECESSOR_FAILED'
              t.error = reason
            }
          }
          return { result: null, recordChanged: true, documentChanged: true }
        }).catch(() => {})
      }

      ensureTicker()

      if (toLaunch.length > 0) {
        await Promise.allSettled(toLaunch.map(item => launchBatchEntry(item)))
      }
      const dependentEpisodes = new Set<string>()
      for (const w of waitingByJobId.values()) {
        if (w.projectId === projectId && w.waitForEpisodeId === episodeId) {
          dependentEpisodes.add(w.episodeId)
        }
      }
      if (toFail.length > 0) {
        settlingEpisodes.delete(scopeKey)
        await advanceEpisodeQueue(projectId, episodeId)
        for (const depEpId of dependentEpisodes) {
          await advanceEpisodeQueue(projectId, depEpId)
        }
      }
    } finally {
      settlingEpisodes.delete(scopeKey)
      ensureTicker()
    }
  }

  return {
    registerAndDispatchBatch: async (
      immediateEntries: QueuedSceneBatchEntry[],
      queuedFollowers: QueuedSceneBatchEntry[],
    ) => {
      for (const follower of queuedFollowers) {
        waitingByJobId.set(follower.jobId, follower)
      }
      ensureTicker()
      await Promise.allSettled(immediateEntries.map(entry => launchBatchEntry(entry)))
    },
    onProjectReconciled: async (projectId: string) => {
      const epIds = new Set<string>()
      for (const w of waitingByJobId.values()) {
        if (w.projectId === projectId) epIds.add(w.episodeId)
      }
      for (const epId of epIds) {
        await advanceEpisodeQueue(projectId, epId)
      }
    },
    listQueuedCardIds: (projectId: string, episodeId: string): string[] => {
      const ids = new Set<string>()
      for (const w of waitingByJobId.values()) {
        if (w.projectId === projectId && w.episodeId === episodeId) ids.add(w.cardId)
      }
      return [...ids]
    },
    onEpisodeCanceled: (projectId: string, episodeId: string, canceledJobIds?: readonly string[]) => {
      if (canceledJobIds?.length) {
        for (const jobId of canceledJobIds) waitingByJobId.delete(jobId)
        ensureTicker()
      }
      const epIds = new Set<string>([episodeId])
      for (const w of waitingByJobId.values()) {
        if (w.projectId === projectId && w.waitForEpisodeId === episodeId) {
          epIds.add(w.episodeId)
        }
      }
      for (const epId of epIds) {
        void advanceEpisodeQueue(projectId, epId)
      }
    },
    createBatchJobRecord: (params: {
      projectId: string
      episodeId: string
      card: any
      model: string
      provider?: string
      promptMode: ScriptVideoPromptMode
      durationOverride?: number
      wholeSeconds?: boolean
      requestId?: string
      session?: string | null
      waitForCardId?: string | null
      waitForEpisodeId?: string
      project: ScriptVideoProject
    }): ScriptVideoJob => {
      const time = new Date().toISOString()
      const videoDuration = scriptVideoModelDuration(
        params.durationOverride ?? resolveScriptVideoCardDuration(params.card),
        params.wholeSeconds,
      )
      const videoJob: ScriptVideoJob = {
        id: `job-${randomUUID()}`,
        projectId: params.projectId,
        episodeId: params.episodeId,
        cardId: params.card.id,
        cardVersion: params.card.version,
        ...(params.requestId && { requestId: params.requestId, ownerSession: params.session || undefined }),
        videoDigestVersion: 10,
        videoIgnoresPredecessor: true,
        videoModel: params.model,
        videoProvider: params.provider,
        videoPromptMode: params.promptMode,
        videoDuration,
        ...(params.waitForCardId ? { videoWaitingForCardId: params.waitForCardId } : {}),
        ...(params.waitForEpisodeId ? { videoWaitingForEpisodeId: params.waitForEpisodeId } : {}),
        action: 'video',
        status: 'queued',
        createdAt: time,
        updatedAt: time,
      }
      videoJob.baseDigest = deps.computeJobDigest(params.project, params.episodeId, params.card.id, videoJob)
      return videoJob
    },
  }
}
