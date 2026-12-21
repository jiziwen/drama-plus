import { assetOnlyPack, assetTransferSelection, buildAssetTransfer, transferEpisodeLinks } from '../services/script-video-asset-transfer.js'
import type { Context, Hono } from 'hono'
import {
  commitDramaPackImport,
  parseDramaPackJsonInput,
  parseDramaPackUpload,
  previewDramaPackImport,
  type DramaPackConflictPolicy,
  type ParsedDramaPack,
} from '../services/script-video-pack-import.js'
import {
  buildDramaPackDownloadResponse,
  buildDramaPackExport,
  type DramaPackExportFormat,
} from '../services/script-video-pack-export.js'
import { ScriptVideoStoreError, type ScriptVideoStore } from '../services/script-video-store.js'
import { resolvePackStylePreset } from '../services/script-video-pack-fields.js'
import { resolveAccessContext, resolveCreateOwner } from '../services/user-access.js'
import { created, success } from '../utils/response.js'
import { MAX_PACK_UPLOAD_BYTES } from '../services/script-video-pack-parser.js'

function parseConflictPolicy(raw: unknown): DramaPackConflictPolicy {
  return raw === 'skip' ? 'skip' : 'update'
}

async function readIncomingPack(c: Context): Promise<{
  parsed: ParsedDramaPack
  projectTitle?: string
  ownerGroupId?: string
  conflictPolicy: DramaPackConflictPolicy
  overwriteExistingMedia: boolean
  overwriteIds?: string[]
  restoreLinks?: boolean
}> {
  const contentType = (c.req.header('content-type') || '').toLowerCase()
  if (contentType.includes('multipart/form-data')) {
    const form = await c.req.formData().catch(() => null)
    if (!form) throw new ScriptVideoStoreError('无法解析上传表单', 400, 'INVALID_PACK')
    const file = form.get('file')
    if (!file || typeof file === 'string' || typeof (file as File).arrayBuffer !== 'function') {
      throw new ScriptVideoStoreError('请上传 .json 或 .zip 格式的制作包文件', 400, 'INVALID_PACK')
    }
    const upload = file as File
    if (upload.size <= 0 || upload.size > MAX_PACK_UPLOAD_BYTES) {
      throw new ScriptVideoStoreError('制作包文件为空或超出 128MB 限制', 400, 'INVALID_PACK')
    }
    const buffer = Buffer.from(await upload.arrayBuffer())
    const parsed = await parseDramaPackUpload(buffer, upload.name || 'drama-pack.json')
    const rawTitle = form.get('projectTitle')
    const rawGroup = form.get('ownerGroupId')
    return {
      parsed,
      ...(typeof rawTitle === 'string' && rawTitle.trim() ? { projectTitle: rawTitle.trim() } : {}),
      ...(typeof rawGroup === 'string' && rawGroup.trim() ? { ownerGroupId: rawGroup.trim() } : {}),
      overwriteIds: form.getAll('overwriteId').filter((v): v is string => typeof v === 'string'),
      restoreLinks: form.get('restoreLinks') === 'true',
      conflictPolicy: parseConflictPolicy(form.get('conflictPolicy')),
      overwriteExistingMedia: form.get('overwriteExistingMedia') === 'true',
    }
  }

  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    throw new ScriptVideoStoreError('请提供有效的制作包 JSON 数据', 400, 'INVALID_PACK')
  }
  const obj = body as Record<string, unknown>
  const rawPack = 'pack' in obj ? obj.pack : body
  return {
    parsed: parseDramaPackJsonInput(rawPack),
    ...(typeof obj.projectTitle === 'string' && obj.projectTitle.trim() ? { projectTitle: obj.projectTitle.trim() } : {}),
    ...(typeof obj.ownerGroupId === 'string' && obj.ownerGroupId.trim() ? { ownerGroupId: obj.ownerGroupId.trim() } : {}),
    conflictPolicy: parseConflictPolicy(obj.conflictPolicy),
    overwriteExistingMedia: obj.overwriteExistingMedia === true,
  }
}

