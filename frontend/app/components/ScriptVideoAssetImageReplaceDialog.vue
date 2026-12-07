<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="vp-img-replace-dialog"
      :aria-labelledby="titleId"
      @cancel="onCancel"
      @keydown.esc.stop
      @close="onClose"
      @paste="onDialogPaste"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent="onDragOver"
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
    >
      <header class="vp-replace-head">
        <div class="vp-replace-heading">
          <h2 :id="titleId">
            <Images :size="16" aria-hidden="true" />
            <span>替换资产图片</span>
            <small v-if="targetAsset">· {{ targetAsset.name }}</small>
          </h2>
          <p class="vp-replace-subtitle">
            支持上传、拖拽或 Ctrl/Cmd+V 粘贴本地图片，也可直接选用其他项目已有图片（仅替换图片，保留当前名称、提示词与分镜绑定）。
          </p>
        </div>
        <button type="button" class="btn btn-icon" aria-label="关闭替换图片弹窗" :disabled="busy" @click="close">
          <X :size="17" />
        </button>
      </header>

      <div v-if="targetAsset" class="vp-replace-body">
        <section class="vp-replace-upload-section" aria-label="上传本地图片">
          <div
            class="vp-replace-dropzone"
            :class="{ 'is-dragging': dragging, 'is-disabled': busy }"
            role="button"
            tabindex="0"
            :aria-disabled="busy"
            aria-label="选择、拖拽或粘贴本地图片替换"
            @click="openFilePicker"
            @keydown.enter.prevent="openFilePicker"
            @keydown.space.prevent="openFilePicker"
          >
            <input
              ref="fileInput"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              class="vp-replace-hidden-file"
              :disabled="busy"
              @click.stop
              @change="onFileChange"
            />
            <div class="vp-replace-dropzone-copy">
              <Upload :size="16" aria-hidden="true" />
              <span>
                <template v-if="dragging">松开鼠标即可上传并替换当前资产图片</template>
                <template v-else>点击选择本地图片、拖拽图片到此处，或直接 Ctrl/Cmd+V 粘贴（PNG / JPEG / WebP）</template>
              </span>
            </div>
            <span class="btn btn-sm vp-replace-upload-cta">选择本地图片</span>
          </div>
          <p v-if="localError" class="vp-replace-error" role="alert">{{ localError }}</p>
        </section>

        <section class="vp-replace-library-section" aria-label="从项目图库选择图片">
          <div class="vp-replace-section-head">
            <span class="vp-replace-label">从已有项目图库选择</span>
            <div class="vp-replace-head-meta">
              <span v-if="!loading && !error" class="vp-replace-count">匹配 {{ filteredResult.items.length }} 张</span>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="busy || loading"
                title="刷新项目图库"
                aria-label="刷新项目图库"
                @click="emit('reload')"
              >
                <RefreshCw :size="12" :class="{ 'animate-spin': loading }" aria-hidden="true" />
                刷新
              </button>
            </div>
          </div>

          <div class="vp-replace-toolbar">
            <BaseSelect
              :model-value="selectedScope"
              :options="scopeOptions"
              :searchable="scopeOptions.length > 6"
              :disabled="busy || loading"
              :teleport-to="menuHost || dialog || 'body'"
              placeholder="选择图片来源项目"
              aria-label="选择图片来源项目"
              menu-class="vp-workspace-menu"
              @update:model-value="onSelectScope"
            />
            <label class="vp-replace-search">
              <Search :size="13" aria-hidden="true" />
              <input
                v-model="searchQuery"
                type="search"
                class="input"
                placeholder="搜索资产名、版本、别名或项目…"
                aria-label="搜索候选资产图片"
                :disabled="busy"
              />
            </label>
          </div>

          <div class="vp-replace-kind-tabs" role="tablist" aria-label="按资产类型筛选">
            <button
              v-for="tab in CROSS_PROJECT_KIND_TABS"
              :key="tab.value"
              type="button"
              role="tab"
              class="vp-replace-kind-tab"
              :class="{ 'is-active': selectedKind === tab.value }"
              :aria-selected="selectedKind === tab.value"
              :disabled="busy"
              @click="selectedKind = tab.value"
            >
              <span>{{ tab.label }}</span>
              <small>{{ filteredResult.countsByKind[tab.value] }}</small>
            </button>
          </div>

          <ScriptVideoAssetImageReplaceGrid
            :items="filteredResult.items"
            :has-any-items="library.items.length > 0"
            :selected-scope="selectedScope"
            :has-active-filter="Boolean(searchQuery.trim() || selectedKind !== 'all')"
            :loading="loading"
            :error="error"
            :busy="busy"
            @reload="emit('reload')"
            @choose="chooseItem"
            @reset-filters="resetFilters"
            @preview="emit('preview', $event)"
          />
        </section>
      </div>

      <div ref="menuHost" class="vp-replace-menu-host" />
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Images, RefreshCw, Search, Upload, X } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import ScriptVideoAssetImageReplaceGrid from '~/components/ScriptVideoAssetImageReplaceGrid.vue'
import {
  buildCrossProjectScopeOptions,
  CROSS_PROJECT_KIND_TABS,
  rankAndFilterCrossProjectImages,
  resolveDefaultCrossProjectScope,
  SCOPE_ALL_OTHER,
  validateReplaceImageFile,
  type CrossProjectImageItem,
  type CrossProjectImageLibrary,
  type CrossProjectKindFilter,
  type RankedCrossProjectImageItem,
  type ReplaceImageTargetAsset,
} from '~/utils/scriptVideoCrossProjectImages'

