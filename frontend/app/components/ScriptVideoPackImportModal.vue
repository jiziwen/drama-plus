<template>
  <div class="sv-pack-root">
    <div class="vp-modal-body sv-pack-body">
      <div
        class="sv-pack-dropzone"
        :class="{ 'is-dragging': dragging, 'has-file': !!selectedFile }"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
        @click="fileInput?.click()"
      >
        <input
          ref="fileInput"
          type="file"
          accept=".json,.zip,application/json,application/zip"
          class="sv-pack-input"
          @change="onFileChange"
        />
        <Package :size="24" class="sv-pack-icon" aria-hidden="true" />
        <div class="sv-pack-drop-copy">
          <strong>{{ selectedFile ? selectedFile.name : '选择或拖入外部制作包（.json / .zip）' }}</strong>
          <span>支持 Drama Pack v1 单集/多集导入，ZIP 可随包携带现成角色三视图与参考音频</span>
        </div>
        <button type="button" class="btn btn-sm" :disabled="previewLoading || committing">
          <Upload :size="13" aria-hidden="true" />
          {{ selectedFile ? '更换文件' : '选择文件' }}
        </button>
      </div>

      <div class="sv-pack-controls">
        <div class="sv-pack-control-item">
          <label class="sv-pack-label">同集号处理策略</label>
          <BaseSelect
            v-model="conflictPolicy"
            :options="conflictOptions"
            :disabled="previewLoading || committing"
            @update:model-value="onPolicyChange"
          />
        </div>
        <label class="sv-pack-checkbox">
          <input
            v-model="overwriteExistingMedia"
            type="checkbox"
            :disabled="previewLoading || committing"
          />
          <span>随包图片/音频覆盖项目已有素材（默认保留已生好的图片与配音）</span>
        </label>
      </div>

      <div v-if="previewLoading" class="sv-pack-status">
        <LoaderCircle :size="16" class="animate-spin" aria-hidden="true" />
        <span>正在解析并核对制作包内容…</span>
      </div>

      <div v-else-if="previewError" class="sv-pack-error" role="alert">
        <AlertTriangle :size="16" aria-hidden="true" />
        <span>{{ previewError }}</span>
      </div>

      <template v-else-if="preview">
        <div class="sv-pack-summary-grid">
          <div class="sv-pack-stat card">
            <span class="sv-pack-stat-label">项目资产</span>
            <strong>{{ preview.assets.total }} 项</strong>
            <small>新建 {{ preview.assets.createCount }} · 复用 {{ preview.assets.reuseCount }}</small>
          </div>
          <div class="sv-pack-stat card">
            <span class="sv-pack-stat-label">随包素材</span>
            <strong>{{ preview.assets.bundledImageCount }} 图 / {{ preview.assets.bundledAudioCount }} 音</strong>
            <small>未带图资产将自动填入生图提示词</small>
          </div>
          <div class="sv-pack-stat card">
            <span class="sv-pack-stat-label">导入分集</span>
            <strong>{{ preview.episodes.length }} 集</strong>
            <small>共 {{ totalSegments }} 段分镜，直通视频制作</small>
          </div>
        </div>

        <div v-if="preview.warnings.length" class="sv-pack-warnings">
          <div v-for="(warn, idx) in preview.warnings" :key="idx" class="sv-pack-warning-row">
            <AlertTriangle :size="14" aria-hidden="true" />
            <span>{{ warn }}</span>
          </div>
        </div>

        <section class="sv-pack-section">
          <div class="sv-pack-section-head">
            <h4>分集预览</h4>
            <span>目标项目：{{ projectTitle }}</span>
          </div>
          <div class="sv-pack-list">
            <div v-for="ep in preview.episodes" :key="ep.number" class="sv-pack-row">
              <div class="sv-pack-row-main">
                <Film :size="14" aria-hidden="true" />
                <strong>第 {{ ep.number }} 集 · {{ ep.title }}</strong>
              </div>
              <div class="sv-pack-row-meta">
                <span>{{ ep.segmentCount }} 段 / {{ ep.totalDuration }}s</span>
                <span class="sv-pack-badge" :class="`is-${ep.action}`">
                  {{ packEpisodeActionLabel(ep.action) }}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section class="sv-pack-section">
          <div class="sv-pack-section-head">
            <h4>资产预览（共 {{ preview.assets.total }} 项）</h4>
            <span>同名同类型自动复用已有图片与声音</span>
          </div>
          <div class="sv-pack-asset-chips">
            <div v-for="item in preview.assets.items" :key="`${item.kind}-${item.name}`" class="sv-pack-chip">
              <span class="sv-pack-chip-kind">{{ packAssetKindLabel(item.kind) }}</span>
              <span class="sv-pack-chip-name">{{ item.name }}</span>
              <span v-if="item.isPlaceholder" class="sv-pack-badge" title="尚未填写生图提示词的占位资产">待填词</span>
              <span v-if="item.baseAssetName" class="sv-pack-badge" :title="`关联底图：${item.baseAssetName}`">底图</span>
              <Image v-if="item.hasBundledImage" :size="12" title="随包附带参考图" aria-hidden="true" />
              <Volume2 v-if="item.hasBundledAudio" :size="12" title="随包附带参考音频" aria-hidden="true" />
              <span class="sv-pack-badge" :class="`is-${item.action}`">
                {{ item.action === 'reuse' ? (item.hasExistingImage ? '复用(已有素材)' : '复用') : '新建' }}
              </span>
            </div>
          </div>
        </section>
      </template>
    </div>

    <footer class="sv-pack-footer">
      <span class="vp-muted">导入后直接生成无图资产图片，即可进入视频制作生成视频</span>
      <div class="sv-pack-footer-actions">
        <button type="button" class="btn" :disabled="committing" @click="$emit('close')">取消</button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!selectedFile || !preview || previewLoading || committing"
          @click="commitImport"
        >
          <LoaderCircle v-if="committing" :size="14" class="animate-spin" aria-hidden="true" />
          <CheckCircle2 v-else :size="14" aria-hidden="true" />
          {{ committing ? '正在导入…' : '确认导入制作包' }}
        </button>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { AlertTriangle, CheckCircle2, Film, Image, LoaderCircle, Package, Upload, Volume2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import { toastError } from '~/composables/useToast'
import {
  commitScriptVideoPack,
  PACK_CONFLICT_OPTIONS,
  packAssetKindLabel,
  packEpisodeActionLabel,
  previewScriptVideoPack,
  type DramaPackPreview,
  type PackCommitSummary,
  type PackConflictPolicy,
} from '~/utils/scriptVideoPackImport'

const props = defineProps<{
  projectId: string
  projectTitle: string
}>()

const emit = defineEmits<{
  (e: 'imported', summary: PackCommitSummary): void
  (e: 'close'): void
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const dragging = ref(false)
const conflictPolicy = ref<PackConflictPolicy>('update')
const overwriteExistingMedia = ref(false)
const previewLoading = ref(false)
const previewError = ref('')
const preview = ref<DramaPackPreview | null>(null)
const committing = ref(false)
const conflictOptions = PACK_CONFLICT_OPTIONS

const totalSegments = computed(() =>
  preview.value?.episodes.reduce((sum, ep) => sum + ep.segmentCount, 0) ?? 0,
)

async function runPreview(file: File) {
  previewLoading.value = true
  previewError.value = ''
  preview.value = null
  try {
    preview.value = await previewScriptVideoPack(
      props.projectId,
      file,
      conflictPolicy.value,
      overwriteExistingMedia.value,
    )
  } catch (error) {
    previewError.value = (error as Error)?.message || '制作包预检失败，请检查文件格式'
  } finally {
    previewLoading.value = false
  }
}

function selectFile(file: File | undefined) {
  if (!file) return
  selectedFile.value = file
  void runPreview(file)
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement | null
  selectFile(input?.files?.[0])
  if (input) input.value = ''
}

function onDrop(event: DragEvent) {
  dragging.value = false
  selectFile(event.dataTransfer?.files?.[0])
}

function onPolicyChange() {
  if (selectedFile.value) void runPreview(selectedFile.value)
}

async function commitImport() {
  if (!selectedFile.value || committing.value) return
  committing.value = true
  try {
    const res = await commitScriptVideoPack(
      props.projectId,
      selectedFile.value,
      conflictPolicy.value,
      overwriteExistingMedia.value,
    )
    const s = res.summary
    const epCount = s.createdEpisodes + s.updatedEpisodes
    toast.success(`已导入 ${epCount} 集（${s.importedSegments} 段分镜），新建 ${s.createdAssets} 项 / 复用 ${s.reusedAssets} 项资产`)
    emit('imported', s)
  } catch (error) {
    toastError(error, { fallback: '制作包导入失败' })
  } finally {
    committing.value = false
  }
}
</script>

<style scoped>
.sv-pack-root {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.sv-pack-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 22px 26px;
  max-height: min(68vh, 620px);
  overflow-y: auto;
}
.sv-pack-dropzone {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border: 1.5px dashed var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2, var(--bg-secondary));
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.sv-pack-dropzone:hover,
.sv-pack-dropzone.is-dragging {
  border-color: var(--accent);
}
.sv-pack-input {
  display: none;
}
.sv-pack-icon {
  color: var(--accent);
  flex-shrink: 0;
}
.sv-pack-drop-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.sv-pack-drop-copy strong {
  font-size: 13.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-pack-drop-copy span {
  font-size: 12px;
  color: var(--text-muted);
}
.sv-pack-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sv-pack-control-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 260px;
}
.sv-pack-label {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.sv-pack-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.sv-pack-status,
.sv-pack-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  font-size: 13px;
}
.sv-pack-status {
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
}
.sv-pack-error {
  background: color-mix(in srgb, var(--danger, #e5484d) 12%, transparent);
  color: var(--danger, #e5484d);
}
.sv-pack-summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.sv-pack-stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
}
.sv-pack-stat-label {
  font-size: 11.5px;
  color: var(--text-muted);
}
.sv-pack-stat strong {
  font-size: 16px;
  color: var(--text-primary);
}
.sv-pack-stat small {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.sv-pack-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent);
  color: var(--text-primary);
  font-size: 12px;
}
.sv-pack-warning-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.sv-pack-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sv-pack-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sv-pack-section-head h4 {
  margin: 0;
  font-size: 13px;
  color: var(--text-primary);
}
.sv-pack-section-head span {
  font-size: 11.5px;
  color: var(--text-muted);
}
.sv-pack-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sv-pack-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-1, var(--bg-primary));
  font-size: 12.5px;
}
.sv-pack-row-main,
.sv-pack-row-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sv-pack-row-meta {
  color: var(--text-muted);
  flex-shrink: 0;
}
.sv-pack-asset-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.sv-pack-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-1, var(--bg-primary));
  font-size: 12px;
}
.sv-pack-chip-kind {
  font-size: 11px;
  color: var(--text-muted);
}
.sv-pack-chip-name {
  color: var(--text-primary);
  font-weight: 500;
}
.sv-pack-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
}
.sv-pack-badge.is-create {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
}
.sv-pack-badge.is-update {
  background: color-mix(in srgb, var(--warning, #f59e0b) 18%, transparent);
  color: var(--warning, #d97706);
}
.sv-pack-badge.is-reuse,
.sv-pack-badge.is-skip {
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
}
.sv-pack-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 26px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}
.sv-pack-footer > .vp-muted {
  font-size: 12px;
  color: var(--text-3);
}
.sv-pack-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
@media (max-width: 640px) {
  .sv-pack-body { padding: 14px 16px; }
  .sv-pack-footer { padding: 12px 16px; flex-wrap: wrap; }
}
</style>
