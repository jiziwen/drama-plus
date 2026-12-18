export type StageId = 'novel-to-script' | 'script-to-storyboard' | 'custody-video'

export type TaskStatus = 'pending' | 'running' | 'cooldown' | 'done' | 'failed' | 'skipped'

export interface AgyUsage {
  inputTokens?: number
  outputTokens?: number
  thinkingTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
}

export interface AgyEvent {
  ts: string
  jobId?: string
  stage?: StageId
  label: string
  kind: 'init' | 'tool' | 'text' | 'cooldown' | 'retry' | 'done' | 'error' | 'info'
  detail: string
  conversationId?: string
}

export interface AgyRunOptions {
  label: string
  prompt: string
  cwd: string
  model?: string
  mode?: 'auto' | 'accept-edits' | 'plan'
  effort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  addDirs?: string[]
  conversationId?: string
  timeoutSec?: number
  maxRateLimitRetries?: number
  stage?: StageId
  onEvent?: (event: AgyEvent) => void
  signal?: AbortSignal
}

export interface AgyRunResult {
  conversationId: string
  status: string
  response: string
  durationSeconds?: number
  numTurns: number
  usage: AgyUsage
  toolCalls: Array<{ name: string; durationSeconds?: number }>
}

export interface EpisodeStageRecord {
  episodeNumber: number
  title?: string
  episodeId?: string
  scriptStatus: TaskStatus
  scriptPath?: string
  storyboardStatus: TaskStatus
  storyboardTxtPath?: string
  storyboardPackPath?: string
  importedToRemote: boolean
  custodyStatus: TaskStatus
  polishedCards?: number
  appliedToRemote: boolean
  videoSubmitted?: number
  videoReady?: number
  lastConversationId?: string
  lastError?: string
  updatedAt: string
}

export interface PipelineRunConfig {
  jobId: string
  dramaName: string
  workDir: string
  baseUrl: string
  projectId?: string
  projectTitle?: string
  createProjectIfMissing?: boolean
  stylePreset?: string
  novelPath?: string
  scriptPath?: string
  episodesFilter?: number[]
  stages: StageId[]
  model: string
  maxAgyConcurrency: number
  batchSize: number
  submitVideo: boolean
  maxCardRetries: number
}

export interface PipelineState {
  jobId: string
  status: TaskStatus
  config: PipelineRunConfig
  projectId?: string
  projectTitle?: string
  startedAt: string
  updatedAt: string
  activeAgyWorkers: number
  maxAgyConcurrency: number
  cooldownUntil?: string
  cooldownReason?: string
  episodes: Record<string, EpisodeStageRecord>
  summary?: {
    totalEpisodes: number
    scriptDone: number
    storyboardDone: number
    importedDone: number
    custodyDone: number
    failed: number
  }
  error?: string
}

export interface DramaProjectSummary {
  id: string
  title: string
  revision?: number
  episodes?: Array<{
    id: string
    number?: number
    episodeNumber?: number
    title: string
    progress?: string
    revision?: number
  }>
}

export interface DramaImportPackResult {
  summary?: Record<string, unknown>
  importedEpisodes?: unknown[]
  [key: string]: unknown
}
