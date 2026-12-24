<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="vp-primary-ref-dialog"
      :aria-labelledby="titleId"
      @cancel="onCancel"
      @close="onClose"
      @paste="onPaste"
    >
      <header class="vp-primary-ref-head">
        <div class="vp-primary-ref-heading">
          <h2 :id="titleId">
            <ImagePlus :size="16" aria-hidden="true" />
            <span>主图垫图生成</span>
            <small v-if="targetAsset">· {{ targetAsset.name }}</small>
          </h2>
          <p class="vp-primary-ref-subtitle">
            上传、拖拽、粘贴最多 {{ MAX_ASSET_REFERENCES }} 张参考图（或选用当前主图 / 本项目已有资产图），直接生成并更新当前资产主图，不新建子资产。
          </p>
        </div>
        <button type="button" class="btn btn-icon" aria-label="关闭主图垫图" :disabled="busy" @click="close">
          <X :size="17" />
        </button>
      </header>

      <form v-if="targetAsset" class="vp-primary-ref-body" @submit.prevent="submitForm">
        <section class="vp-primary-ref-section">
          <div class="vp-primary-ref-section-head">
            <span class="vp-primary-ref-label">参考图片</span>
            <div class="vp-primary-ref-meta">
              <button v-if="canRestoreCurrentImage" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="addExistingUrl(targetAsset.image!, true)">
                <RotateCcw :size="12" />加入当前主图
              </button>
              <button v-if="pickableProjectAssets.length" type="button" class="btn btn-ghost btn-sm" :disabled="busy || references.length >= MAX_ASSET_REFERENCES" @click="assetPickerOpen = !assetPickerOpen">
                <Images :size="12" />{{ assetPickerOpen ? '收起项目资产' : '从项目资产选图' }}
              </button>
              <span class="vp-primary-ref-count">{{ references.length }} / {{ MAX_ASSET_REFERENCES }}</span>
            </div>
          </div>

          <div v-if="assetPickerOpen && pickableProjectAssets.length" class="vp-primary-ref-picker">
            <div class="vp-primary-ref-search">
              <Search :size="13" aria-hidden="true" />
              <input v-model="assetSearch" type="search" class="input" placeholder="搜索项目内有图资产…" aria-label="搜索项目内有图资产" :disabled="busy" />
            </div>
            <div v-if="filteredProjectAssets.length" class="vp-primary-ref-asset-chips">
              <button
                v-for="item in filteredProjectAssets" :key="item.id" type="button" class="vp-primary-ref-asset-chip"
                :class="{ 'is-picked': references.includes(item.image) }"
                :disabled="busy || (!references.includes(item.image) && references.length >= MAX_ASSET_REFERENCES)"
                @click="toggleProjectAssetImage(item.image)"
              >
                <img :src="item.image" :alt="item.name" loading="lazy" decoding="async" />
                <span>{{ item.name }}</span>
              </button>
            </div>
            <p v-else class="vp-primary-ref-hint">没有匹配的项目有图资产。</p>
          </div>

          <div
            class="vp-primary-ref-dropzone"
            :class="{ 'is-dragging': dragging, 'is-disabled': busy || references.length >= MAX_ASSET_REFERENCES }"
            role="button" tabindex="0" :aria-disabled="busy || references.length >= MAX_ASSET_REFERENCES"
            aria-label="上传主图参考图片（支持点击、拖拽或粘贴）"
            @click="openFilePicker" @keydown.enter.prevent="openFilePicker" @keydown.space.prevent="openFilePicker"
            @dragenter.prevent="onDragEnter" @dragover.prevent="onDragOver" @dragleave.prevent="onDragLeave" @drop.prevent="onDrop"
          >
            <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" multiple class="vp-primary-ref-file-input" :disabled="busy || references.length >= MAX_ASSET_REFERENCES" @click.stop @change="onFileChange" />
            <LoaderCircle v-if="uploading" :size="16" class="animate-spin" aria-hidden="true" />
            <Upload v-else :size="16" aria-hidden="true" />
            <span>
              <template v-if="uploading">正在上传参考图…</template>
              <template v-else-if="references.length >= MAX_ASSET_REFERENCES">已达上限（最多 {{ MAX_ASSET_REFERENCES }} 张），可先移除再添加</template>
              <template v-else-if="dragging">松开鼠标即可添加参考图</template>
              <template v-else>点击选择图片、拖拽到此处，或 Ctrl/Cmd+V 粘贴（PNG / JPEG / WebP）</template>
            </span>
          </div>

          <div v-if="references.length" class="vp-primary-ref-grid">
            <div v-for="(src, index) in references" :key="src" class="vp-primary-ref-card" :class="{ 'is-primary': index === 0 }">
              <button
                type="button" class="vp-primary-ref-thumb" :aria-label="`查看参考图 ${index + 1} 大图`" title="点击查看大图"
                @click="emit('preview', { image: src, name: `${targetAsset.name} · 参考图 ${index + 1}`, trigger: $event.currentTarget })"
              >
                <img :src="src" :alt="`参考图 ${index + 1}`" loading="lazy" decoding="async" />
                <span class="vp-primary-ref-zoom" aria-hidden="true"><ZoomIn :size="13" /></span>
              </button>
              <div class="vp-primary-ref-badges">
                <span v-if="index === 0" class="vp-primary-ref-badge is-main">主参考</span>
                <span v-else class="vp-primary-ref-badge">参考 {{ index + 1 }}</span>
                <span v-if="targetAsset.image && src === targetAsset.image" class="vp-primary-ref-badge is-origin">当前主图</span>
              </div>
              <div class="vp-primary-ref-actions">
                <button v-if="index > 0" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="makePrimary(index)">
                  <Star :size="11" />设为主参考
                </button>
                <button type="button" class="btn btn-ghost btn-sm vp-primary-ref-remove" :disabled="busy" :aria-label="`移除参考图 ${index + 1}`" @click="removeReference(index)">移除</button>
              </div>
            </div>
          </div>
          <p v-else class="vp-primary-ref-hint">当前未选择参考图，请上传或从项目资产中至少选择 1 张参考图。</p>
        </section>

        <section class="vp-primary-ref-section">
          <div class="vp-primary-ref-section-head">
            <label class="vp-primary-ref-label" :for="modelInputId">垫图模型</label>
            <button v-if="modelsError" type="button" class="btn btn-ghost btn-sm" :disabled="modelsLoading" @click="emit('reload-models')">
              重试读取
            </button>
          </div>
          <BaseSelect
            :model-value="selectedModelKey"
            :input-id="modelInputId"
            :options="modelSelectOptions"
            :searchable="modelSelectOptions.length > 8"
            :disabled="busy || modelsLoading"
            :teleport-to="menuHost || dialog || 'body'"
            placeholder="默认（自动选择支持垫图的模型）"
            aria-label="主图垫图模型"
            menu-class="vp-workspace-menu"
            @update:model-value="onSelectModel"
          />
          <p v-if="modelsError" class="vp-primary-ref-error" role="status">{{ modelsError }}</p>
          <p v-else-if="!modelsLoading && !models.length" class="vp-primary-ref-error" role="status">
            当前没有启用支持参考图垫图的图片模型，请先在设置中启用 GPT Image、Gemini 图片或 Midjourney 模型。
          </p>
          <p v-else-if="isBlendModel" class="vp-primary-ref-hint">
            Midjourney 图片融合（mj_blend）需要恰好 2 张参考图，无需填写提示词。
          </p>
        </section>

        <section class="vp-primary-ref-section">
          <div class="vp-primary-ref-section-head">
            <label class="vp-primary-ref-label" :for="promptInputId">
              {{ isBlendModel ? '生图提示词（融合模式可选）' : '主图生图 / 修改提示词' }}
            </label>
            <span class="vp-primary-ref-count">{{ prompt.length }} / 16000</span>
          </div>
          <textarea
            :id="promptInputId"
            v-model="prompt"
            class="textarea vp-primary-ref-textarea"
            rows="5"
            maxlength="16000"
            :disabled="busy"
            :placeholder="isBlendModel ? 'mj_blend 模式将融合两张参考图，可留空' : '保留原人物五官与三视图构图，根据参考图调整服饰、甲片或质感…'"
          />
          <label class="vp-primary-ref-sync-prompt">
            <input v-model="savePrompt" type="checkbox" :disabled="busy" />
            <span>同步保存修改后的提示词到当前资产</span>
          </label>
          <p class="vp-primary-ref-hint">支持用 @图片1、@图片2 指代上方参考图；未手写时提交会自动注入 @图片1 锁脸/锁主体指令并清除“不参考真实面容”等反向词。</p>
        </section>

        <p v-if="localError" class="vp-primary-ref-error" role="alert">{{ localError }}</p>

        <footer class="vp-primary-ref-footer">
          <button type="button" class="btn btn-sm" :disabled="busy" @click="close">取消</button>
          <button type="submit" class="btn btn-primary btn-sm" :disabled="!canSubmit">
            <LoaderCircle v-if="submitting" :size="13" class="animate-spin" />
            <Sparkles v-else :size="13" />
            {{ submitting ? '正在提交…' : targetAsset.image ? '垫图重绘主图' : '垫图生成主图' }}
          </button>
        </footer>
      </form>
      <div ref="menuHost" class="vp-primary-ref-menu-host" />
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { ImagePlus, Images, LoaderCircle, RotateCcw, Search, Sparkles, Star, Upload, X, ZoomIn } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import type { ReferenceImageModelOption } from '~/components/ScriptVideoAssetReferenceDialog.vue'
import { MAX_ASSET_REFERENCES, useAssetReferenceUpload } from '~/composables/useAssetReferenceUpload'
import { stripAntiReferenceFaceClause } from '../../../backend/src/services/script-video-asset-image-prompt'

