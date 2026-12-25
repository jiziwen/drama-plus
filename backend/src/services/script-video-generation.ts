import { isSeedance25Model, seedanceModelLimits } from './seedance-models.js'
import { AICOST_VIDEO_RATIOS, aicostVideoModelCapabilities, isAicostMiniMaxH3Model } from './aicost-video-models.js'
import { prepareSeedanceReferenceImage } from './seedance-reference-media.js'
import { fitReferenceVoicesToDurationLimit, type CheckedVoiceAudioRef } from './script-video-voice-trim.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getAbsolutePath } from '../utils/storage.js'
import { STORAGE_ROOT } from '../utils/paths.js'
import { scheduleRetiredUploadCleanup } from './script-video-media-retention.js'
import { canRecoverOriginalVideoTask, generateVideo, resumeRecoverableVideoTask, validateVideoSubmissionRequest, VIDEO_REQUEST_NOT_SENT_MESSAGE, type VideoSubmissionControl } from './generation.js'
import { publicMediaBaseUrl } from './public-media.js'
import { ffmpeg } from '../utils/ffmpeg.js'
import { isPreTlsConnectionReset } from '../utils/network-error.js'
import { extractVideoTailFrame } from '../utils/video-poster.js'
import { extractVideoReferenceFrame } from '../utils/video-reference-frame.js'
import type { TailShotRange } from '../utils/video-tail-frame.js'
import { resolveMediaConfig } from './media-selection.js'
import { getBlackVideoOver10sEnabled, getVideoPromptMode } from './app-settings.js'
import {
  SCRIPT_VIDEO_BLACK_REFERENCE_KEY,
  SCRIPT_VIDEO_BLACK_REFERENCE_MISSING_PUBLIC_BASE_WARNING,
  SCRIPT_VIDEO_BLACK_REFERENCE_NAME,
  SCRIPT_VIDEO_BLACK_REFERENCE_URL,
  shouldAttachScriptVideoBlackReference,
} from './script-video-black-reference.js'
import { prepareScriptVideoReferenceVideos } from './script-video-reference-video-files.js'
import type { ScriptVideoPromptMode } from './video-prompt-mode.js'
import { resolveScriptVideoCardDuration, scriptVideoCapabilities, scriptVideoDurationOverride, scriptVideoModelDuration, type ScriptVideoCapabilities } from './script-video-capabilities.js'
import { buildScriptVideoDelivery, scriptVideoDeliveryTags, type ScriptVideoContinuation, type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard, type ScriptVideoDeliveryOptions, type ScriptVideoLightingRange } from './script-video-delivery.js'
import { scriptVideoCultivationFinalShot } from './script-video-cultivation.js'
import { safeTaskError } from './video-download.js'
import { aicostVideoSubmissionRejection } from './adapters/aicost-video.js'
import { aliyunWanVideoPrompt } from './adapters/aliyun-wan-video.js'
import { hasScriptVideoPromptBody, splitScriptVideoPromptStyle, type ScriptVideoStylePreset } from './script-video-style.js'
import { splitScriptVideoDeliveryPrefix } from './script-video-final-prompt-edit.js'
import { manualScriptVideoLightingRanges, sceneGradedStyle } from './script-video-lighting-delivery.js'
import { JimengCliError } from './jimeng-cli.js'
import { LibTVCliError } from './libtv-cli.js'
import { UpdreamCliError } from './updream-cli.js'
import { formatUpdreamReferenceTags, updreamVideoModel } from './updream-video-models.js'
import { formatJimengScriptPrompt } from './jimeng-reference-labels.js'
import { LIBTV_VIDEO_RATIOS, libtvVideoModel } from './libtv-video-models.js'
import { scriptVideoAssetBindingIssues } from './script-video-asset-bindings.js'
import { scriptVideoModelResolutions } from './script-video-resolution.js'

type Asset = ScriptVideoDeliveryAsset
export type ScriptVideoContinuationSource = {
  previousCardId: string
  sourceEpisodeId?: string
  previousTaskId?: number
  videoUrl: string
  shotStartSeconds?: number
  shotEndSeconds?: number
  manualSeconds?: number
}

export interface ScriptVideoGenerationInput {
  projectId: string
  episodeId: string
  episodeNumber?: number
  card: ScriptVideoDeliveryCard & { id: string; title?: string }
  cast?: { name: string }[]
  assets: Asset[]
  episodeAssetIds?: readonly string[]
  configId: number
  model: string
  aspectRatio: string
  resolution: string
  duration?: number
  promptMode?: ScriptVideoPromptMode
  stylePreset?: ScriptVideoStylePreset
  continuationSource?: ScriptVideoContinuationSource
  lightingRanges?: readonly ScriptVideoLightingRange[]
  allowMissingReferences?: boolean
  allowJimeng?: boolean
  jimengDraftOnly?: boolean
  allowLibTV?: boolean
  allowUpdream?: boolean
  videoCliAccountId?: string
  sameSceneTailBlocking?: boolean
}

export class ScriptVideoGenerationValidationError extends Error {
  readonly code = 'VALIDATION'
  constructor(message: string) {
    super(message)
    this.name = 'ScriptVideoGenerationValidationError'
  }
}

export function scriptVideoMissingVoicesMessage(speakers: readonly string[]) {
  return `请为${speakers.map(name => `「${name}」`).join('、')}上传角色参考音频，或在「项目资产」允许模型配音`
}

