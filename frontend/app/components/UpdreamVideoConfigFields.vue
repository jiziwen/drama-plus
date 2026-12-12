<template>
  <div class="field">
    <div v-if="hasApiKey" class="catalog-actions">
      <span class="field-label">API Key</span>
      <span class="tag tag-success" role="status">{{ t('settings.updream.savedKey') }}</span>
      <button v-if="!replacingKey" type="button" class="btn btn-ghost btn-sm" :disabled="disabled" @click="replacingKey = true">
        {{ t('settings.updream.replaceKey') }}
      </button>
      <button v-else type="button" class="btn btn-ghost btn-sm" :disabled="disabled" @click="cancelReplacement">
        {{ t('settings.updream.cancelReplaceKey') }}
      </button>
    </div>
    <label v-if="!hasApiKey || replacingKey" class="field">
      <span class="field-label">{{ hasApiKey ? t('settings.updream.newKey') : 'API Key' }}</span>
      <input
        v-model="apiKey"
        class="input"
        type="password"
        autocomplete="new-password"
        :disabled="disabled"
        :placeholder="t(hasApiKey ? 'settings.updream.keepKey' : 'settings.updream.enterKey')"
      />
      <span v-if="missingApiKey" class="field-hint">{{ t('settings.updream.keyRequired') }}</span>
    </label>
    <label class="field">
      <span class="field-label">{{ t('settings.updream.projectId') }}</span>
      <input v-model.trim="projectId" class="input" type="text" autocomplete="off" spellcheck="false" :disabled="disabled" :placeholder="t('settings.updream.projectPlaceholder')" />
      <span class="field-hint">{{ t('settings.updream.projectHint') }}</span>
    </label>
    <div class="catalog-actions">
      <button type="button" class="btn btn-sm" :disabled="disabled || missingApiKey || catalogs.projects.loading" @click="loadCatalog('projects')">
        <Loader2 v-if="catalogs.projects.loading" :size="13" class="animate-spin" aria-hidden="true" />
        {{ t(catalogs.projects.loading ? 'settings.updream.loadingProjects' : 'settings.updream.loadProjects') }}
      </button>
      <BaseSelect
        v-if="projectOptions.length"
        class="catalog-select"
        :model-value="projectId"
        :options="projectOptions"
        :disabled="disabled || catalogs.projects.loading"
        :placeholder="t('settings.updream.selectProject')"
        :aria-label="t('settings.updream.selectProject')"
        @update:model-value="selectProject"
      />
    </div>
    <span v-if="catalogs.projects.error" class="field-hint" role="alert">{{ catalogs.projects.error }}</span>
    <span v-else-if="catalogs.projects.items?.length === 0" class="field-hint" role="status">{{ t('settings.updream.noProjects') }}</span>
    <div class="catalog-actions">
      <button type="button" class="btn btn-sm" :disabled="disabled || missingApiKey || catalogs.models.loading" @click="loadCatalog('models')">
        <Loader2 v-if="catalogs.models.loading" :size="13" class="animate-spin" aria-hidden="true" />
        {{ t(catalogs.models.loading ? 'settings.updream.loadingModels' : 'settings.updream.loadModels') }}
      </button>
      <BaseSelect
        v-if="modelOptions.length"
        class="catalog-select"
        :options="modelOptions"
        :disabled="disabled || catalogs.models.loading"
        :placeholder="t('settings.updream.addModel')"
        :aria-label="t('settings.updream.addModel')"
        @update:model-value="addModel"
      />
    </div>
    <span v-if="catalogs.models.error" class="field-hint" role="alert">{{ catalogs.models.error }}</span>
    <span v-else-if="catalogs.models.items && !modelOptions.length" class="field-hint" role="status">
      {{ t(catalogs.models.items.length ? 'settings.updream.allModelsAdded' : 'settings.updream.noModels') }}
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import BaseSelect from '~/components/BaseSelect.vue'
import { aiConfigAPI } from '~/composables/useApi'

type CatalogKind = 'models' | 'projects'
type CatalogItem = { id: string; name: string }
type CatalogState = { items?: CatalogItem[]; loading: boolean; error: string }
const apiKey = defineModel<string>('apiKey', { required: true })
const projectId = defineModel<string>('projectId', { required: true })
const props = defineProps<{
  configId: number | null
  hasApiKey: boolean
  missingApiKey: boolean
  selectedModels: readonly string[]
  disabled: boolean
}>()
const emit = defineEmits<{ addModel: [id: string] }>()
const { t } = useI18n()
const replacingKey = ref(false)
const catalogs = reactive<Record<CatalogKind, CatalogState>>({
  models: { loading: false, error: '' },
  projects: { loading: false, error: '' },
})
let requestVersion = 0

function asOption(item: CatalogItem) {
  return { value: item.id, label: item.name === item.id ? item.id : `${item.name} · ${item.id}` }
}

const projectOptions = computed(() => (catalogs.projects.items ?? []).map(asOption))
const modelOptions = computed(() => (catalogs.models.items ?? [])
  .filter(model => !props.selectedModels.includes(model.id))
  .map(asOption))

function cancelReplacement() {
  apiKey.value = ''
  replacingKey.value = false
}

function selectProject(id: string | number) {
  if (typeof id === 'string' && projectOptions.value.some(option => option.value === id)) projectId.value = id
}

function addModel(id: string | number) {
  if (typeof id === 'string' && modelOptions.value.some(option => option.value === id)) emit('addModel', id)
}

async function loadCatalog(kind: CatalogKind) {
  const state = catalogs[kind]
  if (props.disabled || props.missingApiKey || state.loading) return
  const version = requestVersion
  const key = apiKey.value.trim()
  const configId = props.configId
  const credentials = { ...(key && { api_key: key }), ...(configId && { config_id: configId }) }
  state.loading = true
  state.error = ''
  try {
    const items = kind === 'models' ? (await aiConfigAPI.updreamModels(credentials)).models
      : (await aiConfigAPI.updreamProjects(credentials)).projects
    if (version !== requestVersion) return
    state.items = items
    if (kind === 'projects' && items.length === 1 && !projectId.value.trim()) projectId.value = items[0].id
  } catch (caught) {
    if (version === requestVersion) state.error = caught instanceof Error && caught.message
      ? caught.message : t(kind === 'models' ? 'settings.updream.loadModelsFailed' : 'settings.updream.loadProjectsFailed')
  } finally {
    if (version === requestVersion) state.loading = false
  }
}

watch([apiKey, () => props.configId], () => {
  requestVersion++
  for (const state of Object.values(catalogs)) {
    state.items = undefined
    state.loading = false
    state.error = ''
  }
}, { flush: 'sync' })
watch(() => props.configId, () => { replacingKey.value = false })
onBeforeUnmount(() => { requestVersion++ })
</script>

<style scoped>
.catalog-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.catalog-select { flex: 1 1 200px; min-width: 0; }
</style>
