<template>
  <div class="ug-panel">
    <form class="card svc-group ug-card" @submit.prevent="registerNewUser">
      <div class="ug-section-head">
        <h3>预登记普通用户</h3>
        <span class="settings-desc">登录过的普通账号会自动出现在下方（管理员拥有全站权限，不参与分组）；也可以提前登记新用户名并勾选分组。</span>
      </div>
      <div class="ug-register-row">
        <input v-model.trim="newUsername" class="input" placeholder="输入普通站点登录用户名（需与 Caddy 账号一致）" maxlength="128" :disabled="Boolean(busyKey)" />
        <button type="submit" class="btn btn-sm" :disabled="Boolean(busyKey) || !newUsername">加入列表</button>
      </div>
    </form>

    <div class="card svc-group ug-card">
      <div v-if="!users.length" class="ug-empty">
        <p class="settings-desc">暂无普通用户记录（管理员账号不参与分组）。可先在上方预登记普通用户账号。</p>
      </div>
      <div v-else class="ug-user-list">
        <div v-for="user in users" :key="user.username" class="ug-user-row">
          <div class="ug-user-info">
            <strong>{{ user.username }}</strong>
            <small class="settings-desc">{{ user.lastSeenAt ? `最近活跃 ${formatTime(user.lastSeenAt)}` : '预登记（尚未登录）' }}</small>
          </div>
          <div class="ug-user-groups">
            <span v-if="!groups.length" class="settings-desc">请先新建分组</span>
            <button
              v-for="group in groups"
              :key="group.id"
              type="button"
              class="ug-toggle-chip"
              :class="{ on: user.groupIds.includes(group.id) }"
              :disabled="busyKey === `user:${user.username}`"
              @click="toggleUserGroup(user, group.id)"
            >
              <Check v-if="user.groupIds.includes(group.id)" :size="12" />
              {{ group.name }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { userGroupAPI, type AdminKnownUser, type AdminUserGroup } from '~/composables/useApi'

const props = defineProps<{
  groups: AdminUserGroup[]
  users: AdminKnownUser[]
}>()
const emit = defineEmits<{ changed: [payload?: { releasedResourceCount?: number }] }>()

const newUsername = ref('')
const busyKey = ref('')

function formatTime(iso: string) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  } catch {
    return iso
  }
}

async function registerNewUser() {
  const username = newUsername.value.trim()
  if (!username || busyKey.value) return
  if (props.users.some(u => u.username === username)) {
    toast.info('该用户已在列表中')
    newUsername.value = ''
    return
  }
  busyKey.value = `user:${username}`
  try {
    await userGroupAPI.setUserGroups(username, [])
    newUsername.value = ''
    toast.success(`已预登记用户 ${username}`)
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}

async function toggleUserGroup(user: AdminKnownUser, groupId: string) {
  if (busyKey.value) return
  const next = user.groupIds.includes(groupId)
    ? user.groupIds.filter(id => id !== groupId)
    : [...user.groupIds, groupId]
  busyKey.value = `user:${user.username}`
  try {
    const res = await userGroupAPI.setUserGroups(user.username, next)
    if (res.releasedResourceCount > 0) {
      toast.info(`已更新 ${user.username} 的分组；原空分组的 ${res.releasedResourceCount} 项数据已自动放回存量数据池`)
    }
    emit('changed', { releasedResourceCount: res.releasedResourceCount })
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}
</script>

<style scoped>
.ug-panel, .ug-user-list { display: grid; gap: 12px; }
.ug-card { padding: 16px; display: grid; gap: 12px; }
.ug-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.ug-section-head h3 { margin: 0; font-size: 14px; color: var(--text-0); }
.ug-register-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.ug-user-row {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
  padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm);
}
.ug-user-info { display: grid; gap: 2px; }
.ug-user-groups { display: flex; flex-wrap: wrap; gap: 6px; }
.ug-toggle-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border);
  background: transparent; color: var(--text-2); font-size: 12px; cursor: pointer;
}
.ug-toggle-chip.on { border-color: var(--accent); background: var(--accent-soft, var(--accent-bg, var(--bg-2))); color: var(--text-0); font-weight: 600; }
.ug-empty { text-align: center; padding: 14px 0; }
</style>
