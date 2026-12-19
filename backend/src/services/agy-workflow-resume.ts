import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getUploadedNovelIndex, type PlanningWindow } from './agy-novel-chunker.js'
import {
  appendAgyJobEvent,
  startSubAgentRecord,
  updateSubAgentRecord,
  type AgyWorkflowAgentRecord,
  type AgyWorkflowJob,
} from './agy-workflow-jobs.js'
import {
  agyWorkflowPool,
  type AgyAgentRunOptions,
  type AgyAgentRunResult,
  type AgyWorkflowUsage,
} from './agy-workflow-runner.js'
import { readEpisodePlan, type PlannedEpisode } from './agy-workflow-script-utils.js'
import { REPO_ROOT } from './agy-workflow-skills.js'
import type { ScriptVideoExtractedAsset } from './script-video-asset-extraction.js'

export interface NovelResumeMeta {
  dramaName: string
  novelUploadId?: string
  chapterStart?: number
  chapterEnd?: number
  episodeHint?: string
  adaptationNotes?: string
}

export interface CustodyResumeMeta {
  mode: 'fast-draw' | 'polish-only' | 'polish-and-draw'
}

export function runPythonScript(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = process.platform === 'win32' ? 'python' : 'python3'
  return new Promise((resolve, reject) => {
    execFile(bin, args, {
      cwd: cwd ?? REPO_ROOT,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1' },
      timeout: 120_000,
      maxBuffer: 12 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      // 启动失败、超时或输出溢出时没有有效校验结果，不能当成剧本错误重试。
      if (err && (err.killed || typeof err.code !== 'number')) {
        reject(new Error(`Python 脚本执行失败：${err.killed ? '运行超时' : err.message}`))
        return
      }
      resolve({ code: err && typeof err.code === 'number' ? err.code : 0, stdout, stderr })
    })
  })
}

export function mergeAgyUsage(prev: AgyWorkflowUsage | undefined, next: AgyWorkflowUsage | undefined): AgyWorkflowUsage | undefined {
  if (!next) return prev
  if (!prev) return next
  return {
    inputTokens: (prev.inputTokens ?? 0) + (next.inputTokens ?? 0),
    outputTokens: (prev.outputTokens ?? 0) + (next.outputTokens ?? 0),
    thinkingTokens: (prev.thinkingTokens ?? 0) + (next.thinkingTokens ?? 0),
    cacheReadTokens: (prev.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0),
    totalTokens: (prev.totalTokens ?? 0) + (next.totalTokens ?? 0),
    contextTokens: next.contextTokens ?? prev.contextTokens,
    contextRatio: next.contextRatio ?? prev.contextRatio,
  }
}

export function saveNovelJobMeta(workDir: string, meta: NovelResumeMeta, novelText?: string): void {
  fs.mkdirSync(workDir, { recursive: true })
  fs.writeFileSync(path.join(workDir, 'novel_meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  if (novelText && !meta.novelUploadId) {
    const srcPath = path.join(workDir, 'novel_source.txt')
    if (!fs.existsSync(srcPath)) fs.writeFileSync(srcPath, novelText, 'utf8')
  }
}

export function loadNovelJobMeta(workDir: string, job: AgyWorkflowJob): NovelResumeMeta {
  const metaPath = path.join(workDir, 'novel_meta.json')
  if (fs.existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<NovelResumeMeta>
      if (parsed.dramaName?.trim()) return parsed as NovelResumeMeta
    } catch {
      // fall through to job metadata fallback
    }
  }
  const dramaName = job.title.replace(/^小说转剧本\s*[·:：]\s*/u, '').trim() || '未命名短剧'
  const styleHint = job.stylePreset?.name
    ? `【本剧视觉类型】：${job.stylePreset.name}（环境与动作氛围描写请自然贴合该短剧类型质感）。`
    : undefined
  return { dramaName, adaptationNotes: styleHint }
}

export function reconstructNovelTextFromWindows(workDir: string): string | null {
  const winDir = path.join(workDir, 'windows')
  if (!fs.existsSync(winDir)) return null
  const files = fs.readdirSync(winDir)
    .filter(f => /^win_\d+\.txt$/u.test(f))
    .sort((a, b) => a.localeCompare(b))
  if (files.length === 0) return null

  const byLine = new Map<number, string>()
  let maxLine = 0
  for (const file of files) {
    const raw = fs.readFileSync(path.join(winDir, file), 'utf8').replace(/\r\n?/g, '\n')
    for (const row of raw.split('\n')) {
      const m = row.match(/^L(\d+): (.*)$/u)
      if (!m) continue
      const num = Number.parseInt(m[1]!, 10)
      if (Number.isFinite(num) && num >= 1) {
        byLine.set(num, m[2]!)
        if (num > maxLine) maxLine = num
      }
    }
  }
  if (maxLine === 0) return null
  const lines = new Array<string>(maxLine).fill('')
  for (const [num, text] of byLine) lines[num - 1] = text
  return lines.join('\n')
}

export function resolveNovelResumeText(workDir: string, meta: NovelResumeMeta): string | null {
  if (meta.novelUploadId) {
    const idx = getUploadedNovelIndex(meta.novelUploadId)
    if (idx && fs.existsSync(idx.filePath)) return fs.readFileSync(idx.filePath, 'utf8')
  }
  const savedSrc = path.join(workDir, 'novel_source.txt')
  if (fs.existsSync(savedSrc)) return fs.readFileSync(savedSrc, 'utf8')
  return reconstructNovelTextFromWindows(workDir)
}

