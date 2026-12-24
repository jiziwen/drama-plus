<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="vp-ref-gen-dialog"
      :aria-labelledby="titleId"
      @cancel="onCancel"
      @close="onClose"
      @paste="onDialogPaste"
    >
      <header class="vp-ref-gen-head">
        <div class="vp-ref-gen-heading">
          <h2 :id="titleId">
            <ImagePlus :size="16" aria-hidden="true" />
            <span>垫图生成子资产</span>
            <small v-if="targetAsset">· {{ targetAsset.subjectName || targetAsset.name }}</small>
          </h2>
          <p class="vp-ref-gen-subtitle">默认使用当前已生成图片作为主参考，可自行上传、拖拽或粘贴最多 4 张参考图；结果会作为当前主体的新子资产保存，原资产图保持不变。</p>
        </div>
        <button
          type="button"
          class="btn btn-icon"
          aria-label="关闭垫图生成"
          :disabled="busy"
          @click="close"
        >
          <X :size="17" />
        </button>
      </header>

      <form v-if="targetAsset" class="vp-ref-gen-body" @submit.prevent="submitForm">
        <section class="vp-ref-gen-section">
          <div class="vp-ref-gen-section-head">
            <span class="vp-ref-gen-label">新建子资产信息</span>
            <span class="vp-ref-gen-count">归属主体：{{ targetAsset.subjectName || targetAsset.name }}</span>
          </div>
          <div v-if="targetAsset.presets?.length" class="vp-ref-presets">
            <span class="vp-ref-presets-label">快捷形态：</span>
            <button
              v-for="preset in targetAsset.presets"
              :key="preset"
              type="button"
              class="vp-ref-preset-chip"
              :class="{ 'is-active': versionLabel.trim() === preset }"
              :disabled="busy"
              @click="applyVariantPreset(preset)"
            >+ {{ preset }}</button>
          </div>
          <div class="vp-ref-child-fields">
            <label class="vp-ref-field">
              <span>版本名称</span>
              <input
                v-model="versionLabel"
                class="input"
                required
                maxlength="180"
                :disabled="busy"
                placeholder="例如：战损受伤、雪夜、侧身版"
                @input="onVersionLabelInput"
              />
            </label>
            <label class="vp-ref-field">
              <span>子资产完整名称</span>
              <input
                v-model="childName"
                class="input"
                required
                maxlength="180"
                :disabled="busy"
                placeholder="例如：黑山老妖-战损受伤"
                @input="childNameTouched = true"
              />
            </label>
          </div>
        </section>

        <section class="vp-ref-gen-section">
          <div class="vp-ref-gen-section-head">
            <span class="vp-ref-gen-label">参考图片</span>
            <div class="vp-ref-gen-section-meta">
              <button
                v-if="canRestoreDefaultImage"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="busy"
                @click="restoreDefaultImage"
              >
                <RotateCcw :size="12" />
                恢复当前资产图
              </button>
              <span class="vp-ref-gen-count">{{ references.length }} / {{ MAX_REFERENCES }}</span>
            </div>
          </div>

          <div
            class="vp-ref-dropzone"
            :class="{ 'is-dragging': dragging, 'is-disabled': busy || references.length >= MAX_REFERENCES }"
            role="button"
            tabindex="0"
            :aria-disabled="busy || references.length >= MAX_REFERENCES"
            aria-label="上传参考图片（支持点击、拖拽或粘贴）"
            @click="openFilePicker"
            @keydown.enter.prevent="openFilePicker"
            @keydown.space.prevent="openFilePicker"
            @dragenter.prevent="onDragEnter"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="onDragLeave"
            @drop.prevent="onDrop"
          >
            <input
              ref="fileInput"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              class="vp-ref-file-input"
              :disabled="busy || references.length >= MAX_REFERENCES"
              @click.stop
              @change="onFileChange"
            />
            <LoaderCircle v-if="uploading" :size="16" class="animate-spin" aria-hidden="true" />
            <Upload v-else :size="16" aria-hidden="true" />
            <span>
              <template v-if="uploading">正在上传参考图…</template>
              <template v-else-if="references.length >= MAX_REFERENCES">已达到参考图上限（最多 {{ MAX_REFERENCES }} 张），可先移除再上传</template>
              <template v-else-if="dragging">松开鼠标即可添加参考图</template>
              <template v-else>点击选择图片、拖拽图片到此处，或直接 Ctrl/Cmd+V 粘贴（PNG / JPEG / WebP）</template>
            </span>
          </div>

          <div v-if="references.length" class="vp-ref-grid">
            <div
              v-for="(src, index) in references"
              :key="src"
              class="vp-ref-card"
              :class="{ 'is-primary': index === 0 }"
            >
              <button
                type="button"
                class="vp-ref-thumb"
                :aria-label="`查看参考图 ${index + 1} 大图`"
                title="点击查看大图"
                @click="emit('preview', { image: src, name: `${targetAsset.name} · 参考图 ${index + 1}`, trigger: $event.currentTarget })"
              >
                <img :src="src" :alt="`参考图 ${index + 1}`" loading="lazy" decoding="async" />
                <span class="vp-ref-thumb-zoom" aria-hidden="true"><ZoomIn :size="13" /></span>
              </button>
              <div class="vp-ref-card-badges">
                <span v-if="index === 0" class="vp-ref-badge is-main">主参考</span>
                <span v-else class="vp-ref-badge">参考 {{ index + 1 }}</span>
                <span v-if="targetAsset.image && src === targetAsset.image" class="vp-ref-badge is-origin">当前资产图</span>
              </div>
              <div class="vp-ref-card-actions">
                <button
                  v-if="index > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  :disabled="busy"
                  @click="makePrimary(index)"
                >
                  <Star :size="11" />
                  设为主参考
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm vp-ref-remove-btn"
                  :disabled="busy"
                  :aria-label="`移除参考图 ${index + 1}`"
                  @click="removeReference(index)"
                >
                  移除
                </button>
              </div>
            </div>
          </div>
          <p v-else class="vp-ref-empty-hint">当前资产尚无已生成图片，请至少上传 1 张参考图。</p>
        </section>

        <section class="vp-ref-gen-section">
          <div class="vp-ref-gen-section-head">
            <label class="vp-ref-gen-label" :for="modelInputId">垫图模型</label>
            <button
              v-if="modelsError"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="modelsLoading"
              @click="emit('reload-models')"
            >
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
            aria-label="垫图模型"
            menu-class="vp-workspace-menu"
            @update:model-value="onSelectModel"
          />
          <p v-if="modelsError" class="vp-ref-gen-error" role="status">{{ modelsError }}</p>
          <p v-else-if="!modelsLoading && !models.length" class="vp-ref-gen-error" role="status">
            当前没有启用支持参考图垫图的图片模型，请先在设置中启用 GPT Image、Gemini 图片或 Midjourney 模型。
          </p>
          <p v-else-if="isBlendModel" class="vp-ref-gen-hint">
            Midjourney 图片融合（mj_blend）需要恰好 2 张参考图，无需填写提示词。
          </p>
        </section>

        <section class="vp-ref-gen-section">
          <div class="vp-ref-gen-section-head">
            <label class="vp-ref-gen-label" :for="promptInputId">
              {{ isBlendModel ? '生图提示词（融合模式可选）' : '生图 / 修改提示词' }}
            </label>
            <span class="vp-ref-gen-count">{{ prompt.length }} / 16000</span>
          </div>
          <textarea
            :id="promptInputId"
            v-model="prompt"
            class="textarea vp-ref-gen-textarea"
            rows="5"
            maxlength="16000"
            :disabled="busy"
            :placeholder="isBlendModel ? 'mj_blend 模式将融合两张参考图，可留空' : '描述基于参考图要生成或调整的内容，例如：保持人物五官与服饰一致，改为侧身回眸、暖色夕阳逆光…'"
          />
          <p class="vp-ref-gen-hint">本次提示词会保存到新建的子资产中（同时自动关联主参考底图，后续重抽仍走垫图）；未手写 @图片1 时，系统提交会自动注入锁脸/锁空间指令并清除防参考词。</p>
        </section>

        <p v-if="localError" class="vp-ref-gen-error" role="alert">{{ localError }}</p>

        <footer class="vp-ref-gen-footer">
          <button type="button" class="btn btn-sm" :disabled="busy" @click="close">取消</button>
          <button
            type="submit"
            class="btn btn-primary btn-sm"
            :disabled="!canSubmit"
          >
            <LoaderCircle v-if="submitting" :size="13" class="animate-spin" />
            <Sparkles v-else :size="13" />
            {{ submitting ? '正在提交…' : '垫图生成子资产' }}
          </button>
        </footer>
      </form>
      <div ref="menuHost" class="vp-ref-gen-menu-host" />
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { ImagePlus, LoaderCircle, RotateCcw, Sparkles, Star, Upload, X, ZoomIn } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import { uploadAPI } from '~/composables/useApi'
import { prepareImageUpload } from '~/utils/prepareImageUpload'
import { stripAntiReferenceFaceClause } from '../../../backend/src/services/script-video-asset-image-prompt'
import type { ProjectModelOption } from '../../../backend/src/services/project-model-options'

