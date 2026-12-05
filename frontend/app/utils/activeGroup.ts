export const ACTIVE_GROUP_HEADER = 'X-Drama-Active-Group'
export const UNGROUPED_FILTER = 'ungrouped'
export const ALL_GROUPS_FILTER = 'all'

const STORAGE_PREFIX = 'xiaoli:active-group:'
let currentValue = ALL_GROUPS_FILTER

function storageKey(username?: string) {
  return STORAGE_PREFIX + (username?.trim() || 'default')
}

export function getActiveGroupValue(): string {
  return currentValue
}

export function getActiveGroupHeader(): string | undefined {
  const trimmed = currentValue.trim()
  if (!trimmed || trimmed === ALL_GROUPS_FILTER) return undefined
  return trimmed
}

export function activeGroupHeaders(): Record<string, string> {
  const value = getActiveGroupHeader()
  return value ? { [ACTIVE_GROUP_HEADER]: value } : {}
}

export function setActiveGroupValue(value: string, username?: string) {
  const normalized = value?.trim() || ALL_GROUPS_FILTER
  currentValue = normalized
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey(username), normalized)
    }
  } catch { /* Ignore storage quota/privacy mode failures. */ }
}

export function restoreActiveGroupValue(username?: string): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(storageKey(username))
      if (saved && saved.trim()) {
        currentValue = saved.trim()
        return currentValue
      }
    }
  } catch { /* Ignore storage read failures. */ }
  currentValue = ALL_GROUPS_FILTER
  return currentValue
}
