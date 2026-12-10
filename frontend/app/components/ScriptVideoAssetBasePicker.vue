<template>
  <section class="vp-asset-base-picker" aria-label="关联底图资产">
    <div class="vp-asset-base-head">
      <div class="vp-asset-base-title">
        <Link2 :size="13" aria-hidden="true" />
        <span>关联资产（底图）</span>
        <small>{{ linkedAsset ? '生图时以此资产图片作为底图参考' : '可关联任意资产作为生图底图' }}</small>
      </div>
      <div class="vp-asset-base-head-actions">
        <button
          v-if="linkedAsset || missingLinked"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="disabled"
          @click="togglePicker"
        >
          {{ pickerOpen ? '收起列表' : '更换资产' }}
        </button>
        <button
          v-if="linkedAsset || missingLinked"
          type="button"
          class="btn btn-ghost btn-sm vp-asset-base-clear"
          :disabled="disabled"
          @click="clearSelection"
        >
          <X :size="12" aria-hidden="true" />
          取消关联
        </button>
        <button
          v-else
          type="button"
          class="btn btn-sm"
          :disabled="disabled || !allCandidates.length"
          @click="togglePicker"
        >
          {{ pickerOpen ? '收起列表' : parentAsset ? '选择其他资产' : '选择关联资产' }}
        </button>
      </div>
    </div>

    <!-- 当前已关联的底图资产 -->
    <div v-if="linkedAsset" class="vp-asset-base-card is-linked" :data-reference-asset-kind="linkedAsset.kind === 'character' ? 'role' : linkedAsset.kind">
      <button
        v-if="linkedAsset.image"
        type="button"
        class="vp-asset-base-thumb is-clickable"
        :aria-label="`查看底图 ${linkedAsset.name} 大图`"
        title="点击查看大图"
        @click="emit('preview', { image: linkedAsset.image, name: linkedAsset.name, trigger: $event.currentTarget })"
      >
        <ScriptVideoPreviewAssetImage :asset="linkedAsset" kind-icon-fallback />
      </button>
      <span v-else class="vp-asset-base-thumb">
        <ScriptVideoPreviewAssetImage :asset="linkedAsset" kind-icon-fallback />
      </span>
      <div class="vp-asset-base-info">
        <div class="vp-asset-base-name-row">
          <strong class="vp-asset-base-name" :title="linkedAsset.name">{{ linkedAsset.name }}</strong>
          <span v-if="isParent(linkedAsset)" class="vp-asset-base-badge is-parent">父资产</span>
          <span v-else-if="isSibling(linkedAsset)" class="vp-asset-base-badge is-sibling">同主体</span>
          <span class="vp-asset-base-badge">{{ kindLabel(linkedAsset.kind) }}</span>
        </div>
        <div class="vp-asset-base-sub">
          <span v-if="linkedAsset.versionLabel" class="vp-asset-base-version">{{ linkedAsset.versionLabel }}</span>
          <span v-if="linkedAsset.image" class="vp-asset-base-status is-ready">底图就绪</span>
          <span v-else class="vp-asset-base-status is-missing">该资产暂无图片，请先为其出图或上传图片</span>
        </div>
      </div>
    </div>

    <!-- 已关联资产被删除时的提示 -->
    <p v-else-if="missingLinked" class="vp-asset-base-warning" role="status">
      原关联的底图资产已不存在，请重新选择或取消关联。
    </p>

    <!-- 未关联时：优先展示父资产快捷关联卡片 -->
    <div v-else-if="parentAsset" class="vp-asset-base-card is-parent-suggestion" :data-reference-asset-kind="parentAsset.kind === 'character' ? 'role' : parentAsset.kind">
      <button
        v-if="parentAsset.image"
        type="button"
        class="vp-asset-base-thumb is-clickable"
        :aria-label="`查看父资产 ${parentAsset.name} 大图`"
        title="点击查看大图"
        @click="emit('preview', { image: parentAsset.image, name: parentAsset.name, trigger: $event.currentTarget })"
      >
        <ScriptVideoPreviewAssetImage :asset="parentAsset" kind-icon-fallback />
      </button>
      <span v-else class="vp-asset-base-thumb">
        <ScriptVideoPreviewAssetImage :asset="parentAsset" kind-icon-fallback />
      </span>
      <div class="vp-asset-base-info">
        <div class="vp-asset-base-name-row">
          <strong class="vp-asset-base-name" :title="parentAsset.name">{{ parentAsset.name }}</strong>
          <span class="vp-asset-base-badge is-parent">父资产</span>
          <span class="vp-asset-base-badge">{{ kindLabel(parentAsset.kind) }}</span>
        </div>
        <div class="vp-asset-base-sub">
          <span v-if="parentAsset.versionLabel" class="vp-asset-base-version">{{ parentAsset.versionLabel }}</span>
          <span v-if="parentAsset.image" class="vp-asset-base-status is-ready">底图就绪</span>
          <span v-else class="vp-asset-base-status is-missing">暂无图片</span>
        </div>
      </div>
      <button
        type="button"
        class="btn btn-sm vp-asset-base-quick-btn"
        :disabled="disabled"
        @click="chooseAsset(parentAsset.id)"
      >
        设为底图
      </button>
    </div>

    <!-- 可搜索的任意资产选择面板（父资产置顶） -->
    <div v-if="pickerOpen" class="vp-asset-base-panel">
      <div class="vp-asset-base-search-row">
        <label class="vp-asset-base-search">
          <Search :size="13" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="searchQuery"
            type="search"
            class="input"
            placeholder="搜索任意资产名称、版本或别名…"
            aria-label="搜索关联底图资产"
            :disabled="disabled"
          />
        </label>
        <label class="vp-asset-base-only-image">
          <input v-model="onlyWithImage" type="checkbox" :disabled="disabled" />
          <span>仅看有图</span>
        </label>
      </div>
      <div class="vp-asset-base-kind-tabs" role="tablist" aria-label="按类型筛选关联资产">
        <button
          v-for="tab in kindTabs"
          :key="tab.value"
          type="button"
          role="tab"
          class="vp-asset-base-kind-tab"
          :class="{ 'is-active': selectedKind === tab.value }"
          :aria-selected="selectedKind === tab.value"
          :disabled="disabled"
          @click="selectedKind = tab.value"
        >
          {{ tab.label }}
        </button>
      </div>
      <div v-if="visibleCandidates.length" class="vp-asset-base-list" role="listbox" aria-label="可选底图资产列表">
        <button
          v-for="candidate in visibleCandidates"
          :key="candidate.id"
          type="button"
          role="option"
          class="vp-asset-base-option"
          :class="{ 'is-selected': candidate.id === asset.baseAssetId, 'is-parent': isParent(candidate) }"
          :data-reference-asset-kind="candidate.kind === 'character' ? 'role' : candidate.kind"
          :aria-selected="candidate.id === asset.baseAssetId"
          :disabled="disabled"
          @click="chooseAsset(candidate.id)"
        >
          <span class="vp-asset-base-option-thumb">
            <ScriptVideoPreviewAssetImage :asset="candidate" kind-icon-fallback />
          </span>
          <span class="vp-asset-base-option-body">
            <span class="vp-asset-base-name-row">
              <strong class="vp-asset-base-name">{{ candidate.name }}</strong>
              <span v-if="isParent(candidate)" class="vp-asset-base-badge is-parent">父资产</span>
              <span v-else-if="isSibling(candidate)" class="vp-asset-base-badge is-sibling">同主体</span>
              <span class="vp-asset-base-badge">{{ kindLabel(candidate.kind) }}</span>
            </span>
            <span v-if="candidate.versionLabel" class="vp-asset-base-version">{{ candidate.versionLabel }}</span>
          </span>
          <span class="vp-asset-base-option-meta">
            <span v-if="candidate.id === asset.baseAssetId" class="vp-asset-base-status is-current">当前底图</span>
            <span v-else-if="candidate.image" class="vp-asset-base-status is-ready">有图</span>
            <span v-else class="vp-asset-base-status is-muted">无图</span>
          </span>
        </button>
        <button
          v-if="filteredCandidates.length > visibleLimit"
          type="button"
          class="btn btn-ghost btn-sm vp-asset-base-more"
          :disabled="disabled"
          @click="visibleLimit += PAGE_SIZE"
        >
          显示更多（剩余 {{ filteredCandidates.length - visibleLimit }} 项）
        </button>
      </div>
      <p v-else class="vp-asset-base-empty" role="status">
        {{ allCandidates.length ? '没有匹配的资产，可调整关键词或筛选条件。' : '当前项目暂无其他可关联资产。' }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Link2, Search, X } from 'lucide-vue-next'
