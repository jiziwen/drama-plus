import { stripCharacterLayout } from '../services/script-video-asset-image-prompt.js'
import { resolveLatestProjectStylePreset } from '../services/script-video-global-style.js'
import { randomUUID } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { created, success } from '../utils/response.js'
import { canAccessResource, resolveAccessContext } from '../services/user-access.js'
import {
  extractScriptVideoAssets,
  isScriptVideoAssetExtractionResultUnknown,
  isTransientScriptVideoAssetExtractionError,
  mergeScriptVideoAssetOccurrences,
  scriptVideoAssetIdentityKey,
  type ScriptVideoExtractedAsset,
} from '../services/script-video-asset-extraction.js'
import {
  ScriptVideoAssetExtractionJobError,
  scriptVideoExtractionScopeKey,
  type AssetExtractionClaim,
  type ScriptVideoAssetExtractionJobs,
} from '../services/script-video-asset-extraction-jobs.js'
import {
  findScriptVideoSiblingSubjectId,
  matchesScriptVideoAssetHighPrecision,
  mergeScriptVideoProjectAsset,
} from '../services/script-video-asset-merge.js'
import { mergeScriptVideoProjectVoices, type ScriptVideoVoiceAssignment } from '../services/script-video-project-voices.js'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  isScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from '../services/script-video-asset-extraction-mode.js'
import { isSameScriptVideoSceneAssetVersion, scriptVideoSceneAssetVersionKey } from '../services/script-video-asset-package.js'
import { ScriptVideoStoreError, type ScriptVideoProject, type ScriptVideoStore } from '../services/script-video-store.js'
import { scriptVideoEpisodeAssetScript, scriptVideoEpisodeAssetsReady } from '../services/script-video-episode-assets.js'
import { safeTaskError } from '../services/video-download.js'
import { resolveScriptVideoTextSelection } from '../services/script-video-text-selection.js'

const MAX_SCRIPT_BYTES = 16 * 1024 * 1024
export const DEFAULT_ASSET_EXTRACTION_CONCURRENCY = 5
// 本地配置在路由注册后加载，首次请求时再读取。
function defaultExtractionConcurrency() {
  const value = Number(process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY)
  return Number.isInteger(value) && value >= 1 && value <= 10 ? value : DEFAULT_ASSET_EXTRACTION_CONCURRENCY
}

function maxExtractionConcurrency() {
  return Math.max(8, defaultExtractionConcurrency())
}

const modelOptions = z.object({
  configId: z.number().int().positive().optional(),
  model: z.string().trim().min(1).max(300).optional(),
})
const extractionInput = modelOptions.extend({
  assetExtractionMode: z.string().trim().min(1).max(120).optional(),
  sources: z.array(z.object({
    episodeId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u).optional(),
    title: z.string().trim().min(1).max(400),
    script: z.string().trim().min(1),
    episodeNumber: z.number().int().positive().optional(),
  })).max(2000).optional(),
  restartJobId: z.uuid().optional(),
})
const batchExtractionInput = modelOptions.extend({
  assetExtractionMode: z.string().trim().min(1).max(120).optional(),
  episodeIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u)).max(2000).optional(),
  concurrency: z.number().int().min(1).refine(n => n <= maxExtractionConcurrency()).optional(),
  force: z.boolean().optional(),
  restartFailed: z.boolean().optional(),
})
const mergeAssetInput = z.object({
  targetAssetId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u),
  mode: z.enum(['attach-variant', 'consolidate']),
  versionLabel: z.string().trim().min(1).max(180).optional(),
  keepSourceNameAsAlias: z.boolean().optional(),
})

export function buildScriptVideoExtractionExistingAssets(assets: ScriptVideoProject['assets']) {
  return assets
    .filter(asset => ['character', 'scene', 'prop', 'creature'].includes(asset.kind))
    .map(asset => ({
      id: asset.id, name: asset.name, kind: asset.kind, assetIdentity: asset.assetIdentity,
      aliases: asset.aliases, originalName: asset.originalName, versionLabel: asset.versionLabel,
      sourcePath: asset.sourcePath, imagePrompt: asset.imagePrompt, isCrowd: asset.isCrowd,
      voiceProfile: asset.voiceProfile,
      voiceLocked: Boolean(asset.voiceAudio || asset.voiceProfile?.generatedOutputId || asset.voiceDescription?.sourceLabel === '手动编辑'),
    }))
}

