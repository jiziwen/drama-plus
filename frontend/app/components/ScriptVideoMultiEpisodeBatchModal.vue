<template>
  <div
    v-if="visible"
    class="sv-multi-batch-overlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="sv-multi-batch-title"
    tabindex="-1"
    @click.self="close"
    @keydown.esc="close"
  >
    <div class="sv-multi-batch-modal" @click.stop>
      <header class="sv-multi-batch-header">
        <div class="sv-multi-batch-title-wrap">
          <h2 id="sv-multi-batch-title">多集批量生成视频</h2>
          <p class="sv-multi-batch-subtitle">
            <span>{{ projectTitle || '当前项目' }}</span>
            <template v-if="modelName">
              <span>·</span>
              <span>{{ modelLabel || modelName }}</span>
              <span>·</span>
              <span>{{ aspectRatio }}{{ resolution ? ` · ${resolution}` : '' }}</span>
            </template>
          </p>
        </div>
        <div class="sv-multi-batch-head-actions">
          <button
            type="button"
            class="btn btn-sm"
            :disabled="loading || submitting || canceling"
            title="刷新各集进度"
            @click="loadEpisodes(true)"
          >
            <RefreshCw :size="13" :class="{ 'animate-spin': loading }" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            class="btn btn-sm"
            aria-label="关闭弹窗"
            :disabled="submitting || canceling"
            @click="close"
          >
            <X :size="14" />
          </button>
        </div>
      </header>

      <div class="sv-multi-batch-body">
        <div class="sv-multi-batch-controls">
          <div class="sv-multi-batch-field">
            <label for="sv-multi-batch-mode">生成范围</label>
            <BaseSelect
              v-model="batchMode"
              input-id="sv-multi-batch-mode"
              aria-label="生成范围"
              menu-class="vp-workspace-menu"
              :options="MULTI_EPISODE_BATCH_MODE_OPTIONS"
              :searchable="false"
              :disabled="submitting || canceling"
            />
          </div>
          <label class="sv-multi-batch-check">
            <input v-model="allowMissingReferences" type="checkbox" :disabled="submitting || canceling" />
            <span>允许缺参考图/角色音频的片段跳过素材门禁直接生成（不勾选则自动跳过缺素材段）</span>
          </label>
        </div>

        <div class="sv-multi-batch-toolbar">
          <label class="sv-multi-batch-master">
            <input
              type="checkbox"
              :checked="allSelectableSelected"
              :indeterminate.prop="someSelectableSelected && !allSelectableSelected"
              :disabled="!selectableEpisodes.length || loading || submitting || canceling"
              @change="toggleSelectAll"
            />
            <span>全选已出分镜集（{{ selectableEpisodes.length }} 集）</span>
          </label>
          <div class="sv-multi-batch-quick">
            <button
              type="button"
              class="btn btn-sm"
              :disabled="!pendingEpisodes.length || loading || submitting || canceling"
              @click="selectPendingOnly"
            >
              仅选未完成集（{{ pendingEpisodes.length }}）
            </button>
            <button
              type="button"
              class="btn btn-sm"
              :disabled="!selectedIds.length || loading || submitting || canceling"
              @click="selectedIds = []"
            >
              清空
            </button>
            <span class="sv-multi-batch-stat">
              已选 <strong>{{ selectedIds.length }}</strong> 集 · 预计排入 <strong>{{ estimatedClipCount }}</strong> 段
            </span>
          </div>
        </div>

        <div class="sv-multi-batch-list" role="group" aria-label="选择要批量生成视频的分集">
          <div v-if="loading && !episodes.length" class="sv-multi-batch-empty">
            <LoaderCircle :size="16" class="animate-spin" />
            <span>正在读取各集分镜与视频进度…</span>
          </div>
          <div v-else-if="!episodes.length" class="sv-multi-batch-empty">
            <span>当前项目暂无分集</span>
          </div>
          <label
            v-for="(ep, idx) in episodes"
            v-else
            :key="ep.episodeId"
            class="sv-multi-batch-row"
            :class="{
              'is-selected': selectedSet.has(ep.episodeId),
              'is-disabled': !ep.hasStoryboard,
            }"
            @click="onRowClick($event, ep, idx)"
          >
            <input
              v-model="selectedIds"
              type="checkbox"
              :value="ep.episodeId"
              :disabled="!ep.hasStoryboard || submitting || canceling"
              @click.stop="lastClickedIndex = idx"
            />
            <div class="sv-multi-batch-ep-main">
              <span class="sv-multi-batch-ep-num">第 {{ ep.number }} 集</span>
              <span class="sv-multi-batch-ep-title" :title="ep.title">{{ cleanEpisodeTitle(ep.number, ep.title) }}</span>
              <span v-if="ep.episodeId === currentEpisodeId" class="sv-multi-batch-tag is-current">当前集</span>
            </div>
            <div class="sv-multi-batch-ep-badges">
              <span v-if="!ep.hasStoryboard" class="sv-multi-batch-tag is-muted">暂无分镜</span>
              <template v-else>
                <span class="sv-multi-batch-tag" :class="{ 'is-done': ep.completedCards === ep.totalCards && ep.totalCards > 0 }">
                  已成片 {{ ep.completedCards }}/{{ ep.totalCards }}
                </span>
                <span v-if="ep.runningCards > 0" class="sv-multi-batch-tag is-running">
                  生成/排队 {{ ep.runningCards }} 段
                </span>
                <span v-if="ep.pendingCards > 0" class="sv-multi-batch-tag is-pending">
                  待出片 {{ ep.pendingCards }} 段
                </span>
                <span v-if="ep.issueCards > 0 && !allowMissingReferences" class="sv-multi-batch-tag is-warn">
                  {{ ep.issueCards }} 段待补素材
                </span>
              </template>
            </div>
          </label>
        </div>

        <p v-if="selectedIds.length > 0 && estimatedClipCount === 0 && selectedIssueCount > 0 && !allowMissingReferences" class="sv-multi-batch-warn-banner">
          所选分集有 {{ selectedIssueCount }} 段尚未补齐资产参考图或角色音频；请先生成资产图片/音频，或勾选上方「允许缺参考图/角色音频的片段跳过素材门禁直接生成」。
        </p>

        <p class="sv-multi-batch-hint">
          按场景智能并发：不同场景跨集并行开抽；连续同场景（含跨集集尾接力）自动串行排队，等前一段出片后自动截取非黑屏全景尾帧做站位垫图。支持按住 Shift 连续勾选分集；关闭窗口或刷新页面后台继续执行。
        </p>
      </div>

      <footer class="sv-multi-batch-footer">
        <div>
          <button
            v-if="selectedActiveJobCount > 0"
            type="button"
            class="btn btn-danger btn-sm"
            :disabled="submitting || canceling"
            @click="cancelSelectedActiveJobs"
          >
            <LoaderCircle v-if="canceling" :size="13" class="animate-spin" />
            <span>{{ canceling ? '正在停止…' : `停止所选集生成（${selectedActiveJobCount} 段）` }}</span>
          </button>
        </div>
        <div class="sv-multi-batch-footer-right">
          <button type="button" class="btn" :disabled="submitting || canceling" @click="close">取消</button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="loading || submitting || canceling || !selectedIds.length || estimatedClipCount === 0 || !modelConfigId || !modelName"
            @click="submitBatch"
          >
            <LoaderCircle v-if="submitting" :size="13" class="animate-spin" />
            <Layers v-else :size="13" />
            <span>{{ submitting ? '正在排入后台队列…' : `开始批量生成（${selectedIds.length} 集 · ${estimatedClipCount} 段）` }}</span>
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Layers, LoaderCircle, RefreshCw, X } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import {
  MULTI_EPISODE_BATCH_MODE_OPTIONS,
  useMultiEpisodeVideoBatch,
} from '~/composables/useMultiEpisodeVideoBatch'