export function loadCompletedWindowPlan(params: {
  winPlanPath: string
  winDeltaRegPath: string
  registriesPath: string
  isMultiWindow: boolean
}): PlannedEpisode[] | null {
  const { winPlanPath, winDeltaRegPath, registriesPath, isMultiWindow } = params
  if (!fs.existsSync(winPlanPath)) return null
  if (isMultiWindow && !fs.existsSync(winDeltaRegPath) && !fs.existsSync(registriesPath)) return null
  const planned = readEpisodePlan(winPlanPath)
  return planned.length > 0 ? planned : null
}

export async function isEpisodeScriptReady(targetFile: string, validatePyPath?: string): Promise<boolean> {
  if (!fs.existsSync(targetFile)) return false
  const text = fs.readFileSync(targetFile, 'utf8').trim()
  if (text.length < 150) return false
  if (!validatePyPath) return true
  const check = await runPythonScript([validatePyPath, targetFile])
  return check.code === 0
}

function assetBatchCachePath(workDir: string, episodeNumbers: number[]): string {
  const key = episodeNumbers.join('_')
  return path.join(workDir, 'assets-batches', `batch_${key}.json`)
}

export function loadCachedAssetBatch(workDir: string, episodeNumbers: number[]): ScriptVideoExtractedAsset[] | null {
  const filePath = assetBatchCachePath(workDir, episodeNumbers)
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    return Array.isArray(parsed) ? (parsed as ScriptVideoExtractedAsset[]) : null
  } catch {
    return null
  }
}

export function saveCachedAssetBatch(workDir: string, episodeNumbers: number[], items: ScriptVideoExtractedAsset[]): void {
  const filePath = assetBatchCachePath(workDir, episodeNumbers)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

export function isValidGenericStoryboardPack(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { episodes?: unknown[] }
    return Array.isArray(parsed?.episodes) && parsed.episodes.length > 0
  } catch {
    return false
  }
}

export function saveCustodyJobMeta(workDir: string, meta: CustodyResumeMeta): void {
  fs.mkdirSync(workDir, { recursive: true })
  fs.writeFileSync(path.join(workDir, 'custody_meta.json'), JSON.stringify(meta, null, 2), 'utf8')
}

export function loadCustodyJobMeta(workDir: string): CustodyResumeMeta {
  const filePath = path.join(workDir, 'custody_meta.json')
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { mode?: string }
      if (parsed.mode === 'fast-draw' || parsed.mode === 'polish-only' || parsed.mode === 'polish-and-draw') {
        return { mode: parsed.mode }
      }
    } catch {
      // fall through
    }
  }
  return { mode: 'fast-draw' }
}

export function canReusePlanningWindows(windows: PlanningWindow[], workDir: string): boolean {
  return windows.length > 0 && windows.every(w => fs.existsSync(w.filePath)) && fs.existsSync(path.join(workDir, 'windows'))
}

export async function runTrackedSubAgent(
  job: AgyWorkflowJob,
  options: Omit<AgyAgentRunOptions, 'onEvent' | 'onDelta' | 'onTool' | 'onUsage'> & {
    reuseRecord?: AgyWorkflowAgentRecord
    keepRunningAfterTurn?: boolean
    promptPreview?: string
    onFirstActivity?: () => void
  },
): Promise<AgyAgentRunResult & { record: AgyWorkflowAgentRecord }> {
  const { reuseRecord, keepRunningAfterTurn, promptPreview, onFirstActivity, ...runOpts } = options
  const rec = reuseRecord ?? startSubAgentRecord(job, {
    label: runOpts.label,
    model: runOpts.model || job.model,
    prompt: promptPreview ?? runOpts.prompt,
    conversationId: runOpts.conversationId,
  })
  if (reuseRecord) updateSubAgentRecord(job, rec, { status: 'running', endedAt: undefined })
  const baseUsage = reuseRecord?.usage
  let activityFired = false
  const fireActivity = () => {
    if (activityFired) return
    activityFired = true
    onFirstActivity?.()
  }
  try {
    const res = await agyWorkflowPool.run({
      ...runOpts,
      onEvent(ev) {
        appendAgyJobEvent(job, ev)
        if (ev.conversationId && !rec.conversationId) updateSubAgentRecord(job, rec, { conversationId: ev.conversationId })
        if (ev.kind === 'cooldown') updateSubAgentRecord(job, rec, { status: 'cooldown' })
      },
      onDelta(delta, cid) {
        fireActivity()
        rec.responseText += delta
        updateSubAgentRecord(job, rec, { status: 'running', ...(cid ? { conversationId: cid } : {}) })
      },
      onTool(trace, cid) {
        fireActivity()
        rec.tools.push(trace)
        if (rec.tools.length > 80) rec.tools.shift()
        updateSubAgentRecord(job, rec, { status: 'running', ...(cid ? { conversationId: cid } : {}) })
      },
      onUsage(usage, cid) {
        fireActivity()
        const merged = usage.inputTokens !== undefined
          ? mergeAgyUsage(baseUsage, usage)
          : { ...(rec.usage ?? {}), contextTokens: usage.contextTokens, contextRatio: usage.contextRatio }
        updateSubAgentRecord(job, rec, { usage: merged, ...(cid ? { conversationId: cid } : {}) })
      },
    })
    fireActivity()
    updateSubAgentRecord(job, rec, {
      status: keepRunningAfterTurn ? 'running' : 'done',
      conversationId: res.conversationId || rec.conversationId,
      responseText: reuseRecord
        ? `${rec.responseText ? `${rec.responseText}\n---\n` : ''}${res.response || ''}`
        : (res.response || rec.responseText),
      usage: mergeAgyUsage(baseUsage, res.usage),
      ...(keepRunningAfterTurn ? {} : { endedAt: new Date().toISOString() }),
    })
    return { ...res, record: rec }
  } catch (err) {
    fireActivity()
    const msg = err instanceof Error ? err.message : String(err)
    updateSubAgentRecord(job, rec, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
    throw err
  }
}
