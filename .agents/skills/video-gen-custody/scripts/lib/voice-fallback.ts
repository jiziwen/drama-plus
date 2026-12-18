import type { DramaClient } from './client.js'
import type { EpisodeCard, ProjectAsset } from './types.js'

const CORE_LEAD_RE = /^(陆长青|陆守田|陆守财|陆清禾|陆长河|陆长柏|陆长雪|陆守礼|陆守仁)/u

export function isAudioDurationLimitError(message: string): boolean {
  return /参考音频总时长不超过\s*30\s*秒|音频总时长.*超过\s*30\s*秒/u.test(message)
}

function assetAudioSec(a: ProjectAsset): number {
  const raw = a.voiceAudio?.durationSeconds ?? a.voiceAudio?.duration
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 10
}

/**
 * V2.13 automatic single-card >30s reference-audio fallback:
 * Temporarily switches minimal secondary/non-lead speaker(s) from reference -> model,
 * submits the video card, and ALWAYS restores their original voiceMode in `finally`.
 */
export async function submitCardWithAudioFallback(params: {
  client: DramaClient
  projectId: string
  episodeId: string
  card: EpisodeCard
  submitFn: (latestCardVersion: number) => Promise<Record<string, unknown>>
}): Promise<{ response: Record<string, unknown>; downgradedNames: string[] }> {
  const { client, projectId, episodeId, card, submitFn } = params
  const summary = await client.getProjectSummary(projectId)
  const assetById = new Map<string, ProjectAsset>((summary.assets || []).map(a => [a.id, a]))

  const candidateIds = card.assetPlan?.speakerAssetIds?.length
    ? card.assetPlan.speakerAssetIds
    : (card.assetIds || [])

  const candidates = candidateIds
    .map(id => assetById.get(id))
    .filter((a): a is ProjectAsset => Boolean(a && a.voiceAudio?.url && a.voiceMode !== 'model'))
    .sort((a, b) => {
      const aLead = CORE_LEAD_RE.test(a.name) ? 1 : 0
      const bLead = CORE_LEAD_RE.test(b.name) ? 1 : 0
      if (aLead !== bLead) return aLead - bLead
      return assetAudioSec(b) - assetAudioSec(a)
    })

  if (!candidates.length) {
    throw new Error('参考音频超 30 秒，但未找到可临时降载为模型配音的角色资产')
  }

  const toggled: Array<{ id: string; name: string; prevMode: string | null }> = []
  let lastErr: unknown = null

  try {
    // Pre-calculate minimum toggles needed to drop estimated total <= 28.5s to avoid wasted roundtrips
    let estTotal = candidates.reduce((sum, a) => sum + assetAudioSec(a), 0)
    const maxToggles = Math.max(1, candidates.length - 1)
    let cursor = 0
    while (cursor < maxToggles) {
      // Toggle at least 1, and keep toggling while estimated total > 28.5s
      do {
        const pick = candidates[cursor]!
        cursor += 1
        const prevMode = pick.voiceMode ?? null
        await client.updateCharacterVoiceMode(projectId, episodeId, pick.id, prevMode, 'model')
        toggled.push({ id: pick.id, name: pick.name, prevMode })
        estTotal -= assetAudioSec(pick)
      } while (cursor < maxToggles && estTotal > 28.5)

      const latestEp = await client.getEpisode(projectId, episodeId)
      const latestCard = latestEp.episode.cards.find(c => c.id === card.id)
      const latestVersion = latestCard?.version ?? card.version
      try {
        const response = await submitFn(latestVersion)
        return { response, downgradedNames: toggled.map(t => t.name) }
      } catch (err) {
        lastErr = err
        const msg = err instanceof Error ? err.message : String(err)
        if (!isAudioDurationLimitError(msg)) throw err
      }
    }
    throw lastErr ?? new Error('降载后仍超过参考音频 30 秒上限')
  } finally {
    // Always restore every toggled asset to its exact original voiceMode (null = default reference audio)
    for (const item of toggled.reverse()) {
      const restoreVal: 'model' | null = item.prevMode === 'model' ? 'model' : null
      await client.updateCharacterVoiceMode(projectId, episodeId, item.id, 'model', restoreVal).catch(() => {})
    }
  }
}
