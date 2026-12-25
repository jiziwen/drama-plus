export type SharedEpisodeActivityState = {
  scope: string
  activeCardIds: string[]
  queuedCardIds: string[]
  activeVideoJobIds: string[]
  activeVideoJobIdsByCard: Record<string, string[]>
}

export type ActivityVideoJobLike = {
  id: string
  action?: string
  cardId?: string
  status: string
}

export type EpisodeVideoTaskLike = {
  id: string
  cardId: string
  status: string
}

export type BatchCandidateCard = {
  id: string
  status?: string
  videoUrl?: string
  videoVersions?: readonly { url: string; modelLabel?: string; duration?: number }[]
}

export function createEmptySharedEpisodeActivity(): SharedEpisodeActivityState {
  return {
    scope: '',
    activeCardIds: [],
    queuedCardIds: [],
    activeVideoJobIds: [],
    activeVideoJobIdsByCard: {},
  }
}

export function buildSharedEpisodeActivity(
  scope: string,
  payload: {
    activeCardIds: readonly string[]
    queuedCardIds?: readonly string[]
    jobs?: readonly ActivityVideoJobLike[]
  },
): SharedEpisodeActivityState {
  const activeVideoJobIds: string[] = []
  const byCard: Record<string, string[]> = {}
  const seenJobs = new Set<string>()
  for (const job of payload.jobs || []) {
    if (job.action !== 'video' || (job.status !== 'queued' && job.status !== 'running')) continue
    if (!seenJobs.has(job.id)) {
      seenJobs.add(job.id)
      activeVideoJobIds.push(job.id)
    }
    if (job.cardId) {
      const list = byCard[job.cardId] ?? (byCard[job.cardId] = [])
      if (!list.includes(job.id)) list.push(job.id)
    }
  }
  const queuedCardIds = [...new Set(payload.queuedCardIds || [])]
  const activeCardIds = [...new Set([...payload.activeCardIds, ...queuedCardIds])]
  return {
    scope,
    activeCardIds,
    queuedCardIds,
    activeVideoJobIds,
    activeVideoJobIdsByCard: byCard,
  }
}

export function mergeBatchResponseIntoActivity(
  current: SharedEpisodeActivityState,
  scope: string,
  response: { startedCardIds?: readonly string[]; queuedCardIds?: readonly string[] },
): SharedEpisodeActivityState {
  const base = current.scope === scope ? current : createEmptySharedEpisodeActivity()
  const started = new Set(response.startedCardIds || [])
  const queued = new Set(base.queuedCardIds)
  for (const id of started) queued.delete(id)
  for (const id of response.queuedCardIds || []) {
    if (!started.has(id)) queued.add(id)
  }
  const active = new Set([...base.activeCardIds, ...started, ...queued])
  return {
    scope,
    activeCardIds: [...active],
    queuedCardIds: [...queued],
    activeVideoJobIds: [...base.activeVideoJobIds],
    activeVideoJobIdsByCard: { ...base.activeVideoJobIdsByCard },
  }
}

export function clearCanceledFromActivity(
  current: SharedEpisodeActivityState,
  scope: string,
  targetCardId?: string,
): SharedEpisodeActivityState {
  if (current.scope !== scope) return current
  if (!targetCardId) {
    return {
      scope,
      activeCardIds: [],
      queuedCardIds: [],
      activeVideoJobIds: [],
      activeVideoJobIdsByCard: {},
    }
  }
  const removedJobIds = new Set(current.activeVideoJobIdsByCard[targetCardId] || [])
  const nextByCard = { ...current.activeVideoJobIdsByCard }
  delete nextByCard[targetCardId]
  return {
    scope,
    activeCardIds: current.activeCardIds.filter(id => id !== targetCardId),
    queuedCardIds: current.queuedCardIds.filter(id => id !== targetCardId),
    activeVideoJobIds: current.activeVideoJobIds.filter(id => !removedJobIds.has(id)),
    activeVideoJobIdsByCard: nextByCard,
  }
}

