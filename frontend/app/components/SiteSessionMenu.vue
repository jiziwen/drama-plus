<template>
  <div v-if="account || showGroupSwitcher" class="site-session-bar">
    <div v-if="showGroupSwitcher" class="site-group-picker" title="切换当前查看与新建内容所属的分组">
      <BaseSelect
        :model-value="activeGroup"
        :options="groupOptions"
        :searchable="selectableGroups.length > 6"
        aria-label="切换工作分组"
        @update:model-value="selectGroup(String($event))"
      >
        <template #label="{ option }">
          <span class="site-group-option-label">
            <Users :size="12" aria-hidden="true" />
            <span>{{ option.label }}</span>
          </span>
        </template>
      </BaseSelect>
    </div>
    <span v-else-if="singleGroupBadge" class="site-group-badge" :title="`当前所属分组：${singleGroupBadge}`">
      <Users :size="12" aria-hidden="true" />
      <span>{{ singleGroupBadge }}</span>
    </span>

    <details v-if="account" ref="menu" class="site-account-menu" @keydown.esc.stop="close(true)">
      <summary ref="trigger" :aria-label="t('siteSession.current', { username: account.username })">
        <CircleUserRound :size="16" aria-hidden="true" />
        <span :title="account.username">{{ account.username }}</span>
        <ChevronDown :size="12" aria-hidden="true" />
      </summary>
      <div class="site-account-actions">
        <small class="site-account-role">{{ t(account.administrator ? 'siteSession.administrator' : 'siteSession.member') }}</small>
        <div v-if="displayGroups.length" class="site-account-groups">
          <span v-for="group in displayGroups" :key="group.id" class="site-account-group-tag">{{ group.name }}</span>
        </div>
        <button v-if="account.administrator" type="button" @click="openGroupSettings">管理用户分组</button>
        <button type="button" :disabled="busy" @click="endSession(true)">{{ t('siteSession.switch') }}</button>
        <button type="button" :disabled="busy" @click="endSession(false)">{{ t('siteSession.logout') }}</button>
        <p v-if="error" class="site-account-error" role="alert">{{ error }}</p>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown, CircleUserRound, Users } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import BaseSelect from '~/components/BaseSelect.vue'
import { useSiteSession } from '~/composables/useSiteSession'
import { useActiveGroup } from '~/composables/useActiveGroup'

const { t } = useI18n()
const route = useRoute()
const { account, refresh, leave } = useSiteSession()
const { open: openSettings } = useSettingsPanel()
const {
  enforce,
  administrator,
  groups,
  selectableGroups,
  activeGroup,
  refresh: refreshGroups,
  select: selectGroup,
} = useActiveGroup()
const menu = ref<HTMLDetailsElement>()
const trigger = ref<HTMLElement>()
const busy = ref(false)
const error = ref('')

const displayGroups = computed(() => (groups.value.length ? groups.value : account.value?.groups ?? []))
const showGroupSwitcher = computed(() =>
  (administrator.value && selectableGroups.value.length > 0)
  || (!administrator.value && selectableGroups.value.length > 1),
)
const groupOptions = computed(() => [
  { value: 'all', label: administrator.value ? '全部分组' : '全部我的分组' },
  ...(administrator.value ? [{ value: 'ungrouped', label: '未分组' }] : []),
  ...selectableGroups.value.map(group => ({ value: group.id, label: group.name })),
])
const singleGroupBadge = computed(() => {
  if (showGroupSwitcher.value) return ''
  if (displayGroups.value.length === 1) return displayGroups.value[0]!.name
  if (enforce.value && account.value && !account.value.administrator) return '个人空间'
  return ''
})

function openGroupSettings() {
  close()
  openSettings('groups')
}

function close(restoreFocus = false) {
  if (!menu.value?.open) return
  menu.value.open = false
  if (restoreFocus) trigger.value?.focus()
}

function closeOnOutsidePress(event: PointerEvent) {
  if (event.target instanceof Node && !menu.value?.contains(event.target)) close()
}

async function endSession(switchAccount: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await leave(switchAccount ? route.fullPath : undefined) }
  catch { error.value = t('siteSession.logoutFailed') }
  finally { busy.value = false }
}

onMounted(() => {
  void refresh().then(() => refreshGroups())
  document.addEventListener('pointerdown', closeOnOutsidePress)
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOnOutsidePress))
</script>

<style scoped>
.site-session-bar { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.site-group-picker { width: 136px; min-width: 0; }
.site-group-picker :deep(.base-select-trigger) {
  min-height: 30px;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: var(--radius-sm);
}
.site-group-option-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.site-group-option-label svg { flex: none; opacity: 0.78; }
.site-group-option-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.site-group-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-size: 11.5px;
  max-width: 108px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.site-account-menu { position: relative; min-width: 0; }
.site-account-menu summary {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-1);
  font-size: 12px;
  list-style: none;
  cursor: pointer;
}
.site-account-menu summary::-webkit-details-marker { display: none; }
.site-account-menu summary span { max-width: 105px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.site-account-menu summary svg { flex: none; }
.site-account-actions {
  position: absolute;
  z-index: var(--z-menu, 100);
  right: 0;
  top: calc(100% + 6px);
  display: grid;
  min-width: 160px;
  gap: 3px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-raised, var(--bg-1));
  box-shadow: var(--shadow-lg);
}
.site-account-menu:not([open]) .site-account-actions { display: none; }
.site-account-role { padding: 4px 7px; color: var(--text-3); }
.site-account-groups { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 7px 6px; }
.site-account-group-tag {
  padding: 1px 6px; border-radius: 999px; background: var(--bg-2); border: 1px solid var(--border);
  color: var(--text-2); font-size: 11px;
}
.site-account-actions button {
  padding: 7px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-1);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.site-account-actions button:not(:disabled):hover { background: var(--bg-hover); }
.site-account-error { padding: 4px 7px; color: var(--error); font-size: 12px; }
@media (max-width: 550px) {
  .site-account-menu summary span { max-width: 56px; }
  .site-group-picker { width: 104px; }
  .site-group-badge { display: none; }
}
</style>
