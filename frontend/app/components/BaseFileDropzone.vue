<template>
  <div
    class="base-dropzone"
    :class="{ 'is-dragging': dragging, 'is-disabled': disabled, 'has-file': Boolean(fileName) }"
    role="button"
    tabindex="0"
    :aria-label="label || '选择或拖入文件'"
    @click="openPicker"
    @keydown.enter.prevent="openPicker"
    @keydown.space.prevent="openPicker"
    @dragover.prevent="onDragOver"
    @dragleave.prevent="dragging = false"
    @drop.prevent="onDrop"
  >
    <input
      ref="inputEl"
      type="file"
      class="base-dropzone-sr"
      :accept="accept"
      :disabled="disabled"
      @change="onChange"
    />
    <span class="base-dropzone-icon"><FileText v-if="fileName" :size="18" /><Upload v-else :size="18" /></span>
    <div class="base-dropzone-body">
      <div class="base-dropzone-title">{{ fileName || label }}</div>
      <div class="base-dropzone-hint">{{ fileName ? '点击可重新选择文件，或直接在下方编辑原文' : hint }}</div>
    </div>
    <button
      v-if="fileName && !disabled"
      type="button"
      class="btn btn-sm"
      @click.stop="clearFile"
    >
      清除
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { FileText, Upload } from 'lucide-vue-next'

const props = withDefaults(defineProps<{
  fileName?: string
  accept?: string
  label?: string
  hint?: string
  disabled?: boolean
}>(), {
  fileName: '',
  accept: '.txt,.md,text/plain,text/markdown',
  label: '点击或拖入小说文件',
  hint: '支持 .txt / .md，自动读取为文本内容',
  disabled: false,
})

const emit = defineEmits<{
  select: [file: File]
  clear: []
}>()

const inputEl = ref<HTMLInputElement>()
const dragging = ref(false)

function openPicker() {
  if (props.disabled) return
  inputEl.value?.click()
}

function onDragOver() {
  if (!props.disabled) dragging.value = true
}

function onDrop(event: DragEvent) {
  dragging.value = false
  if (props.disabled) return
  const file = event.dataTransfer?.files?.[0]
  if (file) emit('select', file)
}

function onChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('select', file)
  input.value = ''
}

function clearFile() {
  emit('clear')
}
</script>

<style scoped>
.base-dropzone {
  position: relative; display: flex; align-items: center; gap: 12px; padding: 12px 14px;
  border-radius: var(--button-radius, 10px);
  border: 1px dashed var(--border-strong, var(--border));
  background: var(--surface-soft, var(--bg-0));
  cursor: pointer; transition: border-color .16s ease, background .16s ease;
}
.base-dropzone:hover:not(.is-disabled),
.base-dropzone.is-dragging {
  border-color: var(--accent);
  background: var(--accent-bg, var(--bg-hover));
}
.base-dropzone.has-file { border-style: solid; border-color: var(--border-focus, var(--accent)); }
.base-dropzone.is-disabled { opacity: .6; cursor: not-allowed; }
.base-dropzone-sr {
  position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none;
}
.base-dropzone-icon {
  width: 34px; height: 34px; border-radius: 9px; flex-shrink: 0;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--surface-raised, var(--bg-1)); border: 1px solid var(--border);
  color: var(--accent-text, var(--accent));
}
.base-dropzone-body { flex: 1; min-width: 0; }
.base-dropzone-title { font-size: 13px; font-weight: 600; color: var(--text-0, var(--text-1)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.base-dropzone-hint { font-size: 11px; color: var(--text-3); margin-top: 2px; }
</style>
