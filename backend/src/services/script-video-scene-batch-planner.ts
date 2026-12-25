import { AUTO_BLOCKING_FRAME_ID } from '../utils/video-blocking-frame.js'
import type { ScriptVideoJob, ScriptVideoProject } from './script-video-store.js'
import { resolveCardSceneSpan } from './script-video-tail-blocking.js'
import { officialScriptVideoUrl } from './script-video-versions.js'
import type { ScriptVideoPromptMode } from './video-prompt-mode.js'

export interface BatchCardRequestItem {
  cardId: string
  expectedCardVersion: number
  duration?: number
  resolution: string
  confirmRetryAfterUnknown?: boolean
}

export interface QueuedSceneBatchEntry {
  jobId: string
  projectId: string
  episodeId: string
  cardId: string
  waitForCardId: string | null
  waitForEpisodeId?: string
  immediatePredecessor?: {
    videoUrl: string
    sourceCardId: string
    sourceEpisodeId?: string
    duration?: number
  }
  hasSameSceneFollower: boolean
  configId: number
  model: string
  provider?: string
  aspectRatio: string
  resolution: string
  duration?: number
  promptMode: ScriptVideoPromptMode
  allowMissingReferences: boolean
  allowJimeng: boolean
  jimengDraftOnly?: boolean
  episodeNumber?: number
  allowLibTV: boolean
  allowUpdream: boolean
  videoCliAccountId?: string
}

export function planEpisodeSameSceneChains(
  project: ScriptVideoProject,
  episodeId: string,
  requestedCardIds: readonly string[],
  activeJobs: readonly ScriptVideoJob[],
  nextEpisodeHint?: { cards?: any[]; confirmedScript?: string; script?: string },
) {
  const epIdx = project.episodes.findIndex(ep => ep.id === episodeId)
  const episode = epIdx >= 0 ? project.episodes[epIdx] : undefined
  if (!episode) return []
  const prevEp = epIdx > 0 ? project.episodes[epIdx - 1] : undefined
  const nextEp = (epIdx + 1 < project.episodes.length ? project.episodes[epIdx + 1] : undefined) ?? nextEpisodeHint

  const requestedSet = new Set(requestedCardIds)
  const cards: any[] = episode.cards || []
  const spans = new Map<string, ReturnType<typeof resolveCardSceneSpan>>()
  for (const card of cards) spans.set(card.id, resolveCardSceneSpan(card, project.assets))

  const prevEpLastCard = prevEp?.cards?.length ? prevEp.cards[prevEp.cards.length - 1] : undefined
  const prevEpLastSpan = prevEpLastCard ? resolveCardSceneSpan(prevEpLastCard, project.assets) : undefined
  const nextEpFirstCard = nextEp?.cards?.length ? nextEp.cards[0] : undefined
  const nextEpFirstSpan = nextEpFirstCard ? resolveCardSceneSpan(nextEpFirstCard, project.assets) : undefined

  const hasActiveJobOnCard = (eid: string, cid: string) =>
    activeJobs.some(j => j.action === 'video' && j.episodeId === eid && j.cardId === cid && (j.status === 'queued' || j.status === 'running'))

  const plans: Array<{
    card: any
    waitForCardId: string | null
    waitForEpisodeId?: string
    immediatePredecessor?: QueuedSceneBatchEntry['immediatePredecessor']
    hasSameSceneFollower: boolean
    clearStaleAutoBlocking: boolean
  }> = []

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!
    if (!requestedSet.has(card.id)) continue
    const curSpan = spans.get(card.id)!

    // 1. Check if next card (intra-episode or next-episode first card) opens in the same scene
    const nextCard = i + 1 < cards.length ? cards[i + 1] : nextEpFirstCard
    const nextSpan = i + 1 < cards.length ? (nextCard ? spans.get(nextCard.id) : undefined) : nextEpFirstSpan
    const hasSameSceneFollower = Boolean(
      curSpan.endingSceneKey && nextSpan?.openingSceneKey && curSpan.endingSceneKey === nextSpan.openingSceneKey,
    )

    // 2. Check immediate playback predecessor (intra-episode or previous-episode last card)
    const predCard = i > 0 ? cards[i - 1] : prevEpLastCard
    const predIsPrevEp = i === 0 && Boolean(prevEpLastCard)
    const predSpan = i > 0 ? (predCard ? spans.get(predCard.id) : undefined) : prevEpLastSpan
    const sameSceneWithPred = Boolean(
      predCard && predSpan?.endingSceneKey && curSpan.openingSceneKey && predSpan.endingSceneKey === curSpan.openingSceneKey,
    )
    const predEpId = predIsPrevEp && prevEp ? prevEp.id : episodeId

    if (sameSceneWithPred && ((!predIsPrevEp && requestedSet.has(predCard.id)) || hasActiveJobOnCard(predEpId, predCard.id))) {
      plans.push({
        card,
        waitForCardId: predCard.id,
        ...(predEpId !== episodeId ? { waitForEpisodeId: predEpId } : {}),
        hasSameSceneFollower,
        clearStaleAutoBlocking: false,
      })
      continue
    }

    if (sameSceneWithPred) {
      const existingUrl = officialScriptVideoUrl(predCard)
      if (existingUrl) {
        plans.push({
          card,
          waitForCardId: null,
          immediatePredecessor: {
            videoUrl: existingUrl,
            sourceCardId: predCard.id,
            ...(predIsPrevEp && prevEp ? { sourceEpisodeId: prevEp.id } : {}),
            duration: predCard.duration,
          },
          hasSameSceneFollower,
          clearStaleAutoBlocking: false,
        })
        continue
      }
    }

    plans.push({
      card,
      waitForCardId: null,
      hasSameSceneFollower,
      clearStaleAutoBlocking: Boolean(card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]),
    })
  }

  return plans
}
