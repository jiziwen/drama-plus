import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { withApiCallContext } from './api-call-log.js'
import {
  isGalleryImageAspect,
  type GalleryAsset,
  type GalleryAssetKind,
  type GalleryImageRequest,
} from './gallery-asset-types.js'
import { generateImage } from './generation.js'
import { projectModelOptions } from './project-model-options.js'
import type { ScriptVideoStore } from './script-video-store.js'
import type { ScriptVideoAssetImageFields } from './script-video-types.js'
import { safeTaskError } from './video-download.js'

export const SCRIPT_VIDEO_GALLERY_ID_PREFIX = 'sv:'

const VALID_SCRIPT_ASSET_ID = /^[A-Za-z0-9_-]{1,100}$/u
const VALID_LOCAL_IMAGE_PATH = /^\/?static\/images\/[a-z0-9_-]+\.(?:png|jpe?g|webp|gif|avif|heic|heif)$/iu
const task = schema.sysTask

type ScriptAssetLike = ScriptVideoAssetImageFields & {
  id: string
  name: string
  kind: string
  description?: string
  image?: string
  imageRequestId?: string
}

type TaskRow = {
  id: number
  status: string | null
  stage: string | null
  error: string | null
  prompt: string | null
  model: string | null
  configId: number | null
  resultUrl: string | null
  localPath: string | null
  aspect: unknown
  assetId: unknown
  requestId: unknown
}

export function parseScriptVideoGalleryAssetId(rawId: string): string | null {
  if (!rawId.startsWith(SCRIPT_VIDEO_GALLERY_ID_PREFIX)) return null
  const assetId = rawId.slice(SCRIPT_VIDEO_GALLERY_ID_PREFIX.length)
  return VALID_SCRIPT_ASSET_ID.test(assetId) ? assetId : null
}

export function mapScriptVideoKindToGalleryKind(kind: string | undefined): GalleryAssetKind | null {
  const normalized = (kind || '').trim().toLowerCase()
  if (normalized === 'audio' || normalized === 'video') return null
  if (normalized === 'character' || normalized === 'characters' || normalized === 'creature') return 'characters'
  if (normalized === 'scene' || normalized === 'scenes' || normalized === 'background' || normalized === 'location') return 'scenes'
  return 'props'
}

export function normalizeGalleryImageKey(source: string | null | undefined): string {
  return (source || '').trim().replace(/^\/+/u, '')
}

function queryScriptVideoImageTasks(projectId: string, taskIds: number[]): {
  byId: Map<number, TaskRow>
  byRequestId: Map<string, TaskRow>
  byAssetId: Map<string, TaskRow>
} {
  const projectRows = db.select({
    id: task.id,
    status: task.status,
    stage: task.stage,
    error: task.errorMsg,
    prompt: task.prompt,
    model: task.model,
    configId: task.configId,
    resultUrl: task.resultUrl,
    localPath: task.localPath,
    aspect: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.galleryAspect') end`,
    assetId: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.scriptVideoAsset.assetId') end`,
    requestId: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.scriptVideoAsset.requestId') end`,
  })
    .from(task)
    .where(and(
      eq(task.type, 'image'),
      sql`case when json_valid(${task.params}) then json_extract(${task.params}, '$.scriptVideoAsset.projectId') end = ${projectId}`,
    ))
    .all()

  const byId = new Map<number, TaskRow>()
  const byRequestId = new Map<string, TaskRow>()
  const byAssetId = new Map<string, TaskRow>()

  const ingest = (row: TaskRow) => {
    byId.set(row.id, row)
    if (typeof row.requestId === 'string' && row.requestId) {
      if ((byRequestId.get(row.requestId)?.id ?? 0) < row.id) byRequestId.set(row.requestId, row)
    }
    if (typeof row.assetId === 'string' && row.assetId) {
      if ((byAssetId.get(row.assetId)?.id ?? 0) < row.id) byAssetId.set(row.assetId, row)
    }
  }

  for (const row of projectRows) ingest(row)

  const missingIds = taskIds.filter(id => Number.isInteger(id) && id > 0 && !byId.has(id))
  if (missingIds.length) {
    const extraRows = db.select({
      id: task.id,
      status: task.status,
      stage: task.stage,
      error: task.errorMsg,
      prompt: task.prompt,
      model: task.model,
      configId: task.configId,
      resultUrl: task.resultUrl,
      localPath: task.localPath,
      aspect: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.galleryAspect') end`,
      assetId: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.scriptVideoAsset.assetId') end`,
      requestId: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.scriptVideoAsset.requestId') end`,
    })
      .from(task)
      .where(and(eq(task.type, 'image'), inArray(task.id, missingIds)))
      .all()
    for (const row of extraRows) ingest(row)
  }

  return { byId, byRequestId, byAssetId }
}

