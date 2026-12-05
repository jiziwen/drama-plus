<template>
  <div class="ug-panel">
    <form class="card svc-group ug-card" @submit.prevent="createGroup">
      <div class="ug-section-head">
        <h3>新建分组</h3>
        <span class="settings-desc">创建后即可添加成员，或将存量项目划归给该分组。</span>
      </div>
      <div class="ug-create-row">
        <input v-model.trim="createForm.name" class="input" placeholder="分组名称（如：制作一组、客户A组）" maxlength="80" required :disabled="creatingGroup" />
        <input v-model.trim="createForm.description" class="input" placeholder="分组简介（可选）" maxlength="300" :disabled="creatingGroup" />
        <button type="submit" class="btn btn-primary" :disabled="creatingGroup || !createForm.name">
          <Plus :size="14" /> {{ creatingGroup ? '创建中…' : '新建分组' }}
        </button>
      </div>
    </form>

    <div v-if="!groups.length" class="card svc-group ug-card ug-empty">
      <p class="settings-desc">还没有创建任何分组。新建分组后，可将不同用户分配到对应分组实现数据隔离。</p>
    </div>

    <div v-else class="ug-group-list">
      <article v-for="group in groups" :key="group.id" class="card svc-group ug-card">
        <div class="ug-group-head">
          <div v-if="editingGroupId === group.id" class="ug-edit-row">
            <input v-model.trim="editForm.name" class="input" maxlength="80" placeholder="分组名称" :disabled="savingGroupId === group.id" />
            <input v-model.trim="editForm.description" class="input" maxlength="300" placeholder="简介（可选）" :disabled="savingGroupId === group.id" />
            <button type="button" class="btn btn-primary btn-sm" :disabled="savingGroupId === group.id || !editForm.name" @click="saveGroupEdit(group.id)">
              保存
            </button>
            <button type="button" class="btn btn-sm" :disabled="savingGroupId === group.id" @click="editingGroupId = ''">取消</button>
          </div>
          <template v-else>
            <div class="ug-group-title-wrap">
              <h4>{{ group.name }}</h4>
              <span class="ug-meta">{{ group.members.length }} 位成员 · {{ group.resourceCount }} 项数据</span>
              <p v-if="group.description" class="ug-desc">{{ group.description }}</p>
            </div>
            <div class="ug-group-actions">
              <button type="button" class="btn btn-sm" @click="startGroupEdit(group)"><Pencil :size="13" /> 编辑</button>
              <button type="button" class="btn btn-sm btn-danger" @click="groupToDelete = group"><Trash2 :size="13" /> 删除</button>
            </div>
          </template>
        </div>

        <div class="ug-members-area">
          <div class="ug-member-chips">
            <span v-if="!group.members.length" class="settings-desc">暂无成员</span>
            <span v-for="member in group.members" :key="member" class="ug-chip">
              {{ member }}
              <button type="button" class="ug-chip-remove" :aria-label="`将 ${member} 移出 ${group.name}`" :disabled="busyKey === `rm:${group.id}:${member}`" @click="removeMember(group.id, member)">
                <X :size="12" />
              </button>
            </span>
          </div>
          <form class="ug-add-member-row" @submit.prevent="addMembers(group.id)">
            <input
              v-model.trim="memberDrafts[group.id]"
              class="input"
              placeholder="输入用户名添加到本组（多个可用逗号或空格分隔）"
              :disabled="busyKey === `add:${group.id}`"
            />
            <button type="submit" class="btn btn-sm" :disabled="busyKey === `add:${group.id}` || !memberDrafts[group.id]">
              <UserPlus :size="13" /> 添加成员
            </button>
          </form>
        </div>
      </article>
    </div>

    <ConfirmDialog
      :open="Boolean(groupToDelete)"
      title="删除分组"
      confirm-text="确认删除"
      :loading="deletingGroup"
      :message="`确定删除分组「${groupToDelete?.name ?? ''}」？该分组下的历史项目和资产不会被删除，会自动回退为「未分组」（管理员仍可查看和重新分配）。`"
      @confirm="confirmDeleteGroup"
      @cancel="groupToDelete = null"
    />
  </div>
</template>

