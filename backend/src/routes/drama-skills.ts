import fs from 'node:fs/promises'
import path from 'node:path'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { DATA_ROOT } from '../utils/paths.js'
import { badRequest, created, notFound, serverError, success } from '../utils/response.js'
import { createDramaSkillsBridgeRoutes } from './drama-skills-bridge.js'
import {
  BRIDGE_TOKEN_HEADER,
  verifyBridgeTokenFromRequest,
} from '../services/bridge-token-auth.js'
import { resolveDramaSkillsRuntimeRoot } from '../services/drama-skill-agents-root.js'
import { scanDetectedStudioPacks } from '../services/drama-skill-archive.js'
import {
  DEFAULT_REPO_ROOT,
  createBlankOrCopiedDramaSkill,
  deleteDramaSkill,
  exportDramaSkillZip,
  importDramaSkillUpload,
  listDramaSkillRevisions,
  listDramaSkills,
  readDramaSkillSubfile,
  resetDramaSkillBaseline,
  undoDramaSkillLastChange,
  updateDramaSkillRules,
  writeDramaSkillSubfile,
} from '../services/drama-skill-catalog.js'
import { DramaSkillError, isDramaSkillStage } from '../services/drama-skill-tuning.js'
import {
  deleteDramaSkillSuite,
  deleteStoredNovel,
  listDramaSkillSuites,
  listStoredNovels,
  saveDramaSkillSuite,
  saveUploadedNovel,
} from '../services/drama-skill-suites-novels.js'
import {
  listGlobalSettingsStylePresets,
  resolveLatestProjectStylePreset,
  SKILL_NATIVE_STYLE_PRESETS,
} from '../services/script-video-global-style.js'
import { commitDramaPackImport, parseDramaPackUpload } from '../services/script-video-pack-import.js'
import { resolvePackStylePreset } from '../services/script-video-pack-fields.js'
import { ScriptVideoStoreError, type ScriptVideoStore } from '../services/script-video-store.js'
import { AccessControlError, canListResource, resolveAccessContext, resolveCreateOwner } from '../services/user-access.js'

const createBodySchema = z.object({
  mode: z.enum(['copy', 'blank']),
  stage: z.enum(['novel', 'assets', 'storyboard']),
  displayName: z.string().trim().min(1, '请输入 Skill 名称').max(80),
  sourceId: z.string().trim().optional(),
})

const rulesBodySchema = z.object({
  rules: z.array(z.object({
    text: z.string().trim().min(1).max(600),
    enabled: z.boolean(),
    fromChat: z.boolean().optional().default(false),
  })).max(200),
})

const subfileBodySchema = z.object({
  path: z.string().trim().min(1).max(240),
  content: z.string().max(1024 * 1024),
})

const localPackImportSchema = z.object({
  relPath: z.string().trim().min(1).max(260),
  targetProjectId: z.string().trim().optional(),
})

const saveSuiteSchema = z.object({
  name: z.string().trim().min(1, '请输入套装名称').max(60),
  description: z.string().trim().max(200).optional(),
  novelSkillId: z.string().trim().min(1),
  assetsSkillId: z.string().trim().min(1),
  storyboardSkillId: z.string().trim().min(1),
})

function respondSkillError(c: Context, err: unknown) {
  if (err instanceof DramaSkillError || err instanceof ScriptVideoStoreError || err instanceof AccessControlError) {
    if (err.status === 404) return notFound(c, err.message)
    if (err.status >= 400 && err.status < 500) return c.json({ code: err.status, message: err.message }, err.status as 400)
  }
  const msg = err instanceof Error ? err.message : '处理 Skill 请求失败'
  return serverError(c, msg)
}

const ONLINE_AGENT_SKILL_WRITE_BLOCK_MSG =
  '线上环境已锁定短剧工坊规则库：仅允许本地开发环境通过 Agent 修改 Skill；线上仅支持网页端选择、查看与手动编辑，禁止通过 Agent 修改规则内容（剧本转视频制作包推送不受影响）。'

function isLocalOriginHost(rawHost?: string | null): boolean {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/gu, '').split(':')[0] || ''
  return (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '0.0.0.0'
    || host === '::1'
    || host.endsWith('.local')
  )
}

function isOnlineDramaSkillServer(c: Context): boolean {
  if (process.env.NODE_ENV === 'production') return true
  const fwdHost = c.req.header('X-Forwarded-Host')?.split(',')[0]?.trim()
  const host = fwdHost || c.req.header('Host') || ''
  if (host && !isLocalOriginHost(host)) return true
  try {
    const urlHost = new URL(c.req.url).hostname
    if (urlHost && !isLocalOriginHost(urlHost)) return true
  } catch {}
  return false
}