export type ReferenceImageModelOption = ProjectModelOption & { key: string }
export type ReferenceDialogTargetAsset = {
  id: string
  name: string
  kind: string
  image?: string
  imagePrompt?: string
  subjectName?: string
  defaultChildName?: string
  defaultVersionLabel?: string
  presets?: readonly string[]
}
export type ReferenceImageSubmitPayload = {
  sourceAssetId: string
  childName: string
  versionLabel: string
  referenceImages: string[]
  prompt: string
  configId?: number
  model?: string
}

const MAX_REFERENCES = 4
const MAX_FILE_BYTES = 30 * 1024 * 1024
const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ACCEPTED_EXT = /\.(?:png|jpe?g|webp)$/i

const props = withDefaults(defineProps<{
  models: ReferenceImageModelOption[]
  modelsLoading?: boolean
  modelsError?: string
  defaultModelKey?: string
  submitting?: boolean
}>(), {
  modelsLoading: false,
  modelsError: '',
  defaultModelKey: '',
  submitting: false,
})

const emit = defineEmits<{
  submit: [payload: ReferenceImageSubmitPayload]
  preview: [payload: { image: string; name: string; trigger: EventTarget | null }]
  'reload-models': []
}>()

const titleId = useId()
const modelInputId = useId()
const promptInputId = useId()