export type PrimaryReferenceDialogTargetAsset = {
  id: string
  name: string
  kind: string
  image?: string
  imagePrompt?: string
}

export type PrimaryReferenceProjectAssetItem = {
  id: string
  name: string
  kind: string
  image: string
}

export type PrimaryReferenceImageSubmitPayload = {
  assetId: string
  referenceImages: string[]
  prompt: string
  savePrompt: boolean
  configId?: number
  model?: string
}

const props = withDefaults(defineProps<{
  models: ReferenceImageModelOption[]
  modelsLoading?: boolean
  modelsError?: string
  defaultModelKey?: string
  submitting?: boolean
  projectAssets?: readonly PrimaryReferenceProjectAssetItem[]
}>(), {
  modelsLoading: false,
  modelsError: '',
  defaultModelKey: '',
  submitting: false,
  projectAssets: () => [],
})

const emit = defineEmits<{
  submit: [payload: PrimaryReferenceImageSubmitPayload]
  preview: [payload: { image: string; name: string; trigger: EventTarget | null }]
  'reload-models': []
}>()

const titleId = useId()
const modelInputId = useId()
const promptInputId = useId()

const dialog = ref<HTMLDialogElement>()
const menuHost = ref<HTMLElement>()
const targetAsset = shallowRef<PrimaryReferenceDialogTargetAsset>()
const prompt = ref('')
const savePrompt = ref(true)
const selectedModelKey = ref('')
const modelTouched = ref(false)
const assetPickerOpen = ref(false)
const assetSearch = ref('')
let returnFocus: HTMLElement | undefined

