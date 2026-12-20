import { createReadStream, type ReadStream, type Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { ZipFile } from 'yazl'
import { STORAGE_ROOT } from '../utils/paths.js'
import { collectPackExportEpisodeAssetIds } from './script-video-pack-episode-assets.js'
import { bundlePackVideos, serializePackVideos } from './script-video-pack-videos.js'
import { episodeAssetSourceDigest, scriptVideoEpisodeAssetsReady } from './script-video-episode-assets.js'
import {
  normalizePackKey,
  type DramaPack,
  type DramaPackAsset,
  type DramaPackEpisode,
  type DramaPackSegment,
} from './script-video-pack-parser.js'
import { ScriptVideoStoreError, type ScriptVideoProject } from './script-video-store.js'
import type { ScriptVideoCard } from './script-video-types.js'
import { isScriptVideoVoiceAssetKind } from './script-video-voice-profile.js'

const PACK_IMAGE_EXT = /\.(?:png|jpe?g|webp)$/iu
const PACK_AUDIO_EXT = /\.(?:mp3|wav|m4a|aac|ogg|flac)$/iu
const SUPPORTED_PACK_KINDS = new Set(['character', 'scene', 'prop', 'creature', 'audio'])

export type DramaPackExportFormat = 'json' | 'zip'

export type DramaPackExportOptions = {
  format?: DramaPackExportFormat
  episodeIds?: readonly string[]
  includeAllAssets?: boolean
  requireLocalMedia?: boolean
}

export type DramaPackExportMedia = {
  zipPath: string
  input: string
  stat: Stats
}

export type BuiltDramaPackExport = {
  pack: DramaPack
  format: DramaPackExportFormat
  mediaFiles: DramaPackExportMedia[]
  filename: string
  fallbackFilename: string
  stats: {
    assetCount: number
    episodeCount: number
    segmentCount: number
    imageCount: number
    audioCount: number
    videoCount?: number
  }
}

function safeFileSegment(value: unknown, fallback = 'item'): string {
  if (typeof value !== 'string') return fallback
  const cleaned = value.normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\ud800-\udfff]/gu, '-')
    .replace(/\s+/gu, '_')
    .trim()
  const truncated = [...cleaned].slice(0, 60).join('').replace(/[. _-]+$/u, '')
  return truncated || fallback
}

