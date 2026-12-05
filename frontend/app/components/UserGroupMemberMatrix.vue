<template>
  <div class="ug-panel">
    <UserGroupCreateUserCard :groups="groups" @created="emit('changed')" />

    <div class="card ug-card">
      <div class="ug-section-head">
        <h3>普通用户列表</h3>
        <span class="settings-desc">点击右侧分组标签即可为同一用户配置多组权限；停用或重置密码后会立即令其现有登录态失效。</span>
      </div>

      <div v-if="!users.length" class="ug-empty">
        <p class="settings-desc">暂无普通用户账号（管理员不参与分组）。可在上方新建普通用户。</p>
      </div>

      <div v-else class="ug-user-list">
        <div v-for="user in users" :key="user.username" class="ug-user-card" :class="{ disabled: user.disabled }">
          <div class="ug-user-row">
            <div class="ug-user-info">
              <div class="ug-user-name-row">
                <strong>{{ user.username }}</strong>
                <span v-if="user.disabled" class="ug-status-tag danger">已停用</span>
                <span v-else-if="user.source === 'static' && !user.hasPassword" class="ug-status-tag">静态账号</span>
                <span v-else-if="user.source === 'managed' && !user.hasPassword" class="ug-status-tag warn">未设密码</span>
              </div>
              <small class="settings-desc">{{ user.lastSeenAt ? `最近活跃 ${formatTime(user.lastSeenAt)}` : '尚未登录' }}</small>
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

            <div class="ug-user-actions">
              <button
                type="button"
                class="btn btn-sm"
                :disabled="Boolean(busyKey)"
                @click="togglePasswordEditor(user.username)"
              >
                <KeyRound :size="12" /> 改密
              </button>
              <button
                type="button"
                class="btn btn-sm"
                :disabled="busyKey === `status:${user.username}`"
                @click="toggleDisabled(user)"
              >
                <component :is="user.disabled ? CheckCircle2 : Ban" :size="12" />
                {{ user.disabled ? '启用' : '停用' }}
              </button>
              <button
                v-if="user.source === 'managed'"
                type="button"
                class="btn btn-sm btn-danger"
                :disabled="Boolean(busyKey)"
                @click="userToDelete = user"
              >
                <Trash2 :size="12" /> 删除
              </button>
            </div>
          </div>

          <form
            v-if="resettingUsername === user.username"
            class="ug-reset-bar"
            @submit.prevent="submitPasswordReset(user.username)"
          >
            <input
              v-model="resetPasswordValue"
              type="text"
              class="input ug-password-input"
              placeholder="输入新密码（至少 6 位）"
              maxlength="128"
              autocomplete="new-password"
              :disabled="busyKey === `pw:${user.username}`"
            />
            <button type="button" class="btn btn-sm" :disabled="busyKey === `pw:${user.username}`" @click="fillResetPassword">
              <RefreshCw :size="12" /> 随机
            </button>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="busyKey === `pw:${user.username}` || resetPasswordValue.length < 6"
            >
              保存密码
            </button>
            <button type="button" class="btn btn-sm" :disabled="busyKey === `pw:${user.username}`" @click="cancelPasswordReset">
              取消
            </button>
          </form>
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="Boolean(userToDelete)"
      title="删除用户账号"
      confirm-text="确认删除"
      :loading="deletingUser"
      :message="`确定删除用户「${userToDelete?.username ?? ''}」？该账号将立即无法登录并移出全部分组；其历史项目与配置不会被删除，若原分组已无其他成员则自动放回存量未分组数据池。`"
      @confirm="confirmDeleteUser"
      @cancel="userToDelete = null"
    />
  </div>
</template>

<script setup lang="ts">
import { Ban, Check, CheckCircle2, KeyRound, RefreshCw, Trash2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import UserGroupCreateUserCard from '~/components/UserGroupCreateUserCard.vue'
import { toastError } from '~/composables/useToast'
import { userGroupAPI, type AdminKnownUser, type AdminUserGroup } from '~/composables/useApi'

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

defineProps<{
  groups: AdminUserGroup[]
  users: AdminKnownUser[]
}>()
const emit = defineEmits<{ changed: [payload?: { releasedResourceCount?: number }] }>()

const busyKey = ref('')
const resettingUsername = ref('')
const resetPasswordValue = ref('')
const userToDelete = ref<AdminKnownUser | null>(null)
const deletingUser = ref(false)

function formatTime(iso: string) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  } catch {
    return iso
  }
}

