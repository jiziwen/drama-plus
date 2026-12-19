<template>
  <div class="base-ep-picker">
    <div class="base-ep-head">
      <span class="base-ep-label">
        {{ label }}
        <span class="base-ep-count">已选 {{ selectedEligibleCount }} / {{ eligibleEpisodes.length }} 集</span>
      </span>
      <div class="base-ep-actions">
        <button
          v-if="pendingEpisodes.length > 0 && pendingEpisodes.length < eligibleEpisodes.length"
          type="button"
          class="btn btn-sm"
          :disabled="disabled"
          @click="selectPending"
        >
          选未处理 ({{ pendingEpisodes.length }})
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="disabled || eligibleEpisodes.length === 0 || allSelected"
          @click="selectAll"
        >
          全选
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="disabled || modelValue.length === 0"
          @click="clearAll"
        >
          清空
        </button>
      </div>
    </div>

    <div v-if="episodes.length" class="base-ep-list">
      <button
        v-for="ep in episodes"
        :key="ep.id"
        type="button"
        role="checkbox"
        :aria-checked="isSelected(ep.number)"
        class="base-ep-item"
        :class="{
          'is-selected': isSelected(ep.number),
          'is-disabled': !isEligible(ep),
        }"
        :disabled="disabled || !isEligible(ep)"
        @click="toggle(ep.number)"
      >
        <span class="base-ep-check" :class="{ checked: isSelected(ep.number) }">
          <Check v-if="isSelected(ep.number)" :size="12" />
        </span>
        <span class="base-ep-num">第{{ ep.number }}集</span>
        <span class="base-ep-title">{{ cleanTitle(ep.title) }}</span>
        <span class="base-ep-tag" :class="badgeClass(ep)">{{ badgeText(ep) }}</span>
      </button>
    </div>

    <p v-else class="base-ep-empty">当前项目暂无分集，请先从「03 小说转剧本」推送或新建分集。</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Check } from 'lucide-vue-next'

export interface PickerEpisodeItem {
  id: string
  number: number
  title: string
  hasScript: boolean
  assetCount?: number
  cardCount: number
  readyCardCount: number
}

const props = withDefaults(defineProps<{
  episodes: PickerEpisodeItem[]
  modelValue: number[]
  mode: 'assets' | 'storyboard' | 'custody'
  label?: string
  disabled?: boolean
}>(), {
  label: '选择处理分集（默认仅选未处理）',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: number[]]
}>()

function isEligible(ep: PickerEpisodeItem): boolean {
  if (props.mode === 'assets' || props.mode === 'storyboard') return ep.hasScript
  return ep.cardCount > 0 && ep.readyCardCount < ep.cardCount
}

function isPending(ep: PickerEpisodeItem): boolean {
  if (!isEligible(ep)) return false
  if (props.mode === 'assets') return (ep.assetCount ?? 0) === 0
  if (props.mode === 'storyboard') return ep.cardCount === 0
  return ep.readyCardCount < ep.cardCount
}

const eligibleEpisodes = computed(() => props.episodes.filter(isEligible))
const pendingEpisodes = computed(() => props.episodes.filter(isPending))
const selectedSet = computed(() => new Set(props.modelValue))
const selectedEligibleCount = computed(() => eligibleEpisodes.value.filter(ep => selectedSet.value.has(ep.number)).length)
const allSelected = computed(() =>
  eligibleEpisodes.value.length > 0 && selectedEligibleCount.value === eligibleEpisodes.value.length,
)

function isSelected(num: number): boolean {
  return selectedSet.value.has(num)
}

function toggle(num: number) {
  if (props.disabled) return
  const next = new Set(props.modelValue)
  if (next.has(num)) next.delete(num)
  else next.add(num)
  emit('update:modelValue', Array.from(next).sort((a, b) => a - b))
}

function selectPending() {
  emit('update:modelValue', pendingEpisodes.value.map(ep => ep.number))
}

function selectAll() {
  emit('update:modelValue', eligibleEpisodes.value.map(ep => ep.number))
}

function clearAll() {
  emit('update:modelValue', [])
}

function cleanTitle(raw: string): string {
  return raw.replace(/^第\d+集[·：:\s]*/u, '').trim() || raw
}

function badgeText(ep: PickerEpisodeItem): string {
  if (props.mode === 'assets') {
    if (!ep.hasScript) return '无剧本'
    return (ep.assetCount ?? 0) > 0 ? `已提 ${ep.assetCount} 项` : '待提取'
  }
  if (props.mode === 'storyboard') {
    if (!ep.hasScript) return '无剧本'
    return ep.cardCount > 0 ? `已有 ${ep.cardCount} 段` : '待分镜'
  }
  if (ep.cardCount === 0) return '未生分镜'
  if (ep.readyCardCount >= ep.cardCount) return '已完片'
  return `待抽 ${ep.cardCount - ep.readyCardCount}/${ep.cardCount}`
}

function badgeClass(ep: PickerEpisodeItem): string {
  if (!isEligible(ep)) return 'muted'
  if (props.mode === 'assets') return (ep.assetCount ?? 0) > 0 ? 'done' : 'ok'
  if (props.mode === 'storyboard') return ep.cardCount > 0 ? 'done' : 'ok'
  return 'accent'
}
</script>

<style scoped>
.base-ep-picker { display: flex; flex-direction: column; gap: 8px; }
.base-ep-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.base-ep-label { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.base-ep-count {
  font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border);
}
.base-ep-actions { display: flex; gap: 6px; }
.base-ep-list {
  display: flex; flex-direction: column; gap: 6px; max-height: 186px; overflow-y: auto;
  padding: 6px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1));
}
.base-ep-item {
  width: 100%; display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px;
  border: 1px solid transparent; background: transparent; color: var(--text-1); text-align: left;
  font: inherit; font-size: 12px; cursor: pointer; transition: background .14s, border-color .14s;
}
.base-ep-item:hover:not(:disabled) { background: var(--surface-hover, rgba(255, 255, 255, .04)); }
.base-ep-item.is-selected {
  border-color: var(--accent); background: var(--accent-bg);
}
.base-ep-item.is-disabled { opacity: .48; cursor: not-allowed; }
.base-ep-check {
  width: 16px; height: 16px; border-radius: 5px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--border-strong, var(--border)); background: var(--surface-base, var(--bg-0)); color: transparent;
}
.base-ep-check.checked {
  border-color: var(--accent); background: var(--accent); color: var(--button-primary-text, #07131d);
}
.base-ep-num { font-weight: 700; color: var(--text-0, var(--text-1)); flex-shrink: 0; }
.base-ep-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2, var(--text-1)); }
.base-ep-tag {
  font-size: 10.5px; padding: 1px 7px; border-radius: 999px; flex-shrink: 0; border: 1px solid var(--border);
}
.base-ep-tag.ok { color: #34d399; border-color: rgba(52, 211, 153, .35); background: rgba(52, 211, 153, .08); }
.base-ep-tag.done { color: var(--text-3); border-color: var(--border); background: var(--surface-base, var(--bg-0)); }
.base-ep-tag.accent { color: var(--accent-text, var(--accent)); background: var(--accent-bg); }
.base-ep-tag.muted { color: var(--text-3); background: transparent; }
.base-ep-empty { margin: 0; padding: 12px; text-align: center; font-size: 12px; color: var(--text-3); border-radius: 10px; border: 1px dashed var(--border); }
</style>
