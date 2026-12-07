import { Hono } from 'hono'
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, getInsertId, schema } from '../db/index.js'
import { badRequest, created, notFound, now, success } from '../utils/response.js'
import {
  GALLERY_ASSET_KINDS, GALLERY_IMAGE_ASPECTS, isGalleryImageAspect,
  type GalleryAsset, type GalleryAssetKind, type GalleryImageRequest,
} from '../services/gallery-asset-types.js'
import { generateImage } from '../services/generation.js'
import { projectModelOptions, projectModelSelection } from '../services/project-model-options.js'
import { safeTaskError } from '../services/video-download.js'
import { getDefaultScriptVideoStore, ScriptVideoStoreError, type ScriptVideoStore } from '../services/script-video-store.js'
import { withApiCallContext } from '../services/api-call-log.js'
import {
  clearScriptVideoGalleryAssetImage,
  listScriptVideoGalleryAssets,
  normalizeGalleryImageKey,
  parseScriptVideoGalleryAssetId,
  regenerateScriptVideoGalleryAsset,
} from '../services/asset-gallery-script-video.js'
import { canAccessResource, canListResource, resolveAccessContext, type AccessContext } from '../services/user-access.js'

const kindSchema = z.enum(GALLERY_ASSET_KINDS)
const imageSchema = projectModelSelection.extend({
  prompt: z.string().trim().min(1).max(12_000),
  aspect: z.enum(GALLERY_IMAGE_ASPECTS),
})
const createSchema = imageSchema.extend({ kind: kindSchema, name: z.string().trim().max(120).optional() })
const assetTaskFields = { characters: 'characterId', scenes: 'sceneId', props: 'propId' } as const
const task = schema.sysTask
const LEGACY_PROJECT_PREFIX = 'legacy:'

export type GalleryProjectOption = {
  id: string
  title: string
  revision: number
  updatedAt?: string
  legacy?: boolean
  ownerGroupId?: string | null
  ownerUsername?: string | null
}

function parseLegacyDramaId(projectId: string): number | null {
  if (!projectId.startsWith(LEGACY_PROJECT_PREFIX)) return null
  const num = Number(projectId.slice(LEGACY_PROJECT_PREFIX.length))
  return Number.isInteger(num) && num > 0 ? num : null
}

function findLegacyDrama(dramaId: number) {
  return db.select({
    id: schema.dramas.id,
    title: schema.dramas.title,
    scriptProjectId: schema.dramas.scriptProjectId,
    ownerGroupId: schema.dramas.ownerGroupId,
    ownerUsername: schema.dramas.ownerUsername,
  })
    .from(schema.dramas)
    .where(and(eq(schema.dramas.id, dramaId), isNull(schema.dramas.deletedAt)))
    .get()
}

export function resolveGalleryDramaForScriptProject(
  project: { id: string; title: string; ownerGroupId?: string | null; ownerUsername?: string | null },
  createIfMissing = true,
): number | null {
  const existing = db.select({
    id: schema.dramas.id,
    title: schema.dramas.title,
    ownerGroupId: schema.dramas.ownerGroupId,
    ownerUsername: schema.dramas.ownerUsername,
  })
    .from(schema.dramas)
    .where(and(eq(schema.dramas.scriptProjectId, project.id), isNull(schema.dramas.deletedAt)))
    .get()
  if (existing) {
    const patch: Record<string, unknown> = {}
    if (existing.title !== project.title) patch.title = project.title
    if (project.ownerGroupId !== undefined && existing.ownerGroupId !== project.ownerGroupId) patch.ownerGroupId = project.ownerGroupId
    if (project.ownerUsername !== undefined && existing.ownerUsername !== project.ownerUsername) patch.ownerUsername = project.ownerUsername
    if (Object.keys(patch).length) {
      db.update(schema.dramas).set({ ...patch, updatedAt: now() }).where(eq(schema.dramas.id, existing.id)).run()
    }
    return existing.id
  }

  // Smoothly adopt an unlinked legacy gallery drama with the same title only when its group matches (both ungrouped or same group).
  const sameTitleCandidates = db.select({
    id: schema.dramas.id,
    ownerGroupId: schema.dramas.ownerGroupId,
    ownerUsername: schema.dramas.ownerUsername,
  })
    .from(schema.dramas)
    .where(and(isNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt), eq(schema.dramas.title, project.title)))
    .orderBy(asc(schema.dramas.id))
    .all()
  const sameTitle = sameTitleCandidates.find(row =>
    (row.ownerGroupId ?? null) === (project.ownerGroupId ?? null)
    && ((row.ownerGroupId ?? null) !== null || (row.ownerUsername ?? null) === (project.ownerUsername ?? null)),
  )
  if (sameTitle) {
    db.update(schema.dramas)
      .set({
        scriptProjectId: project.id,
        ...(project.ownerGroupId !== undefined ? { ownerGroupId: project.ownerGroupId } : {}),
        ...(project.ownerUsername !== undefined ? { ownerUsername: project.ownerUsername } : {}),
        updatedAt: now(),
      })
      .where(eq(schema.dramas.id, sameTitle.id))
      .run()
    return sameTitle.id
  }

  if (!createIfMissing) return null
  const timestamp = now()
  try {
    return getInsertId(db.insert(schema.dramas).values({
      scriptProjectId: project.id,
      title: project.title,
      ownerGroupId: project.ownerGroupId ?? null,
      ownerUsername: project.ownerUsername ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    }).run())
  } catch {
    const raced = db.select({ id: schema.dramas.id })
      .from(schema.dramas)
      .where(and(eq(schema.dramas.scriptProjectId, project.id), isNull(schema.dramas.deletedAt)))
      .get()
    if (raced) return raced.id
    throw new Error('无法初始化项目资产画廊')
  }
}