import ScriptVideoPreviewAssetImage from '~/components/ScriptVideoPreviewAssetImage.vue'
import type { PreviewAsset } from '~/utils/scriptVideoPreview'

const PAGE_SIZE = 60

const kindTabs = [
  { value: 'all', label: '全部' },
  { value: 'character', label: '角色' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'creature', label: '生物' },
] as const

const kindLabels: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  creature: '生物',
}

const props = withDefaults(defineProps<{
  asset: PreviewAsset
  assets: readonly PreviewAsset[]
  parentAsset?: PreviewAsset
  subjectAssetIds?: readonly string[]
  disabled?: boolean
}>(), {
  parentAsset: undefined,
  subjectAssetIds: () => [],
  disabled: false,
})

const emit = defineEmits<{
  select: [baseAssetId: string | undefined]
  preview: [payload: { image: string; name: string; trigger: EventTarget | null }]
}>()

const pickerOpen = ref(false)
const searchQuery = ref('')
const selectedKind = ref<string>('all')
const onlyWithImage = ref(false)
const visibleLimit = ref(PAGE_SIZE)
const searchInput = ref<HTMLInputElement>()

const subjectIdSet = computed(() => new Set(props.subjectAssetIds))

function isParent(candidate: PreviewAsset) {
  return !!props.parentAsset && candidate.id === props.parentAsset.id
}