async function checkedImageSource(asset: Pick<Asset, 'name' | 'image'>, provider: string): Promise<string> {
  if (typeof asset.image !== 'string' || !asset.image.startsWith('/static/') ||
      /[?#%\\\0]/u.test(asset.image) || asset.image.split('/').some(part => part === '.' || part === '..')) {
    throw new Error(`@${asset.name} 需要已上传到本项目的参考图`)
  }
  const ext = path.extname(asset.image).toLowerCase()
  const allowed = provider === 'comfyui' ? ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'] : ['.png', '.jpg', '.jpeg', '.webp']
  if (!allowed.includes(ext)) throw new Error(`@${asset.name} 的图片格式不受所选视频服务支持，请上传 PNG、JPG 或 WebP`)
  let local: string
  try {
    local = await fs.realpath(getAbsolutePath(asset.image.slice(1)))
    const root = await fs.realpath(STORAGE_ROOT)
    if (!local.startsWith(root + path.sep)) throw new Error()
    const stat = await fs.stat(local)
    if (!stat.isFile() || stat.size <= 0) throw new Error()
  } catch {
    throw new Error(`@${asset.name} 的图片不存在或无法读取，请重新上传`)
  }
  return local
}

async function checkedReference(asset: Pick<Asset, 'name' | 'image'>, provider: string, model: string, resolution: string): Promise<string> {
  const local = await checkedImageSource(asset, provider)
  if (provider === 'volcengine' && isSeedance25Model(model)) {
    try { return await prepareSeedanceReferenceImage(local, asset.image, resolution) }
    catch (err) { throw new Error(`@${asset.name} 的参考图处理失败：${(err as Error).message}`) }
  }
  return asset.image
}

/** ZIP packaging uses the same source image, decoder and target size as a local
 * Seedance submission. Only decode distinct files in the selected segments. */
export async function prepareScriptVideoArchiveImages<Card extends ScriptVideoDeliveryCard>(
  cards: Card[], assets: Asset[], options: ScriptVideoDeliveryOptions, resolution: string | ((card: Card) => string),
): Promise<Record<string, string>> {
  const model = options.model || 'doubao-seedance-2-5-260628'
  const sizes = scriptVideoModelResolutions('volcengine', model).map(size => size.toLowerCase())
  const selected = new Map<string, { asset: Asset; size: string }>()
  const deliveryOptions = { ...options, promptMode: options.promptMode ?? getVideoPromptMode() }
  for (const card of cards) {
    const size = (typeof resolution === 'function' ? resolution(card) : resolution).toLowerCase()
    const { images } = buildScriptVideoDelivery(card, assets, deliveryOptions)
    for (const asset of images) {
      const previous = selected.get(asset.image)
      // The archive stores one file per image, so retain enough detail for the largest render using it.
      if (!previous || sizes.indexOf(size) > sizes.indexOf(previous.size)) selected.set(asset.image, { asset, size })
    }
  }
  const urls = Object.create(null) as Record<string, string>
  // Decode serially so a large episode doesn't expand all of its full-size images at once.
  for (const { asset, size } of selected.values()) {
    urls[asset.image] = await checkedReference(asset, 'volcengine', model, size)
  }
  return urls
}

async function checkedVoiceSource(asset: Asset) {
  const voice = asset.voiceAudio
  if (!voice || typeof voice.url !== 'string' || !/^\/static\/uploads\/[a-z0-9_-]+\.(?:mp3|wav)$/iu.test(voice.url)) throw new Error(`@${asset.name} 的声音参考须是已上传的 MP3 或 WAV`)
  const ext = path.extname(voice.url).toLowerCase()
  let local: string
  try {
    const root = await fs.realpath(path.join(STORAGE_ROOT, 'uploads'))
    local = await fs.realpath(getAbsolutePath(voice.url.slice(1)))
    if (!local.startsWith(root + path.sep)) throw new Error()
    const stat = await fs.stat(local)
    if (!stat.isFile() || stat.size <= 0 || stat.size > 15 * 1024 * 1024) throw new Error()
  } catch { throw new Error(`@${asset.name} 的声音文件不存在、超出 15MB 或无法读取`) }
  return { local, ext, voice }
}

async function checkedVoiceAudio(asset: Asset): Promise<CheckedVoiceAudioRef> {
  const { local, ext, voice } = await checkedVoiceSource(asset)
  const metadata = await new Promise<any>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('声音文件检测超时')), 10_000)
    ffmpeg.ffprobe(local, (error, result) => {
      clearTimeout(timeout)
      if (error) reject(new Error(`@${asset.name} 的声音文件无法解析，请上传有效 MP3 或 WAV`))
      else resolve(result)
    })
  })
  const formats = String(metadata?.format?.format_name || '').split(',')
  const audio = metadata?.streams?.find((stream: any) => stream.codec_type === 'audio')
  if (!audio || !formats.includes(ext.slice(1))) throw new Error(`@${asset.name} 的文件内容与音频格式不符`)
  const duration = Number(metadata.format?.duration || audio.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`@${asset.name} 的声音文件时长不可读取`)
  return { url: voice.url, local, ext, duration, name: asset.name }
}

export function scriptVideoOpeningImage(source: ScriptVideoContinuationSource) {
  if (source.manualSeconds !== undefined) return extractVideoReferenceFrame(source.videoUrl, source.manualSeconds)
  const { shotStartSeconds, shotEndSeconds } = source
  return extractVideoTailFrame(source.videoUrl, shotStartSeconds === undefined || shotEndSeconds === undefined
    ? undefined : { shotStartSeconds, shotEndSeconds })
}

async function prepareOpeningFrame(
  source: ScriptVideoContinuationSource,
  provider: string,
  model: string,
  hasReferences: boolean,
): Promise<ScriptVideoContinuation> {
  const imageUrl = await scriptVideoOpeningImage(source)
  if (!imageUrl && source.manualSeconds !== undefined) throw new Error('手选尾帧不可用，请重新选帧或移除该参考。')
  if (!imageUrl) throw new Error('上一段末镜没有找到稳定的续接画面，请检查上一段视频后再试')
  const supportsFirstFrame = ['volcengine', 'minimax', 'aliyun', 'updream'].includes(provider) ||
    provider === 'aicost' && isAicostMiniMaxH3Model(model)
  return {
    previousCardId: source.previousCardId, previousVideoUrl: source.videoUrl,
    ...(source.sourceEpisodeId && { previousEpisodeId: source.sourceEpisodeId }),
    ...(source.manualSeconds !== undefined && { manualSeconds: source.manualSeconds }),
    ...(source.previousTaskId && { previousTaskId: source.previousTaskId }), imageUrl,
    mode: supportsFirstFrame && !hasReferences ? 'first-frame' : 'reference',
  }
}

type PreviewCard = ScriptVideoDeliveryCard & { id: string }
type PreviewOptions = Omit<ScriptVideoDeliveryOptions, 'continuation' | 'provider'> & { configId?: number }