export function softDeleteGalleryForScriptProject(projectId: string) {
  const timestamp = now()
  db.update(schema.dramas)
    .set({ deletedAt: timestamp, updatedAt: timestamp })
    .where(and(eq(schema.dramas.scriptProjectId, projectId), isNull(schema.dramas.deletedAt)))
    .run()
}

export function listGalleryHomeMediaByScriptProject() {
  const linked = db.select({ id: schema.dramas.id, scriptProjectId: schema.dramas.scriptProjectId })
    .from(schema.dramas)
    .where(and(isNotNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt)))
    .all()
  const byDrama = new Map<number, string>()
  for (const row of linked) {
    if (row.scriptProjectId) byDrama.set(row.id, row.scriptProjectId)
  }
  const result = new Map<string, {
    characters: { id: string; name: string; imageUrl: string }[]
    scenes: { id: string; location: string; name: string; imageUrl: string }[]
  }>()
  if (!byDrama.size) return result

  const dramaIds = [...byDrama.keys()]
  const ensureBucket = (scriptProjectId: string) => {
    let bucket = result.get(scriptProjectId)
    if (!bucket) {
      bucket = { characters: [], scenes: [] }
      result.set(scriptProjectId, bucket)
    }
    return bucket
  }

  const charRows = db.select({
    id: schema.characters.id,
    dramaId: schema.characters.dramaId,
    name: schema.characters.name,
    imageUrl: schema.characters.imageUrl,
    localPath: schema.characters.localPath,
  }).from(schema.characters)
    .where(and(inArray(schema.characters.dramaId, dramaIds), isNull(schema.characters.deletedAt)))
    .orderBy(schema.characters.id)
    .all()
  for (const row of charRows) {
    const projectId = byDrama.get(row.dramaId)
    const src = row.imageUrl || row.localPath || ''
    if (!projectId || !src) continue
    ensureBucket(projectId).characters.push({ id: `gallery-char-${row.id}`, name: row.name, imageUrl: src })
  }

  const sceneRows = db.select({
    id: schema.scenes.id,
    dramaId: schema.scenes.dramaId,
    location: schema.scenes.location,
    imageUrl: schema.scenes.imageUrl,
    localPath: schema.scenes.localPath,
  }).from(schema.scenes)
    .where(and(inArray(schema.scenes.dramaId, dramaIds), isNull(schema.scenes.deletedAt)))
    .orderBy(schema.scenes.id)
    .all()
  for (const row of sceneRows) {
    const projectId = byDrama.get(row.dramaId)
    const src = row.imageUrl || row.localPath || ''
    if (!projectId || !src) continue
    ensureBucket(projectId).scenes.push({ id: `gallery-scene-${row.id}`, location: row.location, name: row.location, imageUrl: src })
  }
  return result
}

