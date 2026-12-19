<template>
  <div class="sv-model-select">
    <span class="sv-model-label">视频模型</span>
    <BaseSelect
      :model-value="selectedKey"
      :options="selectOptions"
      :placeholder="loading ? '读取模型中…' : '暂无可用视频模型'"
      :disabled="loading"
      :searchable="options.length > 8"
      variant="inspector"
      aria-label="视频模型"
      menu-class="vp-workspace-menu"
      @update:model-value="selectModel"
    >
      <template #label="{ option }">
        <span class="sv-model-option">
          <span>{{ option.displayModel }}</span>
          <small>{{ option.disabled ? '当前适配器不支持' : option.serviceName }}</small>
        </span>
      </template>
    </BaseSelect>
    <span class="sv-model-hint">{{ hint }}</span>
  </div>
</template>

<script lang="ts">
type CatalogOption = {
  provider: string
  key: string
  serviceName: string
  minDuration: number
  maxDuration: number
  wholeSeconds: boolean
  configId: number
  model: string
  maxReferences: number | null
  maxTotalReferences: number | null
  maxVideoReferences?: number | null
  maxAudioReferences: number | null
  maxAudioDuration: number
}
type ModelCatalog = { globalKey: string; options: CatalogOption[] }
type CatalogCache = {
  revision: number
  groupRevision: number
  activeGroup: string
  username?: string
  snapshot?: { catalog: ModelCatalog; expiresAt: number }
  pending?: Promise<ModelCatalog>
}
const catalogCache = new WeakMap<object, CatalogCache>()
const catalogMaxAge = 5 * 60_000
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { aiConfigAPI } from '~/composables/useApi'
import { scriptVideoCapabilities } from '../../../backend/src/services/script-video-capabilities'

type Selection = Omit<CatalogOption, 'provider' | 'serviceName'> & { label: string; provider?: string }
type Config = {
  id: number
  name?: string
  provider: string
  model: string[]
  comfyui?: Parameters<typeof scriptVideoCapabilities>[2]
  is_active?: boolean | number
  priority?: number
  global_default_model?: string | null
}
const props = defineProps<{ modelValue?: string }>()
const emit = defineEmits<{
  'update:modelValue': [key: string]
  change: [selection: Selection]
  loading: [loading: boolean]
}>()
const { revision: settingsRevision } = useSettingsPanel()
const { account } = useSiteSession()
const activeGroupState = typeof useActiveGroup === 'function' ? useActiveGroup() : null
const activeGroup = computed(() => activeGroupState?.activeGroup?.value ?? 'all')
const groupRevision = computed(() => activeGroupState?.revision?.value ?? 0)
const groupLoaded = computed(() => activeGroupState?.loaded?.value ?? true)
const ensureGroupLoaded = () => activeGroupState?.ensureLoaded?.() ?? Promise.resolve()
const username = computed(() => account.value?.username)
const app = useNuxtApp()
function currentCache() {
  const entry = catalogCache.get(app)
  if (
    entry
    && entry.revision === settingsRevision.value
    && entry.groupRevision === groupRevision.value
    && entry.activeGroup === activeGroup.value
    && entry.username === username.value
  ) return entry
  const next: CatalogCache = {
    revision: settingsRevision.value,
    groupRevision: groupRevision.value,
    activeGroup: activeGroup.value,
    username: username.value,
  }
  catalogCache.set(app, next)
  return next
}
function freshCatalog(entry: CatalogCache) {
  return entry.snapshot && entry.snapshot.expiresAt > Date.now() ? entry.snapshot.catalog : undefined
}
const catalog = shallowRef(freshCatalog(currentCache()))
const modelLabel = useModelLabel()
const options = computed(() => (catalog.value?.options ?? []).map(option => {
  const name = modelLabel(option.model)
  const suffix = ` · ${option.serviceName}`
  const displayModel = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
  return { ...option, displayModel, label: `${displayModel}${suffix}` }
}))
const globalKey = computed(() => catalog.value?.globalKey ?? '')
const globalOption = computed(() => options.value.find(option => option.key === globalKey.value))
const fallbackOption = computed(() => !globalKey.value ? options.value.find(option => ['jimeng', 'libtv'].includes(option.provider || '') && option.maxDuration > 0) : undefined)
const followLabel = computed(() => globalOption.value ? `跟随全局默认 · ${globalOption.value.label}`
  : globalKey.value ? '跟随全局默认 · 模型不可用' : fallbackOption.value ? `自动选择 · ${fallbackOption.value.label}` : '跟随全局默认 · 未配置')
const selectOptions = computed(() => [
  { value: '', label: followLabel.value, displayModel: followLabel.value, serviceName: '', disabled: false },
  ...options.value.map(option => ({
    value: option.key, label: option.label, displayModel: option.displayModel, serviceName: option.serviceName, disabled: !option.maxDuration,
  })),
  ...(selectedKey.value && !options.value.some(option => option.key === selectedKey.value)
    ? [{ value: selectedKey.value, label: '已选模型不可用', displayModel: '已选模型不可用', serviceName: '', disabled: true }] : []),
])
const loading = ref(!catalog.value)
const loadFailed = ref(false)
watch(loading, value => emit('loading', value), { immediate: true })
const selectedKey = computed(() => props.modelValue || '')
const selected = computed(() => selectedKey.value ? options.value.find(option => option.key === selectedKey.value && option.maxDuration)
  : globalKey.value ? (globalOption.value?.maxDuration ? globalOption.value : undefined) : fallbackOption.value)
