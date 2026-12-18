import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT } from '../utils/paths.js'
import type { AgyWorkflowEvent, AgyWorkflowToolTrace, AgyWorkflowUsage } from './agy-workflow-runner.js'
import type { ScriptVideoProject } from './script-video-store.js'

export type AgyJobKind = 'novel-to-script' | 'assets' | 'storyboard' | 'custody'
export type AgyJobStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface AgyWorkflowJobStep {
  id: string
  label: string
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  detail?: string
}

export interface AgyWorkflowAgentRecord {
  id: string
  role: 'master' | 'subagent'
  parentId?: string
  label: string
  model: string
  conversationId?: string
  status: 'running' | 'cooldown' | 'done' | 'failed'
  promptPreview: string
  tools: AgyWorkflowToolTrace[]
  responseText: string
  usage?: AgyWorkflowUsage
  startedAt: string
  endedAt?: string
  error?: string
}

export interface AgyWorkflowJob {
  id: string
  kind: AgyJobKind
  status: AgyJobStatus
  title: string
  projectId?: string
  episodeNumbers?: number[]
  stylePreset?: { id: string; name: string; prefix: string }
  skillId: string
  skillName: string
  model: string
  concurrency: number
  steps: AgyWorkflowJobStep[]
  agents: AgyWorkflowAgentRecord[]
  events: AgyWorkflowEvent[]
  result?: Record<string, unknown>
  error?: string
  createdAt: string
  updatedAt: string
  finishedAt?: string
}

export interface ProjectReadinessReport {
  projectId: string
  projectTitle: string
  stylePresetName?: string
  totalAssets: number
  readyImages: number
  missingImages: Array<{ id: string; name: string; kind: string }>
  totalCharacters: number
  readyVoices: number
  missingVoices: Array<{ id: string; name: string }>
  allAssetsReady: boolean
  episodes: Array<{
    id: string
    number: number
    title: string
    hasScript: boolean
    assetCount: number
    cardCount: number
    readyCardCount: number
  }>
}

const JOBS_ROOT = path.join(DATA_ROOT, 'workspace', 'agy-workflow-jobs')
const MAX_EVENTS = 160

const activeJobs = new Map<string, AgyWorkflowJob>()
const activeControllers = new Map<string, AbortController>()

function jobDir(jobId: string): string {
  return path.join(JOBS_ROOT, jobId)
}

function persistJob(job: AgyWorkflowJob): void {
  const dir = jobDir(job.id)
  fs.mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, 'job.json')
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

export function createAgyJob(params: {
  kind: AgyJobKind
  title: string
  projectId?: string
  episodeNumbers?: number[]
  stylePreset?: { id: string; name: string; prefix: string }
  skillId: string
  skillName: string
  model: string
  concurrency: number
  steps: AgyWorkflowJobStep[]
}): { job: AgyWorkflowJob; workDir: string; controller: AbortController } {
  const id = `agyjob-${Date.now()}-${randomUUID().slice(0, 6)}`
  const now = new Date().toISOString()
  const job: AgyWorkflowJob = {
    id,
    kind: params.kind,
    status: 'running',
    title: params.title,
    projectId: params.projectId,
    episodeNumbers: params.episodeNumbers,
    ...(params.stylePreset ? { stylePreset: params.stylePreset } : {}),
    skillId: params.skillId,
    skillName: params.skillName,
    model: params.model,
    concurrency: params.concurrency,
    steps: params.steps,
    agents: [
      {
        id: 'master',
        role: 'master',
        label: `总代理 · ${params.title}`,
        model: params.model,
        status: 'running',
        promptPreview: `调度 Skill「${params.skillName}」· 并发池上限 ${params.concurrency} 路`,
        tools: [],
        responseText: '',
        startedAt: now,
      },
    ],
    events: [],
    createdAt: now,
    updatedAt: now,
  }
  const controller = new AbortController()
  activeJobs.set(id, job)
  activeControllers.set(id, controller)
  persistJob(job)
  return { job, workDir: jobDir(id), controller }
}

export function appendAgyJobEvent(job: AgyWorkflowJob, ev: AgyWorkflowEvent): void {
  job.events.push(ev)
  if (job.events.length > MAX_EVENTS) job.events.shift()
  job.updatedAt = new Date().toISOString()
  persistJob(job)
}