function generatePassword(length = 12) {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join('')
}

function togglePasswordEditor(username: string) {
  if (resettingUsername.value === username) {
    cancelPasswordReset()
    return
  }
  resettingUsername.value = username
  resetPasswordValue.value = ''
}

function fillResetPassword() {
  resetPasswordValue.value = generatePassword()
}

function cancelPasswordReset() {
  resettingUsername.value = ''
  resetPasswordValue.value = ''
}

async function submitPasswordReset(username: string) {
  if (busyKey.value || resetPasswordValue.value.length < 6) return
  busyKey.value = `pw:${username}`
  const newPassword = resetPasswordValue.value
  try {
    await userGroupAPI.resetUserPassword(username, newPassword)
    try {
      await navigator.clipboard.writeText(`账号：${username}\n密码：${newPassword}`)
      toast.success(`已重置 ${username} 的密码并复制到剪贴板，原登录态已失效`)
    } catch {
      toast.success(`已重置 ${username} 的密码，原登录态已失效`)
    }
    cancelPasswordReset()
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}

async function toggleDisabled(user: AdminKnownUser) {
  if (busyKey.value) return
  const next = !user.disabled
  busyKey.value = `status:${user.username}`
  try {
    await userGroupAPI.setUserDisabled(user.username, next)
    toast.success(next ? `已停用 ${user.username} 并强制下线` : `已重新启用 ${user.username}`)
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}

async function confirmDeleteUser() {
  const target = userToDelete.value
  if (!target || deletingUser.value) return
  deletingUser.value = true
  try {
    const res = await userGroupAPI.deleteUser(target.username)
    userToDelete.value = null
    if (res.releasedResourceCount > 0) {
      toast.success(`已删除用户 ${target.username}，${res.releasedResourceCount} 项数据已自动放回存量数据池`)
    } else {
      toast.success(`已删除用户 ${target.username}`)
    }
    emit('changed', { releasedResourceCount: res.releasedResourceCount })
  } catch (e) {
    toastError(e)
  } finally {
    deletingUser.value = false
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
.ug-panel { display: grid; gap: 16px; }
.ug-user-list { display: grid; gap: 12px; }
.ug-card { padding: 18px 20px; display: grid; gap: 14px; }
.ug-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.ug-section-head h3 { margin: 0; font-size: 14px; color: var(--text-0); }
.ug-user-card {
  display: grid; gap: 12px;
  padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-sm);
}
.ug-user-card.disabled { opacity: 0.72; }
.ug-user-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.ug-user-info { display: grid; gap: 2px; min-width: 140px; }
.ug-user-name-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ug-status-tag {
  padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 500;
  background: var(--bg-2); border: 1px solid var(--border); color: var(--text-2);
}
.ug-status-tag.danger {
  color: var(--error, var(--action-danger));
  border-color: color-mix(in srgb, var(--error, var(--action-danger)) 38%, transparent);
  background: color-mix(in srgb, var(--error, var(--action-danger)) 12%, transparent);
}
.ug-status-tag.warn {
  color: var(--warning, #d97706);
  border-color: color-mix(in srgb, var(--warning, #d97706) 38%, transparent);
  background: color-mix(in srgb, var(--warning, #d97706) 12%, transparent);
}
.ug-user-groups { display: flex; flex-wrap: wrap; gap: 6px; flex: 1; justify-content: flex-end; }
.ug-user-actions { display: inline-flex; flex-wrap: wrap; gap: 6px; flex: none; }
.ug-toggle-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border);
  background: transparent; color: var(--text-2); font-size: 12px; cursor: pointer;
}
.ug-toggle-chip.on {
  border-color: var(--accent); background: var(--accent-soft, var(--accent-bg, var(--bg-2)));
  color: var(--text-0); font-weight: 600;
}
.ug-reset-bar {
  display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 8px; align-items: center;
  padding-top: 10px; border-top: 1px solid var(--border);
}
.ug-password-input { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.ug-empty { text-align: center; padding: 14px 0; }
@media (max-width: 680px) {
  .ug-user-groups { justify-content: flex-start; }
  .ug-reset-bar { grid-template-columns: 1fr auto; }
}
</style>