async function resolveStoredPackMedia(source: unknown, kind: 'image' | 'audio'): Promise<{ input: string; stat: Stats; ext: string } | null> {
  if (typeof source !== 'string' || !source.trim()) return null
  const clean = source.replace(/[?#].*$/u, '').replace(/^\/+/u, '')
  const pattern = kind === 'image' ? PACK_IMAGE_EXT : PACK_AUDIO_EXT
  if (!clean.startsWith('static/') || !pattern.test(clean)) return null
  const storageRoot = path.resolve(STORAGE_ROOT)
  const absolute = path.resolve(storageRoot, clean.slice('static/'.length))
  const rel = path.relative(storageRoot, absolute)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  try {
    const realRoot = await fs.realpath(storageRoot)
    const input = await fs.realpath(absolute)
    if (!input.startsWith(realRoot + path.sep)) return null
    const stat = await fs.stat(input)
    if (!stat.isFile() || stat.size <= 0) return null
    return { input, stat, ext: path.extname(input).toLowerCase() }
  } catch {
    return null
  }
}

function collectReferencedAssetIdsForEpisodes(episodes: readonly any[], allAssets: readonly any[]): Set<string> {
  const ids = new Set<string>()
  for (const [idx, ep] of episodes.entries()) {
    const epNumber = Number.isSafeInteger(ep?.number) && ep.number > 0 ? ep.number : idx + 1
    for (const id of collectPackExportEpisodeAssetIds(ep, epNumber, allAssets)) {
      ids.add(id)
    }
  }
  const byId = new Map(allAssets.map(asset => [asset.id, asset]))
  const queue = [...ids]
  while (queue.length > 0) {
    const current = byId.get(queue.pop()!)
    const baseId = current?.baseAssetId
    if (typeof baseId === 'string' && baseId && !ids.has(baseId) && byId.has(baseId)) {
      ids.add(baseId)
      queue.push(baseId)
    }
  }
  return ids
}

function buildUniqueAssetNameMap(assets: readonly any[]): Map<string, string> {
  const used = new Set<string>()
  const map = new Map<string, string>()
  for (const asset of assets) {
    const rawName = String(asset.name || '').trim() || '未命名资产'
    const baseKey = `${asset.kind}:${normalizePackKey(rawName)}`
    if (!used.has(baseKey)) {
      used.add(baseKey)
      map.set(asset.id, rawName)
      continue
    }
    let candidate = rawName
    for (let suffix = 2; ; suffix++) {
      candidate = `${rawName}_${suffix}`
      const key = `${asset.kind}:${normalizePackKey(candidate)}`
      if (!used.has(key)) {
        used.add(key)
        map.set(asset.id, candidate)
        break
      }
    }
  }
  return map
}

function serializeCardFinalPromptEdit(
  edit: ScriptVideoCard['finalPromptEdit'],
  assetIdToName: ReadonlyMap<string, string>,
): DramaPackSegment['finalPromptEdit'] {
  if (!edit || typeof edit.text !== 'string' || !Array.isArray(edit.references)) return undefined
  const references: NonNullable<DramaPackSegment['finalPromptEdit']>['references'] = []
  for (const ref of edit.references) {
    if (!ref?.tag || !ref?.key || !ref?.name) continue
    if (ref.key.startsWith('image:') || ref.key.startsWith('audio:')) {
      const kind = ref.key.startsWith('image:') ? ('image' as const) : ('audio' as const)
      const assetId = ref.key.slice(6)
      const assetName = assetIdToName.get(assetId)
      if (!assetName) continue
      references.push({
        tag: ref.tag,
        kind,
        assetName,
        name: ref.name,
        ...(ref.named === true && { named: true as const }),
      })
      continue
    }
    const kind = ref.key === 'continuation'
      ? ('continuation' as const)
      : ref.key.startsWith('lighting:') || ref.key.startsWith('frame:')
        ? ('lighting' as const)
        : ('video' as const)
    references.push({
      tag: ref.tag,
      kind,
      key: ref.key,
      name: ref.name,
      ...(ref.named === true && { named: true as const }),
    })
  }
  return {
    text: edit.text,
    references,
    ...(edit.promptMode && { promptMode: edit.promptMode }),
    ...(edit.bodyOnly === true && { bodyOnly: true as const }),
  }
}

export async function buildDramaPackExport(
  project: ScriptVideoProject,
  options: DramaPackExportOptions = {},
): Promise<BuiltDramaPackExport> {
  const format: DramaPackExportFormat = options.format === 'json' ? 'json' : 'zip'
  const includeAllAssets = options.includeAllAssets !== false

  let selectedEpisodes: any[]
  if (options.episodeIds !== undefined) {
    const wanted = new Set(options.episodeIds)
    selectedEpisodes = project.episodes.filter(ep => wanted.has(ep.id))
    if (selectedEpisodes.length !== wanted.size) {
      throw new ScriptVideoStoreError('部分所选分集不存在或已变更，请刷新后重试', 400, 'INVALID_EXPORT')
    }
  } else {
    selectedEpisodes = [...project.episodes]
  }
  selectedEpisodes.sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0))

  const allSupportedAssets = (project.assets || []).filter(asset => SUPPORTED_PACK_KINDS.has(asset?.kind))
  let targetAssets = allSupportedAssets
  if (!includeAllAssets) {
    const referenced = collectReferencedAssetIdsForEpisodes(selectedEpisodes, allSupportedAssets)
    targetAssets = allSupportedAssets.filter(asset => referenced.has(asset.id))
  }

  if (!targetAssets.length && !selectedEpisodes.length) {
    throw new ScriptVideoStoreError('当前项目没有可导出的资产或分集', 400, 'EMPTY_EXPORT')
  }

  const assetIdToName = buildUniqueAssetNameMap(targetAssets)
  const mediaFiles: DramaPackExportMedia[] = []
  const mediaPathByRealPath = new Map<string, string>()
  let imageCount = 0
  let audioCount = 0

  const bundleMedia = async (source: unknown, kind: 'image' | 'audio', assetName: string, index: number): Promise<string | undefined> => {
    if (format !== 'zip') return undefined
    const resolved = await resolveStoredPackMedia(source, kind)
    if (!resolved) {
      if (source && options.requireLocalMedia) throw new ScriptVideoStoreError(`「${assetName}」的${kind === 'image' ? '图片' : '音频'}无法读取，请检查本地文件或取消选择该项`)
      return undefined
    }
    const existing = mediaPathByRealPath.get(resolved.input)
    if (existing) return existing
    const folder = kind === 'image' ? 'images' : 'audio'
    const zipPath = `${folder}/${String(index + 1).padStart(3, '0')}-${safeFileSegment(assetName, kind)}${resolved.ext}`
    mediaPathByRealPath.set(resolved.input, zipPath)
    mediaFiles.push({ zipPath, input: resolved.input, stat: resolved.stat })
    if (kind === 'image') imageCount++
    else audioCount++
    return zipPath
  }

  const packAssets: DramaPackAsset[] = []
  for (const [index, asset] of targetAssets.entries()) {
    const name = assetIdToName.get(asset.id)!
    const imageFile = asset.kind !== 'audio' ? await bundleMedia(asset.image, 'image', name, index) : undefined
    const audioFile = (asset.kind === 'audio' || isScriptVideoVoiceAssetKind(asset.kind))
      ? await bundleMedia(asset.voiceAudio?.url, 'audio', name, index)
      : undefined
    const baseAssetName = asset.kind !== 'audio' && asset.baseAssetId ? assetIdToName.get(asset.baseAssetId) : undefined
    const voiceDescription = asset.voiceDescription?.text?.trim()
      ? (asset.voiceDescription.sourceLabel?.trim()
        ? { text: asset.voiceDescription.text.trim(), sourceLabel: asset.voiceDescription.sourceLabel.trim() }
        : asset.voiceDescription.text.trim())
      : undefined

    const entry: DramaPackAsset = {
      name,
      kind: asset.kind,
      ...(asset.kind === 'character' && asset.isCrowd && { isCrowd: true }),
      ...(typeof asset.assetIdentity === 'string' && asset.assetIdentity.trim() && { assetIdentity: asset.assetIdentity.trim() }),
      ...(Array.isArray(asset.aliases) && asset.aliases.length > 0 && { aliases: [...new Set<string>(asset.aliases.filter((v: unknown): v is string => typeof v === 'string' && !!v.trim()))] }),
      ...(asset.kind !== 'audio' && typeof asset.imagePrompt === 'string' && asset.imagePrompt.trim() && { imagePrompt: asset.imagePrompt.trim() }),
      ...(imageFile && { imageFile }),
      ...(baseAssetName && { baseAssetName }),
      ...(voiceDescription && { voiceDescription }),
      ...(asset.voiceMode && isScriptVideoVoiceAssetKind(asset.kind) && { voiceMode: asset.voiceMode }),
      ...(asset.voiceProfile && isScriptVideoVoiceAssetKind(asset.kind) && { voiceProfile: structuredClone(asset.voiceProfile) }),
      ...(asset.confirmedVoiceAge && isScriptVideoVoiceAssetKind(asset.kind) && { confirmedVoiceAge: asset.confirmedVoiceAge }),
      ...(audioFile && { audioFile }),
      ...(audioFile && asset.voiceAudio?.name && { audioName: String(asset.voiceAudio.name).trim() }),
      ...(audioFile && typeof asset.voiceAudio?.duration === 'number' && asset.voiceAudio.duration > 0 && { audioDuration: asset.voiceAudio.duration }),
    }
    packAssets.push(entry)
  }

  const mapIdsToNames = (ids: unknown): string[] | undefined => {
    if (!Array.isArray(ids) || !ids.length) return undefined
    const names = [...new Set(ids.map(id => typeof id === 'string' ? assetIdToName.get(id) : undefined).filter((v): v is string => Boolean(v)))]
    return names.length ? names : undefined
  }

  const videos = await bundlePackVideos(format === 'zip' ? selectedEpisodes.flatMap(ep => ep.cards ?? []) : [], mediaFiles)
  let segmentCount = 0
  const usedEpisodeNumbers = new Set<number>()
  const packEpisodes: DramaPackEpisode[] = selectedEpisodes.map((ep, epIdx) => {
    let number = Number.isSafeInteger(ep.number) && ep.number > 0 ? ep.number : epIdx + 1
    while (usedEpisodeNumbers.has(number)) number++
    usedEpisodeNumbers.add(number)

    const cards: ScriptVideoCard[] = Array.isArray(ep.cards) ? ep.cards : []
    const segments: DramaPackSegment[] = cards
      .filter(card => typeof card?.prompt === 'string' && card.prompt.trim().length > 0)
      .map((card, cardIdx) => {
        const shotIndexById = new Map((card.shots || []).map((shot, idx) => [shot.id, idx]))
        const assetOverrides = (card.assetOverrides || [])
          .flatMap(ov => {
            const shotIndex = shotIndexById.get(ov.shotId)
            const assetName = assetIdToName.get(ov.assetId)
            if (shotIndex === undefined || !assetName) return []
            return [{
              shotIndex,
              assetName,
              ...(ov.usage && { usage: ov.usage }),
              scope: ov.scope,
            }]
          })
        const { referenceVideos, edit } = serializePackVideos(card, videos)
        const finalPromptEdit = serializeCardFinalPromptEdit(edit, assetIdToName)
        const duration = typeof card.duration === 'number' && Number.isFinite(card.duration) && card.duration > 0
          ? Math.min(30, card.duration)
          : 15
        const assetNames = mapIdsToNames(card.assetIds)
        const manualAssetNames = mapIdsToNames(card.manualAssetIds)
        const manualReferenceAssetNames = mapIdsToNames(card.manualReferenceAssetIds)
        const excludedAssetNames = mapIdsToNames(card.excludedAssetIds)

        return {
          title: String(card.title || `分镜${cardIdx + 1}`).trim(),
          duration,
          ...(card.summary?.trim() && { summary: card.summary.trim() }),
          ...(card.combat && { combat: true }),
          ...(assetNames && { assetNames }),
          ...(manualAssetNames && { manualAssetNames }),
          ...(manualReferenceAssetNames && { manualReferenceAssetNames }),
          ...(excludedAssetNames && { excludedAssetNames }),
          ...(referenceVideos.length && { referenceVideos }),
          ...(card.excludeBlackVideoReference && { excludeBlackVideoReference: true }),
          ...(card.manuallyAdded && { manuallyAdded: true }),
          ...(card.preservePromptFormat !== true && { preservePromptFormat: false }),
          ...(card.promptNeedsSync && { promptNeedsSync: true }),
          ...(card.storyboardTemplateId && { storyboardTemplateId: card.storyboardTemplateId }),
          ...(assetOverrides.length > 0 && { assetOverrides }),
          ...(finalPromptEdit && { finalPromptEdit }),
          prompt: card.prompt.trim(),
        }
      })
    segmentCount += segments.length

    const epAssetIds = collectPackExportEpisodeAssetIds(ep, number, targetAssets)
    const epAssetNames = mapIdsToNames(epAssetIds)
    const script = String(ep.confirmedScript || ep.script || '').trim()
    const complete = scriptVideoEpisodeAssetsReady(ep) && ep.assetSourceDigest === episodeAssetSourceDigest(script)
      && epAssetNames?.length === epAssetIds.length
    const epStylePreset = ep.production?.stylePreset
    return {
      number,
      title: String(ep.title || `第 ${number} 集`).trim(),
      script,
      // Old script-only projects can have a complete structured manifest but no stored status.
      ...(complete ? { assetSourceDigest: ep.assetSourceDigest }
        : segments.length || ep.assetSourceDigest || ep.assetExtractionReady === false ? { assetSourceDigest: null } : {}),
      ...(typeof ep.storyboardMode === 'string' && ep.storyboardMode.trim() && { storyboardMode: ep.storyboardMode.trim() }),
      ...(epStylePreset && { stylePreset: { id: epStylePreset.id, name: epStylePreset.name, prefix: epStylePreset.prefix } }),
      ...(epAssetNames && { assetNames: epAssetNames }),
      segments,
    }
  })

  const projectStyle = project.settings?.stylePreset
  const pack: DramaPack = {
    schema: 'drama-pack-v1',
    project: {
      ...(project.title?.trim() && { title: project.title.trim() }),
      ...(projectStyle && { stylePreset: { id: projectStyle.id, name: projectStyle.name, prefix: projectStyle.prefix } }),
    },
    assets: packAssets,
    episodes: packEpisodes,
  }

  const baseName = safeFileSegment(project.title, 'drama-pack')
  const epSuffix = packEpisodes.length === 1 ? `-E${String(packEpisodes[0]!.number).padStart(2, '0')}` : ''
  const ext = format === 'zip' ? 'zip' : 'json'
  const filename = `${baseName}${epSuffix}-drama-pack.${ext}`
  const fallbackFilename = `drama-pack.${ext}`

  return {
    pack,
    format,
    mediaFiles,
    filename,
    fallbackFilename,
    stats: {
      assetCount: packAssets.length,
      episodeCount: packEpisodes.length,
      segmentCount,
      imageCount,
      audioCount,
      videoCount: videos.size,
    },
  }
}

