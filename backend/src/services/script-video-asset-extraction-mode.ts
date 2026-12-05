export const BUILTIN_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE = 'builtin' as const
export type BuiltinScriptVideoAssetExtractionMode = typeof BUILTIN_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
export type CustomScriptVideoAssetExtractionMode = `custom:${string}`
export type ScriptVideoAssetExtractionMode = BuiltinScriptVideoAssetExtractionMode | CustomScriptVideoAssetExtractionMode

export const DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE: BuiltinScriptVideoAssetExtractionMode =
  BUILTIN_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
export const CUSTOM_ASSET_EXTRACTION_MODE_PREFIX = 'custom:'

const CUSTOM_ASSET_EXTRACTION_TEMPLATE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/

export type ScriptVideoAssetExtractionTemplate = {
  id: string
  name: string
  description: string
  content: string
  createdAt: string
  updatedAt: string
  ownerUsername?: string | null
  ownerGroupId?: string | null
}

export function isBuiltinScriptVideoAssetExtractionMode(
  value: unknown,
): value is BuiltinScriptVideoAssetExtractionMode {
  return value === BUILTIN_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
}

export function isCustomScriptVideoAssetExtractionMode(
  value: unknown,
): value is CustomScriptVideoAssetExtractionMode {
  if (typeof value !== 'string' || !value.startsWith(CUSTOM_ASSET_EXTRACTION_MODE_PREFIX)) return false
  return CUSTOM_ASSET_EXTRACTION_TEMPLATE_ID_PATTERN.test(
    value.slice(CUSTOM_ASSET_EXTRACTION_MODE_PREFIX.length),
  )
}

export function customAssetExtractionTemplateId(value: unknown): string | undefined {
  return isCustomScriptVideoAssetExtractionMode(value)
    ? value.slice(CUSTOM_ASSET_EXTRACTION_MODE_PREFIX.length)
    : undefined
}

export function toCustomAssetExtractionMode(
  templateId: string,
): CustomScriptVideoAssetExtractionMode {
  return `${CUSTOM_ASSET_EXTRACTION_MODE_PREFIX}${templateId}`
}

export function isScriptVideoAssetExtractionMode(
  value: unknown,
): value is ScriptVideoAssetExtractionMode {
  return isBuiltinScriptVideoAssetExtractionMode(value) || isCustomScriptVideoAssetExtractionMode(value)
}
