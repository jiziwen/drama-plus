import path from 'node:path'
import yauzl from 'yauzl'
import { z } from 'zod'
import { ScriptVideoStoreError } from './script-video-store.js'
import { scriptVideoVoiceProfileSchema } from './script-video-project-voices.js'
import { isScriptVideoVoiceAssetKind } from './script-video-voice-profile.js'
import { isPackVideo, MAX_PACK_VIDEO_BYTES, packReferenceVideosSchema, validatePackVideos } from './script-video-pack-videos.js'

const MAX_ZIP_ENTRIES = 500
const MAX_ZIP_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
const MAX_SINGLE_MEDIA_BYTES = 25 * 1024 * 1024
// 制作包清单包含整部剧的剧本和分镜，按独立 JSON 上传上限校验。
export const MAX_PACK_UPLOAD_BYTES = 128 * 1024 * 1024
const MAX_PACK_ASSETS = 10_000
const MAX_PACK_EPISODES = 2_000
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'])
export const PACK_AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
}

export const packStylePresetObjectSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  prefix: z.string().max(16000),
})

const packVoiceDescriptionSchema = z.union([
  z.string().trim().min(1).max(500),
  z.object({
    text: z.string().trim().min(1).max(500),
    sourceLabel: z.string().trim().min(1).max(120).optional(),
  }),
])

const packConfirmedVoiceAgeSchema = z.enum(['child', 'teen', 'adult', 'older_adult'])

const packAssetSchema = z.object({
  episodeNumbers: z.array(z.number().int().min(1).max(10000)).max(2000).optional(),
  name: z.string().trim().min(1, '资产名称不能为空').max(120),
  kind: z.enum(['character', 'scene', 'prop', 'creature', 'audio']),
  isCrowd: z.boolean().optional(),
  assetIdentity: z.string().trim().min(1).max(180).optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  imagePrompt: z.string().trim().max(16000).optional(),
  imageFile: z.string().trim().min(1).max(500).optional(),
  baseAssetName: z.string().trim().min(1).max(180).optional(),
  voiceDescription: packVoiceDescriptionSchema.optional(),
  voiceMode: z.enum(['reference', 'model']).optional(),
  voiceProfile: scriptVideoVoiceProfileSchema.optional(),
  confirmedVoiceAge: packConfirmedVoiceAgeSchema.optional(),
  audioFile: z.string().trim().min(1).max(500).optional(),
  audioName: z.string().trim().min(1).max(200).optional(),
  audioDuration: z.number().positive().max(3600).optional(),
})

const packAssetOverrideSchema = z.object({
  shotIndex: z.number().int().min(0).max(200),
  assetName: z.string().trim().min(1).max(180),
  usage: z.enum(['visual', 'speaker', 'audio']).optional(),
  scope: z.enum(['shot', 'until-change']),
})

const packFinalPromptReferenceSchema = z.object({
  tag: z.string().trim().min(1).max(512),
  kind: z.enum(['image', 'audio', 'video', 'continuation', 'lighting']),
  assetName: z.string().trim().min(1).max(180).optional(),
  key: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(512),
  named: z.literal(true).optional(),
})

const packFinalPromptEditSchema = z.object({
  text: z.string().max(50_000),
  references: z.array(packFinalPromptReferenceSchema).max(500),
  promptMode: z.enum(['reference-guide', 'inline']).optional(),
  bodyOnly: z.literal(true).optional(),
})

const packSegmentSchema = z.object({
  title: z.string().trim().min(1, '片段标题不能为空').max(180),
  duration: z.number().positive('片段时长须为 0–30 秒').max(30, '片段时长不能超过 30 秒'),
  summary: z.string().trim().max(1000).optional(),
  combat: z.boolean().optional(),
  assetNames: z.array(z.string().trim().min(1).max(180)).max(80).optional(),
  manualAssetNames: z.array(z.string().trim().min(1).max(180)).max(80).optional(),
  manualReferenceAssetNames: z.array(z.string().trim().min(1).max(180)).max(80).optional(),
  excludedAssetNames: z.array(z.string().trim().min(1).max(180)).max(80).optional(),
  referenceVideos: packReferenceVideosSchema.optional(),
  excludeBlackVideoReference: z.boolean().optional(),
  manuallyAdded: z.boolean().optional(),
  preservePromptFormat: z.boolean().optional(),
  promptNeedsSync: z.boolean().optional(),
  storyboardTemplateId: z.string().trim().min(1).max(120).optional(),
  assetOverrides: z.array(packAssetOverrideSchema).max(200).optional(),
  finalPromptEdit: packFinalPromptEditSchema.optional(),
  prompt: z.string().trim().min(1, '片段分镜提示词不能为空').max(20000),
})

