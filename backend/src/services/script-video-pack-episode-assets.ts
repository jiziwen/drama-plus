import { mergeScriptVideoAssetOccurrences } from './script-video-asset-extraction.js'
import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { planScriptVideoEpisodeAssets } from './script-video-asset-plan.js'
import { scriptVideoAssetSourceScenes } from './script-video-asset-scenes.js'
import { episodeAssetSourceDigest, scriptVideoEpisodeAssetsReady } from './script-video-episode-assets.js'
import {
  extractChunkSceneManifest,
  manifestLookupKey,
  type ScriptVideoManifestAssetKind,
} from './script-video-scene-manifest.js'
import {
  planStructuredSceneManifest,
  type ManifestKnownAssetRef,
} from './script-video-scene-manifest-enforce.js'
import { refreshScriptVideoAssetPlan } from './script-video-store.js'
import { resolveScriptVideoMentions } from './script-video-types.js'

const VISUAL_MANIFEST_KINDS: readonly ScriptVideoManifestAssetKind[] = ['character', 'scene', 'prop', 'creature']

function collectCardReferencedAssetIds(cards: readonly any[] | undefined): string[] {
  const ids: string[] = []
  for (const card of cards ?? []) {
    for (const id of card.assetIds ?? []) if (typeof id === 'string') ids.push(id)
    for (const id of card.manualAssetIds ?? []) if (typeof id === 'string') ids.push(id)
    for (const id of card.manualReferenceAssetIds ?? []) if (typeof id === 'string') ids.push(id)
    for (const id of card.excludedAssetIds ?? []) if (typeof id === 'string') ids.push(id)
    for (const ov of card.assetOverrides ?? []) if (typeof ov?.assetId === 'string') ids.push(ov.assetId)
    for (const ref of card.finalPromptEdit?.references ?? []) {
      const match = /^(?:image|audio):(.+)$/u.exec(ref?.key ?? '')
      if (match?.[1]) ids.push(match[1])
    }
  }
  return ids
}

export function collectPackExportEpisodeAssetIds(
  episode: any,
  episodeNumber: number,
  allAssets: readonly any[],
): string[] {
  const hasExplicitAllowed = Array.isArray(episode.allowedAssetIds) && episode.allowedAssetIds.length > 0
  const cardIds = collectCardReferencedAssetIds(episode.cards)
  const sourceTaggedIds = allAssets
    .filter(asset => Array.isArray(asset?.sourceEpisodes) && asset.sourceEpisodes.includes(episodeNumber))
    .map(asset => String(asset.id))

  if (hasExplicitAllowed) {
    return [...new Set<string>([...episode.allowedAssetIds, ...cardIds])]
  }

  const hasCards = Array.isArray(episode.cards) && episode.cards.length > 0
  const isExtracted = scriptVideoEpisodeAssetsReady(episode) || sourceTaggedIds.length > 0
  if (!hasCards && !isExtracted) {
    return []
  }

  const plannedIds = Array.isArray(episode.assetPlan?.assetIds)
    ? episode.assetPlan.assetIds.filter((id: unknown): id is string => typeof id === 'string')
    : []
  return [...new Set<string>([...plannedIds, ...sourceTaggedIds, ...cardIds])]
}

function addEpisodeTag(asset: any, episodeNumber: number) {
  asset.sourceEpisodes = [...new Set<number>([...(asset.sourceEpisodes || []), episodeNumber])].sort((a, b) => a - b)
}

function buildKnownRefsFromProjectAssets(projectAssets: readonly any[]): Map<string, any> & { refs: ManifestKnownAssetRef[] } {
  const assetByLookupId = new Map<string, any>()
  const refs: ManifestKnownAssetRef[] = []
  for (const asset of projectAssets) {
    if (!VISUAL_MANIFEST_KINDS.includes(asset?.kind)) continue
    const lookupId = String(asset.id)
    assetByLookupId.set(lookupId, asset)
    refs.push({
      lookupId,
      kind: asset.kind,
      names: [String(asset.name || '')].filter(Boolean),
      confirmedAliases: Array.isArray(asset.aliases) ? asset.aliases : [],
      identity: typeof asset.assetIdentity === 'string' ? asset.assetIdentity : undefined,
      originalName: typeof asset.originalName === 'string' ? asset.originalName : undefined,
      versionLabel: typeof asset.versionLabel === 'string' ? asset.versionLabel : undefined,
      // Imported pack assets (including image-only or placeholder entries) count as existing project assets.
      hasImagePrompt: true,
      hasVoiceDesign: true,
    })
  }
  return Object.assign(assetByLookupId, { refs })
}