const props = defineProps<{
  projectId: string
  projectTitle?: string
  currentEpisodeId?: string
  modelConfigId?: number
  modelName?: string
  modelLabel?: string
  aspectRatio: string
  resolution?: string
  promptMode?: string
  request: <T = any>(path: string, method?: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown) => Promise<T>
}>()

const emit = defineEmits<{ submitted: []; canceled: [] }>()

const {
  visible, loading, submitting, canceling, episodes, selectedIds, batchMode,
  allowMissingReferences, lastClickedIndex, selectedSet, selectableEpisodes,
  pendingEpisodes, allSelectableSelected, someSelectableSelected,
  estimatedClipCount, selectedActiveJobCount, selectedIssueCount,
  cleanEpisodeTitle, toggleSelectAll, selectPendingOnly, onRowClick,
  loadEpisodes, submitBatch, cancelSelectedActiveJobs, open, close,
} = useMultiEpisodeVideoBatch(props, {
  onSubmitted: () => emit('submitted'),
  onCanceled: () => emit('canceled'),
})

defineExpose({ open, close })
</script>

<style scoped>
.sv-multi-batch-overlay {
  --vp-corner-radius: 7px;
  --button-radius: 7px;
  --radius: 7px;
  --radius-sm: 7px;
  --radius-lg: 7px;
  position: fixed;
  inset: 0;
  z-index: 180;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 22px;
  background: var(--scrim, rgba(4, 8, 16, 0.72));
  backdrop-filter: blur(7px);
}
.sv-multi-batch-modal {
  display: flex;
  flex-direction: column;
  width: min(740px, 100%);
  max-height: 86dvh;
  overflow: hidden;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: var(--vp-corner-radius);
  background: var(--surface-raised);
  color: var(--text-0);
  box-shadow: var(--shadow-elevated);
}
.sv-multi-batch-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--border);
}
.sv-multi-batch-title-wrap { min-width: 0; }
.sv-multi-batch-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-0);
}
.sv-multi-batch-subtitle {
  margin: 4px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.sv-multi-batch-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.sv-multi-batch-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 22px;
  overflow-y: auto;
}
.sv-multi-batch-controls {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius);
}
.sv-multi-batch-field { display: grid; gap: 5px; }
.sv-multi-batch-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-2);
}
.sv-multi-batch-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}
.sv-multi-batch-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sv-multi-batch-master {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
  cursor: pointer;
}
.sv-multi-batch-quick {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.sv-multi-batch-stat { font-size: 12px; color: var(--text-2); }
.sv-multi-batch-stat strong { color: var(--accent); font-weight: 600; }
.sv-multi-batch-list {
  min-height: 52px;
  max-height: min(320px, 38vh);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sv-multi-batch-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px 12px;
  border: 1px dashed var(--border);
  border-radius: var(--vp-corner-radius);
  font-size: 12px;
  color: var(--text-3);
}
.sv-multi-batch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius);
  background: var(--bg-subtle);
  color: var(--text-1);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.sv-multi-batch-row:hover:not(.is-disabled) { border-color: var(--accent); }
