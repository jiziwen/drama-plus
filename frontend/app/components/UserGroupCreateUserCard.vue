<template>
  <form class="card ug-card" @submit.prevent="submitCreate">
    <div class="ug-section-head">
      <h3>新建普通用户</h3>
      <span class="settings-desc">创建后即可直接用该账号密码登录站点（管理员拥有全站权限，不参与分组）。</span>
    </div>

    <div class="ug-create-user-row">
      <input
        v-model.trim="form.username"
        class="input"
        placeholder="登录用户名（字母、数字及 ._@-）"
        maxlength="128"
        autocomplete="off"
        required
        :disabled="submitting"
      />
      <div class="ug-password-wrap">
        <input
          v-model="form.password"
          type="text"
          class="input ug-password-input"
          placeholder="初始密码（至少 6 位）"
          maxlength="128"
          autocomplete="new-password"
          required
          :disabled="submitting"
        />
        <button type="button" class="btn btn-sm" title="生成随机强密码" :disabled="submitting" @click="fillRandomPassword">
          <RefreshCw :size="13" /> 随机
        </button>
      </div>
      <button type="submit" class="btn btn-primary" :disabled="submitting || !canSubmit">
        <UserPlus :size="14" /> {{ submitting ? '创建中…' : '新建用户' }}
      </button>
    </div>

    <div v-if="groups.length" class="ug-initial-groups">
      <span class="settings-desc">初始分组（可选）：</span>
      <button
        v-for="group in groups"
        :key="group.id"
        type="button"
        class="ug-toggle-chip"
        :class="{ on: selectedGroupIds.includes(group.id) }"
        :disabled="submitting"
        @click="toggleGroup(group.id)"
      >
        <Check v-if="selectedGroupIds.includes(group.id)" :size="12" />
        {{ group.name }}
      </button>
    </div>

    <div v-if="lastCreated" class="ug-created-banner" role="status">
      <span class="ug-created-text">
        已创建账号 <strong>{{ lastCreated.username }}</strong>，初始密码 <code>{{ lastCreated.password }}</code>
      </span>
      <div class="ug-created-actions">
        <button type="button" class="btn btn-sm" @click="copyCredentials(lastCreated.username, lastCreated.password)">
          <Copy :size="12" /> 复制账号密码
        </button>
        <button type="button" class="ug-dismiss" aria-label="关闭提示" @click="lastCreated = null">
          <X :size="13" />
        </button>
      </div>
    </div>
  </form>
</template>

<script setup lang="ts">
import { Check, Copy, RefreshCw, UserPlus, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { userGroupAPI, type AdminUserGroup } from '~/composables/useApi'

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

defineProps<{ groups: AdminUserGroup[] }>()
const emit = defineEmits<{ created: [] }>()

const form = reactive({ username: '', password: '' })
const selectedGroupIds = ref<string[]>([])
const submitting = ref(false)
const lastCreated = ref<{ username: string; password: string } | null>(null)

const canSubmit = computed(() => form.username.length > 0 && form.password.length >= 6)

function generatePassword(length = 12) {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join('')
}

function fillRandomPassword() {
  form.password = generatePassword()
}

function toggleGroup(groupId: string) {
  selectedGroupIds.value = selectedGroupIds.value.includes(groupId)
    ? selectedGroupIds.value.filter(id => id !== groupId)
    : [...selectedGroupIds.value, groupId]
}

async function copyCredentials(username: string, password: string) {
  try {
    await navigator.clipboard.writeText(`账号：${username}\n密码：${password}`)
    toast.success('已复制账号密码')
  } catch {
    toast.error('复制失败，请手动选中复制')
  }
}

async function submitCreate() {
  if (!canSubmit.value || submitting.value) return
  submitting.value = true
  const username = form.username.trim()
  const password = form.password
  try {
    await userGroupAPI.createUser({ username, password, groupIds: selectedGroupIds.value })
    lastCreated.value = { username, password }
    form.username = ''
    form.password = ''
    selectedGroupIds.value = []
    toast.success(`已创建用户 ${username}`)
    emit('created')
  } catch (e) {
    toastError(e)
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.ug-card { padding: 18px 20px; display: grid; gap: 14px; }
.ug-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.ug-section-head h3 { margin: 0; font-size: 14px; color: var(--text-0); }
.ug-create-user-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) auto; gap: 10px; align-items: center; }
.ug-password-wrap { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; align-items: center; }
.ug-password-input { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.ug-initial-groups { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ug-toggle-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border);
  background: transparent; color: var(--text-2); font-size: 12px; cursor: pointer;
}
.ug-toggle-chip.on {
  border-color: var(--accent); background: var(--accent-soft, var(--accent-bg, var(--bg-2)));
  color: var(--text-0); font-weight: 600;
}
.ug-created-banner {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
  padding: 9px 12px; border-radius: var(--radius-sm);
  background: var(--accent-bg, var(--bg-2));
  border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
  font-size: 12.5px; color: var(--text-1);
}
.ug-created-text code {
  padding: 1px 6px; border-radius: 4px; background: var(--bg-1); border: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text-0);
}
.ug-created-actions { display: inline-flex; align-items: center; gap: 6px; }
.ug-dismiss {
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: var(--text-3); padding: 4px; cursor: pointer;
}
.ug-dismiss:hover { color: var(--text-0); }
@media (max-width: 720px) {
  .ug-create-user-row { grid-template-columns: 1fr; }
}
</style>