const normalizedName = (s: string) => s.normalize('NFKC').trim().toLowerCase()
const MAX_VERSION_NAME_SUFFIX = 40

function extractedAssetVersionSuffix(item: Pick<ScriptVideoExtractedAsset, 'name' | 'assetIdentity'>): string {
  const parts = (item.assetIdentity ?? '').split(/[｜|]/u).slice(1).map(part => part.trim()).filter(Boolean)
  if (!parts.length) return ''
  const cleaned = parts
    .join('·')
    .replace(/[\s@｜|/\\]+/gu, '')
    .replace(/^[-_－＿·・:：,，;；]+|[-_－＿·・:：,，;；]+$/gu, '')
  if (!cleaned) return ''
  const truncated = [...cleaned].slice(0, MAX_VERSION_NAME_SUFFIX).join('')
    .replace(/[-_－＿·・:：,，;；（(【\[]+$/gu, '')
  if (!truncated || normalizedName(item.name).includes(normalizedName(truncated))) return ''
  return truncated
}

function resolveUniqueExtractedAssetName(
  item: Pick<ScriptVideoExtractedAsset, 'name' | 'assetIdentity'>,
  displayNames: ReadonlySet<string>,
): string {
  if (!displayNames.has(normalizedName(item.name))) return item.name
  const versionSuffix = extractedAssetVersionSuffix(item)
  const baseName = versionSuffix ? `${item.name}-${versionSuffix}` : item.name
  if (!displayNames.has(normalizedName(baseName))) return baseName
  for (let suffix = 2; ; suffix++) {
    const candidate = `${baseName}-${suffix}`
    if (!displayNames.has(normalizedName(candidate))) return candidate
  }
}

export function mergeProjectAssets(current: ScriptVideoProject['assets'], items: ScriptVideoExtractedAsset[]) {
  const assets = [...current]
  const ids = new Map(assets.map((asset, index) => [asset.id, index]))
  const identities = new Map(assets.flatMap((asset, index) =>
    asset.assetIdentity ? [[scriptVideoAssetIdentityKey(asset.kind, asset.assetIdentity), index] as const] : [],
  ))
  const legacyNames = new Map(assets.flatMap((asset, index) =>
    !asset.assetIdentity ? [[scriptVideoAssetIdentityKey(asset.kind, asset.name), index] as const] : [],
  ))
  const sceneVersions = new Map(assets.flatMap((asset, index) => {
    const version = asset.kind === 'scene' && scriptVideoSceneAssetVersionKey(asset)
    return version ? [[version, index] as const] : []
  }))
  const displayNames = new Set(assets.map(asset => normalizedName(asset.name)))
  const added = new Set<string>()
  const reused = new Set<string>()
  const voiceProfiles = new Map<string, ScriptVideoVoiceAssignment>()
  for (const item of items) {
    const { existingAssetId, voiceProfile, observedVoiceAge, ...fields } = item
    const identity = scriptVideoAssetIdentityKey(item.kind, item.assetIdentity)
    const requestedIndex = existingAssetId ? ids.get(existingAssetId) : undefined
    const version = item.kind === 'scene' && scriptVideoSceneAssetVersionKey(item)
    const matchingRequest = requestedIndex !== undefined && assets[requestedIndex].kind === item.kind &&
      (version
        ? isSameScriptVideoSceneAssetVersion(item, assets[requestedIndex])
        : matchesScriptVideoAssetHighPrecision(assets[requestedIndex], item))
      ? requestedIndex : undefined
    let index = matchingRequest ?? (version ? sceneVersions.get(version)
      : identities.get(identity) ?? legacyNames.get(scriptVideoAssetIdentityKey(item.kind, item.name)))
    // Concurrent episodes do not see each other's brand-new assets during LLM inference.
    // Reconcile uniquely matched primary or user-confirmed-alias entities on commit (zero AI-alias swallowing).
    if (index === undefined && !version) {
      const highPrecisionMatches: number[] = []
      for (let i = 0; i < assets.length; i++) {
        if (matchesScriptVideoAssetHighPrecision(assets[i], item)) {
          highPrecisionMatches.push(i)
        }
      }
      if (highPrecisionMatches.length === 1) {
        index = highPrecisionMatches[0]
      }
    }
    if (index !== undefined) {
      const previous = assets[index]
      const occurrences = mergeScriptVideoAssetOccurrences(previous.occurrences, item.occurrences)
      const isCrowd = previous.isCrowd || item.isCrowd
      const nextImagePrompt = (isCrowd && previous.imagePrompt ? stripCharacterLayout(previous.imagePrompt) : previous.imagePrompt) || item.imagePrompt || undefined
      assets[index] = {
        ...previous,
        ...(isCrowd && { isCrowd: true }),
        assetIdentity: previous.assetIdentity ?? item.assetIdentity,
        ...(nextImagePrompt !== undefined && { imagePrompt: nextImagePrompt }),
        // Zero-swallow policy: preserve ONLY user-confirmed aliases on existing assets; never auto-append AI names/aliases.
        ...(previous.aliases?.length ? { aliases: previous.aliases } : {}),
        sourceTitles: [...new Set([...(previous.sourceTitles ?? []), ...item.sourceTitles])],
        sourceEpisodes: [...new Set<number>([...(previous.sourceEpisodes ?? []), ...item.sourceEpisodes])].sort((a, b) => a - b),
        ...(occurrences && { occurrences }),
      }
      if (!isCrowd && voiceProfile) voiceProfiles.set(previous.id, { draft: voiceProfile, observedAge: observedVoiceAge })
      identities.set(identity, index)
      if (version) sceneVersions.set(version, index)
      if (!added.has(previous.id)) reused.add(previous.id)
      continue
    }
    const name = resolveUniqueExtractedAssetName(item, displayNames)
    displayNames.add(normalizedName(name))
    const id = randomUUID()
    const siblingSubjectId = findScriptVideoSiblingSubjectId(assets, item)
    identities.set(identity, assets.length)
    if (version) sceneVersions.set(version, assets.length)
    ids.set(id, assets.length)
    const { aliases: _ignoredAiAliases, imagePrompt: rawPrompt, ...cleanFields } = fields
    assets.push({
      ...cleanFields,
      ...(rawPrompt ? { imagePrompt: rawPrompt } : {}),
      id,
      name,
      image: '',
      imageStatus: 'pending',
      ...(siblingSubjectId && { subjectId: siblingSubjectId }),
      ...(name !== item.name && { originalName: item.name }),
    })
    if (!item.isCrowd && voiceProfile) voiceProfiles.set(id, { draft: voiceProfile, observedAge: observedVoiceAge })
    added.add(id)
  }
  return { assets: mergeScriptVideoProjectVoices(assets, voiceProfiles), result: { added: added.size, reused: reused.size } }
}

class ProjectConcurrencyPool {
  private running = 0
  private limit = defaultExtractionConcurrency()
  private readonly waiters: Array<{ grant: () => void; cancel: () => void }> = []

  setLimit(limit?: number) {
    if (limit !== undefined && Number.isInteger(limit) && limit >= 1 && limit <= maxExtractionConcurrency()) {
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
        cancel: onAbort,
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(entry)
    })
  }
}

export function registerScriptVideoAssetExtractionRoutes(
  app: Hono,
  store: ScriptVideoStore,
  respondError: (c: Context, error: unknown) => Response,
  extract = extractScriptVideoAssets,
) {
  const route = '/projects/:id/assets/extract'
  const controllers = new Map<string, AbortController>()
  const pools = new Map<string, ProjectConcurrencyPool>()
  const poolFor = (projectId: string, concurrency?: number) => {
    let pool = pools.get(projectId)
    if (!pool) {
      pool = new ProjectConcurrencyPool()
      pools.set(projectId, pool)
    }
    if (concurrency !== undefined) pool.setLimit(concurrency)
    return pool
  }
  const handleError = (c: Context, error: unknown) => respondError(c,
    error instanceof ScriptVideoAssetExtractionJobError ? new ScriptVideoStoreError(error.message, error.status, error.code) : error)

  async function resolveExtractionCustomTemplate(
    c: Context,
    project: ScriptVideoProject,
    requestedMode?: string,
  ): Promise<Pick<ScriptVideoAssetExtractionTemplate, 'id' | 'name' | 'content'> | undefined> {
    if (requestedMode !== undefined && !isScriptVideoAssetExtractionMode(requestedMode)) {
      throw new ScriptVideoStoreError('资产提取模板模式无效，请选择内置模板或有效的自定义资产提取模板')
    }
    const rawMode = requestedMode ?? project.settings?.assetExtractionMode
    const effectiveMode: ScriptVideoAssetExtractionMode = isScriptVideoAssetExtractionMode(rawMode)
      ? rawMode
      : DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
    const templateId = customAssetExtractionTemplateId(effectiveMode)
    if (!templateId) return undefined
    const template = await store.getAssetExtractionTemplate(templateId)
    const ctx = resolveAccessContext(c)
    if (!template || !canAccessResource(ctx, template)) {
      throw new ScriptVideoStoreError('所选自定义资产提取模板不存在，请重新选择或先创建模板', 404, 'ASSET_EXTRACTION_TEMPLATE_NOT_FOUND')
    }
    return { id: template.id, name: template.name, content: template.content }
  }

  function runExtraction(
    jobs: ScriptVideoAssetExtractionJobs,
    claim: AssetExtractionClaim,
    options?: { concurrency?: number; refreshAssetsOnStart?: boolean },
  ) {
    const controller = new AbortController()
    controllers.set(claim.jobId, controller)
    const loseClaim = () => controller.abort(new Error('提取任务已交还，请从已保存的进度继续。'))
    const heartbeat = setInterval(() => {
      try { if (!jobs.renew(claim)) loseClaim() }
      catch { loseClaim() }
    }, 15_000)
    heartbeat.unref()
    const pool = poolFor(claim.projectId, options?.concurrency)
    void (async () => {
      let releaseSlot: (() => void) | undefined
      try {
        releaseSlot = await pool.acquire(controller.signal)
        controller.signal.throwIfAborted()
        let activeInput = claim.input
        if (options?.refreshAssetsOnStart && !claim.checkpoint) {
          const latest = await store.get(claim.projectId)
          controller.signal.throwIfAborted()
          activeInput = {
            ...claim.input,
            existingAssets: buildScriptVideoExtractionExistingAssets(latest.assets),
          }
          if (!jobs.updateInput(claim, activeInput)) {
            loseClaim()
            controller.signal.throwIfAborted()
          }
        }
        const items = await extract({
          ...activeInput,
          checkpoint: claim.checkpoint,
          signal: controller.signal,
          onCheckpoint(checkpoint) {
            const next = checkpoint.pending[0]
            const source = next && activeInput.sources[next.sourceIndex]
            const stage = source && {
              title: source.title,
              episodeNumber: source.episodeNumber,
              ...(source.episodeId && { episodeId: source.episodeId }),
            }
            if (!jobs.checkpoint(claim, checkpoint, { completed: checkpoint.done, total: checkpoint.done + checkpoint.pending.length, stage })) {
              loseClaim()
              controller.signal.throwIfAborted()
            }
          },
        })
        controller.signal.throwIfAborted()
        // Both writes commit together under the project-level atomic lock.
        await store.mutateAssets(claim.projectId, assets => {
          if (!jobs.owns(claim)) return { result: undefined }
          const merged = mergeProjectAssets(assets, items)
          return {
            ...merged,
            extractedSources: activeInput.sources,
            onCommit: () => jobs.complete(claim, merged.result),
          }
        })
      } catch (error) {
        if (!controller.signal.aborted) {
          try {
            const detail = safeTaskError(error)
            const message = isScriptVideoAssetExtractionResultUnknown(error)
              ? `当前分段未收到模型结果。上游可能已完成并计费，点击「继续提取」会重新请求此分段。${detail}`
              : isTransientScriptVideoAssetExtractionError(error) ? `文字模型暂时无法完成当前分段。${detail}` : detail
            jobs.fail(claim, message)
          }
          catch { loseClaim() }
        }
      } finally {
        releaseSlot?.()
        clearInterval(heartbeat)
        if (controllers.get(claim.jobId) === controller) controllers.delete(claim.jobId)
      }
    })()
  }

  app.get(route, async c => {
    try {
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      c.header('Cache-Control', 'no-store')
      return success(c, jobs.get(id) ?? null)
    } catch (error) { return handleError(c, error) }
  })

  app.get(`${route}/jobs`, async c => {
    try {
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      c.header('Cache-Control', 'no-store')
      return success(c, { jobs: jobs.list(id), concurrency: defaultExtractionConcurrency() })
    } catch (error) { return handleError(c, error) }
  })

  app.post(route, bodyLimit({ maxSize: MAX_SCRIPT_BYTES + 512 * 1024, onError: c => c.json({
    code: 413, message: '本次导入的剧本超过 16 MB，请分批提取。',
  }, 413) }), async c => {
    try {
      const input = extractionInput.safeParse(await c.req.json().catch(() => null))
      if (!input.success) throw new ScriptVideoStoreError('请检查导入的剧本和文字模型设置。')
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      const { model: rawModel, configId: rawConfigId, restartJobId, assetExtractionMode } = input.data
      const { model, configId } = resolveScriptVideoTextSelection({ configId: rawConfigId, model: rawModel })
      let sources = input.data.sources
      const scopeKey = scriptVideoExtractionScopeKey(sources ?? [])
      const previous = jobs.get(id, scopeKey)
      if (previous?.status === 'running') return success(c, previous)
      const project = await store.get(id)
      const customTemplate = await resolveExtractionCustomTemplate(c, project, assetExtractionMode)
      if (!sources?.length) {
        sources = project.episodes.flatMap(episode => {
          const script = scriptVideoEpisodeAssetScript(episode)
          if (!script || (!restartJobId && scriptVideoEpisodeAssetsReady(episode))) return []
          return [{ episodeId: episode.id, title: episode.title || `第 ${episode.number} 集`, script, episodeNumber: episode.number }]
        })
        if (!sources.length) {
          if (!project.episodes.some(scriptVideoEpisodeAssetScript)) throw new ScriptVideoStoreError('请先导入或保存剧本。')
          return success(c, previous?.resumable ? previous : { status: 'up-to-date' as const })
        }
      }
      if (sources.reduce((bytes, source) => bytes + Buffer.byteLength(source.script), 0) > MAX_SCRIPT_BYTES)
        throw new ScriptVideoStoreError('本次导入的剧本超过 16 MB，请分批提取。', 413)
      const { job, run } = jobs.start(id, {
        sources, model, configId,
        existingAssets: buildScriptVideoExtractionExistingAssets(project.assets),
        style: resolveLatestProjectStylePreset(project.settings?.stylePreset)?.prefix,
        ...(customTemplate && { customTemplate }),
      }, restartJobId, { scopeKey })
      if (!run) return success(c, job)
      runExtraction(jobs, run)
      return created(c, job)
    } catch (error) { return handleError(c, error) }
  })

  app.post(`${route}/batch`, bodyLimit({ maxSize: 256 * 1024 }), async c => {
    try {
      const body = await c.req.json().catch(() => ({}))
      const parsed = batchExtractionInput.safeParse(body ?? {})
      if (!parsed.success) throw new ScriptVideoStoreError('请检查批量并发提取参数。')
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      const project = await store.get(id)
      const concurrency = parsed.data.concurrency ?? defaultExtractionConcurrency()
      const { model: rawModel, configId: rawConfigId, episodeIds, force, restartFailed, assetExtractionMode } = parsed.data
      const { model, configId } = resolveScriptVideoTextSelection({ configId: rawConfigId, model: rawModel })
      const customTemplate = await resolveExtractionCustomTemplate(c, project, assetExtractionMode)
      const filterSet = episodeIds?.length ? new Set(episodeIds) : undefined
      const targets = project.episodes
        .filter(episode => {
          if (filterSet && !filterSet.has(episode.id)) return false
          const script = scriptVideoEpisodeAssetScript(episode)
          if (!script) return false
          if (!filterSet && !force && scriptVideoEpisodeAssetsReady(episode)) return false
          return true
        })
        .sort((a, b) => a.number - b.number)
      if (!targets.length) {
        if (!project.episodes.some(scriptVideoEpisodeAssetScript)) throw new ScriptVideoStoreError('请先导入或保存剧本。')
        return success(c, { status: 'up-to-date' as const, started: 0, concurrency, jobs: jobs.list(id) })
      }
      const existingAssets = buildScriptVideoExtractionExistingAssets(project.assets)
      const style = resolveLatestProjectStylePreset(project.settings?.stylePreset)?.prefix
      let startedCount = 0
      for (const episode of targets) {
        const script = scriptVideoEpisodeAssetScript(episode)
        const scopeKey = `episode:${episode.id}`
        const previous = jobs.get(id, scopeKey)
        if (previous?.status === 'running') continue
        if (previous?.status === 'failed' && previous.resumable && !restartFailed) {
          const resumed = jobs.resume(id, previous.id, { model, configId })
          if (resumed.run) {
            runExtraction(jobs, resumed.run, { concurrency })
            startedCount++
          }
          continue
        }
        const source = {
          episodeId: episode.id,
          title: (episode.title || `第 ${episode.number} 集`).slice(0, 400),
          script,
          episodeNumber: episode.number,
        }
        const started = jobs.start(
          id,
          { sources: [source], model, configId, existingAssets, style, ...(customTemplate && { customTemplate }) },
          previous?.status === 'failed' && previous.resumable ? previous.id : undefined,
          { scopeKey },
        )
        if (started.run) {
          runExtraction(jobs, started.run, { concurrency, refreshAssetsOnStart: true })
          startedCount++
        }
      }
      return created(c, { status: 'running' as const, started: startedCount, concurrency, jobs: jobs.list(id) })
    } catch (error) { return handleError(c, error) }
  })

  app.post(`${route}/cancel-all`, async c => {
    try {
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      const canceled = jobs.cancelAllRunning(id)
      for (const job of canceled) controllers.get(job.id)?.abort()
      return success(c, { canceledCount: canceled.length, jobs: jobs.list(id) })
    } catch (error) { return handleError(c, error) }
  })

  app.post(`${route}/:jobId/resume`, bodyLimit({ maxSize: 8 * 1024 }), async c => {
    try {
      const body = await c.req.text()
      let requested: unknown = {}
      if (body.trim()) {
        try { requested = JSON.parse(body) }
        catch { requested = null }
      }
      const options = modelOptions.safeParse(requested)
      if (!options.success) throw new ScriptVideoStoreError('请检查文字模型设置。')
      const jobId = c.req.param('jobId')
      if (!z.uuid().safeParse(jobId).success) throw new ScriptVideoStoreError('提取任务不存在。', 404, 'NOT_FOUND')
      const id = c.req.param('id')
      const jobs = await store.assetExtractionJobsFor(id)
      const { job, run } = jobs.resume(id, jobId, options.data)
      if (!run) return success(c, job)
      runExtraction(jobs, run)
      return created(c, job)
    } catch (error) { return handleError(c, error) }
  })

  app.post(`${route}/:jobId/cancel`, async c => {
    try {
      const { id, jobId } = c.req.param()
      if (!z.uuid().safeParse(jobId).success) throw new ScriptVideoStoreError('提取任务不存在。', 404, 'NOT_FOUND')
      const jobs = await store.assetExtractionJobsFor(id)
      const job = jobs.cancel(id, jobId)
      if (job.status === 'canceled') controllers.get(jobId)?.abort()
      return success(c, job)
    } catch (error) { return handleError(c, error) }
  })

  app.post('/projects/:id/assets/:sourceId/merge-into', bodyLimit({ maxSize: 16 * 1024 }), async c => {
    try {
      const { id, sourceId } = c.req.param()
      const parsed = mergeAssetInput.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) throw new ScriptVideoStoreError('请检查资产合并参数。')
      const jobs = await store.assetExtractionJobsFor(id)
      if (jobs.hasRunning(id)) {
        throw new ScriptVideoStoreError('当前项目正在提取资产，请等提取完成后再合并资产。', 409, 'PROJECT_BUSY')
      }
      const outcome = await store.mutate(id, record => {
        const result = mergeScriptVideoProjectAsset(record.project, sourceId, parsed.data)
        return { result, documentChanged: true }
      })
      return success(c, outcome)
    } catch (error) { return handleError(c, error) }
  })
}
