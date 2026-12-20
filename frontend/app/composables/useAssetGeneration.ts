export type AssetGenerationMode = 'text' | 'reference'
export interface AssetModelOption { key: string; model: string; configId: number; provider: string; configName: string; label?: string; blend?: true }

function models(config: any): string[] {
  if (Array.isArray(config.model)) return config.model.filter((x: unknown) => typeof x === 'string' && x)
  try { const value = JSON.parse(config.model); return Array.isArray(value) ? value : [value] } catch { return config.model ? [config.model] : [] }
}

function isMidjourneyModel(config: any, model: string): boolean {
  const provider = String(config.provider || '').toLowerCase()
  if (provider === 'midjourney') return true
  if (provider !== 'openai' || !['mj_imagine', 'mj_blend'].includes(model)) return false
  try { return new URL(config.base_url ?? config.baseUrl).hostname === 'api.hllapi.vip' } catch { return false }
}

function supportsAssetMode(config: any, model: string, mode: AssetGenerationMode, withReferences: boolean): boolean {
  const needsReferences = mode === 'reference' || withReferences
  if (config.provider === 'jimeng-image') return true
  if (config.provider === 'libtv-image') return model !== 'qwen-edit' || needsReferences
  if (config.provider !== 'comfyui') return !needsReferences || (['openai', 'gemini', '302ai'].includes(config.provider) && !/^dall-e/i.test(model))
  const settings = config.comfyui || {}
  if (settings.workflow) return !needsReferences || !!(settings.referenceNode && settings.referencePrefix && settings.maxReferences !== 0)
  if (mode === 'text' && withReferences) return model === 'wf-image'
  return mode === 'reference' ? ['wf-image', 'wf-qwen-image'].includes(model) : ['wf-image', 'wf-z-image', 'wf-z-scene'].includes(model)
}

export function assetModelOptions(configs: any[], mode: AssetGenerationMode = 'text', withReferences = false): AssetModelOption[] {
  const active = configs.filter(c => c.is_active ?? c.isActive).sort((a, b) => (b.priority || 0) - (a.priority || 0))
  const defaultConfig = active.find(c => c.global_default_model)
  const defaultKey = defaultConfig ? `${defaultConfig.id}/${defaultConfig.global_default_model}` : ''
  const options = active.flatMap(config =>
    models(config).flatMap(model => {
      const midjourney = isMidjourneyModel(config, model)
      const blend = midjourney && model === 'mj_blend'
      if (midjourney && model !== 'mj_imagine' && !(blend && mode === 'reference')) return []
      if (!midjourney && !supportsAssetMode(config, model, mode, withReferences)) return []
      return [{
        key: `${config.id}/${model}`, model, configId: Number(config.id),
        ...(config.image_model_labels?.[model] && { label: config.image_model_labels[model] }),
        provider: config.provider, configName: config.name || config.provider, ...(blend && { blend: true as const }),
      }]
    }))
  return options.sort((a, b) => Number(b.key === defaultKey) - Number(a.key === defaultKey))
}

function fields(mode: AssetGenerationMode) { return mode === 'reference' ? ['reference_model', 'reference_config_id', 'referenceModel', 'referenceConfigId'] : ['image_model', 'image_config_id', 'imageModel', 'imageConfigId'] }

export function assetModelKey(item: any, mode: AssetGenerationMode, options: AssetModelOption[] = []): string {
  const [modelField, configField, camelModel, camelConfig] = fields(mode)
  const model = item && modelField in item ? item[modelField] : item?.[camelModel]
  const configId = item && configField in item ? item[configField] : item?.[camelConfig]
  if (!model && !configId) return ''
  return `${configId || 0}/${model || ''}`
}

export function assetModelPatch(key: string, mode: AssetGenerationMode, options: AssetModelOption[]) {
  const [modelField, configField] = fields(mode)
  if (!key) return { [modelField]: null, [configField]: null }
  const option = options.find(o => o.key === key)
  if (!option) throw new Error('已选模型不可用，请重新选择')
  return { [modelField]: option.model, [configField]: option.configId }
}

export function resolveAssetModel(item: any, mode: AssetGenerationMode, options: AssetModelOption[], inheritedKey = ''): { model?: string; configId?: number } {
  const saved = assetModelKey(item, mode, options)
  const key = saved || inheritedKey
  if (!key) return {}
  let option = options.find(o => o.key === key)
  // The top bar historically persisted provider[:configId]/model keys.
  if (!saved && !option) {
    const slash = key.indexOf('/')
    const prefix = key.slice(0, slash)
    const model = slash < 0 ? key : key.slice(slash + 1)
    const matches = options.filter(o => o.model === model && (slash < 0 || prefix === o.provider || prefix === `${o.provider}:${o.configId}`))
    if (matches.length === 1) option = matches[0]
  }
  if (!option) throw new Error('已选模型不支持当前生成方式或已停用，请重新选择')
  return { model: option.model, configId: option.configId }
}

export function assetReferences(item: any): string[] {
  const value = item && 'reference_images' in item ? item.reference_images : item?.referenceImages
  try { const refs = typeof value === 'string' ? JSON.parse(value) : value; return Array.isArray(refs) ? uniqueAssetReferences(refs).slice(0, 4) : [] } catch { return [] }
}

export function canonicalAssetReference(source: string): string {
  return source.trim().replace(/^\/(?=static\/)/, '')
}

export function uniqueAssetReferences(sources: unknown[]): string[] {
  return [...new Set(sources.filter((source): source is string => typeof source === 'string' && !!source.trim()).map(canonicalAssetReference))]
}

export function assetReferenceSrc(source: string): string {
  return /^(https?:|data:|blob:|\/)/.test(source) ? source : `/${source}`
}
