import { createHash } from 'node:crypto'
import { db, schema } from '../db/index.js'
import { isScriptVideoStylePreset, type ScriptVideoStylePreset } from './script-video-style.js'

export function globalSettingsStylePresetId(value: string): `custom-${string}` {
  const hex = createHash('sha256').update(`settings-style-preset:${value}`).digest('hex')
  return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function isGlobalSettingsStylePresetId(id: string): boolean {
  try {
    const rows = db.select({ value: schema.stylePresets.value, isActive: schema.stylePresets.isActive }).from(schema.stylePresets).all()
    return rows.some(row => row.isActive && globalSettingsStylePresetId(row.value) === id)
  } catch {
    return false
  }
}

export function resolveLatestProjectStylePreset(preset?: ScriptVideoStylePreset | null): ScriptVideoStylePreset | undefined {
  if (!preset) return undefined
  const nativeHit = SKILL_NATIVE_STYLE_PRESETS.find(p => p.id === preset.id || p.name === preset.name)
  if (nativeHit) return { id: nativeHit.id, name: nativeHit.name, prefix: nativeHit.prefix }
  try {
    const rows = db.select().from(schema.stylePresets).all()
    const hit = rows.find(row => row.isActive && globalSettingsStylePresetId(row.value) === preset.id)
    if (hit) {
      return {
        id: preset.id,
        name: hit.name.trim() || preset.name,
        prefix: (hit.prompt ?? '').trim(),
      }
    }
  } catch {
    // fallback to saved snapshot
  }
  return preset
}

export interface GlobalStylePresetOption extends ScriptVideoStylePreset {
  description?: string
  value?: string
}

export const SKILL_NATIVE_STYLE_PRESETS: readonly GlobalStylePresetOption[] = [
  {
    id: globalSettingsStylePresetId('skill-native-live'),
    value: 'skill-native-live',
    name: '套装自带画风 · 真人实拍',
    prefix: '',
    description: '使用当前 Skill 自带原装风格词（不额外叠加外部预设），全剧统一锁定真人实拍防 3D/动漫串台',
  },
  {
    id: globalSettingsStylePresetId('skill-native-3d'),
    value: 'skill-native-3d',
    name: '套装自带画风 · 3D CG',
    prefix: '',
    description: '使用当前 Skill 自带原装风格词（不额外叠加外部预设），全剧统一锁定 3D CG 防实拍/2D 串台',
  },
  {
    id: globalSettingsStylePresetId('skill-native-2d'),
    value: 'skill-native-2d',
    name: '套装自带画风 · 2D 动漫',
    prefix: '',
    description: '使用当前 Skill 自带原装风格词（不额外叠加外部预设），全剧统一锁定 2D 动漫防实拍/3D 串台',
  },
]

export function listGlobalSettingsStylePresets(): GlobalStylePresetOption[] {
  const result: GlobalStylePresetOption[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()

  const rows = db.select().from(schema.stylePresets).all()
    .filter(row => row.isActive)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.id - b.id)

  for (const row of rows) {
    const id = globalSettingsStylePresetId(row.value)
    const name = row.name.trim()
    const candidate: GlobalStylePresetOption = {
      id,
      name,
      prefix: (row.prompt ?? '').trim(),
      description: row.description || undefined,
      value: row.value,
    }
    if (!isScriptVideoStylePreset(candidate) || seenIds.has(id) || seenNames.has(name)) continue
    seenIds.add(id)
    seenNames.add(name)
    result.push(candidate)
  }

  return result
}
