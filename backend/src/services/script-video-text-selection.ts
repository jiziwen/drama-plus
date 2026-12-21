/**
 * Legacy virtual configId fallback: projects previously saved with the removed
 * local virtual text configId transparently fall back to the default text model.
 */
const LEGACY_REMOVED_VIRTUAL_CONFIG_ID = 900_000_001

export function resolveScriptVideoTextSelection(
  selection: { configId?: number; model?: string },
): { configId?: number; model?: string; fellBackFromLegacyVirtual: boolean } {
  if (selection.configId === LEGACY_REMOVED_VIRTUAL_CONFIG_ID) {
    return { configId: undefined, model: undefined, fellBackFromLegacyVirtual: true }
  }
  return { configId: selection.configId, model: selection.model, fellBackFromLegacyVirtual: false }
}

export function parseTextSelectionKey(raw?: string | null): { configId?: number; model?: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return {}
  const separator = trimmed.indexOf(':')
  if (separator <= 0) return { model: trimmed }
  const id = Number.parseInt(trimmed.slice(0, separator), 10)
  const model = trimmed.slice(separator + 1).trim()
  if (!Number.isSafeInteger(id) || id <= 0 || !model) return {}
  return { configId: id, model }
}
