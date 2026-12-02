import { createHash } from 'node:crypto'
import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { scriptVideoSourceAssetMap } from './script-video-asset-bindings.js'
import { annotateScriptVideoAssets, isScriptVideoCharacterRoleName } from './script-video-mentions.js'
import {
  resolveScriptVideoMentions,
  type ScriptVideoCard,
  type ScriptVideoInput,
} from './script-video-types.js'

export function episodeAssetSourceDigest(script: string) {
  return createHash('sha256').update(script.trim()).digest('hex')
}

export function scriptVideoEpisodeAssetScript(episode: { script?: string; confirmedScript?: string }) {
  return (episode.script || episode.confirmedScript || '').trim()
}

export function scriptVideoEpisodeAssetsReady(episode: Parameters<typeof scriptVideoEpisodeAssetScript>[0] & { assetSourceDigest?: string }) {
  const script = scriptVideoEpisodeAssetScript(episode)
  return !!(script && episode.assetSourceDigest === episodeAssetSourceDigest(script))
}

/** Source eligibility for automatic matching. Legacy assets without a known
 * episode still need evidence in the current script before they can match. */
export function scriptVideoAssetBelongsToEpisode(
  asset: { sourceEpisodes?: readonly number[]; occurrences?: readonly { episodeNumber?: number }[] },
  episodeNumber?: number,
) {
  if (episodeNumber === undefined || !Number.isSafeInteger(episodeNumber) || episodeNumber < 1) return true
  const sources = [...(asset.sourceEpisodes ?? []), ...(asset.occurrences ?? []).map(item => item.episodeNumber)]
    .filter((number) => number !== undefined && Number.isSafeInteger(number) && number > 0)
  return sources.length === 0 || sources.includes(episodeNumber)
}

type AssetScope = Pick<ScriptVideoCard, 'title' | 'summary' | 'assetIds'> & {
  assetBindingRequirements?: ReadonlyArray<{ assetId?: string; candidateIds: string[] }>
}

/** The project keeps the complete index for validation. Only send candidates supported
 * by the source, outline or an explicit binding to the writing model. */
export function selectScriptVideoEpisodeAssets(
  input: ScriptVideoInput,
  cards: readonly AssetScope[] = [],
  extraText = '',
  sourceMap = scriptVideoSourceAssetMap(input),
) {
  if (input.episodeAssetIds) {
    const episodeIds = new Set(input.episodeAssetIds)
    input = { ...input, assets: input.assets.filter(asset => episodeIds.has(asset.id)) }
  }
  const selected = new Set(cards.flatMap((c) => c.assetIds))
  for (const card of cards) for (const requirement of card.assetBindingRequirements ?? []) {
    for (const id of requirement.assetId ? [requirement.assetId] : requirement.candidateIds) selected.add(id)
  }
  for (const mention of resolveScriptVideoMentions([input.systemPrompt, input.characterAppearanceNotes, extraText].filter(Boolean).join('\n'), input.assets).mentions)
    selected.add(mention.id)
  if (extraText) for (const hit of annotateScriptVideoAssets(extraText, input.assets, [], { autoBind: true }).mentions) {
    if (hit.usage === 'visual' || hit.usage === 'speaker') selected.add(hit.id)
  }
  const boundRoles = new Set(
    input.assets
      .filter((a) => selected.has(a.id) && a.kind === 'character')
      .map((a) => scriptVideoCharacterBase(a).normalize('NFKC')),
  )
  const declared = [...new Set(sourceMap.scopes.flatMap(({ scan }) => scan.declaredRoles))]
  const byId = new Map(input.assets.map(asset => [asset.id, asset]))
  for (const requirement of sourceMap.requirements) for (const id of requirement.candidateIds) {
    const asset = byId.get(id)
    if (!asset) continue
    if (asset.kind === 'character' && requirement.candidateIds.length > 1 && boundRoles.has(scriptVideoCharacterBase(asset).normalize('NFKC'))) continue
    selected.add(id)
  }
  // A cast declaration is a model hint. Only the actual scene evidence creates
  // a binding requirement or verifies that a character was filmed.
  for (const asset of input.assets) {
    if (asset.kind === 'character' && !boundRoles.has(scriptVideoCharacterBase(asset).normalize('NFKC')) &&
      declared.some(name => isScriptVideoCharacterRoleName(asset, name))) selected.add(asset.id)
  }
  return input.assets.filter(asset => asset.kind !== 'audio' && selected.has(asset.id))
}