const hint = computed(() => {
  if (loading.value) return '正在读取视频服务配置'
  if (loadFailed.value) return '未能读取模型配置，请检查服务连接'
  if (!selected.value) return selectedKey.value ? '已选模型不可用，请重新选择视频模型'
    : globalKey.value ? '全局默认模型不支持当前剧本转视频流程，请选择其他模型或修改全局默认。' : '请在设置中启用支持的视频模型'
  const { provider, minDuration, maxDuration, maxReferences, maxVideoReferences, maxAudioReferences, maxAudioDuration, maxTotalReferences } = selected.value
  if (['jimeng', 'libtv', 'updream'].includes(provider) && maxVideoReferences) {
    const total = maxTotalReferences === null ? '' : `，合计最多 ${maxTotalReferences} 项`
    const duration = maxAudioDuration > 0 ? `（总长不超过 ${maxAudioDuration} 秒）` : ''
    return `单段 ${minDuration}–${maxDuration} 秒。最多 ${maxReferences} 张参考图、${maxVideoReferences} 段参考视频和 ${maxAudioReferences} 段参考音频${duration}${total}。`
  }
  if (maxAudioReferences === null) return '本流程单段最长 30 秒，实际时长和参考素材限制以所选模型为准。'
  const imageLimit = maxReferences !== null ? `最多 ${maxReferences} 张参考图，` : ''
  const audioDuration = maxAudioDuration > 0 ? `，合计不超过 ${maxAudioDuration} 秒` : ''
  const audio = maxAudioReferences
    ? `支持最多 ${maxAudioReferences} 段角色声音参考${audioDuration}。`
    : '当前模型不支持角色声音参考。'
  return `本流程单段最长 ${maxDuration} 秒，${imageLimit}${audio}`
})
function selectModel(key: string | number) {
  if (key === '') { emit('update:modelValue', ''); return }
  const option = options.value.find(item => item.key === key && item.maxDuration)
  if (option) emit('update:modelValue', option.key)
}
watch([selected, selectedKey, loading], ([value, key, isLoading]) => {
  if (isLoading) return
  if (value) emit('change', { ...value, key })
  else emit('change', { key, label: '模型不可用', minDuration: 1, maxDuration: 0, wholeSeconds: true, configId: 0, model: '', maxReferences: null, maxTotalReferences: null, maxAudioReferences: 0, maxAudioDuration: 0 })
}, { immediate: true })
function buildCatalog(result: unknown): ModelCatalog {
  const configs = Array.isArray(result) ? result as Config[] : []
  const global = configs.find(config => config.is_active && typeof config.global_default_model === 'string' && config.global_default_model)
  return {
    globalKey: global ? `config:${global.id}:${global.global_default_model}` : '',
    options: configs.filter(config => config.is_active && Number.isSafeInteger(config.id) && config.id > 0 && Array.isArray(config.model))
      .sort((a, b) => (b.priority || 0) - (a.priority || 0))
      .flatMap(config => [...new Set(config.model.filter(model => typeof model === 'string' && model.trim()))].map(model => {
        const capabilities = scriptVideoCapabilities(config.provider || '', model, config.comfyui)
        return {
          key: `config:${config.id}:${model}`, configId: config.id, model, provider: config.provider,
          serviceName: config.name || config.provider,
          minDuration: capabilities?.minDuration ?? 1,
          maxDuration: capabilities?.maxDuration ?? 0,
          wholeSeconds: capabilities?.wholeSeconds ?? true,
          maxReferences: capabilities ? capabilities.maxReferences : null,
          maxTotalReferences: capabilities ? capabilities.maxTotalReferences : null,
          maxVideoReferences: capabilities?.maxVideoReferences,
          maxAudioReferences: capabilities ? capabilities.maxAudioReferences : 0,
          maxAudioDuration: capabilities?.maxAudioDuration ?? 0,
        }
      })),
  }
}
let loadVersion = 0
async function loadConfigs() {
  const version = ++loadVersion
  if (!groupLoaded.value) {
    await ensureGroupLoaded()
    if (version !== loadVersion) return
  }
  const entry = currentCache()
  const fresh = freshCatalog(entry)
  loadFailed.value = false
  if (fresh) {
    catalog.value = fresh
    loading.value = false
    return
  }
  loading.value = true
  const active = () => version === loadVersion && entry === currentCache()
  try {
    // Reuse only picker metadata when the workspace remounts for a new episode.
    const result = await (entry.pending ??= aiConfigAPI.list('video').then(buildCatalog).then(result => {
      entry.snapshot = { catalog: result, expiresAt: Date.now() + catalogMaxAge }
      return result
    }).finally(() => { entry.pending = undefined }))
    if (active()) catalog.value = result
  } catch {
    if (active()) { loadFailed.value = true; catalog.value = undefined }
  } finally { if (active()) loading.value = false }
}
onMounted(loadConfigs)
onBeforeUnmount(() => { loadVersion++ })
watch([settingsRevision, username, activeGroup, groupRevision], loadConfigs)
</script>

<style scoped>
.sv-model-select {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  color: var(--text-2);
  font-size: 11px;
}
.sv-model-label {
  font-weight: 500;
}
.sv-model-select :deep(.base-select-trigger) {
  min-height: 44px;
}
.sv-model-option {
  display: grid;
  gap: 3px;
  line-height: 1.2;
}
.sv-model-option small {
  color: var(--text-2);
  font-size: 10px;
}
.sv-model-select :deep(.base-select-trigger) .sv-model-option > * {
  overflow: hidden;
  text-overflow: ellipsis;
}
.sv-model-hint {
  color: var(--text-3);
  font-size: 10px;
  line-height: 1.5;
}
</style>