const dialog = ref<HTMLDialogElement>()
const menuHost = ref<HTMLElement>()
const fileInput = ref<HTMLInputElement>()

const targetAsset = shallowRef<ReferenceDialogTargetAsset>()
const versionLabel = ref('')
const childName = ref('')
const childNameTouched = ref(false)
const references = ref<string[]>([])
const prompt = ref('')
const selectedModelKey = ref('')
const modelTouched = ref(false)
const uploading = ref(false)
const dragging = ref(false)
const localError = ref('')

let dragDepth = 0
let returnFocus: HTMLElement | undefined
let alive = true

onBeforeUnmount(() => {
  alive = false
})

const busy = computed(() => uploading.value || props.submitting)

const modelSelectOptions = computed(() => [
  { value: '', label: '默认（自动选择支持垫图的模型）' },
  ...props.models.map(option => ({
    value: option.key,
    label: `${option.label || option.model} · ${option.configName}`,
  })),
])

const selectedModelOption = computed(() =>
  props.models.find(option => option.key === selectedModelKey.value),
)

const isBlendModel = computed(() => selectedModelOption.value?.model === 'mj_blend')

const canRestoreDefaultImage = computed(() => {
  const origin = targetAsset.value?.image?.trim()
  if (!origin) return false
  return references.value.length < MAX_REFERENCES && !references.value.includes(origin)
})

