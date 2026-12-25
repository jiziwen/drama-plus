import { normalizePackKey } from './script-video-pack-parser.js'
import type { ScriptVideoCard } from './script-video-types.js'

export function cardHasGeneratedVideo(card: Record<string, any> | undefined): boolean {
  if (!card) return false
  if (typeof card.videoUrl === 'string' && card.videoUrl.trim().length > 0) return true
  if (
    Array.isArray(card.videoVersions)
    && card.videoVersions.some((v: any) => typeof v?.url === 'string' && v.url.trim().length > 0)
  ) {
    return true
  }
  return false
}

function matchPreviousCards(
  prevCards: readonly ScriptVideoCard[],
  incomingCards: readonly ScriptVideoCard[],
): Map<number, ScriptVideoCard> {
  const matchedIncomingToPrev = new Map<number, ScriptVideoCard>()
  const usedPrevIds = new Set<string>()

  const prevTitleCounts = new Map<string, number>()
  for (const prev of prevCards) {
    const key = normalizePackKey(String(prev.title || ''))
    if (key) prevTitleCounts.set(key, (prevTitleCounts.get(key) || 0) + 1)
  }

  // Pass 1: exact normalized title match (prefer same index first, then unique title match)
  incomingCards.forEach((inc, idx) => {
    const incKey = normalizePackKey(String(inc.title || ''))
    if (!incKey) return
    const sameSlot = prevCards[idx]
    if (sameSlot && !usedPrevIds.has(sameSlot.id) && normalizePackKey(String(sameSlot.title || '')) === incKey) {
      matchedIncomingToPrev.set(idx, sameSlot)
      usedPrevIds.add(sameSlot.id)
      return
    }
    if (prevTitleCounts.get(incKey) === 1) {
      const uniqueHit = prevCards.find(p => !usedPrevIds.has(p.id) && normalizePackKey(String(p.title || '')) === incKey)
      if (uniqueHit) {
        matchedIncomingToPrev.set(idx, uniqueHit)
        usedPrevIds.add(uniqueHit.id)
      }
    }
  })

  // Pass 2: positional slot match for segments whose title was edited
  incomingCards.forEach((_inc, idx) => {
    if (matchedIncomingToPrev.has(idx)) return
    const sameSlot = prevCards[idx]
    if (sameSlot && !usedPrevIds.has(sameSlot.id)) {
      matchedIncomingToPrev.set(idx, sameSlot)
      usedPrevIds.add(sameSlot.id)
    }
  })

  return matchedIncomingToPrev
}

