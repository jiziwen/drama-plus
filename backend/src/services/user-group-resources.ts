import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { isSiteAdministratorUsername } from '../utils/private-access.js'
import type { ScriptVideoStore } from './script-video-store.js'
import { groupExists } from './user-access.js'
import {
  addAiConfigGroupIds,
  getAiConfigGroupIdsMap,
  reconcileAiConfigGroups,
  removeGroupsFromAiConfigs,
  setAiConfigGroupIds,
} from './ai-config-groups.js'

export const ASSIGNABLE_RESOURCE_KINDS = [
  'script_project',
  'ai_config',
  'legacy_drama',
  'novel_project',
  'downmarket_drama',
  'ai_chat',
  'storyboard_template',
  'combat_template',
  'asset_extraction_template',
] as const

export type AssignableResourceKind = typeof ASSIGNABLE_RESOURCE_KINDS[number]

export interface AdminResourceItem {
  kind: AssignableResourceKind
  id: string
  title: string
  ownerGroupId: string | null
  ownerGroupIds?: string[]
  ownerUsername: string | null
  updatedAt: string
}

export class UserGroupServiceError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message)
  }
}

export function isAdminAccount(username: string, extraAdminUsername?: string) {
  const clean = username.trim()
  if (!clean) return false
  return isSiteAdministratorUsername(clean) || Boolean(extraAdminUsername && clean === extraAdminUsername.trim())
}

export function listMembersOfGroup(groupId: string): string[] {
  return db.select({ username: schema.userGroupMembers.username })
    .from(schema.userGroupMembers)
    .where(eq(schema.userGroupMembers.groupId, groupId))
    .orderBy(asc(schema.userGroupMembers.username))
    .all()
    .map(r => r.username)
}

export async function releaseGroupResourcesToPool(store: ScriptVideoStore, groupIds: string[]): Promise<number> {
  const ids = [...new Set(groupIds.filter(Boolean))]
  if (!ids.length) return 0
  let released = 0
  db.transaction(tx => {
    released += tx.update(schema.novelProjects).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.novelProjects.ownerGroupId, ids)).run().changes
    released += tx.update(schema.downmarketDramas).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.downmarketDramas.ownerGroupId, ids)).run().changes
    released += tx.update(schema.aiChats).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.aiChats.ownerGroupId, ids)).run().changes
    released += tx.update(schema.dramas).set({ ownerGroupId: null, ownerUsername: null })
      .where(and(inArray(schema.dramas.ownerGroupId, ids), isNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt)))
      .run().changes
    tx.update(schema.dramas).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.dramas.ownerGroupId, ids)).run()
    tx.update(schema.sysTask).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.sysTask.ownerGroupId, ids)).run()
    tx.update(schema.apiCallLogs).set({ ownerGroupId: null, ownerUsername: null })
      .where(inArray(schema.apiCallLogs.ownerGroupId, ids)).run()
  })
  released += removeGroupsFromAiConfigs(ids)
  for (const gid of ids) {
    released += await store.clearDeletedGroup(gid)
  }
  return released
}

export async function releasePersonalResourcesToPool(store: ScriptVideoStore, username: string): Promise<number> {
  const clean = username.trim()
  if (!clean) return 0
  let released = 0
  db.transaction(tx => {
    released += tx.update(schema.aiServiceConfigs).set({ ownerUsername: null })
      .where(and(isNull(schema.aiServiceConfigs.ownerGroupId), eq(schema.aiServiceConfigs.ownerUsername, clean))).run().changes
    released += tx.update(schema.novelProjects).set({ ownerUsername: null })
      .where(and(isNull(schema.novelProjects.ownerGroupId), eq(schema.novelProjects.ownerUsername, clean))).run().changes
    released += tx.update(schema.downmarketDramas).set({ ownerUsername: null })
      .where(and(isNull(schema.downmarketDramas.ownerGroupId), eq(schema.downmarketDramas.ownerUsername, clean))).run().changes
    released += tx.update(schema.aiChats).set({ ownerUsername: null })
      .where(and(isNull(schema.aiChats.ownerGroupId), eq(schema.aiChats.ownerUsername, clean))).run().changes
    released += tx.update(schema.dramas).set({ ownerUsername: null })
      .where(and(isNull(schema.dramas.ownerGroupId), eq(schema.dramas.ownerUsername, clean), isNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt)))
      .run().changes
    tx.update(schema.dramas).set({ ownerUsername: null })
      .where(and(isNull(schema.dramas.ownerGroupId), eq(schema.dramas.ownerUsername, clean))).run()
    tx.update(schema.sysTask).set({ ownerUsername: null })
      .where(and(isNull(schema.sysTask.ownerGroupId), eq(schema.sysTask.ownerUsername, clean))).run()
    tx.update(schema.apiCallLogs).set({ ownerUsername: null })
      .where(and(isNull(schema.apiCallLogs.ownerGroupId), eq(schema.apiCallLogs.ownerUsername, clean))).run()
  })
  released += await store.releasePersonalUngroupedResources(clean)
  return released
}

