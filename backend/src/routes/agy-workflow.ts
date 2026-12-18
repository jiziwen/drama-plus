import fs from 'node:fs'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { listAgyCliModels } from '../services/agy-cli.js'
import {
  assertAgyCliAllowed,
  DEFAULT_AGY_ASSET_MODEL,
  DEFAULT_AGY_CLI_MODEL,
  isAgyCliAllowed,
  isAgyCliBinaryAvailable,
} from '../services/agy-cli-access.js'
import { getUploadedNovelIndex, saveUploadedNovelFile } from '../services/agy-novel-chunker.js'
import { executeAgyAssetsJob } from '../services/agy-workflow-assets.js'
import {
  executeNovelToScriptJob,
  pushStandardScriptToProject,
} from '../services/agy-workflow-novel.js'
import {
  executeCustodyJob,
  executeStoryboardJob,
} from '../services/agy-workflow-production.js'
import {
  cancelAgyJob,
  computeProjectReadiness,
  createAgyJob,
  finishAgyJob,
  getAgyJob,
  listAgyJobs,
  reopenAgyJobForResume,
} from '../services/agy-workflow-jobs.js'
import {
  loadCustodyJobMeta,
  loadNovelJobMeta,
  resolveNovelResumeText,
} from '../services/agy-workflow-resume.js'
import { agyWorkflowPool } from '../services/agy-workflow-runner.js'
import {
  getAgyWorkflowSkill,
  isValidSkillCategory,
  listAgyWorkflowSkills,
} from '../services/agy-workflow-skills.js'
import { listUnifiedAgyStylePresets } from '../services/agy-workflow-style.js'
import { isScriptVideoStylePreset, type ScriptVideoStylePreset } from '../services/script-video-style.js'
import type { ScriptVideoStore } from '../services/script-video-store.js'
import { resolveAccessContext, resolveCreateOwner } from '../services/user-access.js'
import { badRequest, created, success } from '../utils/response.js'

const stylePresetInputSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(60),
  prefix: z.string().max(20000),
})

const novelToScriptSchema = z.object({
  dramaName: z.string().trim().min(1).max(120),
  novelText: z.string().max(2_000_000).optional(),
  novelUploadId: z.string().trim().max(80).optional(),
  chapterStart: z.number().int().min(1).optional(),
  chapterEnd: z.number().int().min(1).optional(),
  episodeHint: z.string().trim().max(200).optional(),
  adaptationNotes: z.string().trim().max(2000).optional(),
  stylePreset: stylePresetInputSchema.optional(),
  skillId: z.string().trim().max(64).optional(),
  model: z.string().trim().max(120).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
})

const pushProjectSchema = z.object({
  projectTitle: z.string().trim().min(1).max(120),
  projectId: z.string().trim().max(120).optional(),
  jobId: z.string().trim().max(120).optional(),
  scriptText: z.string().max(10_000_000).optional(),
  stylePreset: stylePresetInputSchema.optional(),
})

const assetsJobSchema = z.object({
  episodeNumbers: z.array(z.number().int().min(1)).max(5000).optional(),
  model: z.string().trim().max(120).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
})

const storyboardJobSchema = z.object({
  episodeNumbers: z.array(z.number().int().min(1)).max(5000).optional(),
  skillId: z.string().trim().max(64).optional(),
  model: z.string().trim().max(120).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
})

const custodyJobSchema = z.object({
  episodeNumber: z.number().int().min(1).optional(),
  episodeNumbers: z.array(z.number().int().min(1)).max(5000).optional(),
  mode: z.enum(['fast-draw', 'polish-only', 'polish-and-draw']).default('fast-draw'),
  skillId: z.string().trim().max(64).optional(),
  model: z.string().trim().max(120).optional(),
  concurrency: z.number().int().min(1).max(8).optional(),
})

