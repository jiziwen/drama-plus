import { isSameScriptVideoSceneAssetVersion, scriptVideoSceneAssetLocation } from './script-video-asset-package.js'
import type { CodexImportLedger, ScriptVideoProject } from './script-video-store.js'

type Asset = ScriptVideoProject['assets'][number]
const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, '').toLowerCase()
const genericVersion = /^(?:默认|通用|基础(?:造型|版)?|初版(?:v?\d+(?:\.\d+)*)?|剧中版|v\d+(?:\.\d+)*)$/iu
const ordinaryCostume = /^(?:常服|日常(?:装|造型)?|裙装)$/u
const version = (asset: Asset) => {
  const label = normalized(asset.versionLabel || '')
  if (!label || genericVersion.test(label)) return ''
  return asset.kind === 'character' && ordinaryCostume.test(label) ? '常服' : label
}

/** Source IDs identify a package's records, not a new physical object in every episode. */
export function sameCodexAssetVersion(left: Asset, right: Asset): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'scene') {
    const a = scriptVideoSceneAssetLocation(left), b = scriptVideoSceneAssetLocation(right)
    if ((a?.time || b?.time) && a?.time !== b?.time) return false
    return isSameScriptVideoSceneAssetVersion(left, right) ||
      normalized(left.name) === normalized(right.name) && version(left) === version(right)
  }
  if (left.assetIdentity && right.assetIdentity && normalized(left.assetIdentity) !== normalized(right.assetIdentity)) return false
  const a = version(left), b = version(right)
  if (a && b && a !== b) return false
  if (normalized(left.name) === normalized(right.name)) return true
  // Common costume labels describe the base look. A disguise or a named costume never matches it.
  if (left.kind !== 'character') return false
  const base = (asset: Asset) => normalized((asset.assetIdentity || asset.name.split(/[·（(]/u)[0]).split(/[｜|]/u)[0])
  const costume = (asset: Asset) => {
    const suffix = asset.name.slice(asset.name.split(/[·（(]/u)[0].length).replace(/^[·（(]|[）)]$/gu, '')
    return version(asset) || (ordinaryCostume.test(suffix) ? '常服' : normalized(suffix))
  }
  return base(left) === base(right) && costume(left) === '常服' && costume(right) === '常服'
}

export function mergeCodexAssetSources(target: Asset, incoming: Asset) {
  target.aliases = [...new Set([...(target.aliases ?? []), ...(incoming.aliases ?? []),
    ...(target.name !== incoming.name ? [incoming.name] : [])])]
  const sources = new Map<number, string>()
  for (const asset of [target, incoming]) for (const [index, number] of (asset.sourceEpisodes ?? []).entries())
    sources.set(number, asset.sourceTitles?.[index] || sources.get(number) || '')
  target.sourceEpisodes = [...sources.keys()].sort((a, b) => a - b)
  target.sourceTitles = target.sourceEpisodes.map((number: number) => sources.get(number))
  const hits = new Map<string, unknown>()
  for (const hit of [...(target.occurrences ?? []), ...(incoming.occurrences ?? [])])
    hits.set(JSON.stringify([hit.episodeNumber, hit.sceneId, hit.label, hit.offset, hit.quote]), hit)
  target.occurrences = [...hits.values()]
}

const mediaConflict = (assets: Asset[]) => ['image', 'voiceMode', 'voiceAudio'].some(field =>
  new Set(assets.map(a => a[field]).filter(Boolean).map(value => JSON.stringify(value))).size > 1)

/** Coalesce equivalent legacy records inside the import transaction, before adding a new episode. */
export function deduplicateCodexTarget(project: ScriptVideoProject, ledger: CodexImportLedger) {
  const merges: { id: string; name: string; count: number }[] = []
  const replacements = new Map<string, string>()
  const episodeBefore = new Map(project.episodes.map(ep => [ep.id, JSON.stringify(ep)]))
  const kept: Asset[] = []
  for (const asset of project.assets) {
    const existing = kept.find(other => sameCodexAssetVersion(other, asset))
    if (!existing || mediaConflict([existing, asset]) || [existing, asset].some(a =>
      ['generating', 'delivery_pending'].includes(a.imageStatus))) {
      kept.push(asset)
      continue
    }
    // Prefer the existing generated reference when only one copy has media.
    const winner = !existing.image && asset.image ? asset : existing
    const loser = winner === asset ? existing : asset
    for (const [key, value] of Object.entries(loser)) if (winner[key] === undefined || winner[key] === '') winner[key] = value
    winner.aliases = [...new Set([...(winner.aliases ?? []), ...(loser.aliases ?? [])])]
    mergeCodexAssetSources(winner, loser)
    replacements.set(loser.id, winner.id)
    if (loser.subjectId && winner.subjectId) replacements.set(loser.subjectId, winner.subjectId)
    if (winner === asset) kept[kept.indexOf(existing)] = winner
    const previous = merges.find(m => m.id === loser.id || m.id === winner.id)
    if (previous) { previous.id = winner.id; previous.count++ }
    else merges.push({ id: winner.id, name: winner.name, count: 2 })
  }
  const resolve = (id: string) => {
    const seen = new Set<string>()
    while (replacements.has(id) && !seen.has(id)) { seen.add(id); id = replacements.get(id)! }
    return id
  }
  const rewrite = (value: any, key = ''): any => {
    if (typeof value === 'string') return resolve(value)
    if (Array.isArray(value)) {
      const mapped = value.map(item => rewrite(item))
      return /(?:Ids|AssetIds)$/u.test(key) && mapped.every(item => typeof item === 'string') ? [...new Set(mapped)] : mapped
    }
    if (value && typeof value === 'object') for (const key of Object.keys(value)) value[key] = rewrite(value[key], key)
    return value
  }
  if (replacements.size) {
    project.assets = kept
    rewrite(project)
    for (const record of Object.values(ledger.assets)) rewrite(record)
    for (const record of Object.values(ledger.episodes)) rewrite(record)
  }
  return { merges, episodeIds: project.episodes.filter(ep => episodeBefore.get(ep.id) !== JSON.stringify(ep)).map(ep => ep.id) as string[] }
}