export function updateAgyJobStep(
  job: AgyWorkflowJob,
  stepId: string,
  status: AgyWorkflowJobStep['status'],
  detail?: string,
): void {
  const step = job.steps.find(s => s.id === stepId)
  if (step) {
    step.status = status
    if (detail !== undefined) step.detail = detail
  }
  job.updatedAt = new Date().toISOString()
  persistJob(job)
}

export function startSubAgentRecord(
  job: AgyWorkflowJob,
  params: { label: string; model: string; prompt: string; conversationId?: string },
): AgyWorkflowAgentRecord {
  const rec: AgyWorkflowAgentRecord = {
    id: `sub-${Date.now()}-${randomUUID().slice(0, 5)}`,
    role: 'subagent',
    parentId: 'master',
    label: params.label,
    model: params.model,
    conversationId: params.conversationId,
    status: 'running',
    promptPreview: params.prompt.slice(0, 1200),
    tools: [],
    responseText: '',
    startedAt: new Date().toISOString(),
  }
  job.agents.push(rec)
  job.updatedAt = rec.startedAt
  persistJob(job)
  return rec
}

export function updateSubAgentRecord(
  job: AgyWorkflowJob,
  rec: AgyWorkflowAgentRecord,
  patch: Partial<AgyWorkflowAgentRecord>,
): void {
  Object.assign(rec, patch)
  if (rec.responseText.length > 16_000) {
    rec.responseText = rec.responseText.slice(-16_000)
  }
  job.updatedAt = new Date().toISOString()
  persistJob(job)
}

export function finishAgyJob(
  job: AgyWorkflowJob,
  status: 'done' | 'failed' | 'cancelled',
  payload?: { result?: Record<string, unknown>; error?: string },
): void {
  job.status = status
  const master = job.agents.find(a => a.role === 'master')
  if (master) {
    master.status = status === 'done' ? 'done' : 'failed'
    master.endedAt = new Date().toISOString()
    if (payload?.error) master.error = payload.error
  }
  if (payload?.result) job.result = payload.result
  if (payload?.error) job.error = payload.error
  const nowIso = new Date().toISOString()
  job.updatedAt = nowIso
  job.finishedAt = nowIso
  activeControllers.delete(job.id)
  persistJob(job)
}

function reconcileOrphanRunningJob(parsed: AgyWorkflowJob): AgyWorkflowJob {
  const ts = parsed.finishedAt || parsed.updatedAt || new Date().toISOString()
  parsed.status = 'cancelled'
  parsed.error = parsed.error || '后端重启后中断'
  parsed.finishedAt = ts
  for (const s of parsed.steps ?? []) {
    if (s.status === 'running') s.status = 'failed'
  }
  for (const a of parsed.agents ?? []) {
    if (a.status === 'running' || a.status === 'cooldown') {
      a.status = 'failed'
      a.endedAt = a.endedAt || ts
    }
  }
  return parsed
}

export function getAgyJob(jobId: string): AgyWorkflowJob | null {
  const cached = activeJobs.get(jobId)
  if (cached) return cached
  const filePath = path.join(jobDir(jobId), 'job.json')
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AgyWorkflowJob
    if (parsed.status === 'running') {
      reconcileOrphanRunningJob(parsed)
      persistJob(parsed)
    }
    return parsed
  } catch {
    return null
  }
}

