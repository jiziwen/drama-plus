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