function isAgentBridgeCaller(c: Context): boolean {
  if (c.get('bridgeIdentity')) return true
  if (c.req.header(BRIDGE_TOKEN_HEADER)?.trim()) return true
  const auth = c.req.header('Authorization')?.trim() || ''
  if (/^Bearer\s+(?:dbr_|dbc_|dpb_|dpbc_)/iu.test(auth)) return true
  return Boolean(verifyBridgeTokenFromRequest(c))
}

function isSkillCatalogWriteRequest(c: Context): boolean {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  const p = c.req.path
  if (
    p.endsWith('/bridge/exchange')
    || p.endsWith('/bridge/token-rotate')
    || p.endsWith('/bridge/bind-code')
    || p.endsWith('/novels')
    || /\/novels\/[^/]+$/u.test(p)
    || p.endsWith('/local-packs/import')
  ) {
    return false
  }
  return true
}

export function createDramaSkillsRoutes(
  store: ScriptVideoStore,
  options?: { rootDir?: string; dataRoot?: string; forceOnlineGuard?: boolean },
) {
  const app = new Hono()
  const dataRoot = options?.dataRoot ?? DATA_ROOT
  const runtimeRoot = resolveDramaSkillsRuntimeRoot({
    explicitRootDir: options?.rootDir,
    repoRoot: DEFAULT_REPO_ROOT,
    dataRoot,
  })
  const rootDir = runtimeRoot.rootDir

  app.use('*', async (c, next) => {
    if (c.get('bridgeIdentity')?.bootstrapOnly) {
      const p = c.req.path
      if (!p.endsWith('/bridge.mjs') && !p.endsWith('/bridge/exchange') && !p.endsWith('/push-skill/bundle')) {
        return c.json({ code: 401, message: '短期绑定码仅用于自举兑换，请先兑换正式令牌' }, 401)
      }
    }
    const isOnline = options?.forceOnlineGuard ?? isOnlineDramaSkillServer(c)
    if (isOnline && isSkillCatalogWriteRequest(c) && isAgentBridgeCaller(c)) {
      return c.json({ code: 403, message: ONLINE_AGENT_SKILL_WRITE_BLOCK_MSG }, 403)
    }
    await runtimeRoot.ensureReady()
    return next()
  })

  app.route('/', createDramaSkillsBridgeRoutes({ rootDir, dataRoot }))

  app.get('/revisions', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      const revisions = await listDramaSkillRevisions(rootDir)
      return success(c, { revisions })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.get('/', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      const ctx = resolveAccessContext(c)
      const [skills, suites, novels, localPacks, projectRows] = await Promise.all([
        listDramaSkills(rootDir),
        listDramaSkillSuites(rootDir),
        listStoredNovels(dataRoot),
        scanDetectedStudioPacks(dataRoot),
        store.listProjectSkillRows(),
      ])
      const projects = projectRows
        .filter(row => canListResource(ctx, row))
        .map((row) => {
          const resolvedStyle = resolveLatestProjectStylePreset(row.stylePreset)
          return {
            id: row.id,
            title: row.title,
            episodeCount: row.episodeCount,
            styleName: resolvedStyle?.name || '',
          }
        })
      const stylePresets = [...listGlobalSettingsStylePresets(), ...SKILL_NATIVE_STYLE_PRESETS].map(p => ({
        id: p.id,
        name: p.name,
        value: p.value || p.id,
        description: p.description || '',
      }))
      return success(c, { skills, suites, novels, localPacks, stylePresets, projects })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null)
      const parsed = createBodySchema.safeParse(raw)
      if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '请求参数无效')
      const item = await createBlankOrCopiedDramaSkill(parsed.data, rootDir)
      return created(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/upload', async (c) => {
    try {
      const form = await c.req.formData().catch(() => null)
      if (!form) return badRequest(c, '无法解析上传表单')
      const stageRaw = form.get('stage')
      if (!isDramaSkillStage(stageRaw)) return badRequest(c, '请选择有效的阶段分类')
      const file = form.get('file')
      if (!file || typeof file === 'string' || typeof (file as File).arrayBuffer !== 'function') {
        return badRequest(c, '请上传 .zip 技能压缩包或 .md 规范文件')
      }
      const upload = file as File
      if (upload.size <= 0 || upload.size > 32 * 1024 * 1024) {
        return badRequest(c, '文件为空或超过 32MB 限制')
      }
      const displayNameRaw = form.get('displayName')
      const displayName = typeof displayNameRaw === 'string' ? displayNameRaw.trim() : undefined
      const buffer = Buffer.from(await upload.arrayBuffer())
      const item = await importDramaSkillUpload(
        { buffer, fileName: upload.name || 'skill.zip', stage: stageRaw, displayName },
        rootDir,
      )
      return created(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.put('/:stage/:id/rules', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const raw = await c.req.json().catch(() => null)
      const parsed = rulesBodySchema.safeParse(raw)
      if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '规则格式无效')
      const item = await updateDramaSkillRules(stage, c.req.param('id'), parsed.data.rules, rootDir)
      return success(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.get('/:stage/:id/file', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const relPath = c.req.query('path') || 'SKILL.md'
      const data = await readDramaSkillSubfile(stage, c.req.param('id'), relPath, rootDir)
      return success(c, data)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.put('/:stage/:id/file', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const raw = await c.req.json().catch(() => null)
      const parsed = subfileBodySchema.safeParse(raw)
      if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '文档参数无效')
      const item = await writeDramaSkillSubfile(stage, c.req.param('id'), parsed.data.path, parsed.data.content, rootDir)
      return success(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/:stage/:id/undo', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const item = await undoDramaSkillLastChange(stage, c.req.param('id'), rootDir)
      return success(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/:stage/:id/reset-baseline', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const item = await resetDramaSkillBaseline(stage, c.req.param('id'), rootDir)
      return success(c, item)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.get('/:stage/:id/export', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      const { filename, buffer } = await exportDramaSkillZip(stage, c.req.param('id'), rootDir)
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
          'Content-Length': String(buffer.length),
        },
      })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/suites', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null)
      const parsed = saveSuiteSchema.safeParse(raw)
      if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '套装参数无效')
      const suite = await saveDramaSkillSuite(parsed.data, rootDir)
      return created(c, suite)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.delete('/suites/:id', async (c) => {
    try {
      await deleteDramaSkillSuite(c.req.param('id'), rootDir)
      return success(c, { deleted: true })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/novels', async (c) => {
    try {
      const form = await c.req.formData().catch(() => null)
      if (!form) return badRequest(c, '无法解析上传表单')
      const file = form.get('file')
      if (!file || typeof file === 'string' || typeof (file as File).arrayBuffer !== 'function') {
        return badRequest(c, '请选择 .txt 或 .md 小说文件')
      }
      const upload = file as File
      const customTitleRaw = form.get('title')
      const customTitle = typeof customTitleRaw === 'string' ? customTitleRaw.trim() : undefined
      const buffer = Buffer.from(await upload.arrayBuffer())
      const saved = await saveUploadedNovel(dataRoot, {
        fileName: upload.name || 'novel.txt',
        buffer,
        customTitle,
      })
      return created(c, saved)
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.delete('/novels/:fileName', async (c) => {
    try {
      await deleteStoredNovel(dataRoot, decodeURIComponent(c.req.param('fileName')))
      return success(c, { deleted: true })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.delete('/:stage/:id', async (c) => {
    try {
      const stage = c.req.param('stage')
      if (!isDramaSkillStage(stage)) return badRequest(c, '无效阶段')
      await deleteDramaSkill(stage, c.req.param('id'), rootDir)
      return success(c, { deleted: true })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  app.post('/local-packs/import', async (c) => {
    try {
      const ctx = resolveAccessContext(c)
      const raw = await c.req.json().catch(() => null)
      const parsedBody = localPackImportSchema.safeParse(raw)
      if (!parsedBody.success) return badRequest(c, '制作包路径无效')

      const studioRoot = path.resolve(dataRoot, 'agy-studio')
      const normalized = path.posix.normalize(parsedBody.data.relPath.replace(/\\/gu, '/'))
      if (normalized.startsWith('..') || path.posix.isAbsolute(normalized) || !normalized.endsWith('.drama-pack.json')) {
        return badRequest(c, '非法的本地制作包路径')
      }
      const absPack = path.resolve(studioRoot, normalized)
      if (!absPack.startsWith(studioRoot + path.sep)) return badRequest(c, '制作包路径超出允许目录')

      const buf = await fs.readFile(absPack).catch(() => null)
      if (!buf) return notFound(c, '本地制作包文件不存在')

      const parsedPack = await parseDramaPackUpload(buf, path.basename(absPack))
      const desiredTitle = parsedPack.pack.project?.title?.trim()
        || path.basename(absPack).replace(/\.drama-pack\.json$/iu, '').replace(/[_-]?0[123].*$/iu, '')
        || '导入短剧项目'

      let targetId = parsedBody.data.targetProjectId?.trim() || ''
      let createdNew = false
      if (!targetId) {
        const summaries = (await store.listSummaries()).filter(item => canListResource(ctx, item))
        const matched = summaries.find(item => item.title.trim() === desiredTitle)
        if (matched) targetId = matched.id
      }
      if (!targetId) {
        const owner = resolveCreateOwner(ctx)
        const initialStyle = resolvePackStylePreset(parsedPack.pack.project?.stylePreset)
        const createdProject = await store.create(desiredTitle, initialStyle, owner)
        targetId = createdProject.id
        createdNew = true
      }

      const result = await commitDramaPackImport(store, targetId, parsedPack, {
        conflictPolicy: 'update',
        overwriteExistingMedia: false,
      })
      return success(c, {
        projectId: targetId,
        projectTitle: result.project.title,
        createdNew,
        summary: result.summary,
      })
    } catch (err) {
      return respondSkillError(c, err)
    }
  })

  return app
}