/**
 * Enforces two invariants across existing DB rows:
 * 1. Site administrators never belong to any user group.
 * 2. Resources never remain attached to a 0-member (empty) or deleted group;
 *    unowned resources automatically return to the ungrouped stock data pool.
 */
export async function reconcileUserGroupInvariants(store: ScriptVideoStore, extraAdminUsername?: string) {
  const existingMembers = db.select({ username: schema.userGroupMembers.username })
    .from(schema.userGroupMembers).all()
  const adminUsersInGroups = [...new Set(existingMembers.map(r => r.username).filter(u => isAdminAccount(u, extraAdminUsername)))]
  if (adminUsersInGroups.length) {
    db.delete(schema.userGroupMembers).where(inArray(schema.userGroupMembers.username, adminUsersInGroups)).run()
  }

  const validGroupIds = new Set(db.select({ id: schema.userGroups.id }).from(schema.userGroups).all().map(g => g.id))
  const populatedIds = [...new Set(
    db.select({ groupId: schema.userGroupMembers.groupId }).from(schema.userGroupMembers).all()
      .map(r => r.groupId)
      .filter(id => validGroupIds.has(id)),
  )]

  const orphanWhere = <T extends Parameters<typeof isNotNull>[0]>(col: T) =>
    populatedIds.length ? and(isNotNull(col), notInArray(col as any, populatedIds)) : isNotNull(col)

  db.transaction(tx => {
    tx.update(schema.dramas).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.dramas.ownerGroupId)).run()
    tx.update(schema.sysTask).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.sysTask.ownerGroupId)).run()
    tx.update(schema.apiCallLogs).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.apiCallLogs.ownerGroupId)).run()
    tx.update(schema.downmarketDramas).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.downmarketDramas.ownerGroupId)).run()
    tx.update(schema.novelProjects).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.novelProjects.ownerGroupId)).run()
    tx.update(schema.aiChats).set({ ownerGroupId: null, ownerUsername: null }).where(orphanWhere(schema.aiChats.ownerGroupId)).run()
  })
  reconcileAiConfigGroups(populatedIds)
  await store.releaseGroupsNotIn(populatedIds)
}