export function listAgyJobs(filter?: { kind?: AgyJobKind; projectId?: string; limit?: number }): AgyWorkflowJob[] {
  const map = new Map<string, AgyWorkflowJob>()
  if (fs.existsSync(JOBS_ROOT)) {
    for (const entry of fs.readdirSync(JOBS_ROOT)) {
      const filePath = path.join(JOBS_ROOT, entry, 'job.json')
      if (!fs.existsSync(filePath)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AgyWorkflowJob
        if (parsed.status === 'running' && !activeControllers.has(parsed.id)) {
          reconcileOrphanRunningJob(parsed)
          persistJob(parsed)
        }
        map.set(parsed.id, parsed)
      } catch {
        // ignore invalid json
      }
    }
  }
  for (const [id, job] of activeJobs) map.set(id, job)

  let list = [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  if (filter?.kind) list = list.filter(j => j.kind === filter.kind)
  if (filter?.projectId) list = list.filter(j => j.projectId === filter.projectId)
  return list.slice(0, filter?.limit ?? 20)
}

export function cancelAgyJob(jobId: string): boolean {
  const controller = activeControllers.get(jobId)
  const job = activeJobs.get(jobId)
  if (!controller || !job) return false
  controller.abort()
  finishAgyJob(job, 'cancelled', { error: '已手动停止' })
  return true
}

export function reopenAgyJobForResume(jobId: string): { job: AgyWorkflowJob; workDir: string; controller: AbortController } {
  if (activeControllers.has(jobId)) {
    throw new Error('该任务当前仍在运行中，无需续跑')
  }
  const job = getAgyJob(jobId)
  if (!job) throw new Error('任务不存在')
  if (job.status !== 'cancelled' && job.status !== 'failed') {
    throw new Error('仅支持对已中断或失败的任务执行断点续跑')
  }
  const now = new Date().toISOString()
  job.status = 'running'
  delete job.error
  delete job.finishedAt
  job.updatedAt = now
  for (const s of job.steps ?? []) {
    if (s.status === 'failed' || s.status === 'running') s.status = 'pending'
  }
  const master = job.agents.find(a => a.role === 'master')
  if (master) {
    master.status = 'running'
    delete master.endedAt
    delete master.error
  }
  job.events.push({
    ts: now,
    label: '断点续跑',
    kind: 'info',
    detail: '已从中断点恢复任务，自动跳过磁盘中已完成的规划窗 / 批次 / 分集',
  })
  if (job.events.length > MAX_EVENTS) job.events.shift()

  const controller = new AbortController()
  activeJobs.set(job.id, job)
  activeControllers.set(job.id, controller)
  persistJob(job)
  return { job, workDir: jobDir(job.id), controller }
}

export function computeProjectReadiness(project: ScriptVideoProject): ProjectReadinessReport {
  const visualAssets = project.assets.filter(a => a.kind !== 'audio')
  const missingImages: Array<{ id: string; name: string; kind: string }> = []
  let readyImages = 0
  for (const asset of visualAssets) {
    const hasImg = Boolean(asset.image?.trim() || (asset.images && asset.images.length > 0))
    if (hasImg) readyImages++
    else missingImages.push({ id: asset.id, name: asset.name, kind: asset.kind })
  }

  const charAssets = project.assets.filter(a => a.kind === 'character' && !a.isCrowd)
  const missingVoices: Array<{ id: string; name: string }> = []
  let readyVoices = 0
  for (const ch of charAssets) {
    const hasVoice = Boolean(ch.voiceAudio?.url?.trim()) || ch.voiceMode === 'model'
    if (hasVoice) readyVoices++
    else missingVoices.push({ id: ch.id, name: ch.name })
  }

  const epAssetCounts = new Map<number, number>()
  for (const asset of visualAssets) {
    const epNums = new Set<number>()
    const rawSourceEps = (asset as { sourceEpisodes?: unknown }).sourceEpisodes
    if (Array.isArray(rawSourceEps)) {
      for (const n of rawSourceEps) if (typeof n === 'number' && Number.isFinite(n)) epNums.add(n)
    }
    const rawOccs = (asset as { occurrences?: unknown }).occurrences
    if (Array.isArray(rawOccs)) {
      for (const occ of rawOccs) {
        const epN = (occ as { episodeNumber?: unknown })?.episodeNumber
        if (typeof epN === 'number' && Number.isFinite(epN)) epNums.add(epN)
      }
    }
    for (const n of epNums) epAssetCounts.set(n, (epAssetCounts.get(n) ?? 0) + 1)
  }

  return {
    projectId: project.id,
    projectTitle: project.title,
    stylePresetName: project.settings?.stylePreset?.name?.trim() || undefined,
    totalAssets: visualAssets.length,
    readyImages,
    missingImages,
    totalCharacters: charAssets.length,
    readyVoices,
    missingVoices,
    allAssetsReady: visualAssets.length > 0 && missingImages.length === 0 && missingVoices.length === 0,
    episodes: project.episodes.map((ep, idx) => {
      const epNum = ep.number ?? idx + 1
      return {
        id: ep.id,
        number: epNum,
        title: ep.title,
        hasScript: Boolean(ep.script?.trim()),
        assetCount: epAssetCounts.get(epNum) ?? 0,
        cardCount: ep.cards.length,
        readyCardCount: ep.cards.filter((c: { status?: string; videoUrl?: string }) => c.status === 'ready' || Boolean(c.videoUrl)).length,
      }
    }),
  }
}
