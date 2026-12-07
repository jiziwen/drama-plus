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
import { success } from '../utils/response.js'

const MAX_UPLOAD_BYTES = 128 * 1024 * 1024

function parseConflictPolicy(raw: unknown): DramaPackConflictPolicy {
  return raw === 'skip' ? 'skip' : 'update'
}

async function readIncomingPack(c: Context): Promise<{
  parsed: ParsedDramaPack
  conflictPolicy: DramaPackConflictPolicy
  overwriteExistingMedia: boolean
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
    if (upload.size <= 0 || upload.size > MAX_UPLOAD_BYTES) {
      throw new ScriptVideoStoreError('制作包文件为空或超出 128MB 限制', 400, 'INVALID_PACK')
    }
    const buffer = Buffer.from(await upload.arrayBuffer())
    const parsed = await parseDramaPackUpload(buffer, upload.name || 'drama-pack.json')
    return {
      parsed,
      conflictPolicy: parseConflictPolicy(form.get('conflictPolicy')),
      overwriteExistingMedia: form.get('overwriteExistingMedia') === 'true',
    }
  }

  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    throw new ScriptVideoStoreError('请提供有效的制作包 JSON 数据', 400, 'INVALID_PACK')
  }
  const rawPack = 'pack' in body ? (body as Record<string, unknown>).pack : body
  return {
    parsed: parseDramaPackJsonInput(rawPack),
    conflictPolicy: parseConflictPolicy((body as Record<string, unknown>).conflictPolicy),
    overwriteExistingMedia: (body as Record<string, unknown>).overwriteExistingMedia === true,
  }
}

export function registerScriptVideoPackImportRoutes(
  app: Hono,
  store: ScriptVideoStore,
  respondError: (c: Context, error: unknown) => Response,
) {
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
        ...(episodeIds?.length ? { episodeIds } : {}),
        includeAllAssets,
      })
      return await buildDramaPackDownloadResponse(exported)
    } catch (error) {
      return respondError(c, error)
    }
  })
}
