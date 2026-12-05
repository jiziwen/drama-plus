export const BUILTIN_SCRIPT_VIDEO_COMBAT_MODE = 'builtin' as const
export type BuiltinScriptVideoCombatMode = typeof BUILTIN_SCRIPT_VIDEO_COMBAT_MODE
export type CustomScriptVideoCombatMode = `custom:${string}`
export type ScriptVideoCombatMode = BuiltinScriptVideoCombatMode | CustomScriptVideoCombatMode

export const DEFAULT_SCRIPT_VIDEO_COMBAT_MODE: BuiltinScriptVideoCombatMode = BUILTIN_SCRIPT_VIDEO_COMBAT_MODE
export const CUSTOM_COMBAT_MODE_PREFIX = 'custom:'

const CUSTOM_COMBAT_TEMPLATE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/

export type ScriptVideoCombatTemplate = {
  id: string
  name: string
  description: string
  content: string
  createdAt: string
  updatedAt: string
  ownerUsername?: string | null
  ownerGroupId?: string | null
}

export function isBuiltinScriptVideoCombatMode(value: unknown): value is BuiltinScriptVideoCombatMode {
  return value === BUILTIN_SCRIPT_VIDEO_COMBAT_MODE
}

export function isCustomScriptVideoCombatMode(value: unknown): value is CustomScriptVideoCombatMode {
  if (typeof value !== 'string' || !value.startsWith(CUSTOM_COMBAT_MODE_PREFIX)) return false
  return CUSTOM_COMBAT_TEMPLATE_ID_PATTERN.test(value.slice(CUSTOM_COMBAT_MODE_PREFIX.length))
}

export function customCombatTemplateId(value: unknown): string | undefined {
  return isCustomScriptVideoCombatMode(value)
    ? value.slice(CUSTOM_COMBAT_MODE_PREFIX.length)
    : undefined
}

export function toCustomCombatMode(templateId: string): CustomScriptVideoCombatMode {
  return `${CUSTOM_COMBAT_MODE_PREFIX}${templateId}`
}

export function isScriptVideoCombatMode(value: unknown): value is ScriptVideoCombatMode {
  return isBuiltinScriptVideoCombatMode(value) || isCustomScriptVideoCombatMode(value)
}