export async function collectAllAdminResources(
  store: ScriptVideoStore,
  options: { skipReconcile?: boolean; extraAdminUsername?: string } = {},
): Promise<AdminResourceItem[]> {
  if (!options.skipReconcile) {
    await reconcileUserGroupInvariants(store, options.extraAdminUsername)
  }
  const [
    scriptProjects,
    storyboardTemplates,
    combatTemplates,
    assetExtractionTemplates,
  ] = await Promise.all([
    store.listHomeProjects(),
    store.listStoryboardTemplates(),
    store.listCombatTemplates(),
    store.listAssetExtractionTemplates(),
  ])

  const populatedGroupIds = new Set(
    db.select({ groupId: schema.userGroupMembers.groupId }).from(schema.userGroupMembers).all().map(r => r.groupId),
  )
  const normalizeGroupId = (id: string | null | undefined) => (id && populatedGroupIds.has(id) ? id : null)

  const items: AdminResourceItem[] = scriptProjects.map(p => ({
    kind: 'script_project',
    id: p.id,
    title: p.title,
    ownerGroupId: normalizeGroupId(p.ownerGroupId),
    ownerUsername: p.ownerUsername ?? null,
    updatedAt: p.updatedAt || p.createdAt || '',
  }))

  const serviceTypeLabel: Record<string, string> = { text: '文本', image: '图片', video: '视频' }
  const aiConfigGroupMap = getAiConfigGroupIdsMap()
  for (const cfg of db.select({
    id: schema.aiServiceConfigs.id,
    name: schema.aiServiceConfigs.name,
    serviceType: schema.aiServiceConfigs.serviceType,
    provider: schema.aiServiceConfigs.provider,
    ownerGroupId: schema.aiServiceConfigs.ownerGroupId,
    ownerUsername: schema.aiServiceConfigs.ownerUsername,
    updatedAt: schema.aiServiceConfigs.updatedAt,
  }).from(schema.aiServiceConfigs).orderBy(asc(schema.aiServiceConfigs.id)).all()) {
    const typeTag = serviceTypeLabel[cfg.serviceType] || cfg.serviceType
    const rawGroupIds = aiConfigGroupMap.get(cfg.id) ?? (cfg.ownerGroupId ? [cfg.ownerGroupId] : [])
    const groupIds = rawGroupIds.filter(gid => populatedGroupIds.has(gid))
    items.push({
      kind: 'ai_config',
      id: String(cfg.id),
      title: `[${typeTag}] ${cfg.name}${cfg.provider ? ` (${cfg.provider})` : ''}`,
      ownerGroupId: groupIds[0] ?? null,
      ownerGroupIds: groupIds,
      ownerUsername: cfg.ownerUsername ?? null,
      updatedAt: cfg.updatedAt || '',
    })
  }

  const unlinkedDramas = db.select({
    id: schema.dramas.id,
    title: schema.dramas.title,
    ownerGroupId: schema.dramas.ownerGroupId,
    ownerUsername: schema.dramas.ownerUsername,
    updatedAt: schema.dramas.updatedAt,
  }).from(schema.dramas)
    .where(and(isNull(schema.dramas.scriptProjectId), isNull(schema.dramas.deletedAt)))
    .orderBy(asc(schema.dramas.id))
    .all()
  if (unlinkedDramas.length) {
    const ids = unlinkedDramas.map(d => d.id)
    const withAssets = new Set<number>()
    for (const table of [schema.characters, schema.scenes, schema.props]) {
      const rows = db.select({ dramaId: table.dramaId }).from(table)
        .where(and(inArray(table.dramaId, ids), isNull(table.deletedAt)))
        .groupBy(table.dramaId).all()
      for (const r of rows) withAssets.add(r.dramaId)
    }
    for (const d of unlinkedDramas) {
      if (!withAssets.has(d.id)) continue
      items.push({
        kind: 'legacy_drama',
        id: String(d.id),
        title: `${d.title}（历史画廊）`,
        ownerGroupId: normalizeGroupId(d.ownerGroupId),
        ownerUsername: d.ownerUsername ?? null,
        updatedAt: d.updatedAt || '',
      })
    }
  }

  for (const n of db.select({
    id: schema.novelProjects.id,
    title: schema.novelProjects.title,
    ownerGroupId: schema.novelProjects.ownerGroupId,
    ownerUsername: schema.novelProjects.ownerUsername,
    updatedAt: schema.novelProjects.updatedAt,
  }).from(schema.novelProjects).orderBy(desc(schema.novelProjects.updatedAt)).all()) {
    items.push({
      kind: 'novel_project',
      id: n.id,
      title: n.title,
      ownerGroupId: normalizeGroupId(n.ownerGroupId),
      ownerUsername: n.ownerUsername ?? null,
      updatedAt: n.updatedAt || '',
    })
  }

  for (const d of db.select({
    id: schema.downmarketDramas.id,
    title: schema.downmarketDramas.title,
    ownerGroupId: schema.downmarketDramas.ownerGroupId,
    ownerUsername: schema.downmarketDramas.ownerUsername,
    updatedAt: schema.downmarketDramas.updatedAt,
  }).from(schema.downmarketDramas).orderBy(desc(schema.downmarketDramas.updatedAt)).all()) {
    items.push({
      kind: 'downmarket_drama',
      id: d.id,
      title: d.title,
      ownerGroupId: normalizeGroupId(d.ownerGroupId),
      ownerUsername: d.ownerUsername ?? null,
      updatedAt: d.updatedAt || '',
    })
  }

  for (const chat of db.select({
    id: schema.aiChats.id,
    title: schema.aiChats.title,
    ownerGroupId: schema.aiChats.ownerGroupId,
    ownerUsername: schema.aiChats.ownerUsername,
    updatedAt: schema.aiChats.updatedAt,
  }).from(schema.aiChats).orderBy(desc(schema.aiChats.updatedAt)).all()) {
    items.push({
      kind: 'ai_chat',
      id: chat.id,
      title: chat.title,
      ownerGroupId: normalizeGroupId(chat.ownerGroupId),
      ownerUsername: chat.ownerUsername ?? null,
      updatedAt: chat.updatedAt || '',
    })
  }

  for (const [kind, list] of [
    ['storyboard_template', storyboardTemplates],
    ['combat_template', combatTemplates],
    ['asset_extraction_template', assetExtractionTemplates],
  ] as const) {
    for (const t of list) {
      items.push({
        kind,
        id: t.id,
        title: t.name,
        ownerGroupId: normalizeGroupId(t.ownerGroupId),
        ownerUsername: t.ownerUsername ?? null,
        updatedAt: t.updatedAt || '',
      })
    }
  }

  return items
}

