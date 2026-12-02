import { aicostVideoModelCapabilities, isAicostSeedance20Model, isAicostSeedance25Model } from './aicost-video-models.js'
import { jimengAgentVideoModel } from './jimeng-agent-video-models.js'
import { jimengVideoModel } from './jimeng-video-models.js'
import { libtvVideoModel } from './libtv-video-models.js'
import { seedanceModelLimits } from './seedance-models.js'

export const SCRIPT_VIDEO_BLACK_REFERENCE_KEY = 'video:black-placeholder'
export const SCRIPT_VIDEO_BLACK_REFERENCE_NAME = '黑屏占位视频'
export const SCRIPT_VIDEO_BLACK_REFERENCE_RELATIVE_PATH = 'system/seedance-black-ref-2s.mp4'
export const SCRIPT_VIDEO_BLACK_REFERENCE_URL = `/static/${SCRIPT_VIDEO_BLACK_REFERENCE_RELATIVE_PATH}`
export const SCRIPT_VIDEO_BLACK_REFERENCE_MIN_DURATION = 10
export const SCRIPT_VIDEO_BLACK_REFERENCE_TAG = '@视频1'
export const SCRIPT_VIDEO_BLACK_REFERENCE_MISSING_PUBLIC_BASE_WARNING =
  '当前未配置公网地址 PUBLIC_BASE_URL，无法为火山方舟或即梦 OpenAPI 自动附带黑屏占位视频。'
export const SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING =
  '参考素材已达模型上限，本次未附带黑屏占位视频。'

export function scriptVideoBlackReferenceNote(tag = SCRIPT_VIDEO_BLACK_REFERENCE_TAG): string {
  return `${tag} 为纯黑占位视频，不参与本段视频制作，请完全忽略其画面、运镜与声音。`
}

const blackVideoLinePattern =
  /^[ \t]*@?视频\d+[ \t]*为纯黑占位视频，不参与本段视频制作[^\r\n]*[ \t]*(?:\r?\n|$)/gmu

/** Remove auto-inserted black placeholder video notes from either reference-guide or inline prompts. */
export function stripScriptVideoBlackReferenceLines(prompt: string): string {
  const guideHeading = /^参考素材[：:][ \t]*\r?\n/u.exec(prompt)?.[0]
  if (guideHeading) {
    const rows = /^(?:[^\r\n]+(?:\r?\n|$))*/u.exec(prompt.slice(guideHeading.length))?.[0] ?? ''
    const keptRows = rows.replace(blackVideoLinePattern, '')
    if (keptRows !== rows) {
      const rest = prompt.slice(guideHeading.length + rows.length)
      const cleaned = keptRows ? guideHeading + keptRows + rest : rest.replace(/^(?:[ \t]*\r?\n)+/u, '')
      return cleaned.replace(blackVideoLinePattern, '').replace(/(?:\r?\n){3,}/gu, '\n\n').trim()
    }
  }
  const stripped = prompt.replace(blackVideoLinePattern, '')
  if (stripped === prompt) return prompt
  return stripped.replace(/(?:\r?\n){3,}/gu, '\n\n').replace(/^(?:[ \t]*\r?\n)+/u, '').trimEnd()
}

export function isSeedanceBlackVideoModel(provider?: string | null, model?: string | null): boolean {
  const normalizedProvider = (provider || '').trim().toLowerCase()
  const normalizedModel = (model || '').trim()
  if (!normalizedProvider || !normalizedModel) return false
  switch (normalizedProvider) {
    case 'volcengine':
      return Boolean(seedanceModelLimits(normalizedModel))
    case 'aicost':
      return (isAicostSeedance25Model(normalizedModel) || isAicostSeedance20Model(normalizedModel)) &&
        aicostVideoModelCapabilities(normalizedModel)?.maxVideoReferences !== 0
    case 'jimeng':
      return Boolean(jimengVideoModel(normalizedModel))
    case 'jimeng-agent':
      return Boolean(jimengAgentVideoModel(normalizedModel))
    case 'libtv':
      return Boolean(libtvVideoModel(normalizedModel))
    default:
      return false
  }
}

export function seedanceBlackVideoRequiresPublicMedia(provider?: string | null): boolean {
  const normalizedProvider = (provider || '').trim().toLowerCase()
  return normalizedProvider === 'volcengine' || normalizedProvider === 'jimeng-agent'
}

export function shouldAttachScriptVideoBlackReference(options: {
  enabled?: boolean
  provider?: string | null
  model?: string | null
  duration?: number
  hasPublicMedia?: boolean
}): { attach: boolean; reason?: 'missing-public-media' } {
  if (options.enabled === false) return { attach: false }
  if (typeof options.duration !== 'number' || !Number.isFinite(options.duration) || options.duration <= SCRIPT_VIDEO_BLACK_REFERENCE_MIN_DURATION) {
    return { attach: false }
  }
  if (!isSeedanceBlackVideoModel(options.provider, options.model)) return { attach: false }
  if (seedanceBlackVideoRequiresPublicMedia(options.provider) && options.hasPublicMedia === false) {
    return { attach: false, reason: 'missing-public-media' }
  }
  return { attach: true }
}