const packEpisodeSchema = z.object({
  number: z.number().int().min(1, '集号必须为正整数').max(10000),
  title: z.string().trim().min(1, '分集标题不能为空').max(180),
  script: z.string().max(200000),
  // Missing on legacy packs. Null explicitly records a pending extraction.
  assetSourceDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  storyboardMode: z.string().trim().min(1).max(120).optional(),
  stylePreset: z.union([z.string().trim().min(1).max(120), packStylePresetObjectSchema]).optional(),
  assetNames: z.array(z.string().trim().min(1).max(180)).max(200).optional(),
  segments: z.array(packSegmentSchema).max(200),
})

export const dramaPackSchema = z.object({
  schema: z.literal('drama-pack-v1'),
  assetTransfer: z.object({
    ready: z.array(z.object({
      number: z.number().int().min(1).max(10000),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      members: z.array(z.string().length(64)).max(1000),
    })).max(2000),
  }).optional(),
  project: z.object({
    title: z.string().trim().min(1).max(180).optional(),
    stylePreset: z.union([z.string().trim().min(1).max(120), packStylePresetObjectSchema]).optional(),
  }).optional(),
  assets: z.array(packAssetSchema).max(MAX_PACK_ASSETS, '制作包资产不能超过 10000 项'),
  episodes: z.array(packEpisodeSchema).max(MAX_PACK_EPISODES, '制作包分集不能超过 2000 集'),
}).refine(
  data => data.assets.length > 0 || data.episodes.length > 0,
  { message: '制作包至少需要包含 1 项资产或 1 个分集' },
)

export type DramaPack = z.infer<typeof dramaPackSchema>
export type DramaPackAsset = z.infer<typeof packAssetSchema>
export type DramaPackEpisode = z.infer<typeof packEpisodeSchema>
export type DramaPackSegment = z.infer<typeof packSegmentSchema>
export type DramaPackConflictPolicy = 'update' | 'skip'

export type ParsedDramaPack = {
  pack: DramaPack
  mediaFiles: Map<string, { data: Buffer; fileName: string }>
}

export const normalizePackKey = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '')

export function normalizeZipPath(raw: string): string {
  const cleaned = raw.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/^\/+/u, '')
  if (!cleaned || cleaned.split('/').some(seg => seg === '..' || seg === '.')) {
    throw new ScriptVideoStoreError(`制作包文件路径不安全：${raw}`, 400, 'INVALID_PACK')
  }
  return cleaned
}