export function setAiConfigSharedGroups(configId: number, groupIds: string[]): string[] {
  if (!Number.isInteger(configId) || configId <= 0) {
    throw new UserGroupServiceError('AI 服务配置 ID 无效', 400)
  }
  const existing = db.select({ id: schema.aiServiceConfigs.id }).from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, configId)).get()
  if (!existing) throw new UserGroupServiceError('AI 服务配置不存在', 404)
  const unique = [...new Set(groupIds.map(g => g.trim()).filter(Boolean))]
  for (const gid of unique) {
    if (!groupExists(gid)) throw new UserGroupServiceError(`目标分组不存在：${gid}`, 400)
    if (listMembersOfGroup(gid).length === 0) {
      throw new UserGroupServiceError('目标分组当前暂无成员，请先添加成员后再共享 AI 服务', 400)
    }
  }
  return setAiConfigGroupIds(configId, unique, { clearOwnerUsernameWhenEmpty: true })
}

export async function assignResourcesToGroup(
  store: ScriptVideoStore,
  targetGroupId: string | null,
  items: { kind: AssignableResourceKind; id: string }[],
  mode: 'replace' | 'add' = 'replace',
): Promise<number> {
  if (targetGroupId !== null) {
    if (!groupExists(targetGroupId)) {
      throw new UserGroupServiceError('目标分组不存在', 400)
    }
    if (listMembersOfGroup(targetGroupId).length === 0) {
      throw new UserGroupServiceError('目标分组当前暂无成员，请先添加成员后再分配数据', 400)
    }
  }
  const ownerPatch = targetGroupId === null
    ? { ownerGroupId: null, ownerUsername: null }
    : { ownerGroupId: targetGroupId }
  const ownerUsernameArg = targetGroupId === null ? null : undefined
  let updated = 0
  for (const item of items) {
    switch (item.kind) {
      case 'script_project': {
        if (await store.setProjectOwner(item.id, targetGroupId, ownerUsernameArg)) {
          updated++
          const linked = db.select({ id: schema.dramas.id }).from(schema.dramas)
            .where(eq(schema.dramas.scriptProjectId, item.id)).get()
          if (linked) {
            db.update(schema.dramas).set(ownerPatch).where(eq(schema.dramas.id, linked.id)).run()
            db.update(schema.sysTask).set(ownerPatch).where(eq(schema.sysTask.dramaId, linked.id)).run()
          }
        }
        break
      }
      case 'ai_config': {
        const cfgId = Number(item.id)
        if (Number.isInteger(cfgId) && cfgId > 0) {
          const exists = db.select({ id: schema.aiServiceConfigs.id }).from(schema.aiServiceConfigs)
            .where(eq(schema.aiServiceConfigs.id, cfgId)).get()
          if (exists) {
            if (targetGroupId === null) {
              setAiConfigGroupIds(cfgId, [], { clearOwnerUsernameWhenEmpty: true })
            } else if (mode === 'add') {
              addAiConfigGroupIds(cfgId, [targetGroupId])
            } else {
              setAiConfigGroupIds(cfgId, [targetGroupId])
            }
            updated++
          }
        }
        break
      }
      case 'legacy_drama': {
        const dramaId = Number(item.id)
        if (Number.isInteger(dramaId) && dramaId > 0) {
          const res = db.update(schema.dramas).set(ownerPatch).where(eq(schema.dramas.id, dramaId)).run()
          if (res.changes > 0) {
            updated++
            db.update(schema.sysTask).set(ownerPatch).where(eq(schema.sysTask.dramaId, dramaId)).run()
          }
        }
        break
      }
      case 'novel_project': {
        const res = db.update(schema.novelProjects).set(ownerPatch).where(eq(schema.novelProjects.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'downmarket_drama': {
        const res = db.update(schema.downmarketDramas).set(ownerPatch).where(eq(schema.downmarketDramas.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'ai_chat': {
        const res = db.update(schema.aiChats).set(ownerPatch).where(eq(schema.aiChats.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'storyboard_template': {
        if (await store.setTemplateOwner('storyboard_templates', item.id, targetGroupId, ownerUsernameArg)) updated++
        break
      }
      case 'combat_template': {
        if (await store.setTemplateOwner('combat_templates', item.id, targetGroupId, ownerUsernameArg)) updated++
        break
      }
      case 'asset_extraction_template': {
        if (await store.setTemplateOwner('asset_extraction_templates', item.id, targetGroupId, ownerUsernameArg)) updated++
        break
      }
    }
  }
  return updated
}
