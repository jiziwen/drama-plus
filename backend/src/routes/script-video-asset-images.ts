import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { db, schema } from '../db/index.js'
import { isMidjourneyBlend } from '../services/adapters/midjourney-image.js'
import { cancelImageTask, generateImage, recoverImageTask } from '../services/generation.js'
import { assertImageMode, resolveMediaConfig, validateReferenceImages } from '../services/media-selection.js'
import { projectModelOptions, projectModelSelection, type ProjectModelSelection } from '../services/project-model-options.js'
import { scriptVideoMidjourneySceneDescription, scriptVideoMidjourneyScenePrompt } from '../services/script-video-asset-image-prompt.js'
import { rewriteScriptVideoMidjourneyScene } from '../services/script-video-midjourney-scene-rewrite.js'
import { parseTextSelectionKey, resolveScriptVideoTextSelection } from '../services/agy-cli-access.js'
import { ScriptVideoStoreError, type ScriptVideoStore } from '../services/script-video-store.js'
import type { ScriptVideoAssetImageFields } from '../services/script-video-types.js'
import { safeTaskError } from '../services/video-download.js'
import { badRequest, success } from '../utils/response.js'
import { logTaskError, logTaskWarn } from '../utils/task-logger.js'

const imageAspect = { scene: '16:9', character: '16:9', prop: '1:1', creature: '16:9' } as const
const midjourneyAspect = /(?:^|\s)--(?:ar|aspect)\s+[1-9]\d*\s*:\s*[1-9]\d*(?=\s|$)/iu
const assetIds = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u)).min(1).max(1000)
const singleAssetId = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u)).length(1)
const referenceImagesSchema = z.array(z.string().trim().min(1).max(2048)).min(1).max(4)
const cancelRequestSchema = z.strictObject({
  assetIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u)).max(1000).optional(),
}).optional()
const requestSchema = z.union([
  projectModelSelection.partial().extend({
    assetIds: singleAssetId,
    referenceImages: referenceImagesSchema,
    prompt: z.string().max(16000).optional(),
  }).strict(),
  projectModelSelection.partial().extend({ assetIds }).strict(),
  z.strictObject({ assetIds, mode: z.literal('midjourney') }),
])

type ImageOwner = NonNullable<Parameters<typeof generateImage>[0]['scriptVideoAsset']>
type ImageSelection = Partial<ProjectModelSelection>
type ImageTask = { id: number; status: string | null; localPath: string | null; error: string | null }
type ImageAsset = ScriptVideoAssetImageFields & {
  id: string
  name: string
  kind: string
  image: string
  imageRequestId?: string
}
type ImageRequest = {
  owner: ImageOwner
  prompt: string
  selection: ProjectModelSelection
  aspect: typeof imageAspect[keyof typeof imageAspect]
  referenceImages?: string[]
}
type ImagePatch = ScriptVideoAssetImageFields & { image?: string }

function listImageModels(imageMode: 'text' | 'reference') {
  return projectModelOptions({ imageMode }).filter(option => option.kind === 'image')
}

function selectTextImageModel(selection: ImageSelection, midjourneyImagineOnly = false): ProjectModelSelection | undefined {
  const selected = projectModelOptions({ configId: selection.configId, imageMode: 'text', midjourneyImagineOnly })
    .find(option => option.kind === 'image' && (!selection.model || option.model === selection.model))
  if (selected) return { configId: selected.configId, model: selected.model }
}

function selectReferenceImageModel(selection: ImageSelection, referenceCount: number): ProjectModelSelection | undefined {
  const candidates = projectModelOptions({ configId: selection.configId, imageMode: 'reference' })
    .filter(option => option.kind === 'image' && (!selection.model || option.model === selection.model))
  if (!candidates.length) return undefined
  if (selection.configId !== undefined || selection.model) {
    return { configId: candidates[0].configId, model: candidates[0].model }
  }
  const compatible = candidates.find(option => option.model !== 'mj_blend' || referenceCount === 2)
  const picked = compatible ?? candidates[0]
  return { configId: picked.configId, model: picked.model }
}