function listUnlinkedLegacyDramasWithAssets(ctx: AccessContext): GalleryProjectOption[] {
  const candidates = db.select({
    id: schema.dramas.id,
    title: schema.dramas.title,
    updatedAt: schema.dramas.updatedAt,
    ownerGroupId: schema.dramas.ownerGroupId,
    ownerUsername: schema.dramas.ownerUsername,
  }).from(schema.dramas)
    .where(and(isNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt)))
    .orderBy(asc(schema.dramas.id))
    .all()
    .filter(row => canListResource(ctx, row))
  if (!candidates.length) return []

  const withAssets = new Set<number>()
  for (const kind of GALLERY_ASSET_KINDS) {
    const table = schema[kind]
    const rows = db.select({ dramaId: table.dramaId })
      .from(table)
      .where(and(inArray(table.dramaId, candidates.map(c => c.id)), isNull(table.deletedAt)))
      .groupBy(table.dramaId)
      .all()
    for (const row of rows) withAssets.add(row.dramaId)
  }
  return candidates
    .filter(row => withAssets.has(row.id))
    .map(row => ({
      id: `${LEGACY_PROJECT_PREFIX}${row.id}`,
      title: `${row.title}（历史归档）`,
      revision: 0,
      updatedAt: row.updatedAt,
      legacy: true,
      ownerGroupId: row.ownerGroupId ?? null,
      ownerUsername: row.ownerUsername ?? null,
    }))
}

function assetCondition(table: typeof schema[GalleryAssetKind], dramaId: number, id?: number) {
  return and(eq(table.dramaId, dramaId), isNull(table.deletedAt), id === undefined ? undefined : eq(table.id, id))
}

function listAssets(dramaId: number): GalleryAsset[] {
  const recentTasks = db.select({ id: sql<number>`max(${task.id})` }).from(task)
    .where(and(eq(task.dramaId, dramaId), eq(task.type, 'image'),
      or(isNotNull(task.characterId), isNotNull(task.sceneId), isNotNull(task.propId))))
    .groupBy(task.characterId, task.sceneId, task.propId)
  const tasks = db.select({
    id: task.id, characterId: task.characterId, sceneId: task.sceneId, propId: task.propId,
    status: task.status, stage: task.stage, error: task.errorMsg, prompt: task.prompt, model: task.model, configId: task.configId,
    resultUrl: task.resultUrl, localPath: task.localPath,
    aspect: sql<unknown>`case when json_valid(${task.params}) then json_extract(${task.params}, '$.galleryAspect') end`,
  }).from(task).where(inArray(task.id, recentTasks)).all()
  const byAsset = new Map<string, typeof tasks[number]>()
  for (const row of tasks) {
    for (const kind of GALLERY_ASSET_KINDS) {
      const id = row[assetTaskFields[kind]]
      if (id == null) continue
      const key = `${kind}:${id}`
      if ((byAsset.get(key)?.id ?? 0) < row.id) byAsset.set(key, row)
    }
  }

  return GALLERY_ASSET_KINDS.flatMap(kind => {
    const table = schema[kind]
    return db.select().from(table).where(assetCondition(table, dramaId)).orderBy(table.id).all().map(row => {
      const recent = byAsset.get(`${kind}:${row.id}`)
      const aspect = isGalleryImageAspect(recent?.aspect) ? recent.aspect : null
      const description = ('appearance' in row ? row.appearance : '') || ('description' in row ? row.description : '') || ('prompt' in row ? row.prompt : '') || ''
      return {
        id: row.id, kind, name: 'name' in row ? row.name : row.location,
        description: aspect ? recent?.prompt || description : description,
        prompt: (aspect ? recent?.prompt : row.finalPrompt) || description,
        model: (aspect ? recent?.model : row.imageModel) ?? recent?.model ?? null,
        configId: (aspect ? recent?.configId : row.imageConfigId) ?? recent?.configId ?? null,
        image: row.imageUrl || row.localPath,
        aspect,
        task: recent ? {
          id: recent.id, status: recent.status, stage: recent.stage, error: recent.error,
          canRetryDelivery: recent.status === 'delivery_pending' && Boolean(recent.resultUrl || recent.localPath),
        } : null,
      }
    })
  })
}

