export const SCRIPT_VIDEO_EPISODE_PROGRESS_OPTIONS = ['制作中-分镜', '制作中-视频制作', '已完成'] as const

export type ScriptVideoEpisodeProgress = typeof SCRIPT_VIDEO_EPISODE_PROGRESS_OPTIONS[number]

export function isScriptVideoEpisodeProgress(value: unknown): value is ScriptVideoEpisodeProgress {
  return SCRIPT_VIDEO_EPISODE_PROGRESS_OPTIONS.some(progress => progress === value)
}

type EpisodeStoryboard = {
  cards: readonly {
    id?: string
    shots?: readonly unknown[]
    prompt?: string
    status: string
    videoUrl?: string
    videoVersions?: readonly { url?: string }[]
    manuallyAdded?: boolean
  }[]
  tasks?: readonly {
    cardId?: string
    status?: string
    videoUrl?: string
  }[]
  production?: unknown
}

function hasGeneratedVideoUrl(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function cardHasGeneratedVideo(
  card: EpisodeStoryboard['cards'][number],
  completedTaskCardIds: ReadonlySet<string>,
): boolean {
  if (hasGeneratedVideoUrl(card.videoUrl)) return true
  if (card.videoVersions?.some(version => hasGeneratedVideoUrl(version?.url))) return true
  return Boolean(card.id && completedTaskCardIds.has(card.id))
}

export function hasScriptVideoStoryboard({ cards, production }: EpisodeStoryboard) {
  return Boolean(cards.length && (production || cards.every(card => card.manuallyAdded || card.shots?.length && card.prompt?.trim())))
}

export function scriptVideoEpisodeProgress(
  episode: EpisodeStoryboard & {
    confirmed: boolean
    outlineConfirmed?: boolean
    progressOverride?: ScriptVideoEpisodeProgress | '制作中-大纲' | null
  },
): ScriptVideoEpisodeProgress | undefined {
  if (isScriptVideoEpisodeProgress(episode.progressOverride)) return episode.progressOverride
  if (episode.progressOverride === '制作中-大纲') return '制作中-分镜'
  const { cards } = episode
  if (!hasScriptVideoStoryboard(episode)) return episode.confirmed ? '制作中-分镜' : undefined
  const completedTaskCardIds = new Set<string>()
  for (const task of episode.tasks || []) {
    if (task?.status === 'completed' && typeof task.cardId === 'string' && hasGeneratedVideoUrl(task.videoUrl)) {
      completedTaskCardIds.add(task.cardId)
    }
  }
  return cards.every(card => cardHasGeneratedVideo(card, completedTaskCardIds)) ? '已完成' : '制作中-视频制作'
}

type SummarySyncDb = {
  prepare: (sql: string) => {
    all: (...params: any[]) => unknown[]
    run: (...params: any[]) => unknown
  }
  transaction: <T>(fn: () => T) => () => T
}

export function reconcileStoredEpisodeProgressSummaries(db: SummarySyncDb): number {
  const candidates = db.prepare(
    "SELECT project_id, id, document, summary FROM episodes WHERE json_valid(summary) = 1 AND json_valid(document) = 1 AND json_extract(summary, '$.progress') = '制作中-视频制作' AND json_extract(summary, '$.progressOverride') IS NULL",
  ).all() as Array<{ project_id: string; id: string; document: string; summary: string }>
  if (!candidates.length) return 0
  const updates: Array<{ projectId: string; id: string; summary: string }> = []
  for (const row of candidates) {
    try {
      const episode = JSON.parse(row.document)
      const nextProgress = scriptVideoEpisodeProgress(episode)
      if (nextProgress !== '已完成') continue
      const parsedSummary = JSON.parse(row.summary)
      parsedSummary.progress = nextProgress
      updates.push({ projectId: row.project_id, id: row.id, summary: JSON.stringify(parsedSummary) })
    } catch {
      // Skip malformed rows rather than blocking DB initialization.
    }
  }
  if (!updates.length) return 0
  const updateStmt = db.prepare('UPDATE episodes SET summary = ? WHERE project_id = ? AND id = ?')
  db.transaction(() => {
    for (const item of updates) updateStmt.run(item.summary, item.projectId, item.id)
  })()
  return updates.length
}
