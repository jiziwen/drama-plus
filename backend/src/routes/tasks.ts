import { seedanceModelLimits } from '../services/seedance-models.js'
import { aicostVideoModelCapabilities } from '../services/aicost-video-models.js'
import { Hono } from 'hono'
import { and, desc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, badRequest, notFound } from '../utils/response.js'
import { withApiCallContext } from '../services/api-call-log.js'
import { canAccessResource, canListResource, resolveAccessContext, resolveCreateOwner, respondAccessError } from '../services/user-access.js'
import { generateImage, generateVideo, recoverImageTask, recoverVideoTask, resumeRecoverableVideoTask } from '../services/generation.js'
import { safeTaskError } from '../services/video-download.js'
import { resolveMediaConfig } from '../services/media-selection.js'
import { videoPosterResponse } from '../services/video-poster-response.js'
import { getDramaStylePrompt } from '../services/style-preset.js'
import { logTaskError, logTaskPayload, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { resumeLatestStoryboardVideoTasks } from './latest-storyboard-video-tasks.js'

const app = new Hono()

function resolveTaskOwner(
  task: { ownerUsername?: string | null; ownerGroupId?: string | null; dramaId?: number | null },
): { ownerUsername: string | null; ownerGroupId: string | null } {
  if (task.ownerGroupId || task.ownerUsername) {
    return { ownerUsername: task.ownerUsername ?? null, ownerGroupId: task.ownerGroupId ?? null }
  }
  if (task.dramaId) {
    const drama = db.select({ ownerUsername: schema.dramas.ownerUsername, ownerGroupId: schema.dramas.ownerGroupId })
      .from(schema.dramas).where(eq(schema.dramas.id, task.dramaId)).get()
    if (drama) {
      return { ownerUsername: drama.ownerUsername ?? null, ownerGroupId: drama.ownerGroupId ?? null }
    }
  }
  return { ownerUsername: null, ownerGroupId: null }
}

app.get('/:id/poster', async c => {
  const ctx = resolveAccessContext(c)
  const [task] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, Number(c.req.param('id'))))
  if (!task || !canAccessResource(ctx, resolveTaskOwner(task))) return notFound(c, '任务不存在')
  return videoPosterResponse(c, task.type === 'video' ? [task.localPath, task.resultUrl] : [])
})

app.post('/:id/recover', async c => {
  try {
    const ctx = resolveAccessContext(c)
    const id = Number(c.req.param('id'))
    const task = db.select({
      type: schema.sysTask.type,
      dramaId: schema.sysTask.dramaId,
      ownerUsername: schema.sysTask.ownerUsername,
      ownerGroupId: schema.sysTask.ownerGroupId,
    }).from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()
    if (!task || !canAccessResource(ctx, resolveTaskOwner(task))) return notFound(c, '任务不存在')
    if (task.type === 'image') await recoverImageTask(id)
    else await recoverVideoTask(id)
    return success(c, { id })
  } catch (error) { return badRequest(c, safeTaskError(error)) }
})

app.get('/:id/diagnostics', async c => {
  const ctx = resolveAccessContext(c)
  const [task] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, Number(c.req.param('id'))))
  if (!task || !canAccessResource(ctx, resolveTaskOwner(task))) return notFound(c, '任务不存在')
  return success(c, { id: task.id, upstreamTaskId: task.taskId, provider: task.provider, model: task.model,
    status: task.status, stage: task.stage, errorCode: task.errorCode, error: safeTaskError(task.errorMsg),
    hasResult: !!task.resultUrl, hasLocalFile: !!task.localPath, createdAt: task.createdAt, updatedAt: task.updatedAt,
    version: process.env.HUOBAO_VERSION || 'development' })
})

type TaskType = 'image' | 'video'

const WAN_MEDIA_TYPES = new Set([
  'first_frame',
  'last_frame',
  'reference_image',
  'reference_video',
  'reference_audio',
  'file',
  'link',
])

/**
 * 兼容项目原有扁平入参，也支持 Wan 3.0 官方 model/input/parameters 结构。
 */