function isSibling(candidate: PreviewAsset) {
  return !isParent(candidate) && subjectIdSet.value.has(candidate.id)
}

function kindLabel(kind: string) {
  return kindLabels[kind] ?? kind
}

const linkedAsset = computed(() => {
  const id = props.asset.baseAssetId?.trim()
  if (!id || id === props.asset.id) return undefined
  return props.assets.find(item => item.id === id && item.kind !== 'audio')
})

const missingLinked = computed(() => !!props.asset.baseAssetId?.trim() && !linkedAsset.value)

function candidatePriority(candidate: PreviewAsset) {
  if (isParent(candidate)) return 0
  if (isSibling(candidate)) return candidate.image ? 1 : 2
  if (candidate.image && candidate.kind === props.asset.kind) return 3
  if (candidate.image) return 4
  if (candidate.kind === props.asset.kind) return 5
  return 6
}

const allCandidates = computed(() => {
  const list = props.assets.filter(item => item.id !== props.asset.id && item.kind !== 'audio')
  return list
    .map((item, index) => ({ item, index, priority: candidatePriority(item) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map(entry => entry.item)
})

const filteredCandidates = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return allCandidates.value.filter(candidate => {
    if (selectedKind.value !== 'all' && candidate.kind !== selectedKind.value) return false
    if (onlyWithImage.value && !candidate.image) return false
    if (!query) return true
    const haystack = [
      candidate.name,
      candidate.versionLabel ?? '',
      candidate.assetIdentity ?? '',
      ...(candidate.aliases ?? []),
      kindLabel(candidate.kind),
    ].join('\n').toLowerCase()
    return haystack.includes(query)
  })
})

const visibleCandidates = computed(() => filteredCandidates.value.slice(0, visibleLimit.value))

watch(() => props.asset.id, () => {
  pickerOpen.value = false
  searchQuery.value = ''
  selectedKind.value = 'all'
  onlyWithImage.value = false
  visibleLimit.value = PAGE_SIZE
})

watch([searchQuery, selectedKind, onlyWithImage], () => {
  visibleLimit.value = PAGE_SIZE
})

async function togglePicker() {
  if (props.disabled) return
  pickerOpen.value = !pickerOpen.value
  if (pickerOpen.value) {
    visibleLimit.value = PAGE_SIZE
    await nextTick()
    searchInput.value?.focus()
  }
}

function chooseAsset(id: string) {
  if (props.disabled || id === props.asset.id) return
  emit('select', id)
  pickerOpen.value = false
}

function clearSelection() {
  if (props.disabled) return
  emit('select', undefined)
}
</script>

<style scoped>
.vp-asset-base-picker {
  grid-column: 1 / -1;
  display: grid;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 8px);
  background: color-mix(in srgb, var(--surface-raised) 70%, transparent);
}
.vp-asset-base-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.vp-asset-base-title {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-1);
  font-size: 12px;
  font-weight: 500;
}
.vp-asset-base-title small {
  color: var(--text-3);
  font-size: 11px;
  font-weight: 400;
}
.vp-asset-base-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.vp-asset-base-clear {
  color: var(--text-2);
}
.vp-asset-base-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-raised);
}
.vp-asset-base-card.is-linked {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}
.vp-asset-base-card.is-parent-suggestion {
  border-style: dashed;
  background: color-mix(in srgb, var(--accent-bg) 35%, var(--surface-raised));
}
.vp-asset-base-thumb,
.vp-asset-base-option-thumb {
  position: relative;
  display: block;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-base);
}
.vp-asset-base-option-thumb {
  width: 34px;
  height: 34px;
}
.vp-asset-base-thumb.is-clickable {
  cursor: zoom-in;
}
.vp-asset-base-thumb.is-clickable:hover {
  border-color: var(--accent);
}
.vp-asset-base-info,
.vp-asset-base-option-body {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
  text-align: left;
}
.vp-asset-base-name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.vp-asset-base-name {
  overflow: hidden;
  color: var(--mention-color, var(--text-1));
  font-size: 12px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-asset-base-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-3);
  font-size: 10px;
  line-height: 1.3;
  white-space: nowrap;
}
.vp-asset-base-badge.is-parent {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 600;
}
.vp-asset-base-badge.is-sibling {
  border-color: color-mix(in srgb, var(--accent) 30%, var(--border));
  color: var(--text-2);
}
.vp-asset-base-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}
.vp-asset-base-version {
  overflow: hidden;
  color: var(--text-3);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-asset-base-status {
  font-size: 11px;
  white-space: nowrap;
}
.vp-asset-base-status.is-ready,
.vp-asset-base-status.is-current {
  color: var(--accent-text);
}
.vp-asset-base-status.is-missing {
  color: var(--warning, #e5a93c);
}
.vp-asset-base-status.is-muted {
  color: var(--text-3);
}
.vp-asset-base-quick-btn {
  flex-shrink: 0;
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--accent-bg);
  color: var(--accent-text);
}
.vp-asset-base-warning {
  margin: 0;
  color: var(--warning, #e5a93c);
  font-size: 11px;
}
.vp-asset-base-panel {
  display: grid;
  gap: 7px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.vp-asset-base-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vp-asset-base-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  color: var(--text-3);
}
.vp-asset-base-search > svg {
  position: absolute;
  left: 9px;
  pointer-events: none;
}
.vp-asset-base-search .input {
  width: 100%;
  min-height: 30px;
  padding: 4px 9px 4px 28px;
  font-size: 12px;
}
.vp-asset-base-only-image {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
}
.vp-asset-base-only-image input {
  accent-color: var(--accent);
}
.vp-asset-base-kind-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.vp-asset-base-kind-tab {
  padding: 2px 9px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  transition: border-color .15s, background-color .15s, color .15s;
}
.vp-asset-base-kind-tab:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--text-1);
}
.vp-asset-base-kind-tab.is-active {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 500;
}
.vp-asset-base-list {
  display: grid;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
  padding-right: 2px;
}
.vp-asset-base-option {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: border-color .15s, background-color .15s;
}
.vp-asset-base-option:hover:not(:disabled) {
  border-color: var(--border);
  background: var(--surface-raised);
}
.vp-asset-base-option.is-parent {
  background: color-mix(in srgb, var(--accent-bg) 28%, transparent);
}
.vp-asset-base-option.is-selected {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: color-mix(in srgb, var(--accent-bg) 50%, var(--surface-raised));
}
.vp-asset-base-option-meta {
  flex-shrink: 0;
}
.vp-asset-base-more {
  justify-self: center;
  margin-top: 2px;
}
.vp-asset-base-empty {
  margin: 4px 0;
  color: var(--text-3);
  font-size: 11px;
  text-align: center;
}
</style>