const canSubmit = computed(() => {
  if (!targetAsset.value || busy.value || props.modelsLoading || !props.models.length) return false
  if (!versionLabel.value.trim() || !childName.value.trim()) return false
  if (isBlendModel.value) return references.value.length === 2
  return references.value.length >= 1 && !!prompt.value.trim()
})

watch(() => props.models, list => {
  if (!targetAsset.value) return
  if (selectedModelKey.value && !list.some(option => option.key === selectedModelKey.value)) {
    selectedModelKey.value = ''
  }
  if (!modelTouched.value && !selectedModelKey.value && props.defaultModelKey && list.some(option => option.key === props.defaultModelKey)) {
    selectedModelKey.value = props.defaultModelKey
  }
})

async function open(asset: ReferenceDialogTargetAsset, source?: EventTarget | null) {
  const el = dialog.value
  if (!el || el.open) return
  const defaultImage = asset.image?.trim() || ''
  const subjectName = asset.subjectName?.trim() || asset.name
  const initVersion = asset.defaultVersionLabel?.trim() || '垫图变体'
  const initChildName = asset.defaultChildName?.trim() || `${subjectName}-${initVersion}`
  targetAsset.value = {
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    image: defaultImage,
    imagePrompt: asset.imagePrompt || '',
    subjectName,
    defaultChildName: initChildName,
    defaultVersionLabel: initVersion,
    presets: asset.presets ?? [],
  }
  versionLabel.value = initVersion
  childName.value = initChildName
  childNameTouched.value = false
  references.value = defaultImage ? [defaultImage] : []
  prompt.value = stripAntiReferenceFaceClause(asset.imagePrompt?.trim() || '')
  modelTouched.value = false
  selectedModelKey.value = props.defaultModelKey && props.models.some(option => option.key === props.defaultModelKey)
    ? props.defaultModelKey
    : ''
  localError.value = ''
  uploading.value = false
  dragging.value = false
  dragDepth = 0
  returnFocus = source instanceof HTMLElement ? source : undefined
  await nextTick()
  if (el.isConnected && !el.open) el.showModal()
}

function close() {
  if (busy.value) return
  dialog.value?.close()
}

function forceClose() {
  dialog.value?.close()
}

function onCancel(event: Event) {
  if (busy.value) {
    event.preventDefault()
    return
  }
  event.stopPropagation()
}

function onClose() {
  targetAsset.value = undefined
  versionLabel.value = ''
  childName.value = ''
  childNameTouched.value = false
  references.value = []
  prompt.value = ''
  localError.value = ''
  dragging.value = false
  dragDepth = 0
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  returnFocus = undefined
}

function onVersionLabelInput() {
  if (childNameTouched.value || !targetAsset.value) return
  const baseName = targetAsset.value.subjectName || targetAsset.value.name
  const trimmed = versionLabel.value.trim()
  childName.value = trimmed ? `${baseName}-${trimmed}` : baseName
}

function applyVariantPreset(preset: string) {
  if (busy.value || !targetAsset.value) return
  const baseName = targetAsset.value.subjectName || targetAsset.value.name
  versionLabel.value = preset
  childName.value = `${baseName}-${preset}`
  childNameTouched.value = false
  localError.value = ''
}

function onSelectModel(value: string | number) {
  modelTouched.value = true
  selectedModelKey.value = String(value ?? '')
  localError.value = ''
}

function restoreDefaultImage() {
  const origin = targetAsset.value?.image?.trim()
  if (!origin || busy.value || references.value.includes(origin)) return
  if (references.value.length >= MAX_REFERENCES) {
    localError.value = `最多添加 ${MAX_REFERENCES} 张参考图`
    return
  }
  references.value = [origin, ...references.value]
  localError.value = ''
}

function makePrimary(index: number) {
  if (busy.value || index <= 0 || index >= references.value.length) return
  const chosen = references.value[index]!
  references.value = [chosen, ...references.value.filter((_, i) => i !== index)]
}

