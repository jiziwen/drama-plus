import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db, schema } from '../db/index.js'
import { isMidjourneyImagine } from './adapters/midjourney-image.js'
import { canAccessAiConfigRow, canListAiConfigRow, getGlobalDefaultModel, isOfficialProvider } from './ai.js'
import { getAiConfigGroupIdsMap } from './ai-config-groups.js'
import { parseComfySettings } from './comfyui.js'
import { assertImageMode } from './media-selection.js'

export const projectModelKind = z.enum(['text', 'image'])
export const projectModelSelection = z.object({
  configId: z.number().int().positive(), model: z.string().min(1).max(500),
})
export type ProjectModelKind = z.infer<typeof projectModelKind>
export type ProjectModelSelection = z.infer<typeof projectModelSelection>
export type ProjectModelOption = ProjectModelSelection & { kind: ProjectModelKind; configName: string; label?: string }

export function projectModelOptions(filters: { configId?: number; imageMode?: 'text' | 'reference'; midjourneyImagineOnly?: boolean } = {}): ProjectModelOption[] {
  const configs = schema.aiServiceConfigs
  const groupMap = getAiConfigGroupIdsMap()
  const rows = db.select({
    id: configs.id, name: configs.name, serviceType: configs.serviceType,
    provider: configs.provider, baseUrl: configs.baseUrl, model: configs.model, settings: configs.settings,
    ownerUsername: configs.ownerUsername, ownerGroupId: configs.ownerGroupId,
  }).from(configs).where(and(eq(configs.isActive, true), inArray(configs.serviceType, projectModelKind.options),
    filters.configId === undefined ? undefined : eq(configs.id, filters.configId)))
    .orderBy(desc(configs.priority), configs.id).all()
    .map(row => ({ ...row, ownerGroupIds: groupMap.get(row.id) ?? (row.ownerGroupId ? [row.ownerGroupId] : []) }))
    .filter(row => filters.configId !== undefined ? canAccessAiConfigRow(row) : canListAiConfigRow(row))

  const options = rows.flatMap(row => {
    const kind = row.serviceType as ProjectModelKind
    const provider = row.provider || ''
    if (!isOfficialProvider(kind, provider) || (filters.midjourneyImagineOnly && kind !== 'image')) return []
    let models: unknown
    try { models = JSON.parse(row.model ?? '[]') } catch { return [] }
    if (!Array.isArray(models)) return []
    const comfyui = kind === 'image' && filters.imageMode ? parseComfySettings(row.settings) : undefined
    let labels: Record<string, string> | undefined
    if (provider === 'jimeng-image' || provider === 'libtv-image') {
      try { labels = JSON.parse(row.settings || '{}').imageModelLabels } catch { /* 保留原模型 ID */ }
    }
    return [...new Set(models)].flatMap(model => {
      if (typeof model !== 'string' || !model.trim()) return []
      if (filters.midjourneyImagineOnly && !isMidjourneyImagine({ provider, baseUrl: row.baseUrl, model })) return []
      if (kind === 'image' && filters.imageMode) {
        try { assertImageMode({ provider, baseUrl: row.baseUrl, model, comfyui }, filters.imageMode) }
        catch { return [] }
      }
      return [{ kind, configId: row.id, model, configName: row.name, ...(labels?.[model] && { label: labels[model] }) }]
    })
  })
  const defaults = { text: getGlobalDefaultModel('text'), image: getGlobalDefaultModel('image') }
  const isDefault = (option: ProjectModelOption) => defaults[option.kind]?.configId === option.configId && defaults[option.kind]?.model === option.model
  // If a default is not eligible for a filtered view, preserve the view's existing order.
  return options.sort((a, b) => Number(isDefault(b)) - Number(isDefault(a)))
}
