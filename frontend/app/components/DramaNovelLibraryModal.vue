<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @click.self="emit('close')">
      <div
        class="dialog nl-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导入小说至固定目录"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head nl-head">
          <div>
            <div class="dialog-title">小说原著库（固定存放目录）</div>
            <div class="dialog-sub">
              上传的小说统一保存在 <code>data/agy-studio/novels/</code>，以后在 Agy 里只需提书名我就能自己去读，不用再发路径。
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body nl-body">
          <div
            class="nl-dropzone"
            :class="{ 'is-dragging': dragging }"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
            @click="fileInput?.click()"
          >
            <input
              ref="fileInput"
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              class="nl-hidden-input"
              :disabled="uploading"
              @change="onFilePick"
            />
            <LoaderCircle v-if="uploading" :size="20" class="animate-spin nl-icon" />
            <FileUp v-else :size="20" class="nl-icon" />
            <div class="nl-drop-copy">
              <strong>{{ uploading ? '正在存入固定小说目录…' : '点击或拖入 .txt / .md 小说文件（支持百万字长篇）' }}</strong>
              <span>自动存入 data/agy-studio/novels/ 并统计字数</span>
            </div>
          </div>

          <div v-if="!novels.length" class="nl-empty">
            暂未导入小说。将 .txt 或 .md 拖入上方虚线框即可入库。
          </div>

          <div v-else class="nl-list">
            <div v-for="novel in novels" :key="novel.fileName" class="nl-item">
              <div class="nl-item-main">
                <div class="nl-item-title">
                  <BookText :size="14" class="nl-book-icon" />
                  <strong>{{ novel.title }}</strong>
                  <span class="nl-word-tag">{{ formatNovelWordCount(novel.charCount) }}</span>
                </div>
                <code class="nl-path">{{ novel.relPath }}</code>
              </div>
              <div class="nl-item-actions">
                <button type="button" class="btn btn-sm btn-primary" @click="emit('run-novel', novel)">
                  用当前组合跑
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-ghost nl-del"
                  aria-label="移除该小说文件"
                  @click="removeNovel(novel)"
                >
                  <Trash2 :size="13" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { BookText, FileUp, LoaderCircle, Trash2, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import {
  deleteNovelFileApi,
  formatNovelWordCount,
  uploadNovelFileApi,
  type StoredNovelItem,
} from '~/utils/dramaSkills'

defineProps<{
  open: boolean
  novels: StoredNovelItem[]
}>()

const emit = defineEmits<{
  close: []
  uploaded: [novel: StoredNovelItem]
  deleted: [fileName: string]
  'run-novel': [novel: StoredNovelItem]
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const dragging = ref(false)
const uploading = ref(false)

async function handleUpload(file: File) {
  uploading.value = true
  try {
    const saved = await uploadNovelFileApi(file)
    toast.success(`已存入固定小说库：${saved.title}（${formatNovelWordCount(saved.charCount)}）`)
    emit('uploaded', saved)
  } catch (err) {
    toastError(err, '导入小说失败')
  } finally {
    uploading.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}

function onFilePick(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (f) void handleUpload(f)
}

function onDrop(ev: DragEvent) {
  dragging.value = false
  const f = ev.dataTransfer?.files?.[0]
  if (f) void handleUpload(f)
}

async function removeNovel(novel: StoredNovelItem) {
  try {
    await deleteNovelFileApi(novel.fileName)
    toast.success(`已移除「${novel.title}」`)
    emit('deleted', novel.fileName)
  } catch (err) {
    toastError(err, '移除小说失败')
  }
}
</script>

<style scoped>
.nl-modal { width: 540px; max-width: calc(100vw - 32px); max-height: 85vh; display: flex; flex-direction: column; }
.nl-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.nl-body { display: flex; flex-direction: column; gap: 13px; overflow-y: auto; }
.nl-hidden-input { display: none; }
.nl-dropzone { display: flex; align-items: center; gap: 12px; padding: 15px; border-radius: 12px; border: 1.5px dashed var(--border-strong, var(--border)); background: var(--surface-soft, var(--bg-1)); cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.nl-dropzone.is-dragging, .nl-dropzone:hover { border-color: var(--accent); background: var(--accent-bg); }
.nl-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.nl-drop-copy { display: flex; flex-direction: column; gap: 3px; }
.nl-drop-copy strong { font-size: 13px; color: var(--text-0); }
.nl-drop-copy span { font-size: 12px; color: var(--text-3); }
.nl-empty { padding: 18px; border-radius: 11px; border: 1px dashed var(--border); text-align: center; font-size: 12px; color: var(--text-3); }
.nl-list { display: flex; flex-direction: column; gap: 8px; }
.nl-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-radius: 11px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); flex-wrap: wrap; }
.nl-item-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.nl-item-title { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 13px; color: var(--text-0); }
.nl-book-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.nl-word-tag { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); }
.nl-path { font-size: 11px; color: var(--text-3); word-break: break-all; }
.nl-item-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.nl-del { color: var(--text-3); }
</style>