function removeReference(index: number) {
  if (busy.value) return
  references.value = references.value.filter((_, i) => i !== index)
  localError.value = ''
}

function openFilePicker() {
  if (busy.value || references.value.length >= MAX_REFERENCES) return
  fileInput.value?.click()
}

function isSupportedImageFile(file: File): boolean {
  if (file.type && ACCEPTED_MIME.has(file.type.toLowerCase())) return true
  if (!file.type && ACCEPTED_EXT.test(file.name)) return true
  return false
}

async function addFiles(files: File[]) {
  if (busy.value || !files.length) return
  localError.value = ''
  const remaining = MAX_REFERENCES - references.value.length
  if (remaining <= 0) {
    localError.value = `最多支持 ${MAX_REFERENCES} 张参考图，请先移除已有图片`
    return
  }
  if (files.length > remaining) {
    localError.value = `最多还可添加 ${remaining} 张参考图（上限 ${MAX_REFERENCES} 张）`
    return
  }
  for (const file of files) {
    if (!isSupportedImageFile(file)) {
      localError.value = '仅支持 PNG、JPEG、WebP 格式的参考图片'
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      localError.value = '单张参考图片不能超过 30 MB'
      return
    }
  }
  uploading.value = true
  try {
    const next = [...references.value]
    for (const file of files) {
      const uploaded = await uploadAPI.image(await prepareImageUpload(file))
      if (!alive || !targetAsset.value) return
      const url = uploaded.url?.trim() || uploaded.path?.trim()
      if (url && !next.includes(url)) {
        next.push(url)
        references.value = [...next]
      }
    }
  } catch (error) {
    if (alive) localError.value = error instanceof Error ? error.message : '参考图上传失败，请重试'
  } finally {
    uploading.value = false
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...(input.files || [])]
  input.value = ''
  void addFiles(files)
}

function hasFilePayload(event: DragEvent): boolean {
  return !!event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes('Files')
}

function onDragEnter(event: DragEvent) {
  if (busy.value || references.value.length >= MAX_REFERENCES || !hasFilePayload(event)) return
  dragDepth++
  dragging.value = true
}

function onDragOver(event: DragEvent) {
  if (busy.value || references.value.length >= MAX_REFERENCES || !hasFilePayload(event)) return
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
  if (busy.value || references.value.length >= MAX_REFERENCES) return
  const files = [...(event.dataTransfer?.files || [])]
  if (files.length) void addFiles(files)
}

function onDialogPaste(event: ClipboardEvent) {
  if (busy.value || references.value.length >= MAX_REFERENCES) return
  const items = [...(event.clipboardData?.items || [])]
  const files = items
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile())
    .filter((file): file is File => !!file)
  if (!files.length) return
  event.preventDefault()
  void addFiles(files)
}

function submitForm() {
  if (!targetAsset.value || busy.value) return
  localError.value = ''
  const nextVersionLabel = versionLabel.value.trim()
  const nextChildName = childName.value.trim()
  if (!nextVersionLabel || !nextChildName) {
    localError.value = '请填写新建子资产的版本名称和完整名称'
    return
  }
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
    sourceAssetId: targetAsset.value.id,
    childName: nextChildName,
    versionLabel: nextVersionLabel,
    referenceImages: [...references.value],
    prompt: prompt.value.trim(),
    ...(selectedModelOption.value
      ? { configId: selectedModelOption.value.configId, model: selectedModelOption.value.model }
      : {}),
  })
}

defineExpose({ open, close: forceClose })
</script>