export function collectEpisodeActiveVideoJobIds(
  tasks: readonly EpisodeVideoTaskLike[],
  activity: SharedEpisodeActivityState,
  scope: string,
): string[] {
  const ids = new Set<string>()
  for (const task of tasks) {
    if (task.status === 'processing' && task.id) ids.add(task.id)
  }
  if (activity.scope === scope) {
    for (const id of activity.activeVideoJobIds) ids.add(id)
  }
  return [...ids]
}

export function collectCardActiveVideoJobIds(
  cardId: string,
  tasks: readonly EpisodeVideoTaskLike[],
  activity: SharedEpisodeActivityState,
  scope: string,
): string[] {
  const ids = new Set<string>()
  for (const task of tasks) {
    if (task.cardId === cardId && task.status === 'processing' && task.id) ids.add(task.id)
  }
  if (activity.scope === scope) {
    for (const id of activity.activeVideoJobIdsByCard[cardId] || []) ids.add(id)
  }
  return [...ids]
}

function hasOfficialCardVideo(card: BatchCandidateCard): boolean {
  const url = typeof card.videoUrl === 'string' ? card.videoUrl.trim() : ''
  return Boolean(url && (card.status === 'ready' || card.videoVersions?.some(version => version.url === url)))
}

export function resolvePendingBatchVideoCards<T extends BatchCandidateCard>(
  cards: readonly T[],
  options: {
    activeCardIds: readonly string[]
    queuedCardIds: readonly string[]
    processingCardIds: ReadonlySet<string>
    hasActiveRun?: (cardId: string) => boolean
  },
): { pendingCards: T[]; completedCount: number; activeCount: number } {
  const activeSet = new Set([...options.activeCardIds, ...options.queuedCardIds])
  const pendingCards: T[] = []
  let completedCount = 0
  let activeCount = 0
  for (const card of cards) {
    if (activeSet.has(card.id) || options.processingCardIds.has(card.id) || options.hasActiveRun?.(card.id)) {
      activeCount++
      continue
    }
    if (hasOfficialCardVideo(card)) {
      completedCount++
      continue
    }
    pendingCards.push(card)
  }
  return { pendingCards, completedCount, activeCount }
}

export function resolveBatchVideoButtonLabel(params: {
  totalCards: number
  pendingCount: number
  completedCount: number
  activeCount?: number
  jimengDraftOnly?: boolean
}): string {
  const activeCount = params.activeCount ?? 0
  if (params.totalCards > 0 && params.pendingCount === 0) {
    if (activeCount > 0 && params.completedCount < params.totalCards) {
      return params.jimengDraftOnly ? '本集草稿等待网页生成…' : '本集片段生成中…'
    }
    if (params.completedCount > 0) {
      return '本集全部已出片'
    }
  }
  if (params.pendingCount > 0 && (params.completedCount > 0 || activeCount > 0)) {
    return params.jimengDraftOnly
      ? `批量推草稿（${params.pendingCount} 段）`
      : `批量生成未出片（${params.pendingCount} 段）`
  }
  return params.jimengDraftOnly ? '批量推送草稿' : '批量生成视频'
}

export function resolveSegmentVideoDisplayStatus(params: {
  card: { id: string; status: string }
  queuedCardIds: readonly string[]
  activeCardIds: readonly string[]
  processingSegmentIds: ReadonlySet<string>
  runStatus?: string
  playbackKind?: 'current' | 'previous'
  latestTaskStatus?: string
  isDeliveryRecovery?: boolean
}): string {
  const { card, queuedCardIds, activeCardIds, processingSegmentIds, runStatus, playbackKind, latestTaskStatus, isDeliveryRecovery } = params
  if (queuedCardIds.includes(card.id)) return 'queued'
  if (activeCardIds.includes(card.id) || processingSegmentIds.has(card.id)) return 'generating'
  if (runStatus) return runStatus
  if (playbackKind === 'previous') return 'previous'
  if (card.status !== 'ready' && isDeliveryRecovery) return 'awaitingResult'
  if ((latestTaskStatus === 'failed' || latestTaskStatus === 'canceled') && card.status !== 'ready') return latestTaskStatus
  return card.status
}