async function validateReferenceModel(selection: ProjectModelSelection, referenceCount: number): Promise<{ isBlend: boolean }> {
  const config = await resolveMediaConfig('image', selection)
  assertImageMode(config, 'reference', referenceCount)
  if (config.comfyui?.workflow && referenceCount > (config.comfyui.maxReferences ?? 4)) {
    throw new Error('参考图数量超过该工作流限制')
  }
  if (config.provider.toLowerCase() === '302ai' && referenceCount > 1) {
    throw new Error('302.AI GPT Image 编辑目前支持一张参考图')
  }
  return { isBlend: isMidjourneyBlend(config) }
}

function readImageTask(owner: ImageOwner, id?: number): ImageTask | undefined {
  const task = schema.sysTask
  const row = db.select({ id: task.id, status: task.status, localPath: task.localPath, error: task.errorMsg, params: task.params })
    .from(task).where(and(eq(task.type, 'image'), id === undefined
      ? sql`CASE WHEN json_valid(${task.params}) THEN json_extract(${task.params}, '$.scriptVideoAsset.requestId') END = ${owner.requestId}`
      : eq(task.id, id))).get()
  if (!row?.params) return
  const { params, ...result } = row
  let stored: ImageOwner | undefined
  try { stored = JSON.parse(params)?.scriptVideoAsset } catch { return }
  if (stored?.requestId === owner.requestId && stored.projectId === owner.projectId && stored.assetId === owner.assetId) return result
}

function trackedOwner(projectId: string, asset: ImageAsset): ImageOwner | undefined {
  if (typeof asset.imageRequestId === 'string' && (asset.imageStatus === 'generating' ||
      (asset.imageTaskId !== undefined && ['failed', 'delivery_pending'].includes(asset.imageStatus || '')))) {
    return { projectId, assetId: asset.id, requestId: asset.imageRequestId }
  }
}

function canResumeDelivery(status: string | null | undefined) {
  return status === 'delivery_pending' || status === 'processing' || status === 'completed'
}