export function createAgyWorkflowRoutes(store: ScriptVideoStore) {
  const app = new Hono()

  app.get('/status', async (c) => {
    const ctx = resolveAccessContext(c)
    const enabled = isAgyCliAllowed(ctx) && isAgyCliBinaryAvailable()
    const models = enabled ? await listAgyCliModels(false) : []
    return success(c, {
      enabled,
      defaultModel: DEFAULT_AGY_CLI_MODEL,
      models,
      ...agyWorkflowPool.snapshot(),
    })
  })

  app.use('*', async (c, next) => {
    if (c.req.path.endsWith('/status')) return next()
    try {
      assertAgyCliAllowed(resolveAccessContext(c))
      return await next()
    } catch (err) {
      return c.json({ code: 403, message: err instanceof Error ? err.message : '无权使用本机 Agy Agent' }, 403)
    }
  })

  // Read-only project Skill discovery from .agents/skills/ (filtered by stage category)
  app.get('/skills', (c) => {
    const rawCat = c.req.query('category')
    const category = rawCat && isValidSkillCategory(rawCat) ? rawCat : undefined
    return success(c, listAgyWorkflowSkills(category))
  })

  // Unified style presets (photoreal-live, 3D CG, plus all active settings & custom presets)
  app.get('/style-presets', async (c) => {
    try {
      return success(c, await listUnifiedAgyStylePresets(store))
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '读取风格预设失败')
    }
  })

  // Large novel file upload (up to 64 MB / ~20M Chinese chars, zero browser DOM freeze)
  app.post('/novel-upload', bodyLimit({ maxSize: 64 * 1024 * 1024 }), async (c) => {
    try {
      const form = await c.req.formData()
      const file = form.get('file')
      if (!file || typeof file === 'string') return badRequest(c, '请上传有效的 .txt / .md 小说文件')
      const text = await file.text()
      if (text.trim().length < 20) return badRequest(c, '上传的小说文本不足 20 字')
      const idx = saveUploadedNovelFile(file.name, text)
      return created(c, {
        uploadId: idx.uploadId,
        fileName: idx.fileName,
        totalChars: idx.totalChars,
        totalLines: idx.totalLines,
        totalChapters: idx.totalChapters,
        preview: idx.preview,
        chapters: idx.chapters.slice(0, 2000),
      })
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '上传小说文件失败')
    }
  })

  // Stage 1: Novel -> V6.4 Standard Script (supports inline text OR multi-million-char novelUploadId)
  app.post('/novel-to-script', async (c) => {
    const parsed = novelToScriptSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '参数无效')
    const data = parsed.data
    let novelText = (data.novelText || '').trim()
    if (data.novelUploadId) {
      const idx = getUploadedNovelIndex(data.novelUploadId)
      if (!idx || !fs.existsSync(idx.filePath)) return badRequest(c, '已上传的小说文件不存在或已过期，请重新上传')
      novelText = fs.readFileSync(idx.filePath, 'utf8')
    }
    if (novelText.trim().length < 20) return badRequest(c, '请输入至少 20 字小说原文或上传小说文件')
    if (!data.stylePreset || data.stylePreset.id === 'empty' || !data.stylePreset.name.trim()) {
      return badRequest(c, '请先选择「短剧视觉类型 / 画风预设」后再启动转剧本')
    }

    const skill = getAgyWorkflowSkill('novel', data.skillId)
    const { job, workDir, controller } = createAgyJob({
      kind: 'novel-to-script',
      title: `小说转剧本 · ${data.dramaName}`,
      stylePreset: data.stylePreset,
      skillId: skill.id,
      skillName: skill.name,
      model: data.model || DEFAULT_AGY_CLI_MODEL,
      concurrency: data.concurrency ?? 5,
      steps: [
        { id: 'registry', label: '拆章规划与全局注册表', status: 'pending' },
        { id: 'write', label: 'Agy 温会话切片写盘', status: 'pending' },
        { id: 'validate', label: '9 重硬门禁与自修', status: 'pending' },
      ],
    })
    const styleHintNote = data.stylePreset?.name
      ? `【本剧视觉类型】：${data.stylePreset.name}（环境与动作氛围描写请自然贴合该短剧类型质感）。`
      : ''
    const mergedNotes = [styleHintNote, data.adaptationNotes?.trim() || ''].filter(Boolean).join('\n') || undefined

    void executeNovelToScriptJob({
      job, workDir, signal: controller.signal,
      dramaName: data.dramaName, novelText, novelUploadId: data.novelUploadId,
      chapterStart: data.chapterStart, chapterEnd: data.chapterEnd,
      episodeHint: data.episodeHint, adaptationNotes: mergedNotes, skill,
    })
    return created(c, job)
  })

  // Bridge: Direct push standard script into Script-to-Video project (reads full file from jobId on disk for huge books)
  app.post('/push-to-project', async (c) => {
    const parsed = pushProjectSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '参数无效')
    try {
      let scriptText = (parsed.data.scriptText || '').trim()
      let inheritedStyle = parsed.data.stylePreset
      if (parsed.data.jobId) {
        const job = getAgyJob(parsed.data.jobId)
        const scriptPath = typeof job?.result?.scriptPath === 'string' ? job.result.scriptPath : ''
        if (scriptPath && fs.existsSync(scriptPath)) {
          scriptText = fs.readFileSync(scriptPath, 'utf8')
        }
        if (!inheritedStyle && job?.stylePreset) {
          inheritedStyle = job.stylePreset
        }
      }
      if (scriptText.length < 20) return badRequest(c, '缺少有效的标准剧本内容')
      if (!parsed.data.projectId && (!inheritedStyle || inheritedStyle.id === 'empty')) {
        return badRequest(c, '请先选择「短剧视觉类型 / 画风预设」再推送新建项目')
      }
      const owner = resolveCreateOwner(resolveAccessContext(c))
      const validStyle = inheritedStyle && isScriptVideoStylePreset(inheritedStyle)
        ? (inheritedStyle as ScriptVideoStylePreset)
        : undefined
      const res = await pushStandardScriptToProject({
        store,
        projectTitle: parsed.data.projectTitle,
        projectId: parsed.data.projectId,
        scriptText,
        stylePreset: validStyle,
        owner,
      })
      return created(c, res)
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '推送项目失败')
    }
  })

  // Readiness Check for Stage 2/3 inside Tab 04
  app.get('/projects/:id/readiness', async (c) => {
    try {
      const project = await store.get(c.req.param('id'))
      return success(c, computeProjectReadiness(project))
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '读取项目就绪状态失败')
    }
  })

  // Stage 2A: Agy Asset Extraction (warm session reuse + 60% context rotation -> direct commit)
  app.post('/projects/:id/assets/extract', async (c) => {
    const parsed = assetsJobSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '参数无效')
    const projectId = c.req.param('id')
    const data = parsed.data
    try {
      const proj = await store.get(projectId)
      const st = proj.settings?.stylePreset
      if (!st || st.id === 'empty' || !st.name?.trim()) {
        return badRequest(c, '当前项目尚未选择视觉画风，请先在「项目设置」中选择画风（如仿真人实拍 / 3D 漫剧）后再提取资产')
      }
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '项目不存在')
    }
    const scopeLabel = data.episodeNumbers?.length ? `第 ${data.episodeNumbers.join(',')} 集` : '全部含剧本分集'
    const { job, workDir, controller } = createAgyJob({
      kind: 'assets',
      title: `Agy 提取资产 · ${scopeLabel}`,
      projectId,
      episodeNumbers: data.episodeNumbers,
      skillId: 'agy-warm-asset-extraction',
      skillName: 'Agy 温会话资产提取（≤60% 轮换）',
      model: data.model || DEFAULT_AGY_ASSET_MODEL,
      concurrency: data.concurrency ?? 5,
      steps: [
        { id: 'prepare', label: '载入剧本与已有资产', status: 'pending' },
        { id: 'extract', label: 'Agy 温会话提取资产与音色', status: 'pending' },
        { id: 'commit', label: '合并去重直写项目资产库', status: 'pending' },
      ],
    })
    void executeAgyAssetsJob({
      store,
      job,
      workDir,
      signal: controller.signal,
      projectId,
      episodeNumbers: data.episodeNumbers ?? [],
    })
    return created(c, job)
  })

  // Stage 2B: Agy Storyboard -> Direct commit into ScriptVideoStore
  app.post('/projects/:id/storyboard', async (c) => {
    const parsed = storyboardJobSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '参数无效')
    const projectId = c.req.param('id')
    const data = parsed.data
    try {
      const proj = await store.get(projectId)
      const st = proj.settings?.stylePreset
      if (!st || st.id === 'empty' || !st.name?.trim()) {
        return badRequest(c, '当前项目尚未选择视觉画风，请先在「项目设置」中选择画风（如仿真人实拍 / 3D 漫剧）后再生成分镜')
      }
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '项目不存在')
    }
    const skill = getAgyWorkflowSkill('storyboard', data.skillId)
    const { job, workDir, controller } = createAgyJob({
      kind: 'storyboard',
      title: `Agy 疯子分镜 · ${data.episodeNumbers?.length ? `第 ${data.episodeNumbers.join(',')} 集` : '全集'}`,
      projectId,
      episodeNumbers: data.episodeNumbers,
      skillId: skill.id,
      skillName: skill.name,
      model: data.model || DEFAULT_AGY_CLI_MODEL,
      concurrency: data.concurrency ?? 5,
      steps: [
        { id: 'index', label: '拆集与 180° 轴线锚点', status: 'pending' },
        { id: 'generate', label: 'Agy 编排分镜 + 12 重质检', status: 'pending' },
        { id: 'commit', label: '免导入直写落库', status: 'pending' },
      ],
    })
    void executeStoryboardJob({
      store, job, workDir, signal: controller.signal, projectId,
      episodeNumbers: data.episodeNumbers ?? [], skill,
    })
    return created(c, job)
  })

  // Stage 3: One-Click Agy Custody (Director Polish <-> Blind Critic -> Writeback -> Optional Draw)
  app.post('/projects/:id/custody', async (c) => {
    const parsed = custodyJobSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '参数无效')
    const projectId = c.req.param('id')
    const data = parsed.data
    const epNums = data.episodeNumbers?.length
      ? data.episodeNumbers
      : (data.episodeNumber ? [data.episodeNumber] : [])
    const scopeLabel = epNums.length ? `第 ${epNums.join(',')} 集` : '全部待抽分集'
    const skill = getAgyWorkflowSkill('custody', data.skillId)
    const { job, workDir, controller } = createAgyJob({
      kind: 'custody',
      title: `Agy 托管开抽 · ${scopeLabel}`,
      projectId,
      episodeNumbers: epNums,
      skillId: skill.id,
      skillName: skill.name,
      model: data.model || DEFAULT_AGY_CLI_MODEL,
      concurrency: data.concurrency ?? 5,
      steps: [
        {
          id: 'custody',
          label: data.mode === 'fast-draw'
            ? '极速直抽（0-Token 终检放行 → N×4 开抽 → 2×3 实景审帧）'
            : data.mode === 'polish-and-draw'
              ? '全量精修 + 盲听 + 6 重门禁 + N×4 开抽与审帧'
              : '仅精修 + 独立盲听 + 6 重门禁写回（不发片）',
          status: 'pending',
        },
      ],
    })
    void executeCustodyJob({
      store, job, workDir, signal: controller.signal, projectId,
      episodeNumbers: epNums, mode: data.mode, skill,
      localCookieHeader: c.req.header('Cookie') || undefined,
      localOrigin: c.req.header('Origin') || undefined,
    })
    return created(c, job)
  })

  // Jobs polling & cancel
  app.get('/jobs', (c) => {
    const kind = c.req.query('kind')
    const projectId = c.req.query('projectId')
    return success(c, listAgyJobs({
      ...(kind === 'novel-to-script' || kind === 'assets' || kind === 'storyboard' || kind === 'custody' ? { kind } : {}),
      ...(projectId ? { projectId } : {}),
    }))
  })

  app.get('/jobs/:jobId', (c) => {
    const job = getAgyJob(c.req.param('jobId'))
    if (!job) return c.json({ code: 404, message: '任务不存在' }, 404)
    return success(c, { job, pool: agyWorkflowPool.snapshot() })
  })

  app.post('/jobs/:jobId/cancel', (c) => {
    return success(c, { cancelled: cancelAgyJob(c.req.param('jobId')) })
  })

  // Unified Checkpoint Resume across all 4 stages (novel / assets / storyboard / custody)
  app.post('/jobs/:jobId/resume', async (c) => {
    const jobId = c.req.param('jobId')
    let reopened: ReturnType<typeof reopenAgyJobForResume>
    try {
      reopened = reopenAgyJobForResume(jobId)
    } catch (err) {
      return badRequest(c, err instanceof Error ? err.message : '无法续跑该任务')
    }
    const { job, workDir, controller } = reopened
    try {
      if (job.kind === 'novel-to-script') {
        const meta = loadNovelJobMeta(workDir, job)
        const novelText = resolveNovelResumeText(workDir, meta)
        if (!novelText) throw new Error('该历史任务未保留原文切片，无法续跑，请重新提交')
        const skill = getAgyWorkflowSkill('novel', job.skillId)
        void executeNovelToScriptJob({
          job, workDir, signal: controller.signal,
          dramaName: meta.dramaName, novelText, novelUploadId: meta.novelUploadId,
          chapterStart: meta.chapterStart, chapterEnd: meta.chapterEnd,
          episodeHint: meta.episodeHint, adaptationNotes: meta.adaptationNotes, skill,
        })
      } else if (job.kind === 'assets') {
        if (!job.projectId) throw new Error('任务缺少项目 ID，无法续跑')
        void executeAgyAssetsJob({
          store, job, workDir, signal: controller.signal,
          projectId: job.projectId, episodeNumbers: job.episodeNumbers ?? [],
        })
      } else if (job.kind === 'storyboard') {
        if (!job.projectId) throw new Error('任务缺少项目 ID，无法续跑')
        const skill = getAgyWorkflowSkill('storyboard', job.skillId)
        void executeStoryboardJob({
          store, job, workDir, signal: controller.signal,
          projectId: job.projectId, episodeNumbers: job.episodeNumbers ?? [], skill,
        })
      } else if (job.kind === 'custody') {
        if (!job.projectId) throw new Error('任务缺少项目 ID，无法续跑')
        const skill = getAgyWorkflowSkill('custody', job.skillId)
        const { mode } = loadCustodyJobMeta(workDir)
        void executeCustodyJob({
          store, job, workDir, signal: controller.signal,
          projectId: job.projectId, episodeNumbers: job.episodeNumbers ?? [], mode, skill,
          localCookieHeader: c.req.header('Cookie') || undefined,
          localOrigin: c.req.header('Origin') || undefined,
        })
      } else {
        throw new Error('暂不支持续跑此任务类型')
      }
      return success(c, job)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      finishAgyJob(job, 'failed', { error: msg })
      return badRequest(c, msg)
    }
  })

  return app
}