export function mergeImportedEpisodeCards(params: {
  episodeNumber: number
  prevCards: readonly ScriptVideoCard[] | undefined
  prevSelectedCardId?: string
  prevTasks?: readonly any[]
  incomingCards: readonly ScriptVideoCard[]
  overwriteExistingMedia?: boolean
  warnings: string[]
}): {
  cards: ScriptVideoCard[]
  selectedCardId: string
  tasks: any[]
  protectedVideoSegments: number
  preservedUnchangedSegments: number
  mergedAssetIds: string[]
} {
  const prevCards = Array.isArray(params.prevCards) ? params.prevCards : []
  const incomingCards = params.incomingCards
  if (prevCards.length === 0) {
    const assetSet = new Set<string>()
    for (const c of incomingCards) for (const id of c.assetIds || []) assetSet.add(id)
    return {
      cards: [...incomingCards],
      selectedCardId: incomingCards[0]?.id || '',
      tasks: [],
      protectedVideoSegments: 0,
      preservedUnchangedSegments: 0,
      mergedAssetIds: [...assetSet],
    }
  }

  const matched = matchPreviousCards(prevCards, incomingCards)
  const mergedCards: ScriptVideoCard[] = []
  const assetSet = new Set<string>()
  let protectedVideoSegments = 0
  let preservedUnchangedSegments = 0

  incomingCards.forEach((inc, idx) => {
    const prev = matched.get(idx) as (ScriptVideoCard & Record<string, any>) | undefined
    const incAny = inc as ScriptVideoCard & Record<string, any>
    if (!prev) {
      mergedCards.push(inc)
      for (const id of inc.assetIds || []) assetSet.add(id)
      return
    }

    const prevHasVideo = cardHasGeneratedVideo(prev)
    const incHasVideo = cardHasGeneratedVideo(incAny)
    const samePrompt = String(prev.prompt || '').trim() === String(inc.prompt || '').trim()
    const sameMeta = samePrompt
      && Number(prev.duration) === Number(inc.duration)
      && !inc.finalPromptEdit

    // 1) Existing segment has generated video & incoming JSON pack has no bundled video and didn't force overwrite:
    //    Protect BOTH the existing video URL/versions AND any manual prompt edits on this segment!
    if (prevHasVideo && !incHasVideo && !params.overwriteExistingMedia) {
      protectedVideoSegments++
      const kept: ScriptVideoCard & Record<string, any> = structuredClone(prev)
      if (samePrompt) {
        kept.assetIds = [...new Set([...(prev.assetIds || []), ...(inc.assetIds || [])])]
      }
      if (!samePrompt) {
        params.warnings.push(
          `第 ${params.episodeNumber} 集第 ${idx + 1} 段「${prev.title || inc.title}」已有生成视频，已自动保留原视频与该段提示词（如需单独修改该段文字请使用 patch-card）`,
        )
      }
      mergedCards.push(kept)
      for (const id of kept.assetIds || []) assetSet.add(id)
      return
    }

    // 2) Segment has no video, and pack text/duration/title did not change:
    //    Preserve prev card ID, web-UI finalPromptEdit, reference frames, and reference videos.
    if (!prevHasVideo && !incHasVideo && sameMeta) {
      preservedUnchangedSegments++
      const kept: ScriptVideoCard & Record<string, any> = structuredClone(prev)
      kept.assetIds = [...new Set([...(prev.assetIds || []), ...(inc.assetIds || [])])]
      mergedCards.push(kept)
      for (const id of kept.assetIds || []) assetSet.add(id)
      return
    }

    // 3) Segment prompt/duration/title changed (or overwriteExistingMedia=true):
    //    Keep original card.id, referenceFrameSettings, and never wipe existing videoUrl/videoVersions unless incoming carries a new video!
    const updated: ScriptVideoCard & Record<string, any> = {
      ...incAny,
      id: prev.id,
      version: Math.max(1, Number(prev.version || 1) + 1),
    }
    if (!incAny.referenceVideos?.length && Array.isArray(prev.referenceVideos) && prev.referenceVideos.length > 0) {
      updated.referenceVideos = structuredClone(prev.referenceVideos)
    }
    if (!incAny.referenceFrameSettings && prev.referenceFrameSettings) {
      updated.referenceFrameSettings = structuredClone(prev.referenceFrameSettings)
    }
    if (samePrompt && !incAny.finalPromptEdit && prev.finalPromptEdit) {
      updated.finalPromptEdit = structuredClone(prev.finalPromptEdit)
    }
    if (prevHasVideo && !incHasVideo) {
      if (prev.videoUrl) updated.videoUrl = prev.videoUrl
      if (Array.isArray(prev.videoVersions) && prev.videoVersions.length) {
        updated.videoVersions = structuredClone(prev.videoVersions)
      }
      if (prev.selectedVideoVersionId) updated.selectedVideoVersionId = prev.selectedVideoVersionId
      if (prev.status === 'ready' && prev.videoUrl) updated.status = 'ready'
    }
    mergedCards.push(updated)
    for (const id of updated.assetIds || []) assetSet.add(id)
  })

  const survivingIds = new Set(mergedCards.map(c => c.id))
  const selectedCardId = params.prevSelectedCardId && survivingIds.has(params.prevSelectedCardId)
    ? params.prevSelectedCardId
    : (mergedCards[0]?.id || '')
  const tasks = Array.isArray(params.prevTasks)
    ? params.prevTasks.filter((t: any) => t?.cardId && survivingIds.has(String(t.cardId)))
    : []

  return {
    cards: mergedCards,
    selectedCardId,
    tasks,
    protectedVideoSegments,
    preservedUnchangedSegments,
    mergedAssetIds: [...assetSet],
  }
}
