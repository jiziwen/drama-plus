<template>
  <div class="ug-panel">
    <div class="card ug-card">
      <div class="ug-resource-toolbar">
        <div class="ug-select-box">
          <BaseSelect
            v-model="resourceGroupFilter"
            :options="groupFilterOptions"
            :searchable="false"
            aria-label="按当前归属分组筛选"
          />
        </div>
        <div class="ug-select-box">
          <BaseSelect
            v-model="resourceKindFilter"
            :options="kindFilterOptions"
            :searchable="false"
            aria-label="按资源类型筛选"
          />
        </div>
        <input v-model.trim="resourceKeyword" class="input ug-search" placeholder="搜索项目/AI配置/会话/模板名称…" />
      </div>

      <p v-if="!populatedGroups.length" class="ug-hint" role="note">
        当前还没有包含成员的分组；请先在「分组与成员」中为分组添加普通用户，再将存量数据分配过去。
      </p>

      <div class="ug-assign-bar">
        <div class="ug-assign-left">
          <label class="ug-check-all">
            <input type="checkbox" :checked="allVisibleSelected" :disabled="!filteredResources.length" @change="toggleSelectAll" />
            全选当前 ({{ selectedKeys.size }}/{{ filteredResources.length }})
          </label>
          <button
            v-if="sectionCount > 1"
            type="button"
            class="btn btn-sm ug-fold-btn"
            @click="toggleExpandAll"
          >
            {{ allSectionsExpanded ? '全部收起' : '全部展开' }}
          </button>
        </div>
        <div class="ug-assign-controls">
          <span class="ug-assign-label">归属到：</span>
          <div class="ug-target-select">
            <BaseSelect
              v-model="assignTargetGroupId"
              :options="targetGroupOptions"
              :searchable="groups.length > 6"
              aria-label="选择目标归属分组"
            />
          </div>
          <button
            v-if="canAddShareAiConfigs"
            type="button"
            class="btn btn-sm"
            :disabled="assigning"
            title="保留已勾选 AI 服务原有的共享分组，并额外共享给目标分组"
            @click="applyAssignment('add')"
          >
            {{ assigning ? '处理中…' : `追加共享 (${addableAiConfigItems.length})` }}
          </button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="!canSubmitAssignment" @click="applyAssignment('replace')">
            {{ assigning ? '分配中…' : `确认分配 (${selectedKeys.size})` }}
          </button>
        </div>
      </div>

      <p v-if="loadingResources" class="settings-desc" role="status">正在加载数据列表…</p>
      <p v-else-if="!filteredResources.length" class="settings-desc ug-empty">当前筛选条件下暂无数据，可切换上方归属筛选查看全部数据。</p>
      <UserGroupResourceGroupList
        v-else
        ref="groupListRef"
        :items="filteredResources"
        :selected-keys="selectedKeys"
        :owner-label-of="ownerLabelOf"
        :auto-expand-all="Boolean(resourceKeyword.trim()) || resourceKindFilter !== 'all'"
        @toggle-item="toggleResourceSelection"
        @toggle-section="toggleSectionSelection"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import UserGroupResourceGroupList from '~/components/UserGroupResourceGroupList.vue'
import { toastError } from '~/composables/useToast'
import {
  userGroupAPI,
  type AdminResourceItem,
  type AdminResourceKind,
  type AdminUserGroup,
} from '~/composables/useApi'

const UNGROUPED_TARGET = '__ungrouped__'

const resourceKindLabels: Record<AdminResourceKind, string> = {
  script_project: '剧本转视频',
  ai_config: 'AI 服务配置',
  novel_project: '小说转剧本',
  downmarket_drama: '一键下沉',
  ai_chat: 'AI 聊天',
  storyboard_template: '分镜模板',
  combat_template: '打斗模板',
  asset_extraction_template: '资产提取模板',
  legacy_drama: '历史画廊',
}

const props = defineProps<{
  groups: AdminUserGroup[]
  ungroupedResourceCount: number
  totalResourceCount: number
  presetGroupFilter?: string
}>()
const emit = defineEmits<{ assigned: [] }>()

const populatedGroups = computed(() => props.groups.filter(g => g.members.length > 0))

function pickSmartDefaultFilter() {
  if (props.presetGroupFilter) return props.presetGroupFilter
  if (props.ungroupedResourceCount > 0) return 'ungrouped'
  return 'all'
}

