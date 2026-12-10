export type ActiveTaskType = 'video' | 'image' | 'storyboard' | 'asset' | 'voice'
export type ActiveTaskStatus = 'running' | 'queued'

export type ActiveTaskItem = {
  id: string
  type: ActiveTaskType
  title: string
  projectId: string | null
  projectTitle: string
  episodeLabel: string
  episodeId: string | null
  cardId: string | null
  status: ActiveTaskStatus
  stage: string
  provider: string
  model: string
  elapsedSec: number
  progress: number | null
  slow: boolean
  upstreamId: string
  startedAt: string
  owner: string
  targetRoute: string | null
}

export type ActiveTaskRecentItem = {
  id: string
  type: ActiveTaskType
  title: string
  projectTitle: string
  episodeLabel: string
  provider: string
  durationSec: number | null
  finishedAt: string
  ok: boolean
  reason?: string
}

export type ActiveTasksBoardSnapshot = {
  generatedAt: string
  summary: {
    activeTotal: number
    runningCount: number
    queuedCount: number
    slowCount: number
    todayCompleted: number
    todayFailed: number
    todaySuccessRate: number | null
  }
  avgLatencySec: {
    video: number | null
    image: number | null
    storyboard: number | null
    asset: number | null
  }
  channels: Array<{
    key: string
    name: string
    used: number
    max: number
    type: ActiveTaskType
  }>
  typeCounts: Record<ActiveTaskType, number>
  projects: Array<{
    projectId: string | null
    title: string
    active: number
    running: number
    queued: number
    todayDone: number
  }>
  items: ActiveTaskItem[]
  recentFinished: ActiveTaskRecentItem[]
}

const STAGE_LABELS: Record<string, string> = {
  pending: '排队等待执行',
  queued: '排队等待执行',
  preparing: '准备参考素材与提示词',
  uploading: '上传参考素材中',
  submitting: '提交至上游通道',
  processing: '上游生成处理中',
  running: '上游生成处理中',
  polling: '等待上游成片回传',
  downloading: '下载并保存生成结果',
  recovering: '查询原任务状态中',
  outline: 'AI 正在拆解剧本大纲',
  storyboard: 'AI 正在编排正式分镜',
  revisions: 'AI 正在按指令调整分镜',
  review: 'AI 正在复核分镜质量',
  extracting: '正在识别角色、场景与道具',
  merging: '正在归并已有资产与新增项',
  saving: '正在写入项目资产库',
}

const PROVIDER_LABELS: Record<string, string> = {
  libtv: 'LibTV',
  jimeng: '即梦 CLI',
  aicost: 'AICost',
  midjourney: 'Midjourney',
  minimax: 'MiniMax',
  gemini: 'Gemini',
  openai: 'OpenAI',
  aliyun: '通义万相',
  volcengine: '火山引擎',
  comfyui: 'ComfyUI',
  '302ai': '302.AI',
}

export function formatProviderLabel(raw?: string | null): string {
  if (!raw) return '默认通道'
  const key = raw.trim().toLowerCase()
  return PROVIDER_LABELS[key] ?? raw.trim()
}

export function formatStageLabel(stage?: string | null, fallback = '处理中'): string {
  if (!stage) return fallback
  const trimmed = stage.trim()
  if (!trimmed) return fallback
  return STAGE_LABELS[trimmed.toLowerCase()] ?? trimmed
}

export function parseJsonSafe<T>(raw?: string | null): T | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export function startOfLocalDayMs(nowMs: number): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function safeElapsedSec(startedMs: number, endMs: number): number {
  if (!Number.isFinite(startedMs) || startedMs <= 0) return 0
  return Math.max(0, Math.round((endMs - startedMs) / 1000))
}

export function averageOrNull(values: number[]): number | null {
  if (!values.length) return null
  return Math.round(values.reduce((acc, v) => acc + v, 0) / values.length)
}

export function buildScriptVideoRoute(projectId?: string | null, episodeId?: string | null): string | null {
  if (!projectId) return null
  const params = new URLSearchParams({ project: projectId })
  if (episodeId) params.set('episode', episodeId)
  return `/script-to-video?${params.toString()}`
}

export function storyboardActionTitle(action: string, cardTitle?: string): string {
  if (action === 'outline') return '剧集分镜大纲拆解'
  if (action === 'revisions') return cardTitle ? `AI 调整分镜 · ${cardTitle}` : 'AI 调整分镜片段'
  if (action === 'review') return 'AI 分镜质量复核'
  return '正式分镜编排'
}