const uploadState = useAssetReferenceUpload({
  isBusy: () => busy.value,
  isActive: () => !!targetAsset.value,
})
const {
  references,
  uploading,
  dragging,
  localError,
  fileInput,
  reset,
  addExistingUrl,
  makePrimary,
  removeReference,
  openFilePicker,
  onFileChange,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  onPaste,
} = uploadState

const busy = computed(() => uploading.value || props.submitting)
const modelSelectOptions = computed(() => [
  { value: '', label: '默认（自动选择支持垫图的模型）' },
  ...props.models.map(option => ({ value: option.key, label: `${option.label || option.model} · ${option.configName}` })),
])
const selectedModelOption = computed(() => props.models.find(option => option.key === selectedModelKey.value))
const isBlendModel = computed(() => selectedModelOption.value?.model === 'mj_blend')
const canRestoreCurrentImage = computed(() => {
  const origin = targetAsset.value?.image?.trim()
  return !!origin && references.value.length < MAX_ASSET_REFERENCES && !references.value.includes(origin)
})
const pickableProjectAssets = computed(() =>
  props.projectAssets.filter(item => !!item.image?.trim() && item.id !== targetAsset.value?.id),
)
const filteredProjectAssets = computed(() => {
  const q = assetSearch.value.trim().toLowerCase()
  const list = q ? pickableProjectAssets.value.filter(item => item.name.toLowerCase().includes(q)) : pickableProjectAssets.value
  return list.slice(0, 24)
})
const canSubmit = computed(() => {
  if (!targetAsset.value || busy.value || props.modelsLoading || !props.models.length) return false
  if (isBlendModel.value) return references.value.length === 2
  return references.value.length >= 1 && !!prompt.value.trim()
})