export async function prepareScriptVideoDeliveryReferences(
  inputs: readonly { card: PreviewCard; source?: ScriptVideoContinuationSource }[],
  assets: Asset[], options: PreviewOptions,
  lightingRangesByCard: Readonly<Record<string, readonly ScriptVideoLightingRange[]>> = {},
) {
  const continuations: Record<string, ScriptVideoContinuation> = Object.create(null)
  const lightingRanges: Record<string, ScriptVideoLightingRange[]> = Object.create(null)
  const selected = inputs.filter(({ card, source }) => source || (lightingRangesByCard[card.id] ?? options.lightingRanges)?.length)
  if (!selected.length) return { continuations, lightingRanges }
  const config = options.configId !== undefined ? await resolveMediaConfig('video', options) : undefined
  const provider = config?.provider, model = config?.model
  const promptMode = options.promptMode ?? getVideoPromptMode()
  const referenceLimits = config ? scriptVideoCapabilities(config.provider, config.model, config.comfyui) ?? undefined : undefined
  for (const { card, source } of selected) {
    const deliveryOptions = { ...options, provider, model, referenceLimits, promptMode,
      lightingRanges: lightingRangesByCard[card.id] ?? options.lightingRanges }
    const { delivery, continuation } = await prepareCardDelivery(card, assets, deliveryOptions, source)
    if (continuation) continuations[card.id] = continuation
    if (delivery.lightingRanges.length) lightingRanges[card.id] = delivery.lightingRanges
  }
  return { continuations, lightingRanges }
}

export async function prepareScriptVideoContinuations(
  inputs: readonly { card: PreviewCard; source: ScriptVideoContinuationSource }[], assets: Asset[], options: PreviewOptions,
  lightingRangesByCard: Readonly<Record<string, readonly ScriptVideoLightingRange[]>> = {},
) {
  return (await prepareScriptVideoDeliveryReferences(inputs, assets, options, lightingRangesByCard)).continuations
}

async function prepareCardDelivery(
  card: ScriptVideoDeliveryCard, assets: Asset[], options: ScriptVideoDeliveryOptions & {
    requireVoices?: boolean
  },
  source?: ScriptVideoContinuationSource,
  baseline = buildScriptVideoDelivery(card, assets, options),
) {
  if (options.requireVoices && baseline.missingVoices.length) throw new Error(scriptVideoMissingVoicesMessage(baseline.missingVoices))
  // Automatic light references are optional. A manual light needs a mode
  // that can send the selected image alongside the opening frame.
  const manualLights = manualScriptVideoLightingRanges(options.lightingRanges, card.referenceFrameSettings)
  const continuation = source && await prepareOpeningFrame(source, options.provider || '', options.model || '',
    !!(baseline.images.length || baseline.videos.length || baseline.voices.length || manualLights.length)).catch(error => {
    if (!options.preview) throw error
    baseline.warnings = [...(baseline.warnings ?? []), safeTaskError(error)]
    return undefined
  })
  const delivery = continuation ? buildScriptVideoDelivery(card, assets, { ...options, continuation }) : baseline
  const missing = manualLights.filter(light => !delivery.lightingRanges.some(range =>
    range.frameId === light.frameId && range.startShot === light.startShot && range.imageUrl === light.imageUrl))
  if (missing.length) {
    const shots = missing.map(range => range.frameId ? range.sceneName : '镜头' + range.startShot).join('、')
    const message = '当前模型的参考图配额无法容纳' + (missing.some(range => range.frameId) ? '连续性参考帧' : '手选光线参考图') + '（' + shots + '），请减少参考图或更换模型。'
    if (!options.preview) throw new Error(message)
    delivery.warnings = [...(delivery.warnings ?? []), message]
  }
  return { delivery, continuation }
}

type CardDelivery = Awaited<ReturnType<typeof prepareCardDelivery>>['delivery']
type PromptReferenceCategory = 'continuation' | 'style'
type PromptReference = { name: string; url: string; category?: PromptReferenceCategory; key?: string }

export type ScriptVideoReferenceNames = {
  images: string[]
  audios: string[]
  videos?: string[]
  imageCategories?: (PromptReferenceCategory | null)[]
  imageKeys?: (string | null)[]
  videoKeys?: (string | null)[]
  audioKeys?: (string | null)[]
}

