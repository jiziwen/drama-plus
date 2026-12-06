import { userGroupAPI, type UserGroupSummary } from '~/composables/useApi'
import {
  ALL_GROUPS_FILTER,
  UNGROUPED_FILTER,
  getActiveGroupValue,
  restoreActiveGroupValue,
  setActiveGroupValue,
} from '~/utils/activeGroup'

let inFlightRefresh: Promise<void> | null = null

export function useActiveGroup() {
  const enforce = useState<boolean>('active-group-enforce', () => false)
  const username = useState<string>('active-group-username', () => '')
  const administrator = useState<boolean>('active-group-admin', () => false)
  const groups = useState<UserGroupSummary[]>('active-group-mine', () => [])
  const allGroups = useState<UserGroupSummary[]>('active-group-all', () => [])
  const activeGroup = useState<string>('active-group-selected', () => getActiveGroupValue())
  const revision = useState<number>('active-group-revision', () => 0)
  const loaded = useState<boolean>('active-group-loaded', () => false)

  const selectableGroups = computed(() => (administrator.value ? allGroups.value : groups.value))

  function normalizeSelection(candidate: string): string {
    if (!candidate || candidate === ALL_GROUPS_FILTER) return ALL_GROUPS_FILTER
    if (candidate === UNGROUPED_FILTER) {
      return administrator.value ? UNGROUPED_FILTER : ALL_GROUPS_FILTER
    }
    if (selectableGroups.value.some(g => g.id === candidate)) return candidate
    return ALL_GROUPS_FILTER
  }

  function refresh(): Promise<void> {
    const run = (async () => {
      try {
        const data = await userGroupAPI.mine()
        const userChanged = username.value !== (data.username || '')
        enforce.value = Boolean(data.enforce)
        username.value = data.username || ''
        administrator.value = Boolean(data.administrator)
        groups.value = Array.isArray(data.groups) ? data.groups : []
        allGroups.value = Array.isArray(data.allGroups) ? data.allGroups : groups.value
        const restored = userChanged || !loaded.value ? restoreActiveGroupValue(username.value) : activeGroup.value
        const valid = normalizeSelection(restored)
        const changed = valid !== activeGroup.value
        activeGroup.value = valid
        setActiveGroupValue(valid, username.value)
        loaded.value = true
        if (changed) revision.value++
      } catch {
        loaded.value = true
      }
    })()
    inFlightRefresh = run.finally(() => {
      if (inFlightRefresh === run) inFlightRefresh = null
    })
    return inFlightRefresh
  }

  function ensureLoaded(): Promise<void> {
    if (loaded.value) return Promise.resolve()
    return inFlightRefresh ?? refresh()
  }

  function select(value: string) {
    const valid = normalizeSelection(value)
    if (valid === activeGroup.value) return
    activeGroup.value = valid
    setActiveGroupValue(valid, username.value)
    revision.value++
  }

  function bumpRevision() {
    revision.value++
  }

  function reset() {
    inFlightRefresh = null
    enforce.value = false
    username.value = ''
    administrator.value = false
    groups.value = []
    allGroups.value = []
    activeGroup.value = ALL_GROUPS_FILTER
    setActiveGroupValue(ALL_GROUPS_FILTER)
    loaded.value = false
  }

  return {
    enforce,
    username,
    administrator,
    groups,
    allGroups,
    selectableGroups,
    activeGroup,
    revision,
    loaded,
    refresh,
    ensureLoaded,
    select,
    bumpRevision,
    reset,
  }
}
