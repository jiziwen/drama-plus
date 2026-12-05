import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import type { ScriptVideoStore } from './script-video-store.js'
import { groupExists, touchSiteUser } from './user-access.js'

export const ASSIGNABLE_RESOURCE_KINDS = [
  'script_project',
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
  ownerUsername: string | null
  updatedAt: string
}

export class UserGroupServiceError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message)
  }
}

export async function collectAllAdminResources(store: ScriptVideoStore): Promise<AdminResourceItem[]> {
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

  const items: AdminResourceItem[] = scriptProjects.map(p => ({
    kind: 'script_project',
    id: p.id,
    title: p.title,
    ownerGroupId: p.ownerGroupId ?? null,
    ownerUsername: p.ownerUsername ?? null,
    updatedAt: p.updatedAt || p.createdAt || '',
  }))

  // Only unlinked legacy dramas that still hold non-deleted gallery assets.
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
        ownerGroupId: d.ownerGroupId ?? null,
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
      ownerGroupId: n.ownerGroupId ?? null,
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
      ownerGroupId: d.ownerGroupId ?? null,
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
      ownerGroupId: chat.ownerGroupId ?? null,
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
        ownerGroupId: t.ownerGroupId ?? null,
        ownerUsername: t.ownerUsername ?? null,
        updatedAt: t.updatedAt || '',
      })
    }
  }

  return items
}

export async function getUserGroupAdminOverview(store: ScriptVideoStore) {
  const groups = db.select().from(schema.userGroups).orderBy(asc(schema.userGroups.name), asc(schema.userGroups.id)).all()
  const memberRows = db.select().from(schema.userGroupMembers).orderBy(asc(schema.userGroupMembers.username)).all()
  const knownUsers = db.select().from(schema.siteUsers).orderBy(desc(schema.siteUsers.lastSeenAt), asc(schema.siteUsers.username)).all()
  const resources = await collectAllAdminResources(store)

  const membersByGroup = new Map<string, string[]>()
  const groupsByUser = new Map<string, string[]>()
  for (const row of memberRows) {
    const m = membersByGroup.get(row.groupId) ?? []
    m.push(row.username)
    membersByGroup.set(row.groupId, m)
    const g = groupsByUser.get(row.username) ?? []
    g.push(row.groupId)
    groupsByUser.set(row.username, g)
  }

  const resourceCountByGroup = new Map<string, number>()
  let ungroupedResourceCount = 0
  for (const res of resources) {
    if (res.ownerGroupId) {
      resourceCountByGroup.set(res.ownerGroupId, (resourceCountByGroup.get(res.ownerGroupId) ?? 0) + 1)
    } else {
      ungroupedResourceCount++
    }
  }

  const userMap = new Map<string, { username: string; lastSeenAt: string; groupIds: string[] }>()
  for (const u of knownUsers) {
    userMap.set(u.username, { username: u.username, lastSeenAt: u.lastSeenAt, groupIds: groupsByUser.get(u.username) ?? [] })
  }
  for (const s of db.select({ username: schema.siteSessions.username }).from(schema.siteSessions).all()) {
    if (!userMap.has(s.username)) {
      userMap.set(s.username, { username: s.username, lastSeenAt: '', groupIds: groupsByUser.get(s.username) ?? [] })
    }
  }
  for (const [username, groupIds] of groupsByUser.entries()) {
    if (!userMap.has(username)) {
      userMap.set(username, { username, lastSeenAt: '', groupIds })
    }
  }

  return {
    groups: groups.map(g => ({
      id: g.id,
      name: g.name,
      description: g.description,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
      members: membersByGroup.get(g.id) ?? [],
      resourceCount: resourceCountByGroup.get(g.id) ?? 0,
    })),
    users: [...userMap.values()].sort((a, b) => a.username.localeCompare(b.username)),
    ungroupedResourceCount,
    totalResourceCount: resources.length,
  }
}