function attachStructuredHeaderOccurrences(
  scriptText: string,
  episode: { title: string; number: number },
  targetAssets: readonly any[],
) {
  if (!scriptText || !targetAssets.length) return undefined
  const scenes = scriptVideoAssetSourceScenes(scriptText)
  const manifest = extractChunkSceneManifest(
    {
      source: { title: episode.title || `第 ${episode.number} 集`, script: scriptText, episodeNumber: episode.number },
      offset: 0,
      end: scriptText.length,
      text: scriptText,
      kinds: VISUAL_MANIFEST_KINDS,
    },
    scenes,
  )
  if (!manifest.isStructured) return { manifest, scenes }
  for (const asset of targetAssets) {
    if (!VISUAL_MANIFEST_KINDS.includes(asset?.kind)) continue
    const occs = manifest.occurrencesByKey.get(manifestLookupKey(asset.kind, asset.name))
      ?? (asset.kind === 'character'
        ? manifest.occurrencesByKey.get(manifestLookupKey('character', scriptVideoCharacterBase(asset)))
        : undefined)
    if (occs?.length) {
      asset.occurrences = mergeScriptVideoAssetOccurrences(asset.occurrences, occs)
    }
  }
  return { manifest, scenes }
}

function unionEpisodePlanAssetIds(episode: any, extraAssetIds: readonly string[]) {
  if (!extraAssetIds.length || !episode.assetPlan) return
  episode.assetPlan = {
    ...episode.assetPlan,
    assetIds: [...new Set<string>([...(episode.assetPlan.assetIds || []), ...extraAssetIds])],
  }
}

