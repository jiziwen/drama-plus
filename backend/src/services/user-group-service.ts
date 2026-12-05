import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import type { ScriptVideoStore } from './script-video-store.js'
import { groupExists, touchSiteUser } from './user-access.js'
import {
  ASSIGNABLE_RESOURCE_KINDS,
  UserGroupServiceError,
  assignResourcesToGroup,
  collectAllAdminResources,
  isAdminAccount,
  listMembersOfGroup,
  reconcileUserGroupInvariants,
  releaseGroupResourcesToPool,
  type AdminResourceItem,
  type AssignableResourceKind,
} from './user-group-resources.js'

export {
  ASSIGNABLE_RESOURCE_KINDS,
  UserGroupServiceError,
  assignResourcesToGroup,
  collectAllAdminResources,
  reconcileUserGroupInvariants,
  releaseGroupResourcesToPool,
  type AdminResourceItem,
  type AssignableResourceKind,
}

function assertAssignableUsernames(usernames: string[], extraAdminUsername?: string) {
  const adminUser = usernames.find(u => isAdminAccount(u, extraAdminUsername))
  if (adminUser) {
    throw new UserGroupServiceError(`管理员账号「${adminUser}」默认拥有全站权限，不参与分组`, 400)
  }
}

export async function getUserGroupAdminOverview(store: ScriptVideoStore, extraAdminUsername?: string) {
  await reconcileUserGroupInvariants(store, extraAdminUsername)
  const groups = db.select().from(schema.userGroups).orderBy(asc(schema.userGroups.name), asc(schema.userGroups.id)).all()
  const memberRows = db.select().from(schema.userGroupMembers).orderBy(asc(schema.userGroupMembers.username)).all()
  const knownUsers = db.select().from(schema.siteUsers).orderBy(desc(schema.siteUsers.lastSeenAt), asc(schema.siteUsers.username)).all()
  const resources = await collectAllAdminResources(store, { skipReconcile: true })

  const membersByGroup = new Map<string, string[]>()
  const groupsByUser = new Map<string, string[]>()
  for (const row of memberRows) {
    if (isAdminAccount(row.username, extraAdminUsername)) continue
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
    if (isAdminAccount(u.username, extraAdminUsername)) continue
    userMap.set(u.username, { username: u.username, lastSeenAt: u.lastSeenAt, groupIds: groupsByUser.get(u.username) ?? [] })
  }
  for (const s of db.select({ username: schema.siteSessions.username }).from(schema.siteSessions).all()) {
    if (isAdminAccount(s.username, extraAdminUsername)) continue
    if (!userMap.has(s.username)) {
      userMap.set(s.username, { username: s.username, lastSeenAt: '', groupIds: groupsByUser.get(s.username) ?? [] })
    }
  }
  for (const [username, groupIds] of groupsByUser.entries()) {
    if (isAdminAccount(username, extraAdminUsername)) continue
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
  await releaseGroupResourcesToPool(store, [id])
  db.delete(schema.userGroups).where(eq(schema.userGroups.id, id)).run()
}

export function addMembersToGroup(groupId: string, usernames: string[], extraAdminUsername?: string) {
  if (!groupExists(groupId)) throw new UserGroupServiceError('分组不存在', 404)
  assertAssignableUsernames(usernames, extraAdminUsername)
  const ts = now()
  db.transaction(tx => {
    for (const username of usernames) {
      tx.insert(schema.userGroupMembers).values({ groupId, username, createdAt: ts }).onConflictDoNothing().run()
    }
  })
  for (const username of usernames) touchSiteUser(username, true)
  return listMembersOfGroup(groupId)
}

export async function removeMemberFromGroup(store: ScriptVideoStore, groupId: string, username: string) {
  if (!groupExists(groupId)) throw new UserGroupServiceError('分组不存在', 404)
  db.delete(schema.userGroupMembers)
    .where(and(eq(schema.userGroupMembers.groupId, groupId), eq(schema.userGroupMembers.username, username)))
    .run()
  const members = listMembersOfGroup(groupId)
  const releasedResourceCount = members.length === 0 ? await releaseGroupResourcesToPool(store, [groupId]) : 0
  return { members, releasedResourceCount }
}

export async function setUserGroupMemberships(
  store: ScriptVideoStore,
  username: string,
  groupIds: string[],
  extraAdminUsername?: string,
) {
  assertAssignableUsernames([username], extraAdminUsername)
  const uniqueGroupIds = [...new Set(groupIds)]
  for (const gid of uniqueGroupIds) {
    if (!groupExists(gid)) throw new UserGroupServiceError(`分组不存在：${gid}`, 400)
  }
  const previousGroupIds = db.select({ groupId: schema.userGroupMembers.groupId })
    .from(schema.userGroupMembers)
    .where(eq(schema.userGroupMembers.username, username))
    .all()
    .map(r => r.groupId)
  const ts = now()
  db.transaction(tx => {
    tx.delete(schema.userGroupMembers).where(eq(schema.userGroupMembers.username, username)).run()
    for (const groupId of uniqueGroupIds) {
      tx.insert(schema.userGroupMembers).values({ groupId, username, createdAt: ts }).onConflictDoNothing().run()
    }
  })
  touchSiteUser(username, true)
  const removedGroupIds = previousGroupIds.filter(gid => !uniqueGroupIds.includes(gid))
  const emptiedGroupIds = removedGroupIds.filter(gid => listMembersOfGroup(gid).length === 0)
  const releasedResourceCount = emptiedGroupIds.length ? await releaseGroupResourcesToPool(store, emptiedGroupIds) : 0
  return { groupIds: uniqueGroupIds, releasedResourceCount }
}