export function createUserGroupRecord(input: { name: string; description: string }) {
  const dup = db.select({ id: schema.userGroups.id }).from(schema.userGroups)
    .where(eq(schema.userGroups.name, input.name)).get()
  if (dup) throw new UserGroupServiceError('分组名称已存在', 409)
  const ts = now()
  const id = `grp-${randomUUID().replace(/-/g, '').slice(0, 12)}`
  db.insert(schema.userGroups).values({
    id,
    name: input.name,
    description: input.description,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { id, name: input.name, description: input.description, createdAt: ts, updatedAt: ts, members: [] as string[], resourceCount: 0 }
}

export function updateUserGroupRecord(id: string, input: { name: string; description: string }) {
  const existing = db.select().from(schema.userGroups).where(eq(schema.userGroups.id, id)).get()
  if (!existing) throw new UserGroupServiceError('分组不存在', 404)
  const dup = db.select({ id: schema.userGroups.id }).from(schema.userGroups)
    .where(eq(schema.userGroups.name, input.name)).get()
  if (dup && dup.id !== id) throw new UserGroupServiceError('分组名称已存在', 409)
  const ts = now()
  db.update(schema.userGroups)
    .set({ name: input.name, description: input.description, updatedAt: ts })
    .where(eq(schema.userGroups.id, id))
    .run()
  return { ...existing, name: input.name, description: input.description, updatedAt: ts }
}

export async function deleteUserGroupRecord(store: ScriptVideoStore, id: string) {
  const existing = db.select({ id: schema.userGroups.id }).from(schema.userGroups).where(eq(schema.userGroups.id, id)).get()
  if (!existing) throw new UserGroupServiceError('分组不存在', 404)
  db.transaction(tx => {
    tx.update(schema.dramas).set({ ownerGroupId: null }).where(eq(schema.dramas.ownerGroupId, id)).run()
    tx.update(schema.sysTask).set({ ownerGroupId: null }).where(eq(schema.sysTask.ownerGroupId, id)).run()
    tx.update(schema.apiCallLogs).set({ ownerGroupId: null }).where(eq(schema.apiCallLogs.ownerGroupId, id)).run()
    tx.update(schema.downmarketDramas).set({ ownerGroupId: null }).where(eq(schema.downmarketDramas.ownerGroupId, id)).run()
    tx.update(schema.novelProjects).set({ ownerGroupId: null }).where(eq(schema.novelProjects.ownerGroupId, id)).run()
    tx.update(schema.aiChats).set({ ownerGroupId: null }).where(eq(schema.aiChats.ownerGroupId, id)).run()
    tx.delete(schema.userGroups).where(eq(schema.userGroups.id, id)).run()
  })
  await store.clearDeletedGroup(id)
}

function listMembersOfGroup(groupId: string): string[] {
  return db.select({ username: schema.userGroupMembers.username })
    .from(schema.userGroupMembers)
    .where(eq(schema.userGroupMembers.groupId, groupId))
    .orderBy(asc(schema.userGroupMembers.username))
    .all()
    .map(r => r.username)
}

export function addMembersToGroup(groupId: string, usernames: string[]) {
  if (!groupExists(groupId)) throw new UserGroupServiceError('分组不存在', 404)
  const ts = now()
  db.transaction(tx => {
    for (const username of usernames) {
      tx.insert(schema.userGroupMembers).values({ groupId, username, createdAt: ts }).onConflictDoNothing().run()
    }
  })
  for (const username of usernames) touchSiteUser(username, true)
  return listMembersOfGroup(groupId)
}

export function removeMemberFromGroup(groupId: string, username: string) {
  if (!groupExists(groupId)) throw new UserGroupServiceError('分组不存在', 404)
  db.delete(schema.userGroupMembers)
    .where(and(eq(schema.userGroupMembers.groupId, groupId), eq(schema.userGroupMembers.username, username)))
    .run()
  return listMembersOfGroup(groupId)
}

export function setUserGroupMemberships(username: string, groupIds: string[]) {
  const uniqueGroupIds = [...new Set(groupIds)]
  for (const gid of uniqueGroupIds) {
    if (!groupExists(gid)) throw new UserGroupServiceError(`分组不存在：${gid}`, 400)
  }
  const ts = now()
  db.transaction(tx => {
    tx.delete(schema.userGroupMembers).where(eq(schema.userGroupMembers.username, username)).run()
    for (const groupId of uniqueGroupIds) {
      tx.insert(schema.userGroupMembers).values({ groupId, username, createdAt: ts }).onConflictDoNothing().run()
    }
  })
  touchSiteUser(username, true)
  return uniqueGroupIds
}

export async function assignResourcesToGroup(
  store: ScriptVideoStore,
  targetGroupId: string | null,
  items: { kind: AssignableResourceKind; id: string }[],
): Promise<number> {
  if (targetGroupId !== null && !groupExists(targetGroupId)) {
    throw new UserGroupServiceError('目标分组不存在', 400)
  }
  let updated = 0
  for (const item of items) {
    switch (item.kind) {
      case 'script_project': {
        if (await store.setProjectOwner(item.id, targetGroupId)) {
          updated++
          const linked = db.select({ id: schema.dramas.id }).from(schema.dramas)
            .where(eq(schema.dramas.scriptProjectId, item.id)).get()
          if (linked) {
            db.update(schema.dramas).set({ ownerGroupId: targetGroupId }).where(eq(schema.dramas.id, linked.id)).run()
            db.update(schema.sysTask).set({ ownerGroupId: targetGroupId }).where(eq(schema.sysTask.dramaId, linked.id)).run()
          }
        }
        break
      }
      case 'legacy_drama': {
        const dramaId = Number(item.id)
        if (Number.isInteger(dramaId) && dramaId > 0) {
          const res = db.update(schema.dramas).set({ ownerGroupId: targetGroupId }).where(eq(schema.dramas.id, dramaId)).run()
          if (res.changes > 0) {
            updated++
            db.update(schema.sysTask).set({ ownerGroupId: targetGroupId }).where(eq(schema.sysTask.dramaId, dramaId)).run()
          }
        }
        break
      }
      case 'novel_project': {
        const res = db.update(schema.novelProjects).set({ ownerGroupId: targetGroupId }).where(eq(schema.novelProjects.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'downmarket_drama': {
        const res = db.update(schema.downmarketDramas).set({ ownerGroupId: targetGroupId }).where(eq(schema.downmarketDramas.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'ai_chat': {
        const res = db.update(schema.aiChats).set({ ownerGroupId: targetGroupId }).where(eq(schema.aiChats.id, item.id)).run()
        if (res.changes > 0) updated++
        break
      }
      case 'storyboard_template': {
        if (await store.setTemplateOwner('storyboard_templates', item.id, targetGroupId)) updated++
        break
      }
      case 'combat_template': {
        if (await store.setTemplateOwner('combat_templates', item.id, targetGroupId)) updated++
        break
      }
      case 'asset_extraction_template': {
        if (await store.setTemplateOwner('asset_extraction_templates', item.id, targetGroupId)) updated++
        break
      }
    }
  }
  return updated
}
