import { asc, eq, inArray, notInArray } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'

function uniqueGroupIds(groupIds: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of groupIds) {
    const clean = typeof raw === 'string' ? raw.trim() : ''
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      result.push(clean)
    }
  }
  return result
}

/**
 * Batch-loads all group memberships for every AI service config.
 * Falls back to legacy ai_service_configs.owner_group_id when join rows are absent.
 */
export function getAiConfigGroupIdsMap(): Map<number, string[]> {
  const map = new Map<number, string[]>()
  const joinRows = db
    .select({
      configId: schema.aiServiceConfigGroups.configId,
      groupId: schema.aiServiceConfigGroups.groupId,
    })
    .from(schema.aiServiceConfigGroups)
    .orderBy(asc(schema.aiServiceConfigGroups.createdAt), asc(schema.aiServiceConfigGroups.groupId))
    .all()
  for (const row of joinRows) {
    const list = map.get(row.configId) ?? []
    if (!list.includes(row.groupId)) list.push(row.groupId)
    map.set(row.configId, list)
  }

  const legacyRows = db
    .select({
      id: schema.aiServiceConfigs.id,
      ownerGroupId: schema.aiServiceConfigs.ownerGroupId,
    })
    .from(schema.aiServiceConfigs)
    .all()
  for (const row of legacyRows) {
    const legacy = row.ownerGroupId?.trim()
    if (!legacy) continue
    const list = map.get(row.id) ?? []
    if (!list.includes(legacy)) {
      list.unshift(legacy)
      map.set(row.id, list)
    }
  }
  return map
}

export function getAiConfigGroupIds(configId: number, fallbackOwnerGroupId?: string | null): string[] {
  const rows = db
    .select({ groupId: schema.aiServiceConfigGroups.groupId })
    .from(schema.aiServiceConfigGroups)
    .where(eq(schema.aiServiceConfigGroups.configId, configId))
    .orderBy(asc(schema.aiServiceConfigGroups.createdAt), asc(schema.aiServiceConfigGroups.groupId))
    .all()
  return uniqueGroupIds([
    ...rows.map(r => r.groupId),
    fallbackOwnerGroupId ?? undefined,
  ])
}

/**
 * Replaces the shared group set for an AI config and syncs legacy owner_group_id.
 */
export function setAiConfigGroupIds(
  configId: number,
  groupIds: readonly string[],
  options: { clearOwnerUsernameWhenEmpty?: boolean } = {},
): string[] {
  const unique = uniqueGroupIds(groupIds)
  const ts = now()
  db.transaction(tx => {
    tx.delete(schema.aiServiceConfigGroups)
      .where(eq(schema.aiServiceConfigGroups.configId, configId))
      .run()
    for (const groupId of unique) {
      tx.insert(schema.aiServiceConfigGroups)
        .values({ configId, groupId, createdAt: ts })
        .onConflictDoNothing()
        .run()
    }
    const patch: { ownerGroupId: string | null; ownerUsername?: null } = {
      ownerGroupId: unique[0] ?? null,
    }
    if (!unique.length && options.clearOwnerUsernameWhenEmpty) {
      patch.ownerUsername = null
    }
    tx.update(schema.aiServiceConfigs)
      .set(patch)
      .where(eq(schema.aiServiceConfigs.id, configId))
      .run()
  })
  return unique
}

/**
 * Adds one or more groups to an AI config's shared group set without removing existing ones.
 */
export function addAiConfigGroupIds(configId: number, groupIds: readonly string[]): string[] {
  const existing = db
    .select({ ownerGroupId: schema.aiServiceConfigs.ownerGroupId })
    .from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, configId))
    .get()
  const current = getAiConfigGroupIds(configId, existing?.ownerGroupId)
  return setAiConfigGroupIds(configId, [...current, ...groupIds])
}

/**
 * Detaches deleted/emptied groups from AI configs without disturbing remaining shared groups.
 * Returns the number of AI configs affected.
 */