.sv-multi-batch-row.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-subtle));
}
.sv-multi-batch-row.is-disabled { opacity: 0.5; cursor: not-allowed; }
.sv-multi-batch-ep-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.sv-multi-batch-ep-num {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-0);
  white-space: nowrap;
}
.sv-multi-batch-ep-title {
  font-size: 12px;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-multi-batch-ep-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  flex-shrink: 0;
}
.sv-multi-batch-tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-raised);
  color: var(--text-2);
  white-space: nowrap;
}
.sv-multi-batch-tag.is-current,
.sv-multi-batch-tag.is-running {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  color: var(--accent);
}
.sv-multi-batch-tag.is-done {
  color: var(--success, #22c55e);
  border-color: color-mix(in srgb, var(--success, #22c55e) 40%, var(--border));
}
.sv-multi-batch-tag.is-warn {
  color: var(--warning, #f59e0b);
  border-color: color-mix(in srgb, var(--warning, #f59e0b) 40%, var(--border));
}
.sv-multi-batch-warn-banner {
  margin: 0;
  padding: 8px 11px;
  border-radius: var(--vp-corner-radius);
  border: 1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, var(--border));
  background: color-mix(in srgb, var(--warning, #f59e0b) 10%, var(--bg-subtle));
  color: var(--warning, #f59e0b);
  font-size: 12px;
  line-height: 1.5;
}
.sv-multi-batch-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--text-3, var(--text-2));
}
.sv-multi-batch-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 22px 16px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}
.sv-multi-batch-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
