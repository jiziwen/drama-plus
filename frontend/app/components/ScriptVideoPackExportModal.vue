<template>
  <div class="sv-pack-export-root">
    <div class="vp-modal-body sv-pack-export-body">
      <div class="sv-pack-export-controls">
        <div class="sv-pack-export-field">
          <label class="sv-pack-export-label">导出格式（drama-pack-v1）</label>
          <BaseSelect
            v-model="format"
            :options="formatOptions"
            :searchable="false"
            :disabled="exporting"
          />
        </div>
        <label class="sv-pack-export-checkbox">
          <input v-model="includeAllAssets" type="checkbox" :disabled="exporting" />
          <span>包含项目全部资产（含关联底图、音色档案、独立音频及待填词占位资产）</span>
        </label>
      </div>

      <section class="sv-pack-export-section">
        <div class="sv-pack-export-head">
          <h4>选择要导出的分集（已选 {{ selectedIds.size }} / {{ episodes.length }} 集）</h4>
          <div class="sv-pack-export-quick">
            <button type="button" class="btn btn-sm" :disabled="exporting || !episodes.length" @click="selectAll">全选</button>
            <button
              v-if="currentEpisodeId"
              type="button"
              class="btn btn-sm"
              :disabled="exporting"
              @click="selectCurrentOnly"
            >仅当前集</button>
            <button type="button" class="btn btn-sm" :disabled="exporting || !selectedIds.size" @click="clearSelection">清空</button>
          </div>
        </div>

        <div v-if="!episodes.length" class="sv-pack-export-empty">
          当前项目暂无分集，将仅打包项目资产与画风快照。
        </div>
        <div v-else class="sv-pack-export-list">
          <label
            v-for="ep in episodes"
            :key="ep.id"
            class="sv-pack-export-row"
            :class="{ 'is-selected': selectedIds.has(ep.id) }"
          >
            <input
              type="checkbox"
              :checked="selectedIds.has(ep.id)"
              :disabled="exporting"
              @change="toggleEpisode(ep.id)"
            />
            <Film :size="14" aria-hidden="true" />
            <span class="sv-pack-export-row-title">第 {{ ep.number }} 集 · {{ ep.title || '未命名分集' }}</span>
            <span class="sv-pack-export-row-meta">
              {{ ep.loaded === false ? '按服务端完整分镜导出' : ep.segmentCount ? `${ep.segmentCount} 段分镜` : '仅剧本/资产' }}
            </span>
          </label>
        </div>
      </section>

      <p v-if="episodes.length && !selectedIds.size">已清空分集，仅导出资产和项目画风。需要保留分集关联时，请使用「导出资产数据包」。</p>
      <div class="sv-pack-export-note card">
        <Package :size="15" aria-hidden="true" />
        <div>
          <strong>本地处理 → 线上导入直通</strong>
          <p>
            导出的制作包完整保留画风快照、资产关联底图、角色音色档案/已确认年龄、独立音频资产、分镜手动覆盖与最终提示词编辑，且不携带本机 Antigravity CLI 模型 ID，导入线上后可直接无缝制作。
          </p>
        </div>
      </div>
    </div>

    <footer class="sv-pack-export-footer">
      <span class="vp-muted">
        项目：{{ projectTitle }} · {{ assetCount }} 项资产
      </span>
      <div class="sv-pack-export-actions">
        <button type="button" class="btn" :disabled="exporting" @click="$emit('close')">取消</button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="exporting || (!selectedIds.size && !includeAllAssets) || (!episodes.length && !assetCount)"
          @click="handleExport"
        >
          <LoaderCircle v-if="exporting" :size="14" class="animate-spin" aria-hidden="true" />
          <Download v-else :size="14" aria-hidden="true" />
          {{ exporting ? '正在打包导出…' : format === 'zip' ? '导出 ZIP 制作包' : '导出 JSON 制作包' }}
        </button>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { Download, Film, LoaderCircle, Package } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import { toastError } from '~/composables/useToast'
import {
  exportScriptVideoPack,
  PACK_EXPORT_FORMAT_OPTIONS,
  type PackExportFormat,
} from '~/utils/scriptVideoPackImport'

export interface ExportablePackEpisode {
  id: string
  number: number
  title: string
  segmentCount: number
  loaded?: boolean
}

const props = defineProps<{
  projectId: string
  projectTitle: string
  assetCount: number
  episodes: readonly ExportablePackEpisode[]
  currentEpisodeId?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const formatOptions = PACK_EXPORT_FORMAT_OPTIONS
const format = ref<PackExportFormat>('zip')
const includeAllAssets = ref(true)
const exporting = ref(false)
const selectedIds = ref<Set<string>>(new Set(props.episodes.map(ep => ep.id)))

watch(
  () => props.episodes,
  (list) => {
    const valid = new Set(list.map(ep => ep.id))
    const next = new Set([...selectedIds.value].filter(id => valid.has(id)))
    selectedIds.value = next
  },
)

function toggleEpisode(id: string) {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
}

function selectAll() {
  selectedIds.value = new Set(props.episodes.map(ep => ep.id))
}

function selectCurrentOnly() {
  if (!props.currentEpisodeId) return
  selectedIds.value = new Set([props.currentEpisodeId])
}

function clearSelection() {
  selectedIds.value = new Set()
}

async function handleExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const allSelected = selectedIds.value.size === props.episodes.length
    const result = await exportScriptVideoPack(props.projectId, {
      format: format.value,
      ...(props.episodes.length && !allSelected ? { episodeIds: [...selectedIds.value] } : {}),
      includeAllAssets: includeAllAssets.value,
    })
    const mediaNote = format.value === 'zip' ? `，随包 ${result.mediaCount} 个媒体文件` : ''
    toast.success(`已导出制作包：${result.episodeCount} 集 / ${result.segmentCount} 段分镜 / ${result.assetCount} 项资产${mediaNote}`)
    emit('close')
  } catch (error) {
    toastError('导出制作包失败', error)
  } finally {
    exporting.value = false
  }
}
</script>

<style scoped>
.sv-pack-export-root {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.sv-pack-export-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 22px 26px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.sv-pack-export-controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sv-pack-export-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sv-pack-export-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.sv-pack-export-checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.sv-pack-export-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sv-pack-export-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.sv-pack-export-head h4 {
  margin: 0;
  font-size: 13px;
  color: var(--text-1);
}

.sv-pack-export-quick {
  display: flex;
  gap: 6px;
}

.sv-pack-export-empty {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  font-size: 12px;
  color: var(--text-3);
}

.sv-pack-export-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.sv-pack-export-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
  transition: border-color 0.15s;
}

.sv-pack-export-row.is-selected {
  border-color: var(--accent);
}

.sv-pack-export-row-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sv-pack-export-row-meta {
  font-size: 11px;
  color: var(--text-3);
  flex-shrink: 0;
}

.sv-pack-export-note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--text-2);
}

.sv-pack-export-note strong {
  display: block;
  margin-bottom: 4px;
  color: var(--text-1);
}

.sv-pack-export-note p {
  margin: 0;
  line-height: 1.5;
}

.sv-pack-export-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 26px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.sv-pack-export-footer > .vp-muted {
  font-size: 12px;
  color: var(--text-3);
}

.sv-pack-export-actions {
  display: flex;
  gap: 8px;
}

@media (max-width: 640px) {
  .sv-pack-export-body { padding: 14px 16px; }
  .sv-pack-export-footer { padding: 12px 16px; flex-wrap: wrap; }
}
</style>
