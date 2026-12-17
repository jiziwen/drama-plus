import type { JimengAccountSlot } from './types.js'

/**
 * Optional CLI-level exclusion list (empty by default).
 * Disabled accounts in AI Service settings (`isActive: false`) are already excluded automatically;
 * pass `--disabled "name1,name2"` to temporarily exclude any exhausted account at runtime.
 */
export const DEFAULT_DISABLED_ACCOUNT_NAMES: readonly string[] = []

/**
 * Empty by default = dynamically discover ALL active Jimeng video accounts supporting the target model.
 * Pass `--allowed "name1,name2"` to restrict to a specific subset.
 */
export const DEFAULT_ALLOWED_ACCOUNT_NAMES: readonly string[] = []

const DEFAULT_SLOTS_PER_JIMENG_ACCOUNT = 4

export function isTransientJimengError(message: string): boolean {
  return /\b(20005|20010|20061|20115|40012|429)\b|并发|繁忙|稍后重试|timeout|timed out/iu.test(message)
}

export function buildJimengAccountPool(params: {
  aiConfigs: ReadonlyArray<Record<string, unknown>>
  activeTasksBoard?: Record<string, unknown> | null
  allowedNames?: readonly string[]
  disabledNames?: readonly string[]
  requiredModel?: string
  slotsPerAccount?: number
}): JimengAccountSlot[] {
  const allowed = params.allowedNames?.length ? new Set(params.allowedNames) : new Set(DEFAULT_ALLOWED_ACCOUNT_NAMES)
  const disabled = new Set(params.disabledNames ?? DEFAULT_DISABLED_ACCOUNT_NAMES)
  const requiredModel = params.requiredModel ?? 'jimeng-seedance-2.5'
  const maxSlots = params.slotsPerAccount ?? DEFAULT_SLOTS_PER_JIMENG_ACCOUNT

  // Count active video tasks per configId/account name from active-tasks-board snapshot.
  const activeByName = new Map<string, number>()
  const rawBoard = params.activeTasksBoard as { tasks?: unknown; items?: unknown } | undefined
  const tasks = Array.isArray(rawBoard?.items)
    ? (rawBoard.items as Array<Record<string, unknown>>)
    : Array.isArray(rawBoard?.tasks)
      ? (rawBoard.tasks as Array<Record<string, unknown>>)
      : []
  for (const task of tasks) {
    const kind = String(task.kind || task.type || '')
    const status = String(task.status || '')
    if (kind !== 'video' && !String(task.category || '').includes('video')) continue
    if (!['running', 'queued', 'processing', 'pending'].includes(status)) continue
    const label = String(task.configName || task.channelName || task.accountName || '')
    if (label) activeByName.set(label, (activeByName.get(label) ?? 0) + 1)
  }

  const pool: JimengAccountSlot[] = []
  for (const row of params.aiConfigs) {
    const provider = String(row.provider ?? '')
    const serviceType = String(row.serviceType ?? row.service_type ?? '')
    const name = String(row.name ?? '').trim()
    const isActive = Boolean(row.isActive ?? row.is_active ?? true)
    const id = Number(row.id)
    if (provider !== 'jimeng' || serviceType !== 'video' || !isActive || !Number.isSafeInteger(id)) continue
    if (disabled.has(name)) continue
    if (allowed.size > 0 && !allowed.has(name)) continue

    let models: string[] = []
    const rawModels = row.models ?? row.modelList ?? row.model
    if (Array.isArray(rawModels)) models = rawModels.map(String)
    else if (typeof rawModels === 'string') {
      try {
        const parsed = JSON.parse(rawModels)
        models = Array.isArray(parsed) ? parsed.map(String) : [rawModels]
      } catch {
        models = rawModels.split(',').map(s => s.trim()).filter(Boolean)
      }
    }
    if (models.length > 0 && !models.includes(requiredModel)) continue

    let activeJobs = activeByName.get(name) ?? 0
    for (const [label, cnt] of activeByName.entries()) {
      if (label !== name && label.includes(name)) activeJobs += cnt
    }
    pool.push({
      configId: id,
      name,
      provider,
      accountId: typeof row.videoCliAccountId === 'string'
        ? row.videoCliAccountId
        : (typeof row.video_cli_account_id === 'string' ? row.video_cli_account_id : null),
      models,
      isActive,
      activeJobs,
      maxSlots,
      freeSlots: Math.max(0, maxSlots - activeJobs),
    })
  }

  const byKey = new Map<string, JimengAccountSlot>()
  for (const slot of pool) {
    // Deduplicate by underlying Jimeng accountId (or name if missing) so duplicate configs never double-count 4 slots.
    const dedupeKey = slot.accountId ? `acct:${slot.accountId}` : `name:${slot.name}`
    const prev = byKey.get(dedupeKey)
    if (!prev || slot.configId < prev.configId) byKey.set(dedupeKey, slot)
  }

  return [...byKey.values()].sort((a, b) => b.freeSlots - a.freeSlots || a.activeJobs - b.activeJobs || a.configId - b.configId)
}

export function pickNextAccount(
  pool: JimengAccountSlot[],
  excludeConfigIds: ReadonlySet<number> = new Set(),
  preferredConfigId?: number,
): JimengAccountSlot | undefined {
  if (preferredConfigId !== undefined && !excludeConfigIds.has(preferredConfigId)) {
    const preferred = pool.find(a => a.configId === preferredConfigId)
    if (preferred) return preferred
  }
  const candidates = pool
    .filter(a => !excludeConfigIds.has(a.configId))
    .sort((a, b) => b.freeSlots - a.freeSlots || a.activeJobs - b.activeJobs || a.configId - b.configId)
  return candidates[0]
}
