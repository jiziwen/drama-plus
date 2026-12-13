import { createHash } from 'node:crypto'
import { z } from 'zod'
import { collectPackExportEpisodeAssetIds } from './script-video-pack-episode-assets.js'
import { buildDramaPackExport, type BuiltDramaPackExport } from './script-video-pack-export.js'
import { dramaPackSchema, normalizePackKey, type DramaPack, type DramaPackAsset } from './script-video-pack-parser.js'
import { episodeAssetSourceDigest, scriptVideoEpisodeAssetsReady, scriptVideoEpisodeAssetScript } from './script-video-episode-assets.js'
import { refreshScriptVideoAssetPlan, ScriptVideoStoreError, type ScriptVideoProject } from './script-video-store.js'

const ids = z.array(z.string().min(1).max(150)).min(1).max(10000)
export const assetTransferSelection = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('all') }),
  z.object({ scope: z.literal('episodes'), ids }),
  z.object({ scope: z.literal('assets'), ids }),
])
type Selection = z.infer<typeof assetTransferSelection>
type Transfer = NonNullable<DramaPack['assetTransfer']>
type Asset = ScriptVideoProject['assets'][number]
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const member = (a: { kind: string; name: string; assetIdentity?: string }) =>
  hash(a.kind + ':' + normalizePackKey(a.assetIdentity || a.name))
const mb = 1024 * 1024

/** Keep each part independently importable with the existing ZIP reader. */
export async function buildAssetTransfer(project: ScriptVideoProject, selection: Selection) {
  const wanted = new Set(selection.scope === 'all' ? [] : selection.ids)
  const episodes = project.episodes.filter(ep => selection.scope !== 'episodes' || wanted.has(ep.id))
  const assetsById = new Map(project.assets.map(a => [a.id, a]))
  if ((selection.scope === 'episodes' && episodes.length !== wanted.size) ||
      (selection.scope === 'assets' && [...wanted].some(id => !assetsById.has(id)))) {
    throw new ScriptVideoStoreError('所选分集或资产已变更，请刷新后重试')
  }
  const numbers = new Map<string, Set<number>>()
  const ready: Transfer['ready'] = []
  for (const ep of episodes) {
    const linked = collectPackExportEpisodeAssetIds(ep, ep.number, project.assets)
    for (const id of linked) {
      const set = numbers.get(id) ?? new Set<number>()
      set.add(ep.number)
      numbers.set(id, set)
    }
    if (selection.scope !== 'assets' && linked.length && linked.length <= 1000 &&
        scriptVideoEpisodeAssetsReady(ep) && linked.every(id => assetsById.has(id))) {
      ready.push({ number: ep.number, digest: episodeAssetSourceDigest(scriptVideoEpisodeAssetScript(ep)),
        members: linked.map(id => member(assetsById.get(id)!)) })
    }
  }
  const ordered = new Map<string, Asset>()
  for (const asset of project.assets) {
    if (selection.scope === 'episodes' && !numbers.has(asset.id)) continue
    if (selection.scope === 'assets' && !wanted.has(asset.id)) continue
    const chain = new Set<Asset>()
    let a: Asset | undefined = asset
    while (a && !ordered.has(a.id)) {
      if (chain.has(a)) throw new ScriptVideoStoreError('资产底图存在循环引用，请检查「' + a.name + '」')
      chain.add(a)
      a = a.baseAssetId ? assetsById.get(a.baseAssetId) : undefined
    }
    for (const item of [...chain].reverse()) ordered.set(item.id, item)
  }
  const assets = [...ordered.values()]
  if (new Set(assets.map(member)).size !== assets.length) {
    throw new ScriptVideoStoreError('所选资产中存在重复的同类标识，请先区分资产名称或造型')
  }
  if (!assets.length) throw new ScriptVideoStoreError('所选范围没有可导出的资产')
  const result = await buildDramaPackExport({ ...project, assets, episodes: [] }, { requireLocalMedia: true })
  const files = new Map(result.mediaFiles.map(f => [f.zipPath, f]))
  const parts: BuiltDramaPackExport[] = []
  let rows: DramaPackAsset[] = []
  let paths = new Set<string>()
  let bytes = 0
  let textBytes = 0
  function finish() {
    const linked = new Set(rows.flatMap(row => row.episodeNumbers ?? []))
    const pack: DramaPack = { schema: 'drama-pack-v1', assets: rows, episodes: [],
      assetTransfer: { ready: ready.filter(r => linked.has(r.number)) } }
    const valid = dramaPackSchema.safeParse(pack)
    if (!valid.success) throw new ScriptVideoStoreError('资产字段不符合制作包要求：' + valid.error.issues[0]?.path.join('.'))
    const json = JSON.stringify(pack, null, 2)
    if (Buffer.byteLength(json) > 25 * mb) throw new ScriptVideoStoreError('资产清单过大，请缩小导出范围')
    const mediaFiles = [...paths].map(p => files.get(p)!)
    const imageCount = mediaFiles.filter(f => f.zipPath.startsWith('images/')).length
    const filename = result.filename.replace(/-drama-pack\.zip$/, '-资产数据包-' + String(parts.length + 1).padStart(3, '0') + '.zip')
    parts.push({ ...result, pack, filename, mediaFiles, stats: { assetCount: rows.length, episodeCount: 0,
      segmentCount: 0, imageCount, audioCount: paths.size - imageCount } })
    rows = []
    paths = new Set()
    bytes = textBytes = 0
  }
  for (const [i, row] of result.pack.assets.entries()) {
    row.episodeNumbers = [...(numbers.get(assets[i]!.id) ?? [])]
    const refs = [row.imageFile, row.audioFile].filter((p): p is string => !!p)
    const cost = (p: string) => files.get(p)!.stat.size
    if (refs.some(p => cost(p) > 25 * mb)) throw new ScriptVideoStoreError('「' + row.name + '」媒体超过单文件 25 MB 限制')
    const extra = refs.filter(p => !paths.has(p))
    const length = Buffer.byteLength(JSON.stringify(row, null, 2))
    if (rows.length && (rows.length >= 1000 || paths.size + extra.length > 499 ||
        bytes + extra.reduce((n, p) => n + cost(p), 0) > 88 * mb || textBytes + length > 12 * mb)) finish()
    for (const p of refs) {
      if (!paths.has(p)) bytes += cost(p)
      paths.add(p)
    }
    rows.push(row)
    textBytes += length
  }
  finish()
  const revision = hash(JSON.stringify(parts.map(p => [p.pack, p.mediaFiles.map(f => [f.stat.size, f.stat.mtimeMs])])))
  return { revision, parts }
}