export function registerScriptVideoPackImportRoutes(
  app: Hono,
  store: ScriptVideoStore,
  respondError: (c: Context, error: unknown) => Response,
) {
  // One-click create a brand-new project directly from any Stage 1/2/3 drama-pack (.json or .zip)
  app.post('/import-pack/create-project', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const { parsed, projectTitle, ownerGroupId, conflictPolicy, overwriteExistingMedia } = await readIncomingPack(c)
      const owner = resolveCreateOwner(ctx, ownerGroupId)
      const title = projectTitle || parsed.pack.project?.title?.trim() || '新建导入短剧项目'
      const initialStyle = resolvePackStylePreset(parsed.pack.project?.stylePreset)
      const createdProject = await store.create(title, initialStyle, owner)
      const result = await commitDramaPackImport(store, createdProject.id, parsed, {
        conflictPolicy,
        overwriteExistingMedia,
      })
      return created(c, result)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/export-asset-pack', async c => {
    try {
      const body = await c.req.json().catch(() => null)
      const selection = assetTransferSelection.safeParse(body)
      if (!selection.success) throw new ScriptVideoStoreError('请选择导出范围')
      const project = await store.get(c.req.param('id'))
      const { parts, revision } = await buildAssetTransfer(project, selection.data)
      if (body.part === undefined) {
        return success(c, { revision, parts: parts.map(p => ({ ...p.stats, filename: p.filename })) })
      }
      if (body.revision !== revision || !Number.isInteger(body.part) || !parts[body.part]) {
        throw new ScriptVideoStoreError('资产已变更，请重新打包', 409, 'STALE_PACK')
      }
      return await buildDramaPackDownloadResponse(parts[body.part]!)
    } catch (error) {
      return respondError(c, error)
    }
  })

  for (const preview of [true, false]) {
    const path = preview ? '/projects/:id/import-asset-pack/preview' : '/projects/:id/import-asset-pack'
    app.post(path, async c => {
      try {
        const id = c.req.param('id')
        const { parsed, overwriteIds, restoreLinks } = await readIncomingPack(c)
        parsed.pack = assetOnlyPack(parsed.pack)
        if (preview) {
          const project = await store.get(id)
          const { assets, warnings } = previewDramaPackImport(project, parsed)
          return success(c, { assets, warnings, ...transferEpisodeLinks(project, parsed.pack) })
        }
        const { summary } = await commitDramaPackImport(store, id, parsed, {
          transfer: { overwriteIds: new Set(overwriteIds), restoreLinks: !!restoreLinks },
        })
        return success(c, summary)
      } catch (error) {
        return respondError(c, error)
      }
    })
  }

  app.post('/projects/:id/import-pack/preview', async (c) => {
    try {
      const id = c.req.param('id')
      const { parsed, conflictPolicy } = await readIncomingPack(c)
      const project = await store.get(id)
      return success(c, previewDramaPackImport(project, parsed, { conflictPolicy }))
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/import-pack', async (c) => {
    try {
      const id = c.req.param('id')
      const { parsed, conflictPolicy, overwriteExistingMedia } = await readIncomingPack(c)
      const result = await commitDramaPackImport(store, id, parsed, {
        conflictPolicy,
        overwriteExistingMedia,
      })
      return success(c, result)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/projects/:id/export-pack', async (c) => {
    try {
      const id = c.req.param('id')
      const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
      const format: DramaPackExportFormat = body?.format === 'json' ? 'json' : 'zip'
      const episodeIds = Array.isArray(body?.episodeIds)
        ? body.episodeIds.filter((v): v is string => typeof v === 'string' && !!v.trim())
        : undefined
      const includeAllAssets = body?.includeAllAssets !== false
      const project = await store.get(id)
      const exported = await buildDramaPackExport(project, {
        format,
        ...(episodeIds ? { episodeIds } : {}),
        includeAllAssets,
      })
      return await buildDramaPackDownloadResponse(exported)
    } catch (error) {
      return respondError(c, error)
    }
  })
}