watch(() => props.models, list => {
  if (!targetAsset.value) return
  if (selectedModelKey.value && !list.some(option => option.key === selectedModelKey.value)) selectedModelKey.value = ''
  if (!modelTouched.value && !selectedModelKey.value && props.defaultModelKey && list.some(option => option.key === props.defaultModelKey)) {
    selectedModelKey.value = props.defaultModelKey
  }
})

async function open(asset: PrimaryReferenceDialogTargetAsset, source?: EventTarget | null) {
  const el = dialog.value
  if (!el || el.open) return
  const defaultImage = asset.image?.trim() || ''
  targetAsset.value = { id: asset.id, name: asset.name, kind: asset.kind, image: defaultImage, imagePrompt: asset.imagePrompt || '' }
  reset(defaultImage ? [defaultImage] : [])
  prompt.value = stripAntiReferenceFaceClause(asset.imagePrompt?.trim() || '')
  savePrompt.value = true
  modelTouched.value = false
  assetPickerOpen.value = false
  assetSearch.value = ''
  selectedModelKey.value = props.defaultModelKey && props.models.some(option => option.key === props.defaultModelKey)
    ? props.defaultModelKey
    : ''
  returnFocus = source instanceof HTMLElement ? source : undefined
  await nextTick()
  if (el.isConnected && !el.open) el.showModal()
}

function close() {
  if (!busy.value) dialog.value?.close()
}
function forceClose() {
  dialog.value?.close()
}
function onCancel(event: Event) {
  if (busy.value) event.preventDefault()
  else event.stopPropagation()
}
function onClose() {
  targetAsset.value = undefined
  prompt.value = ''
  assetPickerOpen.value = false
  assetSearch.value = ''
  reset([])
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  returnFocus = undefined
}
function onSelectModel(value: string | number) {
  modelTouched.value = true
  selectedModelKey.value = String(value ?? '')
  localError.value = ''
}
function toggleProjectAssetImage(url: string) {
  const idx = references.value.indexOf(url)
  if (idx !== -1) removeReference(idx)
  else addExistingUrl(url)
}
function submitForm() {
  if (!targetAsset.value || busy.value) return
  localError.value = ''
  if (!props.models.length) {
    localError.value = '暂无支持参考图垫图的图片模型，请先在设置中启用'
    return
  }
  if (isBlendModel.value) {
    if (references.value.length !== 2) {
      localError.value = 'Midjourney 图片融合（mj_blend）需要恰好 2 张参考图'
      return
    }
  } else {
    if (!references.value.length) {
      localError.value = '请至少选择或上传 1 张参考图'
      return
    }
    if (!prompt.value.trim()) {
      localError.value = '请填写垫图生成的提示词或修改要求'
      return
    }
  }
  emit('submit', {
    assetId: targetAsset.value.id,
    referenceImages: [...references.value],
    prompt: prompt.value.trim(),
    savePrompt: savePrompt.value,
    ...(selectedModelOption.value ? { configId: selectedModelOption.value.configId, model: selectedModelOption.value.model } : {}),
  })
}

defineExpose({ open, close: forceClose })
</script>