export function removeGroupsFromAiConfigs(groupIds: readonly string[]): number {
  const ids = uniqueGroupIds(groupIds)
  if (!ids.length) return 0
  return db.transaction(tx => {
    const affectedJoin = tx
      .select({ configId: schema.aiServiceConfigGroups.configId })
      .from(schema.aiServiceConfigGroups)
      .where(inArray(schema.aiServiceConfigGroups.groupId, ids))
      .all()
      .map(r => r.configId)
    const affectedPrimary = tx
      .select({ id: schema.aiServiceConfigs.id })
      .from(schema.aiServiceConfigs)
      .where(inArray(schema.aiServiceConfigs.ownerGroupId, ids))
      .all()
      .map(r => r.id)
    const affectedIds = [...new Set([...affectedJoin, ...affectedPrimary])]
    if (!affectedIds.length) return 0

    tx.delete(schema.aiServiceConfigGroups)
      .where(inArray(schema.aiServiceConfigGroups.groupId, ids))
      .run()

    for (const configId of affectedIds) {
      const remaining = tx
        .select({ groupId: schema.aiServiceConfigGroups.groupId })
        .from(schema.aiServiceConfigGroups)
        .where(eq(schema.aiServiceConfigGroups.configId, configId))
        .orderBy(asc(schema.aiServiceConfigGroups.createdAt), asc(schema.aiServiceConfigGroups.groupId))
        .all()
        .map(r => r.groupId)
      const nextPrimary = remaining[0] ?? null
      tx.update(schema.aiServiceConfigs)
        .set(nextPrimary ? { ownerGroupId: nextPrimary } : { ownerGroupId: null, ownerUsername: null })
        .where(eq(schema.aiServiceConfigs.id, configId))
        .run()
    }
    return affectedIds.length
  })
}

/**
 * Ensures AI config group bindings only reference populated (non-empty) existing groups,
 * while preserving valid remaining groups on multi-group configs.
 */
export function reconcileAiConfigGroups(populatedGroupIds: readonly string[]): void {
  const populated = uniqueGroupIds(populatedGroupIds)
  const populatedSet = new Set(populated)
  db.transaction(tx => {
    if (populated.length) {
      tx.delete(schema.aiServiceConfigGroups)
        .where(notInArray(schema.aiServiceConfigGroups.groupId, populated))
        .run()
    } else {
      tx.delete(schema.aiServiceConfigGroups).run()
    }

    const remainingRows = tx
      .select({
        configId: schema.aiServiceConfigGroups.configId,
        groupId: schema.aiServiceConfigGroups.groupId,
      })
      .from(schema.aiServiceConfigGroups)
      .orderBy(asc(schema.aiServiceConfigGroups.createdAt), asc(schema.aiServiceConfigGroups.groupId))
      .all()
    const firstGroupByConfig = new Map<number, string>()
    for (const row of remainingRows) {
      if (!firstGroupByConfig.has(row.configId)) firstGroupByConfig.set(row.configId, row.groupId)
    }

    const allConfigs = tx
      .select({
        id: schema.aiServiceConfigs.id,
        ownerGroupId: schema.aiServiceConfigs.ownerGroupId,
      })
      .from(schema.aiServiceConfigs)
      .all()

    for (const cfg of allConfigs) {
      const firstRemaining = firstGroupByConfig.get(cfg.id) ?? null
      if (firstRemaining) {
        if (cfg.ownerGroupId !== firstRemaining) {
          tx.update(schema.aiServiceConfigs)
            .set({ ownerGroupId: firstRemaining })
            .where(eq(schema.aiServiceConfigs.id, cfg.id))
            .run()
        }
      } else if (cfg.ownerGroupId && !populatedSet.has(cfg.ownerGroupId)) {
        tx.update(schema.aiServiceConfigs)
          .set({ ownerGroupId: null, ownerUsername: null })
          .where(eq(schema.aiServiceConfigs.id, cfg.id))
          .run()
      }
    }
  })
}
