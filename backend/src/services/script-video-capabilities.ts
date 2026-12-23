import { aicostVideoModelCapabilities } from './aicost-video-models.js'
import { seedanceModelLimits } from './seedance-models.js'
import { jimengVideoModel } from './jimeng-video-models.js'
import { libtvVideoModel } from './libtv-video-models.js'
import { jimengAgentVideoModel } from './jimeng-agent-video-models.js'
import { updreamVideoModel } from './updream-video-models.js'

/** Limits for a single script-to-video card, as implemented by the project's video adapters. */
export interface ScriptVideoCapabilities {
  minDuration: number
  maxDuration: number
  maxReferences: number | null
  maxAudioReferences: number | null
  maxVideoReferences?: number | null
  maxAudioDuration: number
  maxTotalReferences: number | null
  wholeSeconds: boolean
}

export function isScriptVideoGenerationDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30
}

export function scriptVideoModelDuration(duration: number, wholeSeconds?: boolean): number {
  return wholeSeconds ? Math.min(30, Math.ceil(duration)) : duration
}

export function scriptVideoDurationOverride(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const duration = scriptVideoModelDuration(value, true)
  return isScriptVideoGenerationDuration(duration) ? duration : undefined
}

const promptShotTimelineLine =
  /^[ \t]*(?:(?:镜头[ \t]*\d+[ \t]*)?(?:[（(][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)?[ \t]*[-–—~至到][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)[ \t]*[）)]|[【\[][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)?[ \t]*[-–—~至到][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)[ \t]*[】\]])[ \t]*|(?:#{1,6}[ \t]+)?(?:[【\[]镜头[ \t]*\d+[】\]]|镜头[ \t]*\d+)[ \t]+(\d+(?:\.\d+)?)[ \t]*(?:秒|s)?[ \t]*[-–—~至到][ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)(?:[ \t]*[｜|][^\r\n]*)?)$/gimu
const promptDeclaredDurationLine =
  /^[ \t]*(?:(?:分镜[ \t]*\d+[ \t]*[（(][ \t]*)?(?:本段总时长|总时长|全段)[ \t]*[：:]?)[ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s\b)/gimu

export interface ScriptVideoPromptShotTiming {
  start: number
  end: number
  duration: number
}

export function extractScriptVideoPromptShotTimings(prompt: string | null | undefined): ScriptVideoPromptShotTiming[] {
  if (!prompt) return []
  const ranges: ScriptVideoPromptShotTiming[] = []
  for (const match of prompt.matchAll(promptShotTimelineLine)) {
    const start = Number(match[1] ?? match[3] ?? match[5])
    const end = Number(match[2] ?? match[4] ?? match[6])
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue
    ranges.push({ start, end, duration: Number((end - start).toPrecision(15)) })
  }
  return ranges
}

export function extractScriptVideoPromptDuration(
  prompt: string | null | undefined,
  referenceDuration?: number,
): number | undefined {
  if (!prompt) return undefined
  const ranges = extractScriptVideoPromptShotTimings(prompt)
  const lastShotEnd = ranges.at(-1)?.end
  const validShotEnd = lastShotEnd !== undefined && lastShotEnd > 0 && lastShotEnd <= 30 ? lastShotEnd : undefined
  let declared: number | undefined
  for (const match of prompt.matchAll(promptDeclaredDurationLine)) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value > 0 && value <= 30) declared = value
  }
  if (validShotEnd !== undefined && declared !== undefined) {
    if (
      referenceDuration !== undefined &&
      Math.abs(validShotEnd - referenceDuration) <= 1e-8 &&
      Math.abs(declared - referenceDuration) > 1e-8
    ) {
      return declared
    }
    return validShotEnd
  }
  return validShotEnd ?? declared
}

export function resolveScriptVideoCardDuration(
  card: { duration: number; prompt?: string; finalPromptEdit?: { text: string } },
): number {
  const editedText = card.finalPromptEdit?.text
  const raw = editedText !== undefined
    ? (extractScriptVideoPromptDuration(editedText, card.duration) ?? card.duration)
    : (extractScriptVideoPromptDuration(card.prompt, card.duration) ?? card.duration)
  return Number.isFinite(raw) ? Math.min(30, Math.max(1, raw)) : 15
}

interface ComfyVideoSettings {
  workflow?: unknown
  outputNode?: string
  referenceNode?: string
  referencePrefix?: string
  maxReferences?: number
}

export function scriptVideoCapabilities(provider: string, model: string, comfy?: ComfyVideoSettings | null): ScriptVideoCapabilities | null {
  switch (provider.toLowerCase()) {
    case 'updream': {
      if (!model.trim()) return null
      const spec = updreamVideoModel(model)
      return spec ? { minDuration: spec.minDuration, maxDuration: spec.maxDuration, maxReferences: spec.maxImages,
        maxVideoReferences: spec.maxVideos, maxAudioReferences: spec.maxAudios, maxAudioDuration: 0,
        maxTotalReferences: spec.maxTotalReferences, wholeSeconds: true }
        : { minDuration: 1, maxDuration: 30, maxReferences: 1, maxAudioReferences: 0,
          maxAudioDuration: 0, maxTotalReferences: 1, wholeSeconds: true }
    }
    case 'jimeng-agent': {
      const spec = jimengAgentVideoModel(model)
      return spec ? { minDuration: 4, maxDuration: spec.maxDuration, maxReferences: spec.images,
        maxAudioReferences: spec.audios, maxAudioDuration: spec.audioDuration,
        maxTotalReferences: spec.images + spec.videos + spec.audios, wholeSeconds: true } : null
    }
    case 'aicost':
      return aicostVideoModelCapabilities(model) ?? { minDuration: 1, maxDuration: 30, maxReferences: null, maxAudioReferences: null,
        maxAudioDuration: 0, maxTotalReferences: null, wholeSeconds: true }
    case 'volcengine': {
      const limits = seedanceModelLimits(model)
      if (!limits) return null
      return {
        minDuration: limits.minDuration, maxDuration: limits.maxDuration,
        maxReferences: limits.images, maxAudioReferences: limits.audios, maxAudioDuration: limits.audioDuration,
        maxTotalReferences: limits.images + limits.videos + limits.audios, wholeSeconds: true,
      }
    }
    case 'jimeng':
    case 'libtv': {
      const spec = provider.toLowerCase() === 'jimeng' ? jimengVideoModel(model) : libtvVideoModel(model)
      return spec ? { minDuration: 4, maxDuration: spec.maxDuration, maxReferences: spec.images,
        ...('videoDuration' in spec && { maxVideoReferences: spec.videos }),
        maxAudioReferences: spec.audios, maxAudioDuration: spec.audioDuration,
        maxTotalReferences: Math.min(spec.maxReferences, spec.images + spec.videos + spec.audios), wholeSeconds: true } : null
    }
    case 'minimax':
      return /^minimax-h3/i.test(model) ? { minDuration: 4, maxDuration: 15, maxReferences: 9, maxAudioReferences: 3, maxAudioDuration: 15, maxTotalReferences: 12, wholeSeconds: true } : null
    case 'aliyun':
      return ['wan3.0-video-prime', 'wan3.0-video'].includes(model)
        ? { minDuration: 2, maxDuration: 30, maxReferences: 10, maxAudioReferences: 5, maxAudioDuration: 15, maxTotalReferences: 20, wholeSeconds: true } : null
    case 'comfyui': {
      // The ComfyUI adapters accept up to 60s. This workflow caps a storyboard card at 30s.
      if (comfy?.workflow) {
        const graph = JSON.stringify(comfy.workflow)
        if (!comfy.outputNode || !graph.includes('{{prompt}}') || !/\{\{(?:frames|duration)\}\}/u.test(graph)) return null
        const maxReferences = comfy.referenceNode && comfy.referencePrefix ? comfy.maxReferences ?? 6 : 0
        return { minDuration: 0, maxDuration: 30, maxReferences, maxAudioReferences: 0, maxAudioDuration: 0, maxTotalReferences: maxReferences, wholeSeconds: false }
      }
      return model === 'wf-minimax-h3' ? { minDuration: 0, maxDuration: 30, maxReferences: 6, maxAudioReferences: 0, maxAudioDuration: 0, maxTotalReferences: 6, wholeSeconds: false } : null
    }
    default: return null
  }
}