<script setup lang="ts">
import { Pencil, Plus, Trash2, UserPlus, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { userGroupAPI, type AdminUserGroup } from '~/composables/useApi'

defineProps<{ groups: AdminUserGroup[] }>()
const emit = defineEmits<{ changed: [payload?: { deletedGroupId?: string }] }>()

const createForm = reactive({ name: '', description: '' })
const creatingGroup = ref(false)
const editingGroupId = ref('')
const editForm = reactive({ name: '', description: '' })
const savingGroupId = ref('')
const groupToDelete = ref<AdminUserGroup | null>(null)
const deletingGroup = ref(false)
const memberDrafts = reactive<Record<string, string>>({})
const busyKey = ref('')

async function createGroup() {
  if (!createForm.name || creatingGroup.value) return
  creatingGroup.value = true
  try {
    await userGroupAPI.createGroup({ name: createForm.name, description: createForm.description })
    createForm.name = ''
    createForm.description = ''
    toast.success('已创建分组')
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    creatingGroup.value = false
  }
}

function startGroupEdit(group: AdminUserGroup) {
  editingGroupId.value = group.id
  editForm.name = group.name
  editForm.description = group.description
}

async function saveGroupEdit(groupId: string) {
  if (!editForm.name || savingGroupId.value) return
  savingGroupId.value = groupId
  try {
    await userGroupAPI.updateGroup(groupId, { name: editForm.name, description: editForm.description })
    editingGroupId.value = ''
    toast.success('已更新分组信息')
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    savingGroupId.value = ''
  }
}

async function confirmDeleteGroup() {
  const target = groupToDelete.value
  if (!target || deletingGroup.value) return
  deletingGroup.value = true
  try {
    await userGroupAPI.deleteGroup(target.id)
    groupToDelete.value = null
    toast.success(`已删除分组「${target.name}」`)
    emit('changed', { deletedGroupId: target.id })
  } catch (e) {
    toastError(e)
  } finally {
    deletingGroup.value = false
  }
}

async function addMembers(groupId: string) {
  const raw = (memberDrafts[groupId] || '').trim()
  if (!raw || busyKey.value) return
  const usernames = raw.split(/[\s,，;；]+/).map(s => s.trim()).filter(Boolean)
  if (!usernames.length) return
  busyKey.value = `add:${groupId}`
  try {
    await userGroupAPI.addMembers(groupId, usernames)
    memberDrafts[groupId] = ''
    toast.success(`已添加 ${usernames.length} 位成员`)
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}

async function removeMember(groupId: string, username: string) {
  if (busyKey.value) return
  busyKey.value = `rm:${groupId}:${username}`
  try {
    await userGroupAPI.removeMember(groupId, username)
    emit('changed')
  } catch (e) {
    toastError(e)
  } finally {
    busyKey.value = ''
  }
}
</script>

<style scoped>
.ug-panel, .ug-group-list { display: grid; gap: 12px; }
.ug-card { padding: 16px; display: grid; gap: 12px; }
.ug-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.ug-section-head h3 { margin: 0; font-size: 14px; color: var(--text-0); }
.ug-create-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto; gap: 8px; align-items: center; }
.ug-group-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ug-group-title-wrap { display: grid; gap: 4px; }
.ug-group-title-wrap h4 { margin: 0; font-size: 15px; color: var(--text-0); }
.ug-meta { font-size: 12px; color: var(--text-3); }
.ug-desc { margin: 2px 0 0; font-size: 12.5px; color: var(--text-2); }
.ug-group-actions { display: flex; gap: 6px; }
.ug-edit-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto auto; gap: 8px; width: 100%; }
.ug-members-area { display: grid; gap: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
.ug-member-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ug-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 3px 8px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--bg-2); color: var(--text-1); font-size: 12px;
}
.ug-chip-remove {
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: var(--text-3); padding: 0; cursor: pointer;
}
.ug-chip-remove:hover { color: var(--error, var(--action-danger)); }
.ug-add-member-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.ug-empty { text-align: center; padding: 14px 0; }
@media (max-width: 680px) {
  .ug-create-row, .ug-edit-row { grid-template-columns: 1fr; }
}
</style>