// Legacy production ZIPs carry links by name. Never pass their scripts, segments
// or project style to the asset-only commit, even when the source is a full pack.
export function assetOnlyPack(pack: DramaPack): DramaPack {
  if (!pack.assets.length) throw new ScriptVideoStoreError('制作包中没有资产')
  if (!pack.episodes.length) return { ...pack, project: undefined }
  const assets = pack.assets.map(a => ({ ...a, episodeNumbers: [] as number[] }))
  const names = new Map<string, typeof assets>()
  for (const asset of assets) {
    const key = normalizePackKey(asset.name)
    names.set(key, [...(names.get(key) ?? []), asset])
  }
  const ready: Transfer['ready'] = []
  for (const ep of pack.episodes) {
    const refs = new Set([...(ep.assetNames ?? []), ...ep.segments.flatMap(seg => seg.assetNames ?? [])].map(normalizePackKey))
    const members: string[] = []
    for (const key of refs) {
      const matches = names.get(key)
      if (matches?.length !== 1) continue
      matches[0]!.episodeNumbers.push(ep.number)
      members.push(member(matches[0]!))
    }
    if (ep.assetNames?.length && members.length === refs.size && ep.script.trim()
        && ep.assetSourceDigest === episodeAssetSourceDigest(ep.script)) {
      ready.push({ number: ep.number, digest: ep.assetSourceDigest, members })
    }
  }
  return { schema: 'drama-pack-v1', assets, episodes: [], assetTransfer: { ready } }
}

export function transferEpisodeLinks(project: ScriptVideoProject, pack: DramaPack) {
  const numbers = new Set(pack.assets.flatMap(a => a.episodeNumbers || []))
  const present = new Set(project.episodes.map(ep => ep.number))
  return { matched: [...numbers].filter(n => present.has(n)), missing: [...numbers].filter(n => !present.has(n)) }
}

export function applyTransferLinks(project: ScriptVideoProject, pack: DramaPack, targets: Map<DramaPackAsset, Asset>) {
  const linked = new Map<number, Set<string>>()
  const byNumber = new Map(project.episodes.map(ep => [ep.number, ep]))
  for (const [row, asset] of targets) {
    const tags = new Set<number>(asset.sourceEpisodes ?? [])
    for (const number of row.episodeNumbers ?? []) {
      if (!byNumber.has(number)) continue
      tags.add(number)
      const set = linked.get(number) ?? new Set<string>()
      set.add(asset.id)
      linked.set(number, set)
    }
    if (tags.size) asset.sourceEpisodes = [...tags].sort((a, b) => a - b)
  }
  for (const [number, added] of linked) {
    const ep = byNumber.get(number)!
    const combined = new Set([...(ep.allowedAssetIds ?? ep.assetPlan?.assetIds ?? []), ...added])
    const proof = pack.assetTransfer?.ready.find(r => r.number === number)
    const script = scriptVideoEpisodeAssetScript(ep)
    if (proof?.members.length && script && proof.digest === episodeAssetSourceDigest(script)) {
      const present = new Set(project.assets.filter(a => a.sourceEpisodes?.includes(number)).map(member))
      if (proof.members.every(key => present.has(key))) {
        ep.assetSourceDigest = proof.digest
        ep.assetExtractionReady = true
      }
    }
    if (ep.allowedAssetIds) ep.allowedAssetIds = [...combined]
    if (!ep.cards.length) refreshScriptVideoAssetPlan(ep, project.assets)
    if (ep.assetPlan) ep.assetPlan.assetIds = [...new Set([...ep.assetPlan.assetIds, ...combined])]
  }
  return linked.size
}