export function validateDramaPackSemantics(parsed: ParsedDramaPack): string[] {
  const warnings: string[] = []
  const seenNames = new Set<string>()
  for (const asset of parsed.pack.assets) {
    const nameKey = `${asset.kind}:${normalizePackKey(asset.name)}`
    if (seenNames.has(nameKey)) {
      throw new ScriptVideoStoreError(`制作包内存在重名资产「${asset.name}」，请改用唯一名称`, 400, 'INVALID_PACK')
    }
    seenNames.add(nameKey)
    if (asset.imageFile) {
      if (asset.kind === 'audio') {
        throw new ScriptVideoStoreError(`音频资产「${asset.name}」不支持 imageFile`, 400, 'INVALID_PACK')
      }
      const normalized = normalizeZipPath(asset.imageFile)
      const ext = path.extname(normalized).toLowerCase()
      if (!IMAGE_EXTS.has(ext)) {
        throw new ScriptVideoStoreError(`资产「${asset.name}」的随包图片仅支持 PNG/JPG/WebP`, 400, 'INVALID_PACK')
      }
      if (!parsed.mediaFiles.has(normalized)) {
        throw new ScriptVideoStoreError(`制作包缺少资产「${asset.name}」声明的图片文件：${asset.imageFile}`, 400, 'INVALID_PACK')
      }
    }
    if (asset.audioFile) {
      if (asset.kind !== 'audio' && !isScriptVideoVoiceAssetKind(asset.kind)) {
        throw new ScriptVideoStoreError(`仅角色、生物或独立音频资产支持随包音频：「${asset.name}」`, 400, 'INVALID_PACK')
      }
      const normalized = normalizeZipPath(asset.audioFile)
      const ext = path.extname(normalized).toLowerCase()
      if (!AUDIO_EXTS.has(ext)) {
        throw new ScriptVideoStoreError(`资产「${asset.name}」的随包音频格式不支持（支持 MP3/WAV/M4A/AAC/OGG/FLAC）`, 400, 'INVALID_PACK')
      }
      if (!parsed.mediaFiles.has(normalized)) {
        throw new ScriptVideoStoreError(`制作包缺少资产「${asset.name}」声明的音频文件：${asset.audioFile}`, 400, 'INVALID_PACK')
      }
    }
  }

  const seenEpisodes = new Set<number>()
  for (const ep of parsed.pack.episodes) {
    if (seenEpisodes.has(ep.number)) {
      throw new ScriptVideoStoreError(`制作包内存在重复集号：第 ${ep.number} 集`, 400, 'INVALID_PACK')
    }
    seenEpisodes.add(ep.number)
    for (const seg of ep.segments) {
      validatePackVideos(seg, parsed.mediaFiles)
      const declared = /总时长[：:]\s*(\d+(?:\.\d+)?)\s*[秒s]/u.exec(seg.prompt)
      if (declared && Math.abs(Number(declared[1]) - seg.duration) > 0.01) {
        warnings.push(`第${ep.number}集「${seg.title}」正文声明总时长（${declared[1]}秒）与卡片时长（${seg.duration}秒）不一致`)
      }
    }
  }
  return warnings
}

function parseRawPackJson(rawText: string, mediaFiles: Map<string, { data: Buffer; fileName: string }>): ParsedDramaPack {
  let rawJson: unknown
  try {
    rawJson = JSON.parse(rawText)
  } catch {
    throw new ScriptVideoStoreError('制作包 JSON 解析失败，请检查文件格式', 400, 'INVALID_PACK')
  }
  const result = dramaPackSchema.safeParse(rawJson)
  if (!result.success) {
    const first = result.error.issues[0]
    const loc = first?.path?.length ? `${first.path.join('.')}: ` : ''
    throw new ScriptVideoStoreError(`制作包格式无效（${loc}${first?.message || '字段不完整'}）`, 400, 'INVALID_PACK')
  }
  const parsed: ParsedDramaPack = { pack: result.data, mediaFiles }
  validateDramaPackSemantics(parsed)
  return parsed
}

function isPackManifest(key: string) {
  return key.includes('/') ? path.posix.basename(key).toLowerCase() === 'drama-pack.json' : key.toLowerCase().endsWith('.json')
}