export async function buildDramaPackDownloadResponse(exported: BuiltDramaPackExport): Promise<Response> {
  const encoded = encodeURIComponent(exported.filename)
    .replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  const commonHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${exported.fallbackFilename}"; filename*=UTF-8''${encoded}`,
    'X-Drama-Pack-Assets': String(exported.stats.assetCount),
    'X-Drama-Pack-Episodes': String(exported.stats.episodeCount),
    'X-Drama-Pack-Segments': String(exported.stats.segmentCount),
    'X-Drama-Pack-Media': String(exported.mediaFiles.length),
  }
  const jsonBuffer = Buffer.from(JSON.stringify(exported.pack, null, 2), 'utf8')

  if (exported.format === 'json') {
    return new Response(jsonBuffer, {
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(jsonBuffer.byteLength),
      },
    })
  }

  const zip = new ZipFile()
  const output = zip.outputStream as Readable
  let active: ReadStream | undefined
  output.once('close', () => active?.destroy())
  zip.on('error', (error: Error) => output.destroy(error))
  const stream = Readable.toWeb(output, {
    strategy: { highWaterMark: 128 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
  })
  zip.addBuffer(jsonBuffer, 'drama-pack.json', { compress: true })
  for (const media of exported.mediaFiles) {
    zip.addReadStreamLazy(
      media.zipPath,
      { size: media.stat.size, mtime: media.stat.mtime, compress: false },
      ready => {
        if (output.destroyed) return
        const input = createReadStream(media.input)
        active = input
        input.once('error', error => output.destroy(error))
        ready(null, input)
      },
    )
  }
  const size = await new Promise<number>(resolve => zip.end(undefined, (total = -1) => resolve(total)))
  return new Response(stream as ReadableStream<Uint8Array>, {
    headers: {
      ...commonHeaders,
      'Content-Type': 'application/zip',
      ...(size >= 0 && { 'Content-Length': String(size) }),
    },
  })
}
