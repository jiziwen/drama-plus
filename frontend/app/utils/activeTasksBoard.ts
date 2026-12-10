export type ActiveTaskType = 'video' | 'image' | 'storyboard' | 'asset' | 'voice'
export type ActiveTaskStatus = 'running' | 'queued'
export type ActiveTaskFilterStatus = 'all' | 'running' | 'queued' | 'slow'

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

/** 映射到 studio.css 的 [data-reference-asset-kind] 语义色，自动兼容 cinematic/dark/light */
export const ACTIVE_TASK_TYPE_META: Record<ActiveTaskType, { label: string; assetKind: string }> = {
  video: { label: '生视频', assetKind: 'role' },
  image: { label: '生图', assetKind: 'reference' },
  storyboard: { label: '生分镜', assetKind: 'prop' },
  asset: { label: '生资产', assetKind: 'scene' },
  voice: { label: '配音', assetKind: 'audio' },
}

export const ACTIVE_TASK_TYPES: ActiveTaskType[] = ['video', 'image', 'storyboard', 'asset', 'voice']

export function formatTaskElapsed(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—'
  const rounded = Math.floor(sec)
  if (rounded < 60) return `${rounded}秒`
  const h = Math.floor(rounded / 3600)
  const m = Math.floor((rounded % 3600) / 60)
  const s = rounded % 60
  if (h > 0) return `${h}时${String(m).padStart(2, '0')}分`
  return `${m}分${String(s).padStart(2, '0')}秒`
}

export function formatClockTime(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

export function formatRelativeTime(iso?: string | null, nowMs = Date.now()): string {
  if (!iso) return '刚刚'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '刚刚'
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min} 分钟前`
  return `${Math.floor(min / 60)} 小时前`
}

export function filterActiveTasks(
  items: readonly ActiveTaskItem[],
  filters: {
    type: ActiveTaskType | 'all'
    project: string | 'all'
    status: ActiveTaskFilterStatus
    search: string
  },
): ActiveTaskItem[] {
  const q = filters.search.trim().toLowerCase()
  return items.filter((item) => {
    if (filters.type !== 'all' && item.type !== filters.type) return false
    if (filters.project !== 'all' && item.projectTitle !== filters.project) return false
    if (filters.status === 'running' && item.status !== 'running') return false
    if (filters.status === 'queued' && item.status !== 'queued') return false
    if (filters.status === 'slow' && !item.slow) return false
    if (q) {
      const hay = [
        item.title,
        item.projectTitle,
        item.episodeLabel,
        item.provider,
        item.model,
        item.stage,
        item.upstreamId,
        ACTIVE_TASK_TYPE_META[item.type].label,
      ].join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}