function readZipEntries(buffer: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        reject(new ScriptVideoStoreError('ZIP 制作包损坏或无法读取', 400, 'INVALID_PACK'))
        return
      }
      const files = new Map<string, Buffer>()
      let entryCount = 0
      let totalBytes = 0
      let failed = false

      const fail = (err: unknown) => {
        if (failed) return
        failed = true
        try { zipfile.close() } catch { /* ignore */ }
        reject(err)
      }

      zipfile.on('error', err => fail(new ScriptVideoStoreError(`ZIP 解析失败：${err.message}`, 400, 'INVALID_PACK')))
      zipfile.on('end', () => { if (!failed) resolve(files) })
      zipfile.on('entry', (entry) => {
        if (failed) return
        if (/\/$/u.test(entry.fileName) || entry.fileName.startsWith('__MACOSX/')) {
          zipfile.readEntry()
          return
        }
        entryCount++
        if (entryCount > MAX_ZIP_ENTRIES) {
          fail(new ScriptVideoStoreError('ZIP 制作包文件数量超过上限（500）', 400, 'INVALID_PACK'))
          return
        }
        let normalized: string
        try {
          normalized = normalizeZipPath(entry.fileName)
        } catch (err) {
          fail(err)
          return
        }
        const manifest = isPackManifest(normalized)
        const limit = manifest ? MAX_PACK_UPLOAD_BYTES : isPackVideo(normalized) ? MAX_PACK_VIDEO_BYTES : MAX_SINGLE_MEDIA_BYTES
        const checkSize = (size: number) => {
          if (size > limit) {
            fail(new ScriptVideoStoreError(
              `ZIP 内${manifest ? '清单' : '文件'}「${normalized}」解压后超过 ${limit / 1024 / 1024} MB 限制`, 400, 'INVALID_PACK'))
            return false
          }
          if (totalBytes + size > MAX_ZIP_UNCOMPRESSED_BYTES) {
            fail(new ScriptVideoStoreError('ZIP 制作包解压后总体积超过 200 MB 限制', 400, 'INVALID_PACK'))
            return false
          }
          return true
        }
        if (!checkSize(entry.uncompressedSize)) return
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            fail(new ScriptVideoStoreError(`无法读取 ZIP 内文件：${normalized}`, 400, 'INVALID_PACK'))
            return
          }
          const chunks: Buffer[] = []
          let entryBytes = 0
          stream.on('data', (chunk: Buffer) => {
            entryBytes += chunk.length
            if (!checkSize(entryBytes)) {
              stream.destroy()
              return
            }
            chunks.push(chunk)
          })
          stream.on('error', err => fail(new ScriptVideoStoreError(`读取 ZIP 文件出错：${err.message}`, 400, 'INVALID_PACK')))
          stream.on('end', () => {
            if (failed) return
            totalBytes += entryBytes
            files.set(normalized, Buffer.concat(chunks))
            zipfile.readEntry()
          })
        })
      })
      zipfile.readEntry()
    })
  })
}

export async function parseDramaPackUpload(buffer: Buffer, fileName: string): Promise<ParsedDramaPack> {
  const ext = path.extname(fileName || '').toLowerCase()
  const isZip = ext === '.zip' || (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04)
  if (!isZip) {
    return parseRawPackJson(buffer.toString('utf8'), new Map())
  }
  const entries = await readZipEntries(buffer)
  const jsonKey = entries.has('drama-pack.json')
    ? 'drama-pack.json'
    : [...entries.keys()].find(key => !key.includes('/') && isPackManifest(key))
      ?? [...entries.keys()].find(isPackManifest)
  if (!jsonKey) {
    throw new ScriptVideoStoreError('ZIP 制作包内未找到 drama-pack.json', 400, 'INVALID_PACK')
  }
  const prefix = jsonKey.includes('/') ? jsonKey.slice(0, jsonKey.lastIndexOf('/') + 1) : ''
  const mediaFiles = new Map<string, { data: Buffer; fileName: string }>()
  for (const [key, data] of entries) {
    if (key === jsonKey) continue
    const relative = prefix && key.startsWith(prefix) ? key.slice(prefix.length) : key
    mediaFiles.set(relative, { data, fileName: path.basename(relative) })
  }
  return parseRawPackJson(entries.get(jsonKey)!.toString('utf8'), mediaFiles)
}

export function parseDramaPackJsonInput(raw: unknown): ParsedDramaPack {
  const result = dramaPackSchema.safeParse(raw)
  if (!result.success) {
    const first = result.error.issues[0]
    const loc = first?.path?.length ? `${first.path.join('.')}: ` : ''
    throw new ScriptVideoStoreError(`制作包格式无效（${loc}${first?.message || '字段不完整'}）`, 400, 'INVALID_PACK')
  }
  const parsed: ParsedDramaPack = { pack: result.data, mediaFiles: new Map() }
  validateDramaPackSemantics(parsed)
  return parsed
}