function buildAssetSyncPatch(row: TaskRow): (ScriptVideoAssetImageFields & { image?: string }) | null {
  if (row.status === 'processing') {
    return { imageTaskId: row.id, imageStatus: 'generating', imageError: undefined }
  }
  if (row.status === 'delivery_pending') {
    return {
      imageTaskId: row.id,
      imageStatus: 'delivery_pending',
      imageError: row.error ? safeTaskError(row.error) : '图片已生成，可以重试取回原图。',
    }
  }
  if (row.status === 'completed' && VALID_LOCAL_IMAGE_PATH.test(row.localPath || '')) {
    return {
      imageTaskId: row.id,
      imageStatus: 'completed',
      imageError: undefined,
      image: '/' + row.localPath!.replace(/^\/+/u, ''),
    }
  }
  if (row.status === 'failed' || row.status === 'canceled') {
    return {
      imageTaskId: row.id,
      imageStatus: 'failed',
      imageError: row.error ? safeTaskError(row.error) : '图片生成失败。',
    }
  }
  return null
}

function resolveTaskForAsset(
  asset: ScriptAssetLike,
  tasks: ReturnType<typeof queryScriptVideoImageTasks>,
): TaskRow | undefined {
  if (typeof asset.imageTaskId === 'number' && tasks.byId.has(asset.imageTaskId)) {
    return tasks.byId.get(asset.imageTaskId)
  }
  if (typeof asset.imageRequestId === 'string' && tasks.byRequestId.has(asset.imageRequestId)) {
    return tasks.byRequestId.get(asset.imageRequestId)
  }
  return tasks.byAssetId.get(asset.id)
}

async function reconcilePendingScriptVideoImages(
  store: Pick<ScriptVideoStore, 'summary' | 'mutateImageAssets'>,
  projectId: string,
  assets: readonly ScriptAssetLike[],
  tasks: ReturnType<typeof queryScriptVideoImageTasks>,
): Promise<readonly ScriptAssetLike[]> {
  const patches = new Map<string, ScriptVideoAssetImageFields & { image?: string }>()
  for (const asset of assets) {
    if (asset.imageStatus !== 'generating' && asset.imageStatus !== 'delivery_pending') continue
    const recent = resolveTaskForAsset(asset, tasks)
    if (!recent) continue
    const patch = buildAssetSyncPatch(recent)
    if (!patch) continue
    const differs = Object.entries(patch).some(([key, value]) => asset[key as keyof typeof patch] !== value)
    if (differs) patches.set(asset.id, patch)
  }
  if (!patches.size) return assets

  return store.mutateImageAssets(projectId, current => {
    const next = current.map(item => {
      const patch = patches.get(item.id)
      if (!patch) return item
      if (item.imageStatus !== 'generating' && item.imageStatus !== 'delivery_pending') return item
      return { ...item, ...patch }
    })
    return { assets: next, result: next as readonly ScriptAssetLike[] }
  })
}

export async function listScriptVideoGalleryAssets(
  store: Pick<ScriptVideoStore, 'summary' | 'mutateImageAssets'>,
  projectId: string,
  existingImageKeys: ReadonlySet<string> = new Set(),
): Promise<GalleryAsset[]> {
  const project = await store.summary(projectId)
  const rawAssets = project.assets as readonly ScriptAssetLike[]
  const taskIds = rawAssets
    .map(asset => asset.imageTaskId)
    .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
  const tasks = queryScriptVideoImageTasks(projectId, taskIds)
  const syncedAssets = await reconcilePendingScriptVideoImages(store, projectId, rawAssets, tasks)

  const items: GalleryAsset[] = []
  for (const asset of syncedAssets) {
    const kind = mapScriptVideoKindToGalleryKind(asset.kind)
    if (!kind) continue
    const image = (asset.image || '').trim() || null
    const recent = resolveTaskForAsset(asset, tasks)
    const isPending = asset.imageStatus === 'generating' || asset.imageStatus === 'delivery_pending'
    const hasFailedTask = asset.imageStatus === 'failed' && Boolean(recent)
    if (!image && !isPending && !hasFailedTask) continue

    const imageKey = normalizeGalleryImageKey(image)
    if (imageKey && existingImageKeys.has(imageKey)) continue

    const aspect = isGalleryImageAspect(recent?.aspect) ? recent.aspect : null
    const description = (asset.description || '').trim() || (asset.imagePrompt || '').trim() || ''
    const prompt = (asset.imagePrompt || '').trim() || description || asset.name
    const taskInfo = recent
      ? {
          id: recent.id,
          status: recent.status,
          stage: recent.stage,
          error: recent.error || (asset.imageStatus === 'failed' ? asset.imageError || null : null),
          canRetryDelivery: recent.status === 'delivery_pending' && Boolean(recent.resultUrl || recent.localPath),
        }
      : asset.imageStatus === 'generating'
        ? { id: 0, status: 'processing', stage: null, error: null, canRetryDelivery: false }
        : null

    items.push({
      id: `${SCRIPT_VIDEO_GALLERY_ID_PREFIX}${asset.id}`,
      kind,
      name: asset.name,
      description,
      prompt,
      image,
      model: recent?.model ?? null,
      configId: recent?.configId ?? null,
      aspect,
      source: 'script-video',
      task: taskInfo,
    })
  }

  return items
}