function insertAsset(dramaId: number, input: z.infer<typeof createSchema>) {
  const timestamp = now()
  const fallback = { characters: '未命名人物', scenes: '未命名场景', props: '未命名物品' }[input.kind]
  const firstLine = input.prompt.split(/[\r\n。！？；;.!?]/u).find(part => /[\p{L}\p{N}]/u.test(part))?.trim()
  const suggestedName = firstLine?.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '').replace(/\s+/gu, ' ')
  const name = input.name || (suggestedName ? Array.from(suggestedName).slice(0, 40).join('') : fallback)
  const common = {
    dramaId, createdAt: timestamp, updatedAt: timestamp,
    finalPrompt: input.prompt, imageModel: input.model, imageConfigId: input.configId,
  }
  if (input.kind === 'scenes') {
    const id = getInsertId(db.insert(schema.scenes).values({ ...common, location: name, time: '', prompt: input.prompt }).run())
    return { id, name }
  }
  const table = schema[input.kind]
  const id = getInsertId(db.insert(table).values({ ...common, name, description: input.prompt }).run())
  return { id, name }
}

function enqueue(dramaId: number, kind: GalleryAssetKind, assetId: number, input: GalleryImageRequest) {
  return generateImage({
    [assetTaskFields[kind]]: assetId,
    dramaId, prompt: input.prompt, configId: input.configId, model: input.model, galleryAspect: input.aspect,
  })
}