<style scoped>
.vp-primary-ref-dialog {
  width: min(680px, 94vw); max-width: 94vw; max-height: 90dvh; margin: auto; padding: 0; overflow: visible;
  border: 1px solid var(--surface-outline-strong); border-radius: 14px; background: var(--surface-raised);
  color: var(--text-1); box-shadow: 0 24px 64px rgb(0 0 0 / 55%);
}
.vp-primary-ref-dialog::backdrop { background: rgb(0 0 0 / 68%); }
.vp-primary-ref-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 16px 20px 14px; border-bottom: 1px solid var(--surface-outline);
}
.vp-primary-ref-heading { min-width: 0; }
.vp-primary-ref-heading h2 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 16px; color: var(--text-0); flex-wrap: wrap; }
.vp-primary-ref-heading h2 small { font-size: 13px; font-weight: 500; color: var(--text-2); }
.vp-primary-ref-subtitle { margin: 5px 0 0; font-size: 12px; color: var(--text-3); line-height: 1.45; }
.vp-primary-ref-body { display: flex; flex-direction: column; gap: 16px; padding: 16px 20px 18px; max-height: calc(90dvh - 82px); overflow-y: auto; }
.vp-primary-ref-section { display: flex; flex-direction: column; gap: 8px; }
.vp-primary-ref-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.vp-primary-ref-label { font-size: 13px; font-weight: 600; color: var(--text-0); }
.vp-primary-ref-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.vp-primary-ref-count { font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.vp-primary-ref-picker { display: grid; gap: 8px; padding: 10px; border: 1px solid var(--surface-outline); border-radius: 10px; background: rgb(0 0 0 / 12%); }
.vp-primary-ref-search { position: relative; display: flex; align-items: center; color: var(--text-3); }
.vp-primary-ref-search > svg { position: absolute; left: 9px; pointer-events: none; }
.vp-primary-ref-search .input { width: 100%; min-height: 30px; padding: 4px 9px 4px 28px; font-size: 12px; }
.vp-primary-ref-asset-chips { display: flex; flex-wrap: wrap; gap: 6px; max-height: 120px; overflow-y: auto; }
.vp-primary-ref-asset-chip {
  display: inline-flex; align-items: center; gap: 6px; max-width: 190px; padding: 3px 8px 3px 4px;
  border: 1px solid var(--surface-outline-strong); border-radius: 999px; background: var(--surface-raised);
  color: var(--text-2); font-size: 11.5px; cursor: pointer;
}
.vp-primary-ref-asset-chip img { width: 22px; height: 22px; border-radius: 999px; object-fit: cover; flex-shrink: 0; }
.vp-primary-ref-asset-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vp-primary-ref-asset-chip.is-picked { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text-0); }
.vp-primary-ref-dropzone {
  position: relative; display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 54px;
  padding: 12px 14px; border: 1.5px dashed var(--surface-outline-strong); border-radius: 10px;
  background: rgb(255 255 255 / 2.5%); color: var(--text-2); font-size: 12.5px; cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.vp-primary-ref-dropzone:hover:not(.is-disabled), .vp-primary-ref-dropzone:focus-visible:not(.is-disabled) {
  border-color: var(--accent); color: var(--text-0); background: rgb(255 255 255 / 4.5%); outline: none;
}
.vp-primary-ref-dropzone.is-dragging { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text-0); }
.vp-primary-ref-dropzone.is-disabled { opacity: 0.55; cursor: not-allowed; }
.vp-primary-ref-file-input { display: none; }
.vp-primary-ref-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 10px; }
.vp-primary-ref-card {
  display: flex; flex-direction: column; gap: 6px; padding: 8px;
  border: 1px solid var(--surface-outline); border-radius: 10px; background: rgb(0 0 0 / 16%);
}
.vp-primary-ref-card.is-primary { border-color: color-mix(in srgb, var(--accent) 55%, var(--surface-outline)); }
.vp-primary-ref-thumb {
  position: relative; display: block; width: 100%; aspect-ratio: 16 / 10; padding: 0; border: 0;
  border-radius: 7px; overflow: hidden; background: rgb(0 0 0 / 32%); cursor: zoom-in;
}
.vp-primary-ref-thumb img { display: block; width: 100%; height: 100%; object-fit: contain; }
.vp-primary-ref-zoom {
  position: absolute; right: 6px; bottom: 6px; display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; border-radius: 6px; background: rgb(0 0 0 / 58%); color: #fff; opacity: 0; transition: opacity 140ms ease;
}
.vp-primary-ref-thumb:hover .vp-primary-ref-zoom, .vp-primary-ref-thumb:focus-visible .vp-primary-ref-zoom { opacity: 1; }
.vp-primary-ref-badges { display: flex; flex-wrap: wrap; gap: 4px; }
.vp-primary-ref-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; font-size: 11px; background: rgb(255 255 255 / 7%); color: var(--text-2); }
.vp-primary-ref-badge.is-main { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); font-weight: 600; }
.vp-primary-ref-badge.is-origin { background: rgb(56 189 248 / 14%); color: rgb(125 211 252); }
.vp-primary-ref-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: auto; }
.vp-primary-ref-actions .btn { padding: 2px 7px; font-size: 11.5px; }
.vp-primary-ref-remove { margin-left: auto; }
.vp-primary-ref-textarea { width: 100%; resize: vertical; min-height: 96px; line-height: 1.5; }
.vp-primary-ref-sync-prompt { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-2); cursor: pointer; }
.vp-primary-ref-sync-prompt input { accent-color: var(--accent); }
.vp-primary-ref-hint { margin: 0; font-size: 12px; color: var(--text-3); line-height: 1.45; }
.vp-primary-ref-error { margin: 0; font-size: 12.5px; color: var(--danger, #f87171); line-height: 1.45; }
.vp-primary-ref-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--surface-outline); }
.vp-primary-ref-menu-host { position: relative; z-index: 20; }
</style>