function imageUpdate(task: ImageTask | undefined): ImagePatch {
  if (!task) return { imageTaskId: undefined, imageStatus: 'failed', imageError: '图片任务已中断，可以重新生成。' }
  if (task.status === 'processing') return { imageTaskId: task.id, imageStatus: 'generating', imageError: undefined }
  if (task.status === 'delivery_pending') return { imageTaskId: task.id, imageStatus: 'delivery_pending',
    imageError: task.error ? safeTaskError(task.error) : '图片已生成，可以重试取回原图。' }
  if (task.status === 'completed' && /^\/?static\/images\/[a-z0-9_-]+\.(?:png|jpe?g|webp|gif|avif|heic|heif)$/iu.test(task.localPath || '')) {
    return { imageTaskId: task.id, imageStatus: 'completed', imageError: undefined, image: '/' + task.localPath!.replace(/^\//u, '') }
  }
  return { imageTaskId: task.id, imageStatus: 'failed', imageError: task.error ? safeTaskError(task.error) : '图片生成失败。' }
}

const defaults = {
  generateImage,
  recoverImageTask,
  cancelImageTask,
  readImageTask,
  listImageModels,
  selectTextImageModel,
  selectReferenceImageModel,
  validateReferenceModel,
  rewriteScriptVideoMidjourneyScene,
  pollIntervalMs: 2000,
  workers: 3,
  flushDelayMs: 200,
}

export function createScriptVideoAssetImages(store: Pick<ScriptVideoStore, 'summary' | 'mutateImageAssets'>, overrides: Partial<typeof defaults> = {}) {
  const dependencies = {
    ...defaults,
    ...overrides,
    flushDelayMs: overrides.flushDelayMs ?? (overrides.pollIntervalMs !== undefined && overrides.pollIntervalMs <= 50 ? 0 : defaults.flushDelayMs),
  }
  const routes = new Hono()
  const queue: ImageRequest[] = []
  const owned = new Set<string>()
  const controllers = new Map<string, AbortController>()
  let active = 0

  type Publication = { owner: ImageOwner; patch: ImagePatch; resolve: () => void; reject: (error: unknown) => void }
  const publications = new Map<string, Publication[]>()

  async function flush(projectId: string) {
    const pending = publications.get(projectId)!
    while (pending.length) {
      const batch = pending.splice(0)
      const changes = new Map(batch.map(item => [item.owner.requestId, item]))
      try {
        await store.mutateImageAssets(projectId, assets => ({
          assets: assets.map((asset: ImageAsset) => {
            const item = asset.imageRequestId && changes.get(asset.imageRequestId)
            return item && asset.id === item.owner.assetId && asset.imageStatus === 'generating'
              ? { ...asset, ...item.patch } : asset
          }),
          result: undefined,
        }))
        for (const item of batch) item.resolve()
      } catch (error) {
        for (const item of batch) item.reject(error)
      }
    }
    publications.delete(projectId)
  }

  function publish(owner: ImageOwner, patch: ImagePatch) {
    return new Promise<void>((resolve, reject) => {
      let pending = publications.get(owner.projectId)
      if (!pending) {
        publications.set(owner.projectId, pending = [])
        if (dependencies.flushDelayMs > 0) {
          const timer = setTimeout(() => void flush(owner.projectId), dependencies.flushDelayMs)
          timer.unref?.()
        } else {
          setImmediate(() => void flush(owner.projectId))
        }
      }
      pending.push({ owner, patch, resolve, reject })
    })
  }

  async function hasPendingRequest(owner: ImageOwner) {
    const project = await store.summary(owner.projectId)
    return project.assets.some(asset => asset.id === owner.assetId && asset.imageStatus === 'generating' && asset.imageRequestId === owner.requestId)
  }

  async function run({ owner, prompt, selection, aspect, referenceImages }: ImageRequest) {
    const controller = new AbortController()
    controllers.set(owner.requestId, controller)
    try {
      if (controller.signal.aborted || !await hasPendingRequest(owner)) return
      let taskId: number
      try {
        taskId = await dependencies.generateImage({
          prompt,
          ...selection,
          galleryAspect: aspect,
          ...(referenceImages?.length ? { referenceImages } : {}),
          scriptVideoAsset: owner,
        })
      } catch (error) {
        if (!controller.signal.aborted) {
          await publish(owner, { imageStatus: 'failed', imageError: safeTaskError(error) })
        }
        return
      }
      if (controller.signal.aborted || !await hasPendingRequest(owner)) {
        try { dependencies.cancelImageTask(taskId) } catch { /* best-effort cancel */ }
        return
      }

      await publish(owner, { imageTaskId: taskId })
      const deadline = Date.now() + 14 * 60_000
      do {
        if (controller.signal.aborted) return
        const task = dependencies.readImageTask(owner, taskId)
        if (task?.status === 'canceled') return
        if (task?.status !== 'processing') {
          if (!controller.signal.aborted) await publish(owner, imageUpdate(task))
          return
        }
        try {
          await delay(dependencies.pollIntervalMs, undefined, { ref: false, signal: controller.signal })
        } catch {
          return
        }
      } while (Date.now() < deadline)
    } finally {
      if (controllers.get(owner.requestId) === controller) controllers.delete(owner.requestId)
    }
  }

  function drain() {
    while (active < dependencies.workers && queue.length) {
      const item = queue.shift()!
      active++
      void run(item).catch(error => {
        logTaskError('ScriptVideoAssetImage', 'sync-failed', { ...item.owner, error: safeTaskError(error) })
      }).finally(() => {
        owned.delete(item.owner.requestId)
        active--
        drain()
      })
    }
  }

  async function refresh(projectId: string, snapshot?: Pick<Awaited<ReturnType<ScriptVideoStore['summary']>>, 'assets'>) {
    const project = snapshot ?? await store.summary(projectId)
    const updates = new Map<string, { requestId: string; previous: ImageAsset['imageStatus']; patch: ImagePatch }>()
    for (const asset of project.assets as ImageAsset[]) {
      const owner = trackedOwner(projectId, asset)
      if (!owner || owned.has(owner.requestId)) continue
      const task = dependencies.readImageTask(owner, asset.imageTaskId)
        ?? (asset.imageTaskId !== undefined ? dependencies.readImageTask(owner) : undefined)
      // Older versions marked an interrupted download as failed. Reconcile it only
      // when the task still belongs to this request and has a recoverable result.
      if (asset.imageStatus === 'failed' && !canResumeDelivery(task?.status)) continue
      const patch = imageUpdate(task)
      if (Object.entries(patch).every(([key, value]) => asset[key as keyof ImagePatch] === value)) continue
      updates.set(asset.id, { requestId: owner.requestId, previous: asset.imageStatus, patch })
    }
    if (!updates.size && !project.assets.some(asset => asset.imageStatus === 'generating' && !asset.imageBatchId)) return false

    return store.mutateImageAssets(projectId, assets => {
      let changed = false
      const batchId = assets.find((asset: ImageAsset) => asset.imageStatus === 'generating' && asset.imageBatchId)?.imageBatchId
        || assets.find((asset: ImageAsset) => asset.imageBatchId)?.imageBatchId || randomUUID()
      const next = assets.map((asset: ImageAsset) => {
        const update = updates.get(asset.id)
        let nextAsset = asset
        if (update && asset.imageStatus === update.previous && asset.imageRequestId === update.requestId) {
          nextAsset = { ...nextAsset, ...update.patch }
          changed = true
        }
        if (nextAsset.imageStatus === 'generating' && !nextAsset.imageBatchId) {
          nextAsset = { ...nextAsset, imageBatchId: batchId }
          changed = true
        }
        return nextAsset
      })
      return { assets: next, result: changed }
    })
  }

  routes.get('/asset-image-models', c => {
    const rawMode = c.req.query('mode')
    if (rawMode !== undefined && rawMode !== 'text' && rawMode !== 'reference') {
      return badRequest(c, '无效的生图模式参数。')
    }
    return success(c, dependencies.listImageModels(rawMode === 'reference' ? 'reference' : 'text'))
  })

  routes.post('/projects/:id/assets/:assetId/recover-image', async c => {
    const projectId = c.req.param('id')
    try {
      const project = await store.summary(projectId)
      const asset = project.assets.find(asset => asset.id === c.req.param('assetId'))
      const owner = asset && trackedOwner(projectId, asset)
      const task = owner && asset?.imageTaskId !== undefined ? dependencies.readImageTask(owner, asset.imageTaskId) : undefined
      if (!task || !canResumeDelivery(task.status)) return badRequest(c, '该资产没有可取回的原图。')
      if (task.status === 'delivery_pending') await dependencies.recoverImageTask(task.id)
      await refresh(projectId)
      return success(c, { taskId: task.id })
    } catch (error) {
      if (error instanceof ScriptVideoStoreError) return c.json({ code: error.code, message: error.message }, error.status as ContentfulStatusCode)
      return badRequest(c, safeTaskError(error))
    }
  })

  routes.post('/projects/:id/assets/:assetId/midjourney-prompt', async c => {
    const projectId = c.req.param('id')
    const assetId = c.req.param('assetId')
    try {
      const project = await store.summary(projectId)
      const asset = project.assets.find(asset => asset.id === assetId)
      const prompt = asset?.imagePrompt
      if (asset?.kind !== 'scene' || !prompt?.trim()) return badRequest(c, '请先填写场景的生图提示词。')

      const description = scriptVideoMidjourneySceneDescription(prompt)
      let rewritten: string | undefined
      if (description) {
        const textSelection = resolveScriptVideoTextSelection(parseTextSelectionKey(project.settings?.textSelection))
        try {
          rewritten = textSelection.configId
            ? await dependencies.rewriteScriptVideoMidjourneyScene(description, textSelection)
            : await dependencies.rewriteScriptVideoMidjourneyScene(description)
        }
        catch (error) {
          logTaskWarn('ScriptVideoAssetImage', 'midjourney-prompt-fallback', { projectId, assetId, error: safeTaskError(error) })
        }
      }
      const prepared = scriptVideoMidjourneyScenePrompt(prompt, rewritten)
      const editable = midjourneyAspect.test(prepared) ? prepared : `${prepared} --ar ${imageAspect.scene}`
      if (editable.length > 16000) return badRequest(c, '整理后的提示词超过 16000 字，请先缩短场景提示词。')
      return success(c, { prompt: editable })
    } catch (error) {
      if (error instanceof ScriptVideoStoreError) return c.json({ code: error.code, message: error.message }, error.status as ContentfulStatusCode)
      return badRequest(c, safeTaskError(error))
    }
  })

  routes.post('/projects/:id/assets/generate', async c => {
    const projectId = c.req.param('id')
    const parsed = requestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '请选择需要出图的项目资产和有效的图片模型。')
    const input = parsed.data
    const midjourney = 'mode' in input
    const hasReferences = 'referenceImages' in input
    let referenceImages: string[] | undefined
    if (hasReferences) {
      try {
        referenceImages = validateReferenceImages(input.referenceImages, true)
      } catch (error) {
        return badRequest(c, error instanceof Error ? error.message : '参考图无效，请重新上传。')
      }
    }
    let snapshot: Awaited<ReturnType<ScriptVideoStore['summary']>> | undefined
    if (!midjourney && !hasReferences) {
      try {
        snapshot = await store.summary(projectId)
      } catch (error) {
        if (error instanceof ScriptVideoStoreError) return c.json({ code: error.code, message: error.message }, error.status as ContentfulStatusCode)
        return badRequest(c, safeTaskError(error))
      }
    }
    const requestedSet = new Set(input.assetIds)
    const snapshotAssets = (snapshot?.assets ?? []) as ImageAsset[]
    const snapshotById = new Map(snapshotAssets.map(asset => [asset.id, asset]))
    let needsText = false
    let needsBaseReference = false
    const missingBaseAssets: Array<{ assetId: string; assetName: string; baseName?: string }> = []
    if (snapshot) {
      for (const asset of snapshotAssets) {
        if (!requestedSet.has(asset.id) || asset.imageStatus === 'generating') continue
        if (!Object.hasOwn(imageAspect, asset.kind)) continue
        if (!(asset.imagePrompt ?? '').trim()) continue
        if (asset.baseAssetId) {
          const base = snapshotById.get(asset.baseAssetId)
          if (!base?.image?.trim()) {
            missingBaseAssets.push({ assetId: asset.id, assetName: asset.name, baseName: base?.name })
          } else {
            needsBaseReference = true
          }
        } else {
          needsText = true
        }
      }
    }
    if (!midjourney && !hasReferences && missingBaseAssets.length > 0 && !needsText && !needsBaseReference) {
      const first = missingBaseAssets[0]!
      return badRequest(c, first.baseName
        ? `关联底图资产「${first.baseName}」暂无图片，请先生成或上传底图后再试。`
        : `资产「${first.assetName}」关联的底图资产不存在，请重新选择或取消关联。`)
    }

    let textSelection: ProjectModelSelection | undefined
    let referenceSelection: ProjectModelSelection | undefined
    let isBlendReference = false
    if (midjourney) {
      textSelection = dependencies.selectTextImageModel({}, true)
      if (!textSelection) return badRequest(c, '请在模型设置中启用「火灵灵 · Midjourney」的 mj_imagine 模型后重试。')
    } else if (hasReferences) {
      referenceSelection = dependencies.selectReferenceImageModel(input, referenceImages!.length)
      if (!referenceSelection) return badRequest(c, '请在设置中启用支持参考图垫图的图片模型，或重新选择模型。')
      try {
        const meta = await dependencies.validateReferenceModel(referenceSelection, referenceImages!.length)
        isBlendReference = meta.isBlend
      } catch (error) {
        return badRequest(c, safeTaskError(error))
      }
    } else {
      if (needsText || !needsBaseReference) {
        textSelection = dependencies.selectTextImageModel(input)
        if (!textSelection) return badRequest(c, '请在设置中启用支持文生图的模型，或重新选择图片模型。')
      }
      if (needsBaseReference) {
        referenceSelection = dependencies.selectReferenceImageModel(input, 1)
        if (!referenceSelection) {
          const hasExplicit = input.configId !== undefined || !!input.model
          return badRequest(c, hasExplicit
            ? '当前所选图片模型不支持关联底图垫图生成，请切换到支持参考图的图片模型或选择「默认」后重试。'
            : '请在设置中启用支持参考图垫图的图片模型，或重新选择模型。')
        }
        try {
          await dependencies.validateReferenceModel(referenceSelection, 1)
        } catch (error) {
          return badRequest(c, safeTaskError(error))
        }
      }
    }
    const overridePrompt = hasReferences && input.prompt !== undefined ? input.prompt.trim() : undefined
    if (hasReferences && !isBlendReference && overridePrompt !== undefined && !overridePrompt) {
      return badRequest(c, '请填写垫图生成的提示词或修改要求。')
    }

    const requests = new Map([...new Set(input.assetIds)].map(assetId => [assetId, randomUUID()]))
    for (const requestId of requests.values()) owned.add(requestId)
    try {
      let missingPromptError = false
      const skippedMissingBase: string[] = []
      const work = await store.mutateImageAssets(projectId, assets => {
        const items: ImageRequest[] = []
        const byId = new Map((assets as ImageAsset[]).map(asset => [asset.id, asset]))
        const resolvePrompt = (asset: ImageAsset) => (overridePrompt !== undefined ? overridePrompt : (asset.imagePrompt ?? ''))
        const resolveGeneration = (asset: ImageAsset): { selection: ProjectModelSelection; refs?: string[] } | 'missing-base' | undefined => {
          if (hasReferences) return { selection: referenceSelection!, refs: referenceImages }
          if (midjourney) return { selection: textSelection! }
          if (asset.baseAssetId) {
            const base = byId.get(asset.baseAssetId)
            const baseImg = base?.image?.trim()
            if (!base || !baseImg || !referenceSelection) return 'missing-base'
            try {
              return { selection: referenceSelection, refs: validateReferenceImages([baseImg], true) }
            } catch {
              return 'missing-base'
            }
          }
          return textSelection ? { selection: textSelection } : undefined
        }
        const resolvedByAssetId = new Map<string, { selection: ProjectModelSelection; refs?: string[] }>()
        const eligible = assets.filter((asset: ImageAsset) => {
          if (!requests.has(asset.id) || asset.imageStatus === 'generating') return false
          if (midjourney && asset.kind !== 'scene') return false
          if (!Object.hasOwn(imageAspect, asset.kind)) return false
          const prompt = resolvePrompt(asset)
          if (!prompt.trim() && !isBlendReference) {
            if (hasReferences) missingPromptError = true
            return false
          }
          const resolved = resolveGeneration(asset)
          if (resolved === 'missing-base') {
            skippedMissingBase.push(asset.id)
            return false
          }
          if (!resolved) return false
          resolvedByAssetId.set(asset.id, resolved)
          return true
        })
        if (!eligible.length) return { assets, result: items }
        const running = assets.filter((asset: ImageAsset) => asset.imageStatus === 'generating')
        const batchId = running.find((asset: ImageAsset) => asset.imageBatchId)?.imageBatchId || randomUUID()
        const next = assets.map((asset: ImageAsset) => {
          if (!running.length && asset.imageBatchId) asset = { ...asset, imageBatchId: undefined }
          if (asset.imageStatus === 'generating' && !asset.imageBatchId) asset = { ...asset, imageBatchId: batchId }
          const requestId = requests.get(asset.id)
          const resolved = resolvedByAssetId.get(asset.id)
          if (!requestId || !resolved || asset.imageStatus === 'generating' || (midjourney && asset.kind !== 'scene')) return asset
          const prompt = resolvePrompt(asset)
          const aspect = Object.hasOwn(imageAspect, asset.kind) ? imageAspect[asset.kind as keyof typeof imageAspect] : undefined
          if ((!prompt.trim() && !isBlendReference) || !aspect) return asset
          items.push({
            owner: { projectId, assetId: asset.id, requestId },
            prompt,
            selection: resolved.selection,
            aspect,
            ...(resolved.refs?.length ? { referenceImages: resolved.refs } : {}),
          })
          return { ...asset, imageTaskId: undefined, imageError: undefined, imageStatus: 'generating', imageRequestId: requestId, imageBatchId: batchId }
        })
        return { assets: next, result: items }
      })
      const started = work.map(item => item.owner.assetId)
      const startedIds = new Set(started)
      for (const [assetId, requestId] of requests) if (!startedIds.has(assetId)) owned.delete(requestId)
      if (missingPromptError && !started.length) {
        return badRequest(c, '请填写垫图生成的提示词或修改要求。')
      }
      if (skippedMissingBase.length && !started.length) {
        return badRequest(c, '所选资产关联的底图暂无图片，请先生成或上传底图后再试。')
      }
      queue.push(...work)
      drain()
      return success(c, {
        started,
        ...(skippedMissingBase.length ? { skippedMissingBase } : {}),
      })
    } catch (error) {
      for (const requestId of requests.values()) owned.delete(requestId)
      if (error instanceof ScriptVideoStoreError) return c.json({ code: error.code, message: error.message }, error.status as ContentfulStatusCode)
      logTaskError('ScriptVideoAssetImage', 'queue-failed', { projectId, error: safeTaskError(error) })
      return c.json({ code: 'IMAGE_QUEUE_FAILED', message: '无法提交图片生成任务，请重试。' }, 500)
    }
  })

  routes.post('/projects/:id/assets/generate/cancel', async c => {
    const projectId = c.req.param('id')
    const rawBody = await c.req.text()
    let parsedBody: unknown = undefined
    if (rawBody.trim()) {
      try { parsedBody = JSON.parse(rawBody) } catch { return badRequest(c, '无效的取消参数。') }
    }
    const parsed = cancelRequestSchema.safeParse(parsedBody)
    if (!parsed.success) return badRequest(c, '无效的取消参数。')
    const filter = parsed.data?.assetIds?.length ? new Set(parsed.data.assetIds) : undefined
    try {
      const result = await store.mutateImageAssets(projectId, assets => {
        const canceled: string[] = []
        const requestIds: string[] = []
        const taskIds: number[] = []
        const next = assets.map((asset: ImageAsset) => {
          if (asset.imageStatus !== 'generating') return asset
          if (filter && !filter.has(asset.id)) return asset
          canceled.push(asset.id)
          if (asset.imageRequestId) requestIds.push(asset.imageRequestId)
          if (asset.imageTaskId !== undefined) taskIds.push(asset.imageTaskId)
          return {
            ...asset,
            imageStatus: (asset.image ? 'completed' : 'pending') as ImageAsset['imageStatus'],
            imageError: undefined,
            imageTaskId: undefined,
            imageRequestId: undefined,
            imageBatchId: undefined,
          }
        })
        return { assets: next, result: { canceled, requestIds, taskIds } }
      })
      const canceledRequests = new Set(result.requestIds)
      for (let i = queue.length - 1; i >= 0; i--) {
        const item = queue[i]
        if (item.owner.projectId === projectId && (!filter || filter.has(item.owner.assetId))) {
          canceledRequests.add(item.owner.requestId)
          owned.delete(item.owner.requestId)
          queue.splice(i, 1)
        }
      }
      for (const requestId of canceledRequests) {
        owned.delete(requestId)
        controllers.get(requestId)?.abort()
      }
      for (const taskId of result.taskIds) {
        try { dependencies.cancelImageTask(taskId) } catch { /* best-effort cancel */ }
      }
      return success(c, { canceled: result.canceled })
    } catch (error) {
      if (error instanceof ScriptVideoStoreError) return c.json({ code: error.code, message: error.message }, error.status as ContentfulStatusCode)
      logTaskError('ScriptVideoAssetImage', 'cancel-failed', { projectId, error: safeTaskError(error) })
      return c.json({ code: 'IMAGE_CANCEL_FAILED', message: '取消生图失败，请重试。' }, 500)
    }
  })

  return { routes, refresh }
}