export function createAssetGalleryRoutes(store: ScriptVideoStore = getDefaultScriptVideoStore()) {
  const app = new Hono()

  async function resolveAuthorizedProject(
    ctx: AccessContext,
    projectId: string,
    createIfMissing: boolean,
  ): Promise<{ dramaId: number | null; ownerUsername: string | null; ownerGroupId: string | null } | null> {
    const legacyId = parseLegacyDramaId(projectId)
    if (legacyId !== null) {
      const legacy = findLegacyDrama(legacyId)
      if (!legacy || legacy.scriptProjectId || !canAccessResource(ctx, legacy)) return null
      return { dramaId: legacy.id, ownerUsername: legacy.ownerUsername ?? null, ownerGroupId: legacy.ownerGroupId ?? null }
    }
    try {
      const meta = await store.projectMeta(projectId)
      if (!meta || !canAccessResource(ctx, meta)) return null
      const dramaId = resolveGalleryDramaForScriptProject(meta, createIfMissing)
      return { dramaId, ownerUsername: meta.ownerUsername ?? null, ownerGroupId: meta.ownerGroupId ?? null }
    } catch (error) {
      if (error instanceof ScriptVideoStoreError) return null
      throw error
    }
  }

  app.get('/models', c => success(c, projectModelOptions({ imageMode: 'text' }).filter(option => option.kind === 'image')))

  app.get('/projects', async c => {
    const ctx = resolveAccessContext(c)
    const homeProjects = (await store.listHomeProjects()).filter(project => canListResource(ctx, project))
    // Pre-adopt any same-title legacy gallery dramas within the same owner scope.
    for (const project of homeProjects) {
      resolveGalleryDramaForScriptProject(project, false)
    }
    const items: GalleryProjectOption[] = homeProjects.map(project => ({
      id: project.id,
      title: project.title,
      revision: project.revision,
      updatedAt: project.updatedAt,
      ownerGroupId: project.ownerGroupId ?? null,
      ownerUsername: project.ownerUsername ?? null,
    }))
    items.push(...listUnlinkedLegacyDramasWithAssets(ctx))
    return success(c, items)
  })

  app.get('/:projectId', async c => {
    const ctx = resolveAccessContext(c)
    const projectId = c.req.param('projectId')
    const resolved = await resolveAuthorizedProject(ctx, projectId, false)
    if (!resolved) return notFound(c, '项目不存在')
    const galleryItems = resolved.dramaId === null ? [] : listAssets(resolved.dramaId)
    if (parseLegacyDramaId(projectId) !== null) return success(c, galleryItems)
    const existingImages = new Set(galleryItems.map(item => normalizeGalleryImageKey(item.image)).filter(Boolean))
    const scriptItems = await listScriptVideoGalleryAssets(store, projectId, existingImages)
    return success(c, [...galleryItems, ...scriptItems])
  })

  app.post('/:projectId', async c => {
    const ctx = resolveAccessContext(c)
    const projectId = c.req.param('projectId')
    const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '请填写提示词，并选择有效的资产类型、尺寸及生图模型。')
    const resolved = await resolveAuthorizedProject(ctx, projectId, true)
    if (!resolved || resolved.dramaId === null) return notFound(c, '项目不存在')
    const input = parsed.data
    const model = projectModelOptions({ configId: input.configId, imageMode: 'text' })
      .find(option => option.kind === 'image' && option.model === input.model)
    if (!model) return badRequest(c, '所选生图模型不可用，请重新选择。')
    const { id, name } = insertAsset(resolved.dramaId, input)
    try {
      const taskId = await withApiCallContext({
        ownerUsername: resolved.ownerUsername ?? (ctx.username || null),
        ownerGroupId: resolved.ownerGroupId ?? null,
      }, () => enqueue(resolved.dramaId!, input.kind, id, input))
      return created(c, { id, name, taskId })
    } catch (error) {
      // A rejected submission has no task. Keep the asset so its prompt can be retried.
      return created(c, { id, name, taskId: null, error: safeTaskError(error) })
    }
  })

  app.post('/:projectId/:kind/:id/generate', async c => {
    const ctx = resolveAccessContext(c)
    const projectId = c.req.param('projectId')
    const rawId = c.req.param('id')
    const kind = kindSchema.safeParse(c.req.param('kind'))
    const input = imageSchema.safeParse(await c.req.json().catch(() => null))
    if (!kind.success || !input.success) return badRequest(c, '请填写提示词并选择有效的尺寸和生图模型。')
    const resolved = await resolveAuthorizedProject(ctx, projectId, false)
    if (!resolved) return notFound(c, '项目资产不存在')
    const scriptAssetId = parseScriptVideoGalleryAssetId(rawId)
    if (scriptAssetId && parseLegacyDramaId(projectId) === null) {
      try {
        const result = await regenerateScriptVideoGalleryAsset(store, projectId, scriptAssetId, input.data, {
          ownerUsername: resolved.ownerUsername ?? (ctx.username || null),
          ownerGroupId: resolved.ownerGroupId ?? null,
        })
        if (!result.ok) return result.status === 404 ? notFound(c, result.message) : badRequest(c, result.message)
        return success(c, { id: result.id, taskId: result.taskId })
      } catch (error) {
        return badRequest(c, safeTaskError(error))
      }
    }
    const id = Number(rawId)
    const table = schema[kind.data]
    if (resolved.dramaId === null || !db.select({ id: table.id }).from(table).where(assetCondition(table, resolved.dramaId, id)).get()) {
      return notFound(c, '项目资产不存在')
    }
    try {
      const taskId = await withApiCallContext({
        ownerUsername: resolved.ownerUsername ?? (ctx.username || null),
        ownerGroupId: resolved.ownerGroupId ?? null,
      }, () => enqueue(resolved.dramaId!, kind.data, id, input.data))
      return success(c, { id, taskId })
    } catch (error) {
      return badRequest(c, safeTaskError(error))
    }
  })

  app.delete('/:projectId/:kind/:id', async c => {
    const ctx = resolveAccessContext(c)
    const projectId = c.req.param('projectId')
    const rawId = c.req.param('id')
    const kind = kindSchema.safeParse(c.req.param('kind'))
    if (!kind.success) return notFound(c, '资产类型不存在')
    const resolved = await resolveAuthorizedProject(ctx, projectId, false)
    if (!resolved) return notFound(c, '项目资产不存在')
    const scriptAssetId = parseScriptVideoGalleryAssetId(rawId)
    if (scriptAssetId && parseLegacyDramaId(projectId) === null) {
      const result = await clearScriptVideoGalleryAssetImage(store, projectId, scriptAssetId)
      if (!result.ok) {
        return result.status === 409 ? c.json({ code: 409, message: result.message }, 409) : notFound(c, result.message)
      }
      return success(c)
    }
    const id = Number(rawId)
    const table = schema[kind.data]
    if (resolved.dramaId === null || !db.select({ id: table.id }).from(table).where(assetCondition(table, resolved.dramaId, id)).get()) {
      return notFound(c, '项目资产不存在')
    }
    const active = db.select({ id: task.id }).from(task).where(and(eq(task.type, 'image'),
      eq(task[assetTaskFields[kind.data]], id), eq(task.status, 'processing'))).get()
    if (active) return c.json({ code: 409, message: '这项资产正在生成，请等本次生成结束后再删除。' }, 409)
    const timestamp = now()
    const deleted = db.update(table).set({ deletedAt: timestamp, updatedAt: timestamp })
      .where(assetCondition(table, resolved.dramaId, id)).run()
    return deleted.changes ? success(c) : notFound(c, '项目资产不存在')
  })

  return app
}

export default createAssetGalleryRoutes()