function promptReference(url: string, name: string, category?: PromptReferenceCategory, key?: string): PromptReference {
  // Only expose application-owned media paths. Provider URLs and inline payloads are private.
  const local = /^\/?static\/[^?#%\\\0]+$/u.test(url) && !url.split('/').some(part => part === '.' || part === '..')
  return { name, url: local ? '/' + url.replace(/^\//u, '') : '', ...(category && { category }), ...(key && { key }) }
}

const tailFrameName = '上一段成片尾帧'

function lightingReferenceName(ranges: readonly ScriptVideoLightingRange[], url: string) {
  const reference = ranges.find(range => range.imageUrl === url)
  if (reference?.frameId) return reference.sceneName
  const scene = reference?.sceneName
  return scene ? `${scene}光线参考图` : '同场光线参考图'
}

function supplementaryImageReferences(delivery: CardDelivery): (PromptReference & { category: PromptReferenceCategory })[] {
  return [
    ...(delivery.openingFrame?.imageIndex
      ? [{ url: delivery.openingFrame.imageUrl, name: tailFrameName, key: 'continuation', category: 'continuation' as const }] : []),
    ...delivery.lightingImages.map(url => {
      const range = delivery.lightingRanges.find(range => range.imageUrl === url)
      return { url, name: lightingReferenceName(delivery.lightingRanges, url), category: 'style' as const,
        ...(range && { key: range.frameId ? 'frame:' + range.frameId : `lighting:${range.startShot}` }) }
    }),
  ]
}

function deliveryReferences(delivery: CardDelivery) {
  return {
    images: [
      ...delivery.images.map(asset => promptReference(asset.image, asset.name, undefined, `image:${asset.id}`)),
      ...supplementaryImageReferences(delivery).map(({ url, name, category, key }) => promptReference(url, name, category, key)),
    ],
    videos: delivery.videos.map(video => promptReference(video.url, video.name, undefined, video.key)),
    audios: delivery.voices.map(({ asset, roles }) =>
      promptReference(asset.voiceAudio!.url, roles.map(role => role.name).join('、'), undefined, `audio:${asset.id}`)),
  }
}

function formatScriptVideoPrompt(
  prompt: string, options: Pick<ScriptVideoDeliveryOptions, 'provider' | 'model'>,
  images: PromptReference[], audios: PromptReference[], firstFrameUrl?: string,
  stylePreset?: ScriptVideoStylePreset, lightingRanges: readonly ScriptVideoLightingRange[] = [],
  videos: PromptReference[] = [],
  _preservePromptFormat = false,
  editableBody?: string,
) {
  const { imageTag, videoTag, audioTag } = scriptVideoDeliveryTags(options)
  const jimeng = options.provider === 'jimeng'
  const render = options.provider === 'updream' && updreamVideoModel(options.model)
    ? formatUpdreamReferenceTags : (value: string) => value
  const jimengText = (value: string) => formatJimengScriptPrompt(value, images.length, audios.length, videos.length)
  const text = jimeng ? jimengText(prompt)
    : options.provider === 'aliyun' ? aliyunWanVideoPrompt(prompt) : prompt
  const { style, prefix } = splitScriptVideoPromptStyle(text, stylePreset, value => {
    const graded = sceneGradedStyle(value, lightingRanges)
    return options.provider === 'aliyun' ? aliyunWanVideoPrompt(graded) : graded
  })
  const deliveryPrefix = splitScriptVideoDeliveryPrefix(text, {
    stylePreset,
    transformStyle: value => {
      const graded = sceneGradedStyle(value, lightingRanges)
      return options.provider === 'aliyun' ? aliyunWanVideoPrompt(graded) : graded
    },
  })
  return {
    prompt: render(text),
    ...(editableBody !== undefined && { editableBody: jimeng && videos.length ? jimengText(editableBody) : render(editableBody) }),
    ...(deliveryPrefix.bodyStart > 0 && { bodyStart: render(text.slice(0, deliveryPrefix.bodyStart)).length }),
    ...(style && { style: { ...style, bodyStart: render(prefix).length } }),
    images: images.map((image, i) => ({ ...image, index: i + 1, tag: render(imageTag(i + 1)) })),
    ...(videos.length && {
      videos: videos.map((video, i) => {
        const index = (jimeng ? images.length : 0) + i + 1
        return { ...video, index, tag: render(videoTag(index)) }
      }),
    }),
    audios: audios.map((audio, i) => {
      const index = (jimeng ? images.length + videos.length : 0) + i + 1
      return { ...audio, index, tag: render(audioTag(index)) }
    }),
    ...(firstFrameUrl && { firstFrame: promptReference(firstFrameUrl, tailFrameName) }),
  }
}

type PromptPreviewInput = Omit<ScriptVideoGenerationInput, 'configId' | 'model' | 'resolution' | 'aspectRatio'> & {
  selection?: Pick<ScriptVideoGenerationInput, 'configId' | 'model' | 'resolution' | 'aspectRatio'>
}

function resolveGenerationDuration(input: Pick<ScriptVideoGenerationInput, 'card' | 'duration'>, limits?: ScriptVideoCapabilities) {
  const baseDuration = resolveScriptVideoCardDuration(input.card)
  const duration = input.duration === undefined ? scriptVideoModelDuration(baseDuration, limits?.wholeSeconds) : scriptVideoDurationOverride(input.duration)
  if (duration === undefined) throw new Error('生成时长须为 1–30 的整数秒')
  if (!limits) return duration
  if (duration > limits.maxDuration) {
    const guidance = input.duration === undefined ? '请调整生成时长，或在镜头切点拆分本段，再分别生成。' : '请调整生成时长。'
    throw new Error(`所选模型单次最多 ${limits.maxDuration} 秒。${guidance}`)
  }
  if (duration < limits.minDuration) {
    throw new Error(`所选模型需要 ${limits.minDuration}–${limits.maxDuration} 的${limits.wholeSeconds ? '整数秒' : '时长（秒）'}，请调整生成时长`)
  }
  return duration
}

function referenceLimitWarnings(limits: ScriptVideoCapabilities, images: number, audios: number, tail: boolean, videos = 0) {
  const messages: string[] = []
  if (limits.maxReferences !== null && images > limits.maxReferences) {
    messages.push(`所选模型最多支持 ${limits.maxReferences} 张参考图${tail ? '（含上一段尾帧）' : ''}，请调整本段资产`)
  }
  if (audios && limits.maxAudioReferences === 0) messages.push('当前视频模型或工作流不支持声音参考，请选择支持声音参考的模型')
  else if (limits.maxAudioReferences !== null && audios > limits.maxAudioReferences) messages.push(`所选模型最多支持 ${limits.maxAudioReferences} 段参考音频`)
  if (limits.maxVideoReferences != null && videos > limits.maxVideoReferences) {
    messages.push(`所选模型最多支持 ${limits.maxVideoReferences} 段参考视频`)
  }
  if (limits.maxTotalReferences !== null && images + videos + audios > limits.maxTotalReferences) {
    messages.push(`所选模型最多支持 ${limits.maxTotalReferences} 项${videos ? '参考素材' : '图片与音频参考素材'}`)
  }
  return messages
}

export async function previewScriptVideoPrompt(input: PromptPreviewInput) {
  const { card, selection, cast, stylePreset, continuationSource, lightingRanges } = input
  const config = selection && await resolveMediaConfig('video', selection)
  const limits = config && scriptVideoCapabilities(config.provider, config.model, config.comfyui)
  const duration = input.duration === undefined
    ? scriptVideoModelDuration(resolveScriptVideoCardDuration(card), limits?.wholeSeconds) || undefined
    : resolveGenerationDuration(input, limits ?? undefined)
  let hasPublicMedia = false
  try { hasPublicMedia = Boolean(publicMediaBaseUrl()) } catch { hasPublicMedia = false }
  const blackVideoDecision = shouldAttachScriptVideoBlackReference({
    enabled: getBlackVideoOver10sEnabled() && card.excludeBlackVideoReference !== true,
    provider: config?.provider,
    model: config?.model,
    duration,
    hasPublicMedia,
  })
  const options: ScriptVideoDeliveryOptions = { preview: true, provider: config?.provider, model: config?.model, cast, stylePreset, lightingRanges,
    episodeAssetIds: input.episodeAssetIds,
    promptMode: input.promptMode ?? getVideoPromptMode(),
    referenceLimits: limits ?? undefined, duration, blackVideoReference: blackVideoDecision.attach }

  let assets = input.assets
  let baseline = buildScriptVideoDelivery(card, assets, options)
  const warnings = new Set<string>()
  if (config?.provider === 'updream' && limits && duration !== undefined && duration > limits.maxDuration) {
    warnings.add(`所选模型单次最多 ${limits.maxDuration} 秒，请调整生成时长或拆分本段`)
  }
  if (blackVideoDecision.reason === 'missing-public-media') warnings.add(SCRIPT_VIDEO_BLACK_REFERENCE_MISSING_PUBLIC_BASE_WARNING)
  const invalidImages = new Set<string>(), invalidAudios = new Set<string>()
  // Check only files used by this card. Image conversion, audio decoding and
  // provider request validation are submission work and cannot gate reading.
  const [imageFiles, voiceFiles] = await Promise.all([
    Promise.allSettled(baseline.images.map(asset => checkedImageSource(asset, config?.provider || 'comfyui'))),
    Promise.allSettled(baseline.voices.map(({ asset }) => checkedVoiceSource(asset))),
  ])
  imageFiles.forEach((file, index) => {
    if (file.status === 'rejected') {
      invalidImages.add(baseline.images[index].image)
      warnings.add(safeTaskError(file.reason))
    }
  })
  voiceFiles.forEach((file, index) => {
    if (file.status === 'rejected') {
      invalidAudios.add(baseline.voices[index].asset.voiceAudio!.url)
      warnings.add(safeTaskError(file.reason))
    }
  })
  if (invalidImages.size || invalidAudios.size) {
    assets = assets.map(asset => invalidImages.has(asset.image) || invalidAudios.has(asset.voiceAudio?.url ?? '') ? {
      ...asset, ...(invalidImages.has(asset.image) && { image: '' }),
      ...(invalidAudios.has(asset.voiceAudio?.url ?? '') && { voiceAudio: undefined, voiceMode: 'reference' as const }),
    } : asset)
    baseline = buildScriptVideoDelivery(card, assets, options)
  }
  const { delivery } = await prepareCardDelivery(card, assets, options, continuationSource, baseline)
  for (const warning of delivery.warnings ?? []) warnings.add(warning)
  const { images, videos, audios } = deliveryReferences(delivery)
  await prepareScriptVideoReferenceVideos(delivery.videos, options).catch(error => warnings.add(safeTaskError(error)))
  const firstFrame = delivery.openingFrame?.mode === 'first-frame' ? delivery.openingFrame.imageUrl : undefined
  if (limits) for (const message of referenceLimitWarnings(limits, images.length, audios.length, !!delivery.openingFrame?.imageIndex, videos.length)) warnings.add(message)
  return { ...formatScriptVideoPrompt(delivery.prompt, options, images, audios, firstFrame, stylePreset, delivery.lightingRanges, videos, card.preservePromptFormat === true, delivery.editableBody),
    missingVoices: delivery.missingVoices, source: 'preview' as const, ...(warnings.size && { warnings: [...warnings] }) }
}

/** The route resolves taskId using the server-owned job in the requested project and episode. */
export function getScriptVideoSubmissionPrompt(
  taskId: number, assets: Asset[], names?: ScriptVideoReferenceNames,
  continuation?: ScriptVideoContinuation, lightingRanges: readonly ScriptVideoLightingRange[] = [],
  stylePreset?: ScriptVideoStylePreset,
  preservePromptFormat = false,
) {
  const task = db.select({ prompt: schema.sysTask.prompt, params: schema.sysTask.params,
    provider: schema.sysTask.provider, model: schema.sysTask.model })
    .from(schema.sysTask).where(and(eq(schema.sysTask.id, taskId), eq(schema.sysTask.type, 'video'),
      isNull(schema.sysTask.dramaId), isNull(schema.sysTask.storyboardId))).get()
  if (!task?.prompt || !task.params) return undefined
  let params: { referenceImageUrls?: unknown; referenceVideoUrls?: unknown; referenceAudioUrls?: unknown; firstFrameUrl?: unknown }
  try {
    params = JSON.parse(task.params)
    if (!params || typeof params !== 'object') return undefined
  } catch { return undefined }
  const stringUrls = (value: unknown) => Array.isArray(value)
    ? value.map(url => typeof url === 'string' ? url : '')
    : []
  const images = stringUrls(params.referenceImageUrls).map((url, index) => {
    const savedName = names?.images[index]
    const matchesContinuation = continuation?.imageUrl === url
    const lightingName = lightingRanges.some(range => range.imageUrl === url) ? lightingReferenceName(lightingRanges, url) : undefined
    const assetName = assets.find(asset => asset.image === url)?.name
    // Prefer recorded roles to inference. An ordinary picture can also have
    // served as a lighting reference, without occupying an extra attachment.
    const inferredCategory = matchesContinuation && continuation.mode === 'reference' ? 'continuation'
      : lightingName && !assetName && (!savedName || savedName === lightingName) ? 'style' : undefined
    const category = names?.imageCategories ? names.imageCategories[index] ?? undefined : inferredCategory
    return promptReference(url, savedName || (matchesContinuation ? tailFrameName : undefined) ||
      lightingName || assetName || `参考图 ${index + 1}`, category, names?.imageKeys?.[index] ?? undefined)
  })
  const videos = stringUrls(params.referenceVideoUrls).map((url, index) => {
    const isBlack = url === SCRIPT_VIDEO_BLACK_REFERENCE_URL || names?.videoKeys?.[index] === SCRIPT_VIDEO_BLACK_REFERENCE_KEY
    return promptReference(
      url,
      names?.videos?.[index] || (isBlack ? SCRIPT_VIDEO_BLACK_REFERENCE_NAME : `参考视频 ${index + 1}`),
      undefined,
      names?.videoKeys?.[index] ?? (isBlack ? SCRIPT_VIDEO_BLACK_REFERENCE_KEY : undefined),
    )
  })
  const audios = stringUrls(params.referenceAudioUrls).map((url, index) => promptReference(url, names?.audios[index] ||
    assets.filter(asset => asset.voiceAudio?.url === url).map(asset => asset.name).join('、') || `参考音频 ${index + 1}`,
    undefined, names?.audioKeys?.[index] ?? undefined))
  const firstFrame = typeof params.firstFrameUrl === 'string' ? params.firstFrameUrl : undefined
  return { ...formatScriptVideoPrompt(task.prompt, { provider: task.provider ?? undefined, model: task.model ?? undefined },
    images, audios, firstFrame, stylePreset, lightingRanges, videos, preservePromptFormat), missingVoices: [], source: 'submitted' as const }
}

async function prepareSubmission(input: ScriptVideoGenerationInput) {
  const { card, assets, configId, model, aspectRatio, resolution } = input
  if (!input.projectId || !input.episodeId || !card?.id || !Array.isArray(assets)) throw new Error('项目、分集或分镜无效')
  if (card.finalPromptEdit && !card.finalPromptEdit.text.trim()) throw new Error('请先输入本段视频提示词')
  if (!input.allowMissingReferences) {
    const assetIssues = scriptVideoAssetBindingIssues(card, assets)
    if (assetIssues.length) throw new Error(assetIssues.map(issue => issue.message).join('\n'))
  }
  if (!Number.isSafeInteger(configId) || configId <= 0 || typeof model !== 'string' || !model.trim()) throw new Error('请先选择已启用的视频服务与模型')
  if (card.manuallyAdded || card.preservePromptFormat) {
    const body = card.preservePromptFormat ? (card.finalPromptEdit?.text ?? card.prompt ?? '').trim() : ''
    if (card.preservePromptFormat ? !body : !hasScriptVideoPromptBody(card.finalPromptEdit?.text ?? card.prompt, input.stylePreset)) throw new Error('请先输入本段视频提示词')
    if (!Array.isArray(card.shots) || card.shots.some(shot => !shot || typeof shot !== 'object')) throw new Error('分镜数据无效')
    if (!Number.isFinite(card.duration) || card.duration <= 0 || card.duration > 30) throw new Error('片段时长须大于 0 秒且不超过 30 秒')
  } else {
    if (!card.prompt?.trim() || !Array.isArray(card.shots) || !card.shots.length) throw new Error('请先生成本段提示词和分镜脚本')
    if (!Number.isFinite(card.duration) || card.duration <= 0 || card.duration > 30 ||
        card.shots.some(shot => !Number.isFinite(shot?.duration) || shot.duration <= 0) ||
        Math.abs(card.shots.reduce((sum, shot) => sum + shot.duration, 0) - card.duration) > 1e-8) {
      throw new Error('分镜逐镜时长之和须与本段时长相同，且不超过 30 秒')
    }
  }
  const config = await resolveMediaConfig('video', { configId, model })
  const capabilities = scriptVideoCapabilities(config.provider, config.model, config.comfyui)
  if (!capabilities) throw new Error('该模型或工作流尚未配置可用的视频时长与提示词输入，请重新选择')
  const duration = resolveGenerationDuration(input, capabilities)
  const seedance = config.provider === 'volcengine' ? seedanceModelLimits(config.model) : null
  const usesAicost = config.provider.toLowerCase() === 'aicost'
  const usesJimeng = config.provider === 'jimeng'
  const usesUpdream = config.provider === 'updream'
  const updream = usesUpdream ? updreamVideoModel(config.model) : undefined
  const libtv = config.provider === 'libtv' ? libtvVideoModel(config.model) : undefined
  const aicost = usesAicost ? aicostVideoModelCapabilities(config.model) : null
  const is25 = seedance?.version === '2.5'
  const standardRatios = ['16:9', '9:16', '1:1', '4:3', '3:4']
  const ratios = usesAicost ? aicost?.ratios ?? AICOST_VIDEO_RATIOS : libtv ? LIBTV_VIDEO_RATIOS
    : updream ? updream.ratios
    : is25 ? [...standardRatios, '21:9', 'adaptive'] : usesJimeng ? [...standardRatios, '21:9'] : standardRatios
  if (!ratios.includes(aspectRatio)) throw new Error('所选画幅无效')
  const size = resolution?.toLowerCase()
  const resolutions = scriptVideoModelResolutions(config.provider, config.model).map(resolution => resolution.toLowerCase())
  if (!resolutions.includes(size)) throw new Error(`所选模型支持 ${resolutions.join('、')}，请调整分辨率`)
  if (!Array.isArray(card.assetIds) || new Set(card.assetIds).size !== card.assetIds.length) throw new Error('分镜资产绑定无效')
  const blackVideoDecision = shouldAttachScriptVideoBlackReference({
    enabled: getBlackVideoOver10sEnabled() && card.excludeBlackVideoReference !== true,
    provider: config.provider,
    model: config.model,
    duration,
    hasPublicMedia: Boolean(process.env.PUBLIC_BASE_URL?.trim()),
  })
  const options = { model: config.model, provider: config.provider, stylePreset: input.stylePreset, cast: input.cast,
    episodeAssetIds: input.episodeAssetIds,
    lightingRanges: input.lightingRanges, referenceLimits: capabilities, promptMode: input.promptMode ?? getVideoPromptMode(), duration,
    allowMissingReferences: input.allowMissingReferences, requireVoices: !input.allowMissingReferences,
    blackVideoReference: blackVideoDecision.attach,
    ...(input.sameSceneTailBlocking && { sameSceneTailBlocking: true }) }
  const { delivery, continuation } = await prepareCardDelivery(card, assets, options, input.continuationSource)
  const firstFrameUrl = continuation?.mode === 'first-frame' ? continuation.imageUrl : undefined
  const supplements = supplementaryImageReferences(delivery)
  const imageCount = delivery.images.length + supplements.length
  const videoUrls = await prepareScriptVideoReferenceVideos(delivery.videos, options)
  const limitIssue = referenceLimitWarnings(capabilities, imageCount, delivery.voices.length, !!delivery.openingFrame?.imageIndex, videoUrls.length)[0]
  if (limitIssue) throw new Error(limitIssue)
  const urls = await Promise.all(delivery.images.map(asset => checkedReference(asset, config.provider, config.model, size)))
  const sourceUploadUrls = delivery.images.flatMap((asset, i) => asset.image !== urls[i] ? [asset.image] : [])
  for (const { url, category, name } of supplements) {
    urls.push(category === 'continuation' ? url : await checkedReference({ image: url, name }, config.provider, config.model, size))
  }
  const rawReferences = await Promise.all(delivery.voices.map(item => checkedVoiceAudio(item.asset)))
  const references = capabilities.maxAudioDuration > 0
    ? await fitReferenceVoicesToDurationLimit(rawReferences, {
        minDuration: config.provider === 'aliyun' ? 1 : 2,
        maxTotalDuration: capabilities.maxAudioDuration,
      })
    : rawReferences.map(item => ({ url: item.url, duration: item.duration, trimmed: false }))
  if (references.length && !urls.length && !videoUrls.length && !firstFrameUrl &&
      (updream || seedance?.version === '2.0' || config.provider === 'minimax' || usesAicost && isAicostMiniMaxH3Model(model))) {
    throw new Error('参考音频需要至少一张参考图片或视频')
  }
  const needsPublicMedia = config.provider !== 'comfyui' && !usesJimeng && !libtv && !usesUpdream
  const publicBase = needsPublicMedia && (urls.length || videoUrls.length || references.length) ? publicMediaBaseUrl() : null
  if (references.length && !publicBase && !usesAicost && !usesJimeng && !libtv && !usesUpdream && !is25) {
    throw new Error('参考音频为本地文件，需要配置外网可访问的 PUBLIC_BASE_URL 后重试')
  }
  const referenceAudioUrls = references.map(item => item.url)
  const prompt = updream ? formatUpdreamReferenceTags(delivery.prompt) : delivery.prompt
  if (config.provider === 'minimax' && prompt.length > 7000) throw new Error('MiniMax H3 单次提示词最多 7000 字符，请缩短本段提示词')
  if (config.provider === 'aliyun' && aliyunWanVideoPrompt(prompt).length > 20000) throw new Error('Wan 3.0 单次提示词最多 20000 字符')
  const jimengDraftOnly = usesJimeng && input.jimengDraftOnly === true
  const draftTitleParts = [
    typeof input.episodeNumber === 'number' && Number.isFinite(input.episodeNumber) ? `第${input.episodeNumber}集` : '',
    typeof input.card.title === 'string' ? input.card.title.trim() : '',
  ].filter(Boolean)
  const jimengDraftTitle = jimengDraftOnly && draftTitleParts.length ? draftTitleParts.join(' · ') : undefined
  const params = {
    configId, model: config.model, prompt, duration, aspectRatio, resolution: size,
    referenceMode: firstFrameUrl ? 'first_frame' : 'reference', firstFrameUrl, referenceImageUrls: urls, referenceAudioUrls,
    ...(videoUrls.length && { referenceVideoUrls: videoUrls }),
    ...(sourceUploadUrls.length && { sourceUploadUrls }),
    ...(usesJimeng && { allowJimeng: input.allowJimeng }),
    ...(jimengDraftOnly && { jimengDraftOnly: true }),
    ...(jimengDraftTitle && { jimengDraftTitle }),
    ...(libtv && { allowLibTV: input.allowLibTV }),
    ...(config.provider === 'updream' && { allowUpdream: input.allowUpdream }),
    ...((usesJimeng || libtv) && { videoCliAccountId: input.videoCliAccountId }),
  } satisfies Parameters<typeof generateVideo>[0]
  // The direct API requires public reference URLs. Validate before creating the
  // task so a missing public address is reported as a correctable input error.
  if (config.provider === 'jimeng-agent') await validateVideoSubmissionRequest(config, params)
  return { params, config, continuation, lightingRanges: delivery.lightingRanges, references: deliveryReferences(delivery) }
}

/** Route owns the persistent, versioned reservation before invoking this paid operation.
 * generateVideo enqueues one sys_task without linking or modifying a legacy drama or storyboard.
 */
export async function startScriptVideoGeneration(input: ScriptVideoGenerationInput, control?: VideoSubmissionControl): Promise<{
  taskId: number; status: 'processing'; continuation?: ScriptVideoContinuation; lightingRanges?: ScriptVideoLightingRange[]
  referenceNames?: ScriptVideoReferenceNames
  jimengDraft?: { projectId: string; nodeId: string; canvasUrl: string }
}> {
  let prepared: Awaited<ReturnType<typeof prepareSubmission>>
  try { prepared = await prepareSubmission(input) }
  catch (error) { throw new ScriptVideoGenerationValidationError(safeTaskError(error)) }
  let taskId: number
  try { taskId = await generateVideo(prepared.params, control) }
  catch (error) {
    // An enqueue error occurs before submitting a video generation request.
    if (error instanceof JimengCliError || error instanceof LibTVCliError || error instanceof UpdreamCliError)
      throw new ScriptVideoGenerationValidationError(safeTaskError(error))
    throw error
  }
  let jimengDraft: { projectId: string; nodeId: string; canvasUrl: string } | undefined
  if (prepared.params.jimengDraftOnly) {
    const row = db.select({ params: schema.sysTask.params }).from(schema.sysTask).where(eq(schema.sysTask.id, taskId)).get()
    try {
      const parsed = row?.params ? JSON.parse(row.params) : null
      const draft = parsed?.jimeng
      if (draft?.draftOnly && typeof draft.projectId === 'string' && typeof draft.nodeId === 'string') {
        jimengDraft = {
          projectId: draft.projectId,
          nodeId: draft.nodeId,
          canvasUrl: typeof draft.canvasUrl === 'string' && draft.canvasUrl
            ? draft.canvasUrl
            : `https://jimeng.jianying.com/ai-tool/ai-canvas/${draft.projectId}`,
        }
      }
    } catch {}
  }
  return { taskId, status: 'processing' as const, continuation: prepared.continuation,
    ...(jimengDraft && { jimengDraft }),
    referenceNames: {
      images: prepared.references.images.map(item => item.name),
      audios: prepared.references.audios.map(item => item.name),
      ...(prepared.references.videos.length && {
        videos: prepared.references.videos.map(item => item.name),
        videoKeys: prepared.references.videos.map(item => item.key ?? null),
      }),
      imageCategories: prepared.references.images.map(item => item.category ?? null),
      imageKeys: prepared.references.images.map(item => item.key ?? null),
      audioKeys: prepared.references.audios.map(item => item.key ?? null),
    },
    ...(prepared.lightingRanges.length && { lightingRanges: prepared.lightingRanges }) }
}

export interface ScriptVideoGenerationStatus {
  taskId: number
  status: 'processing' | 'completed' | 'failed' | 'canceled'
  stage: string
  videoUrl?: string
  finalShotRange?: TailShotRange
  error?: string
  code?: 'SUBMISSION_UNKNOWN' | 'DELIVERY_FAILED' | 'VIDEO_FAILED'
  /** 仅查询已保存的 LibTV 原节点，不重新提交生成。 */
  canRecover?: boolean
}

function readSubmittedFinalShotRange(prompt: string | null, finalShotNumber?: number | 'last'): TailShotRange | undefined {
  if (!prompt || finalShotNumber === undefined || finalShotNumber !== 'last' && (!Number.isSafeInteger(finalShotNumber) || finalShotNumber < 1)) return
  const lastHeading = prompt.match(/^镜头[ \t]*\d+[^\r\n]*$/gmu)?.at(-1)
  const heading = lastHeading?.match(/^镜头[ \t]*(\d+)[ \t]*[（(][ \t]*(\d+(?:\.\d+)?)[ \t]*[–—-][ \t]*(\d+(?:\.\d+)?)[ \t]*秒[ \t]*[）)][ \t]*$/u)
  const customIntervals = !lastHeading
    ? [...prompt.matchAll(/^[ \t]*[（(【\[][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:s|秒)?[ \t]*[–—-][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:s|秒)?[ \t]*[）)】\]][ \t]*$/gimu)]
    : []
  const lastCustom = customIntervals.at(-1)
  const shot = heading ? { number: Number(heading[1]), start: Number(heading[2]), end: Number(heading[3]) }
    : !lastHeading
      ? scriptVideoCultivationFinalShot(prompt)
        ?? (lastCustom ? { number: customIntervals.length, start: Number(lastCustom[1]), end: Number(lastCustom[2]) } : undefined)
      : undefined
  if (!shot || finalShotNumber !== 'last' && shot.number !== finalShotNumber) return
  const { start: shotStartSeconds, end: shotEndSeconds } = shot
  if (shotStartSeconds >= 0 && shotStartSeconds < shotEndSeconds && shotEndSeconds <= 30) {
    return { shotStartSeconds, shotEndSeconds }
  }
}

/** Reclassify a failed submission only when a single recorded attempt provides the reason. */
function reconcileAicostVideoRejection(task: typeof schema.sysTask.$inferSelect): string | undefined {
  if (task.provider?.toLowerCase() !== 'aicost' || task.errorCode !== 'submission_unknown' || task.taskId || task.resultUrl) return
  const [attempt, duplicate] = db.select({ status: schema.apiCallLogs.statusCode, response: schema.apiCallLogs.response,
    networkError: schema.apiCallLogs.error })
    .from(schema.apiCallLogs).where(and(eq(schema.apiCallLogs.taskId, task.id), eq(schema.apiCallLogs.provider, 'aicost'),
      eq(schema.apiCallLogs.category, 'video'), eq(schema.apiCallLogs.method, 'POST'))).limit(2).all()
  if (!attempt || duplicate) return
  let error: string | undefined, code = 'submission_rejected'
  try {
    if (attempt.status === null && attempt.response === null && attempt.networkError &&
        isPreTlsConnectionReset(JSON.parse(attempt.networkError))) {
      error = VIDEO_REQUEST_NOT_SENT_MESSAGE
      code = 'submission_not_sent'
    } else if (attempt.response) {
      error = aicostVideoSubmissionRejection(attempt.status, JSON.parse(attempt.response)?.body, task.model)
    }
  } catch { return }
  if (error) {
    db.update(schema.sysTask).set({ errorCode: code, errorMsg: safeTaskError(error), updatedAt: new Date().toISOString() })
      .where(and(eq(schema.sysTask.id, task.id), eq(schema.sysTask.status, 'failed'),
        eq(schema.sysTask.errorCode, 'submission_unknown'), isNull(schema.sysTask.taskId), isNull(schema.sysTask.resultUrl))).run()
    scheduleRetiredUploadCleanup()
  }
  return error
}

/** Route must resolve taskId from the server-owned project/episode/card reservation. */
export async function getScriptVideoGeneration(taskId: number, options: {
  reconcileRejection?: boolean; finalShotNumber?: number | 'last'; resumeOriginal?: boolean
} = {}): Promise<ScriptVideoGenerationStatus> {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new Error('视频任务标识无效')
  let [task] = await db.select().from(schema.sysTask).where(and(
    eq(schema.sysTask.id, taskId), eq(schema.sysTask.type, 'video'), isNull(schema.sysTask.dramaId), isNull(schema.sysTask.storyboardId),
  )).limit(1)
  if (!task) throw new Error('视频任务不存在')
  if (options.resumeOriginal) task = await resumeRecoverableVideoTask(task)
  if (task.status === 'canceled') return { taskId, status: 'canceled', stage: 'canceled' }
  if (task.status === 'failed') {
    const rejected = options.reconcileRejection !== false && reconcileAicostVideoRejection(task)
    if (rejected) return { taskId, status: 'failed', stage: task.stage || 'failed', code: 'VIDEO_FAILED', error: safeTaskError(rejected) }
    const canRecover = canRecoverOriginalVideoTask(task)
    const code = task.errorCode === 'delivery_failed' ? 'DELIVERY_FAILED'
      : task.errorCode === 'submission_unknown' || canRecover ? 'SUBMISSION_UNKNOWN' : 'VIDEO_FAILED'
    return { taskId, status: 'failed', stage: task.stage || 'failed', code, error: safeTaskError(task.errorMsg || '视频生成失败'),
      ...(canRecover && { canRecover }) }
  }
  if (task.status === 'completed') {
    const file = task.localPath?.match(/^static\/videos\/([^/\\]+\.(?:mp4|webm))$/iu)
    const stat = file ? await fs.stat(path.join(STORAGE_ROOT, 'videos', file[1])).catch(() => null) : null
    if (!stat?.isFile() || !stat.size) return { taskId, status: 'failed', stage: 'delivery_failed', code: 'DELIVERY_FAILED', error: '视频任务缺少本地成片' }
    const finalShotRange = readSubmittedFinalShotRange(task.prompt, options.finalShotNumber)
    return { taskId, status: 'completed', stage: 'completed', videoUrl: '/' + task.localPath,
      ...(finalShotRange && { finalShotRange }) }
  }
  return { taskId, status: 'processing', stage: task.stage || 'submitting' }
}