export async function regenerateScriptVideoGalleryAsset(
  store: Pick<ScriptVideoStore, 'summary' | 'mutateImageAssets'>,
  projectId: string,
  assetId: string,
  input: GalleryImageRequest,
  ownerContext: { ownerUsername: string | null; ownerGroupId: string | null },
): Promise<
  | { ok: true; id: string; taskId: number }
  | { ok: false; status: 400 | 404; message: string }
> {
  const project = await store.summary(projectId)
  const asset = (project.assets as readonly ScriptAssetLike[]).find(item => item.id === assetId)
  if (!asset || !mapScriptVideoKindToGalleryKind(asset.kind)) {
    return { ok: false, status: 404, message: '项目资产不存在' }
  }

  const model = projectModelOptions({ configId: input.configId, imageMode: 'text' })
    .find(option => option.kind === 'image' && option.model === input.model)
  if (!model) {
    return { ok: false, status: 400, message: '所选生图模型不可用，请重新选择。' }
  }

  const tasks = queryScriptVideoImageTasks(projectId, typeof asset.imageTaskId === 'number' ? [asset.imageTaskId] : [])
  const currentTask = resolveTaskForAsset(asset, tasks)
  if (asset.imageStatus === 'generating' && currentTask?.status === 'processing') {
    return { ok: true, id: `${SCRIPT_VIDEO_GALLERY_ID_PREFIX}${assetId}`, taskId: currentTask.id }
  }

  const requestId = randomUUID()
  const taskId = await withApiCallContext(ownerContext, () => generateImage({
    prompt: input.prompt,
    configId: input.configId,
    model: input.model,
    galleryAspect: input.aspect,
    scriptVideoAsset: { projectId, assetId, requestId },
  }))

  await store.mutateImageAssets(projectId, assets => ({
    assets: assets.map(item => (item.id === assetId
      ? {
          ...item,
          imagePrompt: input.prompt,
          imageStatus: 'generating' as const,
          imageError: undefined,
          imageRequestId: requestId,
          imageTaskId: taskId,
        }
      : item)),
    result: undefined,
  }))

  return { ok: true, id: `${SCRIPT_VIDEO_GALLERY_ID_PREFIX}${assetId}`, taskId }
}

export async function clearScriptVideoGalleryAssetImage(
  store: Pick<ScriptVideoStore, 'summary' | 'mutateImageAssets'>,
  projectId: string,
  assetId: string,
): Promise<{ ok: true } | { ok: false; status: 404 | 409; message: string }> {
  const project = await store.summary(projectId)
  const asset = (project.assets as readonly ScriptAssetLike[]).find(item => item.id === assetId)
  if (!asset || !mapScriptVideoKindToGalleryKind(asset.kind)) {
    return { ok: false, status: 404, message: '项目资产不存在' }
  }

  const tasks = queryScriptVideoImageTasks(projectId, typeof asset.imageTaskId === 'number' ? [asset.imageTaskId] : [])
  const currentTask = resolveTaskForAsset(asset, tasks)
  if (asset.imageStatus === 'generating' && (!currentTask || currentTask.status === 'processing')) {
    return { ok: false, status: 409, message: '这项资产正在生成，请等本次生成结束后再删除。' }
  }

  await store.mutateImageAssets(projectId, assets => ({
    assets: assets.map(item => {
      if (item.id !== assetId) return item
      const next: ScriptAssetLike = {
        ...item,
        image: '',
        imagePrompt: typeof item.imagePrompt === 'string' ? item.imagePrompt : ((item as ScriptAssetLike).description || ''),
        imageStatus: 'pending',
        imageError: undefined,
        imageTaskId: undefined,
        imageRequestId: undefined,
        imageBatchId: undefined,
      }
      return next
    }),
    result: undefined,
  }))

  return { ok: true }
}