function normalizeVideoRequest(body: any) {
  const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {}
  const parameters = body.parameters && typeof body.parameters === 'object' && !Array.isArray(body.parameters)
    ? body.parameters
    : {}
  const media = Array.isArray(input.media) ? input.media : []

  const mediaUrls = (type: string) => media
    .filter((item: any) => item?.type === type)
    .map((item: any) => item?.url)

  return {
    ...body,
    prompt: body.prompt ?? input.prompt ?? '',
    reference_image_urls: body.reference_image_urls ?? mediaUrls('reference_image'),
    reference_video_urls: body.reference_video_urls ?? mediaUrls('reference_video'),
    reference_audio_urls: body.reference_audio_urls ?? mediaUrls('reference_audio'),
    first_frame_url: body.first_frame_url ?? mediaUrls('first_frame')[0],
    last_frame_url: body.last_frame_url ?? mediaUrls('last_frame')[0],
    file_url: body.file_url ?? mediaUrls('file')[0],
    link_url: body.link_url ?? mediaUrls('link')[0],
    generate_audio: body.generate_audio ?? parameters.audio,
    duration: body.duration ?? parameters.duration,
    aspect_ratio: body.aspect_ratio ?? parameters.ratio,
    resolution: body.resolution ?? parameters.resolution,
    seed: body.seed ?? parameters.seed,
    prompt_extend: body.prompt_extend ?? parameters.prompt_extend,
    watermark: body.watermark ?? parameters.watermark,
    official_media: media,
  }
}