<style scoped>
.vp-ref-gen-dialog {
  width: min(680px, 94vw);
  max-width: 94vw;
  max-height: 90dvh;
  margin: auto;
  padding: 0;
  overflow: visible;
  border: 1px solid var(--surface-outline-strong);
  border-radius: 14px;
  background: var(--surface-raised);
  color: var(--text-1);
  box-shadow: 0 24px 64px rgb(0 0 0 / 55%);
}
.vp-ref-gen-dialog::backdrop {
  background: rgb(0 0 0 / 68%);
}
.vp-ref-gen-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 14px;
  border-bottom: 1px solid var(--surface-outline);
}
.vp-ref-gen-heading {
  min-width: 0;
}
.vp-ref-gen-heading h2 {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  font-size: 16px;
  color: var(--text-0);
  flex-wrap: wrap;
}
.vp-ref-gen-heading h2 small {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-2);
}
.vp-ref-gen-subtitle {
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.45;
}
.vp-ref-gen-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 20px 18px;
  max-height: calc(90dvh - 82px);
  overflow-y: auto;
}
.vp-ref-gen-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.vp-ref-gen-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.vp-ref-gen-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-0);
}
.vp-ref-gen-section-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vp-ref-gen-count {
  font-size: 12px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.vp-ref-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.vp-ref-presets-label {
  font-size: 12px;
  color: var(--text-3);
}
.vp-ref-preset-chip {
  padding: 2px 9px;
  border: 1px solid var(--surface-outline-strong);
  border-radius: 999px;
  background: rgb(255 255 255 / 3%);
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.vp-ref-preset-chip:hover:not(:disabled),
.vp-ref-preset-chip.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--text-0);
}
.vp-ref-preset-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.vp-ref-child-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.vp-ref-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.vp-ref-field span {
  font-size: 12px;
  color: var(--text-2);
}
@media (max-width: 560px) {
  .vp-ref-child-fields {
    grid-template-columns: 1fr;
  }
}
.vp-ref-dropzone {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 54px;
  padding: 12px 14px;
  border: 1.5px dashed var(--surface-outline-strong);
  border-radius: 10px;
  background: rgb(255 255 255 / 2.5%);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.vp-ref-dropzone:hover:not(.is-disabled),
.vp-ref-dropzone:focus-visible:not(.is-disabled) {
  border-color: var(--accent);
  color: var(--text-0);
  background: rgb(255 255 255 / 4.5%);
  outline: none;
}
.vp-ref-dropzone.is-dragging {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--text-0);
}
.vp-ref-dropzone.is-disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.vp-ref-file-input {
  display: none;
}
.vp-ref-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
  gap: 10px;
}
.vp-ref-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--surface-outline);
  border-radius: 10px;
  background: rgb(0 0 0 / 16%);
}
.vp-ref-card.is-primary {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--surface-outline));
}
.vp-ref-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  padding: 0;
  border: 0;
  border-radius: 7px;
  overflow: hidden;
  background: rgb(0 0 0 / 32%);
  cursor: zoom-in;
}
.vp-ref-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.vp-ref-thumb-zoom {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: rgb(0 0 0 / 58%);
  color: #fff;
  opacity: 0;
  transition: opacity 140ms ease;
}
.vp-ref-thumb:hover .vp-ref-thumb-zoom,
.vp-ref-thumb:focus-visible .vp-ref-thumb-zoom {
  opacity: 1;
}
.vp-ref-card-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.vp-ref-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: rgb(255 255 255 / 7%);
  color: var(--text-2);
}
.vp-ref-badge.is-main {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
  font-weight: 600;
}
.vp-ref-badge.is-origin {
  background: rgb(56 189 248 / 14%);
  color: rgb(125 211 252);
}
.vp-ref-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: auto;
}
.vp-ref-card-actions .btn {
  padding: 2px 7px;
  font-size: 11.5px;
}
.vp-ref-remove-btn {
  margin-left: auto;
}
.vp-ref-empty-hint,
.vp-ref-gen-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.45;
}
.vp-ref-gen-textarea {
  width: 100%;
  resize: vertical;
  min-height: 96px;
  line-height: 1.5;
}
.vp-ref-gen-error {
  margin: 0;
  font-size: 12.5px;
  color: var(--danger, #f87171);
  line-height: 1.45;
}
.vp-ref-gen-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--surface-outline);
}
.vp-ref-gen-menu-host {
  position: relative;
  z-index: 20;
}
</style>
