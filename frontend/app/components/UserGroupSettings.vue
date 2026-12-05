<template>
  <section class="ug-settings" aria-labelledby="ug-settings-title">
    <header class="settings-head">
      <h2 id="ug-settings-title" class="settings-title">用户分组与数据隔离</h2>
      <p class="settings-desc">
        支持多组模式：普通用户可同时加入多个分组，组内共享并操作同组项目、资产画廊、AI 服务配置、小说改编、一键下沉、AI 聊天与自定义模板；管理员不参与分组，始终可见全站全部数据。
      </p>
    </header>

    <div v-if="loading && !groups.length" class="card ug-card">
      <p class="settings-desc" role="status">正在加载用户分组配置…</p>
    </div>

    <div v-else-if="loadError" class="card ug-card">
      <p class="ug-error" role="alert">{{ loadError }}</p>
      <button type="button" class="btn btn-sm" @click="loadAll">重试</button>
    </div>

    <template v-else>
      <div class="ug-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="subTab === 'groups'" class="ug-tab" :class="{ active: subTab === 'groups' }" @click="subTab = 'groups'">
          分组与成员 ({{ groups.length }})
        </button>
        <button type="button" role="tab" :aria-selected="subTab === 'users'" class="ug-tab" :class="{ active: subTab === 'users' }" @click="subTab = 'users'">
          用户与多组分配 ({{ users.length }})
        </button>
        <button type="button" role="tab" :aria-selected="subTab === 'resources'" class="ug-tab" :class="{ active: subTab === 'resources' }" @click="openResourcesTab()">
          存量与数据归属
          <span v-if="ungroupedResourceCount > 0" class="ug-badge">{{ ungroupedResourceCount }} 未分组</span>
        </button>
      </div>

      <UserGroupListPanel
        v-if="subTab === 'groups'"
        :groups="groups"
        @changed="onGroupsChanged"
        @manage-resources="openResourcesTab"
      />
      <UserGroupMemberMatrix
        v-else-if="subTab === 'users'"
        :groups="groups"
        :users="users"
        @changed="onMembersChanged"
      />
      <UserGroupResourceAssignPanel
        v-else
        :groups="groups"
        :ungrouped-resource-count="ungroupedResourceCount"
        :total-resource-count="totalResourceCount"
        :preset-group-filter="presetResourceFilter"
        @assigned="onResourcesAssigned"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import UserGroupListPanel from '~/components/UserGroupListPanel.vue'
import UserGroupMemberMatrix from '~/components/UserGroupMemberMatrix.vue'
import UserGroupResourceAssignPanel from '~/components/UserGroupResourceAssignPanel.vue'
import { userGroupAPI, type AdminKnownUser, type AdminUserGroup } from '~/composables/useApi'
import { useActiveGroup } from '~/composables/useActiveGroup'

const { refresh: refreshActiveGroup, bumpRevision } = useActiveGroup()
const subTab = ref<'groups' | 'users' | 'resources'>('groups')
const presetResourceFilter = ref<string | undefined>(undefined)
const loading = ref(true)
const loadError = ref('')
const groups = ref<AdminUserGroup[]>([])
const users = ref<AdminKnownUser[]>([])
const ungroupedResourceCount = ref(0)
const totalResourceCount = ref(0)

async function loadOverview() {
  const data = await userGroupAPI.overview()
  groups.value = data.groups
  users.value = data.users
  ungroupedResourceCount.value = data.ungroupedResourceCount
  totalResourceCount.value = data.totalResourceCount
}

async function loadAll() {
  loading.value = true
  loadError.value = ''
  try {
    await loadOverview()
  } catch (e: any) {
    loadError.value = e?.message || '无法加载用户分组数据'
  } finally {
    loading.value = false
  }
}

function openResourcesTab(groupId?: string) {
  presetResourceFilter.value = groupId || undefined
  subTab.value = 'resources'
}

async function onGroupsChanged(payload?: { deletedGroupId?: string; releasedResourceCount?: number }) {
  await loadOverview()
  await refreshActiveGroup()
  if (payload?.deletedGroupId || (payload?.releasedResourceCount ?? 0) > 0) bumpRevision()
}

async function onMembersChanged(payload?: { releasedResourceCount?: number }) {
  await loadOverview()
  await refreshActiveGroup()
  if ((payload?.releasedResourceCount ?? 0) > 0) bumpRevision()
}

async function onResourcesAssigned() {
  await loadOverview()
  bumpRevision()
}

onMounted(loadAll)
</script>

<style scoped>
.ug-settings { display: grid; gap: 18px; }
.ug-card { padding: 18px 20px; display: grid; gap: 14px; }
.ug-tabs { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 2px; }
.ug-tab {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 8px 15px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--bg-1); color: var(--text-2); font-size: 13px; cursor: pointer;
}
.ug-tab.active { background: var(--accent-soft, var(--accent-bg, var(--bg-2))); color: var(--text-0); border-color: var(--accent); font-weight: 600; }
.ug-badge {
  padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--accent-bg, var(--bg-2)); color: var(--accent-text, var(--accent));
  border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
}
.ug-error { color: var(--error, var(--action-danger)); font-size: 13px; }
</style>