function validateVideoRequest(body: any, provider?: string, model?: string): string | null {
  for (const key of ['reference_image_urls', 'reference_video_urls', 'reference_audio_urls']) {
    if (body[key] !== undefined && !Array.isArray(body[key])) return `${key} 必须为数组`
    if (Array.isArray(body[key]) && body[key].some((url: any) => typeof url !== 'string' || !url.trim())) {
      return `${key} 中的每个 URL 都必须为非空字符串`
    }
  }

  if (body.official_media.length) {
    for (const item of body.official_media) {
      if (!item || typeof item !== 'object' || !WAN_MEDIA_TYPES.has(item.type) || typeof item.url !== 'string' || !item.url.trim()) {
        return 'input.media 中的每项都必须包含官方支持的 type 和非空 url'
      }
    }
    for (const type of ['first_frame', 'last_frame', 'file', 'link']) {
      if (body.official_media.filter((item: any) => item.type === type).length > 1) {
        return `Wan 3.0 input.media 中 ${type} 最多 1 项`
      }
    }
  }

  const imgs = body.reference_image_urls.length
  const vids = body.reference_video_urls.length
  const auds = body.reference_audio_urls.length
  const first = Boolean(body.first_frame_url)
  const last = Boolean(body.last_frame_url)
  const file = Boolean(body.file_url)
  const link = Boolean(body.link_url)

  const seedance = provider === 'volcengine' && model ? seedanceModelLimits(model) : null
  if ((provider || '').toLowerCase() === 'aliyun') {
    if (imgs > 10 || vids > 5 || auds > 5) return 'Wan 3.0 参考素材超限：图片≤10、视频≤5、音频≤5'
    if (last && !first) return 'Wan 3.0 尾帧必须与首帧同时传入'
    if (file && link) return 'Wan 3.0 file 与 link 不能同时传入'
    if ((first || last) && (imgs + vids + auds > 0 || file || link)) {
      return 'Wan 3.0 的 first_frame/last_frame 不能与 reference_image/reference_video/reference_audio/file/link 混用'
    }
    const total = imgs + vids + auds + Number(first) + Number(last) + Number(file) + Number(link)
    if (total > 20) return 'Wan 3.0 input.media 最多 20 项'
  } else if ((provider || '').toLowerCase() === '302ai') {
    if (imgs > 1 || auds || file || link) return '302.AI 统一视频接口仅支持一张输入图片或首尾帧，暂不支持音频及其他参考素材'
    if (imgs && (first || last)) return '302.AI 参考图片与首尾帧不能同时使用'
    if (vids > 1) return '302.AI 统一视频接口仅支持一个参考视频'
    if (last && !first) return '302.AI 尾帧需要搭配首帧'
    if (vids && (imgs || first || last)) return '302.AI 视频参考与图片不能同时使用'
    if (vids && !/^https?:\/\//i.test(body.reference_video_urls[0])) return '302.AI 参考视频需要公网 URL'
  } else if ((provider || '').toLowerCase() === 'aicost') {
    const limits = model && aicostVideoModelCapabilities(model)
    if (limits && (
      (limits.maxReferences !== null && imgs > limits.maxReferences) ||
      (limits.maxVideoReferences !== null && vids > limits.maxVideoReferences) ||
      (limits.maxAudioReferences !== null && auds > limits.maxAudioReferences)
    )) return '所选 AICost 模型参考素材超限，请检查模型支持的图片、视频与音频数量'
  } else if (seedance?.version === '2.5') {
    if (imgs > seedance.images || vids > seedance.videos || auds > seedance.audios) {
      return `所选模型参考素材上限：${seedance.images} 张图、${seedance.videos} 段视频、${seedance.audios} 段音频`
    }
  } else {
    if (imgs > 9 || vids > 3 || auds > 3) return '参考素材超限：图片≤9、视频≤3、音频≤3'
    if (auds > 0 && imgs + vids === 0) return '参考音频需要至少 1 个参考图片或视频'
  }

  if (!String(body.prompt || '').trim() && imgs + vids + auds === 0 && !first && !last && !file && !link) {
    return '视频生成需要至少一个参考素材或 prompt'
  }
  return null
}

// POST /tasks — 发起生成任务（body.type: image | video）
app.post('/', async (c) => {
  const body = await c.req.json()
  const type = body.type as TaskType
  if (type !== 'image' && type !== 'video') return badRequest(c, 'type 必须为 image 或 video')

  if (type === 'image') {
    if (!body.prompt) return badRequest(c, '提示词必填')
  }

  const videoBody = type === 'video' ? normalizeVideoRequest(body) : null

  try {
    if (type === 'video' && body.storyboard_id) {
      const [latest] = await db.select().from(schema.sysTask).where(and(
        eq(schema.sysTask.type, 'video'), eq(schema.sysTask.storyboardId, Number(body.storyboard_id))
      )).orderBy(desc(schema.sysTask.id)).limit(1)
      if (latest?.status === 'processing') return badRequest(c, '该分镜已有运行中的任务，请等待结果')
      if (latest?.status === 'failed' && body.force_new !== true) {
        return badRequest(c, '请先恢复原任务；重新生成需明确确认可能再次计费')
      }
    }
    // Per-shot choice wins over the page toolbar for both single and batch requests.
    let configId: number | undefined = body.config_id
    let episodeResolution: string | undefined
    let storyboardDramaId: number | undefined
    if (body.storyboard_id) {
      const [sb] = await db.select().from(schema.storyboards).where(eq(schema.storyboards.id, Number(body.storyboard_id)))
      if (!sb || sb.deletedAt) return badRequest(c, '镜头不存在')
      if (sb) {
        if (type === 'video' && videoBody && (sb.videoModel || sb.videoConfigId != null)) {
          configId = sb.videoConfigId ?? undefined
          videoBody.model = sb.videoModel ?? undefined
        }
        const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, sb.episodeId))
        const locked = type === 'image' ? ep?.imageConfigId : ep?.videoConfigId
        if (locked != null && configId == null) configId = locked
        if (type === 'video' && ep?.resolution) episodeResolution = ep.resolution
        storyboardDramaId = ep?.dramaId ?? undefined
      }
    }

    if (type === 'video' && videoBody) {
      const effectiveConfig = await resolveMediaConfig('video', { configId, model: videoBody.model })
      const validationError = validateVideoRequest(videoBody, effectiveConfig?.provider, effectiveConfig?.model)
      if (validationError) return badRequest(c, validationError)
      if (episodeResolution && effectiveConfig.provider.toLowerCase() === 'aicost') {
        const resolutions = aicostVideoModelCapabilities(effectiveConfig.model)?.resolutions
        if (resolutions && !resolutions.includes(episodeResolution.toLowerCase())) {
          const requested = String(videoBody.resolution || '').toLowerCase()
          episodeResolution = resolutions.includes(requested) ? requested : resolutions.includes('720p') ? '720p' : resolutions[0]
        }
      }
    }

    logTaskStart('TaskAPI', 'generate', {
      type,
      storyboardId: body.storyboard_id,
      sceneId: body.scene_id,
      characterId: body.character_id,
      dramaId: body.drama_id,
    })
    logTaskPayload('TaskAPI', 'request body', body)

    // 视频生成时把项目视觉风格词注入提示词最前方（与图片侧的自动注入保持一致口径）
    let videoPrompt = videoBody?.prompt
    if (type === 'video' && String(videoPrompt || '').trim()) {
      const dramaId = body.drama_id ?? storyboardDramaId ?? null
      const stylePrompt = await getDramaStylePrompt(dramaId)
      if (stylePrompt) videoPrompt = `${stylePrompt}，\n${videoPrompt}`
    }

    const ctx = resolveAccessContext(c)
    if (body.drama_id) {
      const drama = db.select({ ownerUsername: schema.dramas.ownerUsername, ownerGroupId: schema.dramas.ownerGroupId })
        .from(schema.dramas).where(eq(schema.dramas.id, Number(body.drama_id))).get()
      if (!drama || !canAccessResource(ctx, drama)) return notFound(c, '项目不存在')
    }
    const owner = resolveCreateOwner(ctx)
    const id = await withApiCallContext(owner, () => (type === 'image'
      ? generateImage({
        storyboardId: body.storyboard_id,
        dramaId: body.drama_id,
        sceneId: body.scene_id,
        characterId: body.character_id,
        prompt: body.prompt,
        model: body.model,
        size: body.size,
        referenceImages: body.reference_images,
        frameType: body.frame_type,
        configId,
      })
      : generateVideo({
        forceNew: body.force_new === true,
        storyboardId: body.storyboard_id,
        dramaId: body.drama_id,
        prompt: videoPrompt,
        model: videoBody!.model,
        referenceMode: 'reference',
        imageUrl: videoBody!.image_url,
        firstFrameUrl: videoBody!.first_frame_url,
        lastFrameUrl: videoBody!.last_frame_url,
        referenceImageUrls: videoBody!.reference_image_urls,
        referenceVideoUrls: videoBody!.reference_video_urls,
        referenceAudioUrls: videoBody!.reference_audio_urls,
        referenceFileUrl: videoBody!.file_url,
        referenceLinkUrl: videoBody!.link_url,
        generateAudio: videoBody!.generate_audio,
        duration: videoBody!.duration,
        aspectRatio: videoBody!.aspect_ratio,
        resolution: episodeResolution || videoBody!.resolution,
        seed: videoBody!.seed,
        promptExtend: videoBody!.prompt_extend,
        watermark: videoBody!.watermark,
        configId,
      })))

    const [record] = await db.select().from(schema.sysTask)
      .where(eq(schema.sysTask.id, id))
    logTaskSuccess('TaskAPI', 'generate', { taskId: id, type, provider: record?.provider })
    return created(c, record)
  } catch (err: any) {
    const handled = respondAccessError(c, err)
    if (handled) return handled
    logTaskError('TaskAPI', 'generate', { type, error: err.message })
    return badRequest(c, err.message)
  }
})