const props = withDefaults(defineProps<{
  currentProjectId: string
  library: CrossProjectImageLibrary
  loading?: boolean
  error?: string
  busy?: boolean
}>(), {
  loading: false,
  error: '',
  busy: false,
})

const emit = defineEmits<{
  reload: []
  'select-file': [payload: { assetId: string; file: File }]
  'select-item': [payload: { assetId: string; item: CrossProjectImageItem }]
  preview: [payload: { image: string; name: string; trigger: EventTarget | null }]
}>()

const titleId = useId()
const dialog = ref<HTMLDialogElement>()
const menuHost = ref<HTMLElement>()
const fileInput = ref<HTMLInputElement>()

const targetAsset = ref<ReplaceImageTargetAsset>()
const selectedScope = ref<string>(SCOPE_ALL_OTHER)
const rememberedScope = ref<string>('')
const scopeTouched = ref(false)
const selectedKind = ref<CrossProjectKindFilter>('all')
const searchQuery = ref('')
const localError = ref('')
const dragging = ref(false)
let dragDepth = 0
let returnFocus: HTMLElement | undefined

const scopeOptions = computed(() =>
  buildCrossProjectScopeOptions(props.library, props.currentProjectId, targetAsset.value?.id ?? ''),
)

const filteredResult = computed(() => {
  if (!targetAsset.value) {
    return {
      items: [],
      countsByKind: { all: 0, character: 0, scene: 0, prop: 0, creature: 0 },
      totalInScope: 0,
    }
  }
  return rankAndFilterCrossProjectImages({
    items: props.library.items,
    currentProjectId: props.currentProjectId,
    target: targetAsset.value,
    scope: selectedScope.value,
    kindFilter: selectedKind.value,
    query: searchQuery.value,
  })
})

watch(() => props.library, (lib) => {
  if (!targetAsset.value) return
  const validValues = new Set(buildCrossProjectScopeOptions(lib, props.currentProjectId, targetAsset.value.id).map(opt => opt.value))
  if (!scopeTouched.value || !validValues.has(selectedScope.value)) {
    selectedScope.value = resolveDefaultCrossProjectScope(lib, props.currentProjectId, targetAsset.value.id, rememberedScope.value)
  }
})

async function open(asset: ReplaceImageTargetAsset, source?: EventTarget | null) {
  const el = dialog.value
  if (!el || el.open) return
  targetAsset.value = { ...asset, aliases: asset.aliases ? [...asset.aliases] : undefined }
  scopeTouched.value = false
  selectedScope.value = resolveDefaultCrossProjectScope(props.library, props.currentProjectId, asset.id, rememberedScope.value)
  selectedKind.value = 'all'
  searchQuery.value = ''
  localError.value = ''
  dragging.value = false
  dragDepth = 0
  returnFocus = source instanceof HTMLElement ? source : undefined
  await nextTick()
  if (el.isConnected && !el.open) el.showModal()
}

function close() {
  if (props.busy) return
  dialog.value?.close()
}

function onCancel(event: Event) {
  if (props.busy) {
    event.preventDefault()
    return
  }
  event.stopPropagation()
}

function onClose() {
  targetAsset.value = undefined
  localError.value = ''
  dragging.value = false
  dragDepth = 0
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  returnFocus = undefined
}

function onSelectScope(value: string | number) {
  const next = String(value || SCOPE_ALL_OTHER)
  scopeTouched.value = true
  selectedScope.value = next
  rememberedScope.value = next
}

function resetFilters() {
  searchQuery.value = ''
  selectedKind.value = 'all'
}

function openFilePicker() {
  if (props.busy) return
  fileInput.value?.click()
}

function submitFile(file: File | undefined) {
  if (!file || props.busy || !targetAsset.value) return
  const validationError = validateReplaceImageFile(file)
  if (validationError) {
    localError.value = validationError
    return
  }
  localError.value = ''
  const assetId = targetAsset.value.id
  dialog.value?.close()
  emit('select-file', { assetId, file })
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  submitFile(file)
}

