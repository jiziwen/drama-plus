import { api } from '~/composables/useApi'

export type AgySkillCategory = 'novel' | 'storyboard' | 'custody'

export interface AgyWorkflowSkill {
  id: string
  category: AgySkillCategory
  name: string
  description: string
  skillMdPath: string
  sourceDir: string
  relDir: string
  scripts: string[]
  references: string[]
  updatedAt: string
}

export interface AgyWorkflowEvent {
  ts: string
  label: string
  kind: 'init' | 'tool' | 'info' | 'retry' | 'cooldown' | 'done' | 'error'
  detail: string
  conversationId?: string
}

export interface AgyWorkflowToolTrace {
  ts: string
  name: string
  target?: string
  durationSeconds?: number
}

export interface AgyWorkflowUsage {
  inputTokens?: number
  outputTokens?: number
  thinkingTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
  contextTokens?: number
  contextRatio?: number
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

export interface AgyWorkflowJobStep {
  id: string
  label: string
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  detail?: string
}

export interface AgyWorkflowJob {
  id: string
  kind: 'novel-to-script' | 'assets' | 'storyboard' | 'custody'
  status: 'running' | 'done' | 'failed' | 'cancelled'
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
  result?: Record<string, any>
  error?: string
  createdAt: string
  updatedAt: string
  finishedAt?: string
}

export interface AgyWorkflowStatus {
  enabled: boolean
  defaultModel: string
  models: Array<{ id: string; label: string }>
  activeWorkers: number
  maxConcurrency: number
  cooldownUntil?: string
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

export interface UploadedNovelSummary {
  uploadId: string
  fileName: string
  totalChars: number
  totalLines: number
  totalChapters: number
  preview: string
  chapters: Array<{ index: number; title: string; chars: number; startLine: number; endLine: number }>
}

export interface AgyStylePresetOption {
  id: string
  name: string
  prefix: string
  description?: string
  value?: string
}

export const agyWorkflowAPI = {
  status: () => api.get<AgyWorkflowStatus>('/agy-workflow/status'),
  listSkills: (category?: AgySkillCategory) =>
    api.get<AgyWorkflowSkill[]>(`/agy-workflow/skills${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  listStylePresets: () => api.get<AgyStylePresetOption[]>('/agy-workflow/style-presets'),
  uploadNovelFile: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return api.post<UploadedNovelSummary>('/agy-workflow/novel-upload', form)
  },
  startNovelToScript: (payload: {
    dramaName: string
    novelText?: string
    novelUploadId?: string
    chapterStart?: number
    chapterEnd?: number
    episodeHint?: string
    adaptationNotes?: string
    stylePreset?: { id: string; name: string; prefix: string }
    skillId?: string
    model?: string
    concurrency?: number
  }) => api.post<AgyWorkflowJob>('/agy-workflow/novel-to-script', payload),
  pushToProject: (payload: {
    projectTitle: string
    projectId?: string
    jobId?: string
    scriptText?: string
    stylePreset?: { id: string; name: string; prefix: string }
  }) => api.post<{ projectId: string; projectTitle: string; episodeCount: number; episodeIds: string[] }>('/agy-workflow/push-to-project', payload),
  getReadiness: (projectId: string) =>
    api.get<ProjectReadinessReport>(`/agy-workflow/projects/${encodeURIComponent(projectId)}/readiness`),
  startAssetExtraction: (projectId: string, payload: { episodeNumbers?: number[]; model?: string; concurrency?: number }) =>
    api.post<AgyWorkflowJob>(`/agy-workflow/projects/${encodeURIComponent(projectId)}/assets/extract`, payload),
  startStoryboard: (projectId: string, payload: { episodeNumbers?: number[]; skillId?: string; model?: string; concurrency?: number }) =>
    api.post<AgyWorkflowJob>(`/agy-workflow/projects/${encodeURIComponent(projectId)}/storyboard`, payload),
  startCustody: (projectId: string, payload: { episodeNumbers?: number[]; episodeNumber?: number; mode: 'fast-draw' | 'polish-only' | 'polish-and-draw'; skillId?: string; model?: string; concurrency?: number }) =>
    api.post<AgyWorkflowJob>(`/agy-workflow/projects/${encodeURIComponent(projectId)}/custody`, payload),
  listJobs: (params?: { kind?: AgyWorkflowJob['kind']; projectId?: string }) => {
    const qs = new URLSearchParams()
    if (params?.kind) qs.set('kind', params.kind)
    if (params?.projectId) qs.set('projectId', params.projectId)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return api.get<AgyWorkflowJob[]>(`/agy-workflow/jobs${suffix}`)
  },
  getJob: (jobId: string) =>
    api.get<{ job: AgyWorkflowJob; pool: { activeWorkers: number; maxConcurrency: number; cooldownUntil?: string } }>(
      `/agy-workflow/jobs/${encodeURIComponent(jobId)}`,
    ),
  cancelJob: (jobId: string) =>
    api.post<{ cancelled: boolean }>(`/agy-workflow/jobs/${encodeURIComponent(jobId)}/cancel`, {}),
  resumeJob: (jobId: string) =>
    api.post<AgyWorkflowJob>(`/agy-workflow/jobs/${encodeURIComponent(jobId)}/resume`, {}),
}
