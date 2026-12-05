<template>
  <div class="ug-panel">
    <div class="card svc-group ug-card">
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
        <input v-model.trim="resourceKeyword" class="input ug-search" placeholder="搜索项目/会话/模板名称…" />
      </div>

      <div class="ug-assign-bar">
        <label class="ug-check-all">
          <input type="checkbox" :checked="allVisibleSelected" :disabled="!filteredResources.length" @change="toggleSelectAll" />
          全选当前 ({{ selectedKeys.size }}/{{ filteredResources.length }})
        </label>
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
          <button type="button" class="btn btn-primary btn-sm" :disabled="assigning || !selectedKeys.size" @click="applyAssignment">
            {{ assigning ? '分配中…' : `确认分配 (${selectedKeys.size})` }}
          </button>
        </div>
      </div>

      <p v-if="loadingResources" class="settings-desc" role="status">正在加载数据列表…</p>
      <p v-else-if="!filteredResources.length" class="settings-desc ug-empty">当前筛选条件下暂无数据。</p>
      <div v-else class="ug-resource-list">
        <label v-for="item in filteredResources" :key="resourceKey(item)" class="ug-resource-row">
          <input type="checkbox" :checked="selectedKeys.has(resourceKey(item))" @change="toggleResourceSelection(item)" />
          <span class="ug-kind-tag">{{ resourceKindLabels[item.kind] }}</span>
          <span class="ug-resource-title">{{ item.title }}</span>
          <span class="ug-resource-owner">{{ groupNameOf(item.ownerGroupId) }}</span>
          <small v-if="item.ownerUsername" class="settings-desc">{{ item.ownerUsername }}</small>
        </label>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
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
  legacy_drama: '历史画廊',
  novel_project: '小说转剧本',
  downmarket_drama: '一键下沉',
  ai_chat: 'AI 聊天',
  storyboard_template: '分镜模板',
  combat_template: '打斗模板',
  asset_extraction_template: '资产提取模板',
}

const props = defineProps<{
  groups: AdminUserGroup[]
  ungroupedResourceCount: number
  totalResourceCount: number
}>()
const emit = defineEmits<{ assigned: [] }>()

const resourceGroupFilter = ref('ungrouped')
const resourceKindFilter = ref('all')
const resourceKeyword = ref('')
const resources = ref<AdminResourceItem[]>([])
const loadingResources = ref(false)
const selectedKeys = ref(new Set<string>())
const assignTargetGroupId = ref(props.groups[0]?.id ?? UNGROUPED_TARGET)
const assigning = ref(false)

const resourceKey = (item: Pick<AdminResourceItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`

const groupFilterOptions = computed(() => [
  { value: 'ungrouped', label: `仅看未分组 (${props.ungroupedResourceCount})` },
  { value: 'all', label: `全部数据 (${props.totalResourceCount})` },
  ...props.groups.map(g => ({ value: g.id, label: `${g.name} (${g.resourceCount})` })),
])

const kindFilterOptions = computed(() => [
  { value: 'all', label: '全部类型' },
  ...Object.entries(resourceKindLabels).map(([value, label]) => ({ value, label })),
])

const targetGroupOptions = computed(() => [
  ...props.groups.map(g => ({ value: g.id, label: g.name })),
  { value: UNGROUPED_TARGET, label: '设为未分组（仅管理员/创建者可见）' },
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

function groupNameOf(groupId: string | null) {
  if (!groupId) return '未分组'
  return props.groups.find(g => g.id === groupId)?.name || '未分组'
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

function toggleSelectAll() {
  selectedKeys.value = allVisibleSelected.value
    ? new Set()
    : new Set(filteredResources.value.map(resourceKey))
}

async function applyAssignment() {
  if (assigning.value || !selectedKeys.value.size) return
  const items = resources.value
    .filter(item => selectedKeys.value.has(resourceKey(item)))
    .map(item => ({ kind: item.kind, id: item.id }))
  if (!items.length) return
  assigning.value = true
  try {
    const targetGroupId = assignTargetGroupId.value === UNGROUPED_TARGET ? null : assignTargetGroupId.value
    const res = await userGroupAPI.assignResources(targetGroupId, items)
    toast.success(`已将 ${res.updated} 项数据分配至「${groupNameOf(targetGroupId)}」`)
    emit('assigned')
    await loadResources()
  } catch (e) {
    toastError(e)
  } finally {
    assigning.value = false
  }
}

watch(() => props.groups, next => {
  if (resourceGroupFilter.value !== 'all' && resourceGroupFilter.value !== 'ungrouped' && !next.some(g => g.id === resourceGroupFilter.value)) {
    resourceGroupFilter.value = 'ungrouped'
  }
  if (assignTargetGroupId.value !== UNGROUPED_TARGET && !next.some(g => g.id === assignTargetGroupId.value)) {
    assignTargetGroupId.value = next[0]?.id ?? UNGROUPED_TARGET
  } else if (assignTargetGroupId.value === UNGROUPED_TARGET && next.length === 1 && !resources.value.length) {
    assignTargetGroupId.value = next[0]!.id
  }
})
watch([resourceGroupFilter, resourceKindFilter], loadResources)
onMounted(loadResources)
defineExpose({ reload: loadResources })
</script>

<style scoped>
.ug-panel { display: grid; gap: 12px; }
.ug-card { padding: 16px; display: grid; gap: 12px; }
.ug-resource-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ug-select-box { flex: 0 0 186px; min-width: 150px; }
.ug-search { flex: 1 1 180px; }
.ug-assign-bar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
  padding: 10px 12px; border-radius: var(--radius-sm); background: var(--bg-2);
}
.ug-check-all { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-1); cursor: pointer; }
.ug-assign-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
.ug-assign-label { color: var(--text-2); white-space: nowrap; }
.ug-target-select { width: 220px; max-width: 100%; }
.ug-resource-list { display: grid; gap: 6px; max-height: 360px; overflow-y: auto; }
.ug-resource-row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); cursor: pointer;
}
.ug-resource-row:hover { background: var(--bg-hover); }
.ug-kind-tag {
  flex: none; padding: 2px 7px; border-radius: 4px; background: var(--bg-2);
  color: var(--text-2); font-size: 11px;
}
.ug-resource-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-0); }
.ug-resource-owner { flex: none; font-size: 12px; color: var(--text-2); }
.ug-empty { text-align: center; padding: 14px 0; }
</style>