function chooseItem(item: RankedCrossProjectImageItem) {
  if (props.busy || !targetAsset.value || item.isCurrentImage) return
  const assetId = targetAsset.value.id
  dialog.value?.close()
  emit('select-item', { assetId, item })
}

function hasFilePayload(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes('Files'))
}

function onDragEnter(event: DragEvent) {
  if (props.busy || !hasFilePayload(event)) return
  dragDepth++
  dragging.value = true
}

function onDragOver(event: DragEvent) {
  if (props.busy || !hasFilePayload(event)) return
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dragging.value = true
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dragging.value = false
}

function onDrop(event: DragEvent) {
  dragDepth = 0
  dragging.value = false
  if (props.busy) return
  submitFile(event.dataTransfer?.files?.[0])
}

function onDialogPaste(event: ClipboardEvent) {
  if (props.busy) return
  const items = [...(event.clipboardData?.items || [])]
  const imageFile = items
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile())
    .find((file): file is File => Boolean(file))
  if (!imageFile) return
  event.preventDefault()
  submitFile(imageFile)
}

defineExpose({ open, close })
</script>

<style scoped>
.vp-img-replace-dialog { width: min(820px, 95vw); max-width: 95vw; max-height: 90dvh; margin: auto; padding: 0; overflow: visible; border: 1px solid var(--surface-outline-strong); border-radius: 14px; background: var(--surface-raised); color: var(--text-1); box-shadow: 0 24px 64px rgb(0 0 0 / 55%); }
.vp-img-replace-dialog::backdrop { background: rgb(0 0 0 / 68%); }
.vp-replace-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 20px 14px; border-bottom: 1px solid var(--surface-outline); }
.vp-replace-heading { min-width: 0; }
.vp-replace-heading h2 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 16px; color: var(--text-0); flex-wrap: wrap; }
.vp-replace-heading h2 small { font-size: 13px; font-weight: 500; color: var(--text-2); }
.vp-replace-subtitle { margin: 5px 0 0; font-size: 12px; color: var(--text-3); line-height: 1.45; }
.vp-replace-body { display: flex; flex-direction: column; gap: 16px; padding: 16px 20px 20px; max-height: calc(90dvh - 84px); overflow-y: auto; }
.vp-replace-upload-section, .vp-replace-library-section { display: flex; flex-direction: column; gap: 10px; }
.vp-replace-dropzone { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border: 1.5px dashed var(--surface-outline-strong); border-radius: 10px; background: var(--surface-input); color: var(--text-2); font-size: 12.5px; cursor: pointer; transition: border-color 0.16s ease, background 0.16s ease; }
.vp-replace-dropzone:hover:not(.is-disabled), .vp-replace-dropzone:focus-visible:not(.is-disabled), .vp-replace-dropzone.is-dragging { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--surface-input)); color: var(--text-0); outline: none; }
.vp-replace-dropzone.is-disabled { opacity: 0.6; cursor: not-allowed; }
.vp-replace-dropzone-copy { display: flex; align-items: center; gap: 9px; min-width: 0; line-height: 1.4; }
.vp-replace-upload-cta { flex-shrink: 0; pointer-events: none; }
.vp-replace-hidden-file { display: none; }
.vp-replace-error { margin: 0; font-size: 12.5px; color: var(--danger, #f87171); }
.vp-replace-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.vp-replace-label { font-size: 13px; font-weight: 600; color: var(--text-0); }
.vp-replace-head-meta { display: flex; align-items: center; gap: 8px; }
.vp-replace-count { font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.vp-replace-toolbar { display: grid; grid-template-columns: minmax(210px, 270px) minmax(0, 1fr); gap: 10px; align-items: center; }
.vp-replace-search { position: relative; display: flex; align-items: center; min-width: 0; }
.vp-replace-search svg { position: absolute; left: 10px; color: var(--text-3); pointer-events: none; }
.vp-replace-search .input { width: 100%; padding-left: 30px; }
.vp-replace-kind-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.vp-replace-kind-tab { display: inline-flex; align-items: center; gap: 5px; padding: 4px 11px; border: 1px solid var(--surface-outline); border-radius: 999px; background: var(--surface-input); color: var(--text-2); font-size: 12px; cursor: pointer; transition: all 0.15s ease; }
.vp-replace-kind-tab small { font-size: 11px; opacity: 0.78; font-variant-numeric: tabular-nums; }
.vp-replace-kind-tab:hover:not(:disabled) { border-color: var(--surface-outline-strong); color: var(--text-0); }
.vp-replace-kind-tab.is-active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--text-0); font-weight: 600; }
.vp-replace-menu-host { position: relative; z-index: 20; }
@media (max-width: 640px) {
  .vp-replace-toolbar { grid-template-columns: 1fr; }
  .vp-replace-dropzone { flex-direction: column; align-items: flex-start; }
}
</style>