// GET /tasks/:id — 轮询任务状态
app.get('/:id', async (c) => {
  const ctx = resolveAccessContext(c)
  const id = Number(c.req.param('id'))
  const [row] = await db.select().from(schema.sysTask)
    .where(eq(schema.sysTask.id, id))
  if (!row || !canAccessResource(ctx, resolveTaskOwner(row))) return notFound(c, '任务不存在')
  return success(c, row.type === 'video' ? await resumeRecoverableVideoTask(row) : row)
})

// GET /tasks — history scoped to a project, shot or asset
app.get('/', async (c) => {
  const ctx = resolveAccessContext(c)
  const type = c.req.query('type')
  const storyboardId = c.req.query('storyboard_id')
  const dramaId = c.req.query('drama_id')
  const characterId = c.req.query('character_id')
  const sceneId = c.req.query('scene_id')
  const propId = c.req.query('prop_id')

  let rows = await db.select().from(schema.sysTask)
  rows = rows.filter(r => canListResource(ctx, resolveTaskOwner(r)))

  if (type) rows = rows.filter(r => r.type === type)
  if (storyboardId) rows = rows.filter(r => r.storyboardId === Number(storyboardId))
  if (dramaId) rows = rows.filter(r => r.dramaId === Number(dramaId))
  if (characterId) rows = rows.filter(r => r.characterId === Number(characterId))
  if (sceneId) rows = rows.filter(r => r.sceneId === Number(sceneId))
  if (propId) rows = rows.filter(r => r.propId === Number(propId))

  return success(c, storyboardId ? await resumeLatestStoryboardVideoTasks(rows) : rows)
})

// DELETE /tasks/:id
app.delete('/:id', async (c) => {
  const ctx = resolveAccessContext(c)
  const id = Number(c.req.param('id'))
  const [task] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id))
  if (!task || !canAccessResource(ctx, resolveTaskOwner(task))) return notFound(c, '任务不存在')
  if (task.status === 'processing') return badRequest(c, '任务运行中，暂不能删除')
  await db.delete(schema.sysTask).where(eq(schema.sysTask.id, id))
  return success(c)
})

export default app
