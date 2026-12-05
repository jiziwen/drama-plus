<template>
  <div class="ug-kind-sections">
    <section v-for="section in sections" :key="section.kind" class="ug-kind-section">
      <div class="ug-kind-head">
        <label class="ug-kind-check" :title="`全选或取消全选「${section.label}」`">
          <input
            type="checkbox"
            :checked="isSectionAllSelected(section)"
            :indeterminate.prop="isSectionPartial(section)"
            @change="emit('toggleSection', section.items)"
          />
        </label>
        <button
          type="button"
          class="ug-kind-toggle"
          :aria-expanded="isExpanded(section.kind)"
          @click="toggleExpand(section.kind)"
        >
          <ChevronDown :size="14" class="ug-chevron" :class="{ collapsed: !isExpanded(section.kind) }" aria-hidden="true" />
          <component :is="section.icon" :size="14" class="ug-kind-icon" aria-hidden="true" />
          <span class="ug-kind-name">{{ section.label }}</span>
          <span class="ug-kind-count">{{ section.items.length }} 项</span>
          <span v-if="selectedCountIn(section) > 0" class="ug-kind-selected">
            已选 {{ selectedCountIn(section) }}
          </span>
        </button>
      </div>

      <div v-if="isExpanded(section.kind)" class="ug-kind-items">
        <label v-for="item in section.items" :key="resourceKey(item)" class="ug-resource-row">
          <input type="checkbox" :checked="selectedKeys.has(resourceKey(item))" @change="emit('toggleItem', item)" />
          <span v-if="splitTitle(item).badge" class="ug-sub-tag">{{ splitTitle(item).badge }}</span>
          <span class="ug-resource-title" :title="item.title">{{ splitTitle(item).text }}</span>
          <span class="ug-resource-owner">{{ ownerLabelOf(item.ownerGroupId) }}</span>
          <small v-if="item.ownerUsername" class="settings-desc">{{ item.ownerUsername }}</small>
        </label>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import {
  BookOpen,
  Box,
  ChevronDown,
  Clapperboard,
  Cpu,
  Images,
  LayoutGrid,
  MessageSquare,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-vue-next'
import type { AdminResourceItem, AdminResourceKind } from '~/composables/useApi'

export interface ResourceKindSection {
  kind: AdminResourceKind
  label: string
  icon: Component
  items: AdminResourceItem[]
}

const KIND_ORDER: { kind: AdminResourceKind; label: string; icon: Component }[] = [
  { kind: 'script_project', label: '剧本转视频', icon: Clapperboard },
  { kind: 'ai_config', label: 'AI 服务配置', icon: Cpu },
  { kind: 'novel_project', label: '小说转剧本', icon: BookOpen },
  { kind: 'downmarket_drama', label: '一键下沉', icon: Sparkles },
  { kind: 'ai_chat', label: 'AI 聊天', icon: MessageSquare },
  { kind: 'storyboard_template', label: '分镜模板', icon: LayoutGrid },
  { kind: 'combat_template', label: '打斗模板', icon: SlidersHorizontal },
  { kind: 'asset_extraction_template', label: '资产提取模板', icon: Box },
  { kind: 'legacy_drama', label: '历史画廊', icon: Images },
]

const props = defineProps<{
  items: AdminResourceItem[]
  selectedKeys: Set<string>
  ownerLabelOf: (groupId: string | null) => string
  autoExpandAll: boolean
}>()

const emit = defineEmits<{
  toggleItem: [item: AdminResourceItem]
  toggleSection: [items: AdminResourceItem[]]
}>()

const resourceKey = (item: Pick<AdminResourceItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`

const sections = computed<ResourceKindSection[]>(() => {
  const bucket = new Map<AdminResourceKind, AdminResourceItem[]>()
  for (const item of props.items) {
    const list = bucket.get(item.kind) ?? []
    list.push(item)
    bucket.set(item.kind, list)
  }
  return KIND_ORDER
    .map(def => ({ ...def, items: bucket.get(def.kind) ?? [] }))
    .filter(section => section.items.length > 0)
})

const expandedKinds = ref<Set<AdminResourceKind>>(new Set())

function resetDefaultExpanded() {
  if (props.autoExpandAll || sections.value.length <= 1 || props.items.length <= 6) {
    expandedKinds.value = new Set(sections.value.map(s => s.kind))
  } else {
    expandedKinds.value = new Set()
  }
}

watch(
  [() => sections.value.map(s => `${s.kind}:${s.items.length}`).join(','), () => props.autoExpandAll],
  resetDefaultExpanded,
  { immediate: true },
)

const allExpanded = computed(() =>
  sections.value.length > 0 && sections.value.every(s => expandedKinds.value.has(s.kind)),
)

function isExpanded(kind: AdminResourceKind) {
  return expandedKinds.value.has(kind)
}

function toggleExpand(kind: AdminResourceKind) {
  const next = new Set(expandedKinds.value)
  if (next.has(kind)) next.delete(kind)
  else next.add(kind)
  expandedKinds.value = next
}

function expandAll() {
  expandedKinds.value = new Set(sections.value.map(s => s.kind))
}

function collapseAll() {
  expandedKinds.value = new Set()
}

function selectedCountIn(section: ResourceKindSection) {
  let count = 0
  for (const item of section.items) {
    if (props.selectedKeys.has(resourceKey(item))) count++
  }
  return count
}

function isSectionAllSelected(section: ResourceKindSection) {
  return section.items.length > 0 && selectedCountIn(section) === section.items.length
}

function isSectionPartial(section: ResourceKindSection) {
  const count = selectedCountIn(section)
  return count > 0 && count < section.items.length
}

function splitTitle(item: AdminResourceItem): { badge: string; text: string } {
  if (item.kind === 'ai_config') {
    const match = /^\[(文本|图片|视频)\]\s*(.+)$/.exec(item.title)
    if (match) return { badge: match[1]!, text: match[2]! }
  }
  return { badge: '', text: item.title }
}

defineExpose({
  sectionCount: computed(() => sections.value.length),
  allExpanded,
  expandAll,
  collapseAll,
})
</script>

<style scoped>
.ug-kind-sections { display: grid; gap: 10px; max-height: 480px; overflow-y: auto; padding-right: 2px; }
.ug-kind-section {
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--bg-1); overflow: hidden;
}
.ug-kind-head {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px; background: var(--bg-2);
}
.ug-kind-check { display: inline-flex; align-items: center; cursor: pointer; flex: none; }
.ug-kind-toggle {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px;
  border: 0; background: transparent; padding: 0; color: var(--text-0);
  font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left;
}
.ug-chevron { flex: none; color: var(--text-3); transition: transform 0.16s ease; }
.ug-chevron.collapsed { transform: rotate(-90deg); }
.ug-kind-icon { flex: none; color: var(--accent-text, var(--accent)); opacity: 0.9; }
.ug-kind-name { white-space: nowrap; }
.ug-kind-count {
  padding: 1px 7px; border-radius: 999px; background: var(--bg-1); border: 1px solid var(--border);
  font-size: 11px; font-weight: 500; color: var(--text-2);
}
.ug-kind-selected {
  margin-left: auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--accent-bg, var(--bg-1)); color: var(--accent-text, var(--accent));
  border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
}
.ug-kind-items { display: grid; border-top: 1px solid var(--border); }
.ug-resource-row {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px 10px 36px; cursor: pointer;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.ug-resource-row:last-child { border-bottom: 0; }
.ug-resource-row:hover { background: var(--bg-hover); }
.ug-sub-tag {
  flex: none; padding: 1px 6px; border-radius: 4px; background: var(--bg-2);
  border: 1px solid var(--border); color: var(--text-2); font-size: 11px;
}
.ug-resource-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-0); }
.ug-resource-owner { flex: none; font-size: 12px; color: var(--text-2); }
</style>