function pickSmartTargetGroup(currentFilter: string) {
  const alternative = populatedGroups.value.find(g => g.id !== currentFilter)
  if (alternative) return alternative.id
  return UNGROUPED_TARGET
}

const resourceGroupFilter = ref(pickSmartDefaultFilter())
const resourceKindFilter = ref('all')
const resourceKeyword = ref('')
const resources = ref<AdminResourceItem[]>([])
const loadingResources = ref(false)
const selectedKeys = ref(new Set<string>())
const assignTargetGroupId = ref(pickSmartTargetGroup(resourceGroupFilter.value))
const assigning = ref(false)
const groupListRef = ref<InstanceType<typeof UserGroupResourceGroupList> | null>(null)

const resourceKey = (item: Pick<AdminResourceItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`

const groupFilterOptions = computed(() => [
  { value: 'all', label: `全部数据 (${props.totalResourceCount})` },
  { value: 'ungrouped', label: `存量未分组 (${props.ungroupedResourceCount})` },
  ...populatedGroups.value.map(g => ({
    value: g.id,
    label: `${g.name} (${g.resourceCount})`,
  })),
])

const kindFilterOptions = computed(() => [
  { value: 'all', label: '全部类型' },
  ...Object.entries(resourceKindLabels).map(([value, label]) => ({ value, label })),
])

const targetGroupOptions = computed(() => [
  ...props.groups.map(g => ({
    value: g.id,
    label: g.members.length === 0 ? `${g.name}（请先添加成员）` : g.name,
    disabled: g.members.length === 0,
  })),
  { value: UNGROUPED_TARGET, label: '放回存量数据池（未分组）' },
])

const filteredResources = computed(() => {
  const kw = resourceKeyword.value.trim().toLowerCase()
  if (!kw) return resources.value
  return resources.value.filter(item =>
    item.title.toLowerCase().includes(kw) || (item.ownerUsername || '').toLowerCase().includes(kw),
  )
})

const allVisibleSelected = computed(() =>
  filteredResources.value.length > 0 && filteredResources.value.every(item => selectedKeys.value.has(resourceKey(item))),
)

const sectionCount = computed(() => Number(groupListRef.value?.sectionCount ?? 0))
const allSectionsExpanded = computed(() => Boolean(groupListRef.value?.allExpanded))

const targetGroupIdValue = computed(() =>
  assignTargetGroupId.value === UNGROUPED_TARGET ? null : assignTargetGroupId.value,
)

function itemGroupIds(item: AdminResourceItem): string[] {
  if (Array.isArray(item.ownerGroupIds) && item.ownerGroupIds.length) return item.ownerGroupIds
  return item.ownerGroupId ? [item.ownerGroupId] : []
}

function isSameGroupAssignment(item: AdminResourceItem, target: string | null): boolean {
  const current = itemGroupIds(item)
  if (target === null) return current.length === 0
  return current.length === 1 && current[0] === target
}

const selectedItems = computed(() =>
  resources.value.filter(item => selectedKeys.value.has(resourceKey(item))),
)

const addableAiConfigItems = computed(() => {
  const target = targetGroupIdValue.value
  if (!target || !populatedGroups.value.some(g => g.id === target)) return []
  return selectedItems.value.filter(item => item.kind === 'ai_config' && !itemGroupIds(item).includes(target))
})

const canAddShareAiConfigs = computed(() =>
  !assigning.value
  && selectedItems.value.length > 0
  && selectedItems.value.every(item => item.kind === 'ai_config')
  && addableAiConfigItems.value.length > 0,
)

const canSubmitAssignment = computed(() => {
  if (assigning.value || !selectedKeys.value.size) return false
  const target = targetGroupIdValue.value
  if (target !== null && !populatedGroups.value.some(g => g.id === target)) return false
  return selectedItems.value.some(item => !isSameGroupAssignment(item, target))
})

function groupNameOf(groupId: string | null) {
  if (!groupId) return '未分组'
  const group = props.groups.find(g => g.id === groupId)
  return group ? group.name : '未分组'
}

function ownerLabelOf(item: AdminResourceItem) {
  const ids = itemGroupIds(item)
  if (!ids.length) return '未分组'
  return ids.map(id => groupNameOf(id)).join('、')
}

async function loadResources() {
  loadingResources.value = true
  selectedKeys.value = new Set()
  try {
    resources.value = await userGroupAPI.listResources({
      group: resourceGroupFilter.value,
      kind: resourceKindFilter.value,
    })
  } catch (e) {
    toastError(e)
  } finally {
    loadingResources.value = false
  }
}

function toggleResourceSelection(item: AdminResourceItem) {
  const key = resourceKey(item)
  const next = new Set(selectedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedKeys.value = next
}

function toggleSectionSelection(items: AdminResourceItem[]) {
  const allSelected = items.length > 0 && items.every(item => selectedKeys.value.has(resourceKey(item)))
  const next = new Set(selectedKeys.value)
  for (const item of items) {
    const key = resourceKey(item)
    if (allSelected) next.delete(key)
    else next.add(key)
  }
  selectedKeys.value = next
}

function toggleSelectAll() {
  selectedKeys.value = allVisibleSelected.value
    ? new Set()
    : new Set(filteredResources.value.map(resourceKey))
}

function toggleExpandAll() {
  if (allSectionsExpanded.value) groupListRef.value?.collapseAll()
  else groupListRef.value?.expandAll()
}

async function applyAssignment(mode: 'replace' | 'add' = 'replace') {
  const targetGroupId = targetGroupIdValue.value
  if (mode === 'add' ? !canAddShareAiConfigs.value : !canSubmitAssignment.value) return
  const items = (mode === 'add'
    ? addableAiConfigItems.value
    : selectedItems.value.filter(item => !isSameGroupAssignment(item, targetGroupId)))
    .map(item => ({ kind: item.kind, id: item.id }))
  if (!items.length) return
  assigning.value = true
  try {
    const res = await userGroupAPI.assignResources(targetGroupId, items, mode)
    toast.success(
      mode === 'add'
        ? `已将 ${res.updated} 项 AI 服务追加共享至「${groupNameOf(targetGroupId)}」`
        : `已将 ${res.updated} 项数据分配至「${groupNameOf(targetGroupId)}」`,
    )
    emit('assigned')
    await loadResources()
  } catch (e) {
    toastError(e)
  } finally {
    assigning.value = false
  }
}

watch(() => props.presetGroupFilter, next => {
  if (next) {
    resourceGroupFilter.value = next
    assignTargetGroupId.value = pickSmartTargetGroup(next)
  }
})
watch(() => props.groups, () => {
  if (resourceGroupFilter.value !== 'all' && resourceGroupFilter.value !== 'ungrouped'
    && !populatedGroups.value.some(g => g.id === resourceGroupFilter.value)) {
    resourceGroupFilter.value = props.ungroupedResourceCount > 0 ? 'ungrouped' : 'all'
  }
  if (assignTargetGroupId.value !== UNGROUPED_TARGET && !populatedGroups.value.some(g => g.id === assignTargetGroupId.value)) {
    assignTargetGroupId.value = pickSmartTargetGroup(resourceGroupFilter.value)
  }
})
watch(resourceGroupFilter, next => {
  if (assignTargetGroupId.value === next) {
    assignTargetGroupId.value = pickSmartTargetGroup(next)
  }
})
watch([resourceGroupFilter, resourceKindFilter], loadResources)
onMounted(loadResources)
defineExpose({ reload: loadResources })
</script>

<style scoped>
.ug-panel { display: grid; gap: 16px; }
.ug-card { padding: 18px 20px; display: grid; gap: 16px; }
.ug-resource-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.ug-select-box { flex: 0 0 205px; min-width: 160px; }
.ug-search { flex: 1 1 180px; }
.ug-hint {
  margin: 0; padding: 10px 14px; border-radius: var(--radius-sm); font-size: 12.5px;
  color: var(--text-2); background: var(--bg-2); border: 1px solid var(--border);
}
.ug-assign-bar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 14px; border-radius: var(--radius-sm); background: var(--bg-2);
}
.ug-assign-left { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.ug-check-all { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-1); cursor: pointer; }
.ug-fold-btn { padding: 3px 9px; font-size: 12px; }
.ug-assign-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
.ug-assign-label { color: var(--text-2); white-space: nowrap; }
.ug-target-select { width: 230px; max-width: 100%; }
.ug-empty { text-align: center; padding: 14px 0; }
</style>
