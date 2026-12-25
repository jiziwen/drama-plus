import { AICOST_VIDEO_RATIOS, aicostVideoModelCapabilities } from './aicost-video-models.js'
import { LIBTV_VIDEO_RATIOS, libtvVideoModel } from './libtv-video-models.js'
import { seedanceModelLimits } from './seedance-models.js'
import { updreamVideoModel } from './updream-video-models.js'

export const SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const
export type ScriptVideoAspectRatio = typeof SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS[number]

export const SCRIPT_VIDEO_EPISODE_ASPECT_RATIOS = [...SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS, 'adaptive'] as const
export type ScriptVideoEpisodeAspectRatio = typeof SCRIPT_VIDEO_EPISODE_ASPECT_RATIOS[number]

const defaultRatios = new Set<string>(SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS)
const episodeRatios = new Set<string>(SCRIPT_VIDEO_EPISODE_ASPECT_RATIOS)
const STANDARD_VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const

export function normalizeScriptVideoAspectRatio(value: unknown): ScriptVideoAspectRatio | undefined {
  if (typeof value !== 'string') return
  const normalized = value.trim()
  if (defaultRatios.has(normalized)) return normalized as ScriptVideoAspectRatio
}

export function normalizeScriptVideoEpisodeAspectRatio(value: unknown): ScriptVideoEpisodeAspectRatio | undefined {
  if (typeof value !== 'string') return
  const normalized = value.trim()
  if (episodeRatios.has(normalized)) return normalized as ScriptVideoEpisodeAspectRatio
}

export function scriptVideoModelAspectRatios(provider?: string | null, model?: string | null): readonly string[] {
  const source = provider?.toLowerCase() ?? ''
  const name = model ?? ''
  if (source === 'updream') return updreamVideoModel(name)?.ratios ?? STANDARD_VIDEO_RATIOS
  if (source === 'aicost') return aicostVideoModelCapabilities(name)?.ratios ?? AICOST_VIDEO_RATIOS
  if (source === 'libtv') return libtvVideoModel(name) ? LIBTV_VIDEO_RATIOS : STANDARD_VIDEO_RATIOS
  if (source === 'jimeng' || source === 'jimeng-agent' || name.startsWith('jimeng-seedance-')) {
    return SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS
  }
  if (source === 'volcengine' || (!source && seedanceModelLimits(name))) {
    return seedanceModelLimits(name)?.version === '2.5'
      ? [...SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS, 'adaptive']
      : STANDARD_VIDEO_RATIOS
  }
  return SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS
}

export function resolveScriptVideoAspectRatio({ override, projectDefault, legacy, supported }: {
  override?: string
  projectDefault?: string
  legacy?: string
  supported: readonly string[]
}): string {
  const options = supported.length ? supported : SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS
  const explicit = normalizeScriptVideoEpisodeAspectRatio(override)
  if (explicit && options.includes(explicit)) return explicit
  const preferred = normalizeScriptVideoAspectRatio(projectDefault) ?? normalizeScriptVideoEpisodeAspectRatio(legacy)
  if (preferred && options.includes(preferred)) return preferred
  return options.includes('16:9') ? '16:9' : options[0] ?? '16:9'
}
