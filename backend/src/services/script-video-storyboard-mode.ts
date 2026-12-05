export const BUILTIN_SCRIPT_VIDEO_STORYBOARD_MODES = ['cultivation', 'original'] as const
export const SCRIPT_VIDEO_STORYBOARD_MODES = BUILTIN_SCRIPT_VIDEO_STORYBOARD_MODES
export type BuiltinScriptVideoStoryboardMode = typeof BUILTIN_SCRIPT_VIDEO_STORYBOARD_MODES[number]
export type CustomScriptVideoStoryboardMode = `custom:${string}`
export type ScriptVideoStoryboardMode = BuiltinScriptVideoStoryboardMode | CustomScriptVideoStoryboardMode

export const DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE: BuiltinScriptVideoStoryboardMode = 'cultivation'
export const CUSTOM_STORYBOARD_MODE_PREFIX = 'custom:'

const CUSTOM_TEMPLATE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/

export type ScriptVideoStoryboardTemplate = {
  id: string
  name: string
  description: string
  content: string
  createdAt: string
  updatedAt: string
  ownerUsername?: string | null
  ownerGroupId?: string | null
}

export function isBuiltinScriptVideoStoryboardMode(value: unknown): value is BuiltinScriptVideoStoryboardMode {
  return BUILTIN_SCRIPT_VIDEO_STORYBOARD_MODES.some(mode => mode === value)
}

export function isCustomScriptVideoStoryboardMode(value: unknown): value is CustomScriptVideoStoryboardMode {
  if (typeof value !== 'string' || !value.startsWith(CUSTOM_STORYBOARD_MODE_PREFIX)) return false
  return CUSTOM_TEMPLATE_ID_PATTERN.test(value.slice(CUSTOM_STORYBOARD_MODE_PREFIX.length))
}

export function customStoryboardTemplateId(value: unknown): string | undefined {
  return isCustomScriptVideoStoryboardMode(value)
    ? value.slice(CUSTOM_STORYBOARD_MODE_PREFIX.length)
    : undefined
}

export function toCustomStoryboardMode(templateId: string): CustomScriptVideoStoryboardMode {
  return `${CUSTOM_STORYBOARD_MODE_PREFIX}${templateId}`
}

export function isScriptVideoStoryboardMode(value: unknown): value is ScriptVideoStoryboardMode {
  return isBuiltinScriptVideoStoryboardMode(value) || isCustomScriptVideoStoryboardMode(value)
}