export function reconcileImportedPackEpisodeAssets(input: {
  episode: any
  scriptText: string
  hasSegments: boolean
  explicitAssetNames?: readonly string[]
  sourceDigest?: string | null
  bundledReferences: boolean
  bundledAssetIds: ReadonlySet<string>
  resolvedAssetIds: readonly string[]
  projectAssets: any[]
}) {
  const { episode, scriptText, hasSegments, explicitAssetNames, resolvedAssetIds, projectAssets } = input
  const hasExplicitNames = Array.isArray(explicitAssetNames) && explicitAssetNames.length > 0

  // A partial allowlist hides assets added by the next extraction. Keep the
  // links on the cards and the episode plan independently of completion.
  delete episode.allowedAssetIds
  if (hasSegments || hasExplicitNames) {
    const matchedAssets: any[] = []
    for (const assetId of resolvedAssetIds) {
      const asset = projectAssets.find(item => item.id === assetId)
      if (asset) {
        addEpisodeTag(asset, episode.number)
        matchedAssets.push(asset)
      }
    }
    let ready = hasSegments && !scriptText
    if (scriptText && matchedAssets.length && input.bundledReferences &&
        resolvedAssetIds.every(id => input.bundledAssetIds.has(id))) {
      const header = attachStructuredHeaderOccurrences(scriptText, episode, matchedAssets)
      if (input.sourceDigest !== undefined) {
        ready = hasExplicitNames && input.sourceDigest === episodeAssetSourceDigest(scriptText)
      } else if (header) {
        // A legacy script may omit the crowd/creature headings. Its explicit
        // cast, props and places still have to be covered by the bundled assets.
        const known = buildKnownRefsFromProjectAssets(matchedAssets)
        const plan = planStructuredSceneManifest(header.manifest, known.refs, VISUAL_MANIFEST_KINDS)
        if (header.manifest.isStructured) {
          ready = plan.items.length > 0 && plan.mustGenerate.length === 0
        } else if (hasSegments && !plan.mustGenerate.length) {
          const discovered = planScriptVideoEpisodeAssets({ script: scriptText, assets: matchedAssets })
          ready = !discovered.issues.length && episode.cards.every((card: { prompt: string }) =>
            resolveScriptVideoMentions(card.prompt, matchedAssets).unknown.length === 0)
        }
      }
    }
    if (ready && resolvedAssetIds.length) episode.allowedAssetIds = [...resolvedAssetIds]
    episode.assetSourceDigest = scriptText && ready ? episodeAssetSourceDigest(scriptText) : undefined
    episode.assetExtractionReady = ready
    refreshScriptVideoAssetPlan(episode, projectAssets)
    unionEpisodePlanAssetIds(episode, resolvedAssetIds)
    return
  }

  // Pre-storyboard pack episode without explicit `episode.assetNames`:
  // NEVER lock `allowedAssetIds = []` (which blocks all project assets); infer from structured headers or script text.
  if (!scriptText || input.sourceDigest !== undefined) {
    episode.assetSourceDigest = undefined
    episode.assetExtractionReady = false
    refreshScriptVideoAssetPlan(episode, projectAssets)
    return
  }

  const scenes = scriptVideoAssetSourceScenes(scriptText)
  const manifest = extractChunkSceneManifest(
    {
      source: { title: episode.title || `第 ${episode.number} 集`, script: scriptText, episodeNumber: episode.number },
      offset: 0,
      end: scriptText.length,
      text: scriptText,
      kinds: VISUAL_MANIFEST_KINDS,
    },
    scenes,
  )

  if (manifest.isStructured) {
    const knownMap = buildKnownRefsFromProjectAssets(projectAssets.filter(asset => input.bundledAssetIds.has(asset.id)))
    const plan = planStructuredSceneManifest(manifest, knownMap.refs, VISUAL_MANIFEST_KINDS)
    const allSatisfied = plan.items.length > 0 && plan.mustGenerate.length === 0
    if (allSatisfied) {
      const matchedIds: string[] = []
      const matchedAssets: any[] = []
      for (const item of plan.items) {
        if (!item.knownTarget) continue
        const asset = knownMap.get(item.knownTarget.lookupId)
        if (!asset) continue
        matchedIds.push(asset.id)
        matchedAssets.push(asset)
        addEpisodeTag(asset, episode.number)
      }
      attachStructuredHeaderOccurrences(scriptText, episode, matchedAssets)
      episode.assetExtractionReady = true
      episode.assetSourceDigest = episodeAssetSourceDigest(scriptText)
      refreshScriptVideoAssetPlan(episode, projectAssets)
      unionEpisodePlanAssetIds(episode, [...new Set(matchedIds)])
      return
    }
    episode.assetExtractionReady = false
    episode.assetSourceDigest = undefined
    refreshScriptVideoAssetPlan(episode, projectAssets)
    episode.assetPlan = { assetIds: [], scenes: episode.assetPlan?.scenes?.map((s: any) => ({ ...s, assetIds: [] })) ?? [], cards: [], issues: [] }
    return
  }

  // Unstructured script: discover against full project assets without `episodeNumber` exclusion first.
  const discovered = planScriptVideoEpisodeAssets({
    script: scriptText,
    assets: projectAssets,
    cards: [],
  })
  const ready = discovered.assetIds.length > 0 && discovered.issues.length === 0 &&
    discovered.assetIds.every(id => input.bundledAssetIds.has(id))
  if (ready) {
    for (const assetId of discovered.assetIds) {
      const asset = projectAssets.find(item => item.id === assetId)
      if (asset) addEpisodeTag(asset, episode.number)
    }
    episode.assetExtractionReady = true
    episode.assetSourceDigest = episodeAssetSourceDigest(scriptText)
    refreshScriptVideoAssetPlan(episode, projectAssets)
    return
  }
  episode.assetExtractionReady = false
  episode.assetSourceDigest = undefined
  refreshScriptVideoAssetPlan(episode, projectAssets)
  episode.assetPlan = { assetIds: [], scenes: episode.assetPlan?.scenes?.map((s: any) => ({ ...s, assetIds: [] })) ?? [], cards: [], issues: [] }
}
