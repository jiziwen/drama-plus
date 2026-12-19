import { agyLocal } from './agyAvailability'
import { api } from '~/composables/useApi'

export interface AgyCliTextModelChoice {
  key: string
  model: string
  label?: string
  provider: string
  configId: number
  configName: string
}

export interface AgyCliModelEntry {
  id: string
  label: string
}

export interface AgyCliStatus {
  enabled: boolean
  provider?: string
  configId?: number
  configName?: string
  maxConcurrency?: number
  models: AgyCliModelEntry[]
}

export async function fetchAgyCliStatus(): Promise<AgyCliStatus> {
  if (!agyLocal) return { enabled: false, models: [] }
  try {
    const data = await api.get<AgyCliStatus>('/agy-cli/status')
    if (!data?.enabled || !data.configId || !Array.isArray(data.models)) {
      return { enabled: false, models: [] }
    }
    return data
  } catch {
    return { enabled: false, models: [] }
  }
}

export async function fetchAgyCliTextOptions(): Promise<AgyCliTextModelChoice[]> {
  const status = await fetchAgyCliStatus()
  if (!status.enabled || !status.configId || !status.models.length) return []
  const provider = status.provider || 'agy-cli'
  const configName = status.configName || 'Antigravity CLI'
  return status.models
    .filter(item => typeof item?.id === 'string' && item.id.trim())
    .map(item => {
      const model = item.id.trim()
      return {
        key: `${status.configId}:${model}`,
        model,
        label: item.label?.trim() || model,
        provider,
        configId: status.configId!,
        configName,
      }
    })
}
