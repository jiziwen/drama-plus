import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import type { ScriptVideoStore } from './script-video-store.js'
import { groupExists } from './user-access.js'
import {
  hashSitePassword,
  isStaticCredentialUser,
  listStaticCredentialUsernames,
  revokeUserSessions,
} from './site-user-auth.js'
import {
  ASSIGNABLE_RESOURCE_KINDS,
  UserGroupServiceError,
  assignResourcesToGroup,
  collectAllAdminResources,
  isAdminAccount,
  listMembersOfGroup,
  reconcileUserGroupInvariants,
  releaseGroupResourcesToPool,
  releasePersonalResourcesToPool,
  setAiConfigSharedGroups,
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
  setAiConfigSharedGroups,
  type AdminResourceItem,
  type AssignableResourceKind,
}

export interface AdminUserSummary {
  username: string
  lastSeenAt: string
  groupIds: string[]
  disabled: boolean
  hasPassword: boolean
  source: 'managed' | 'static'
}

function assertAssignableUsernames(usernames: string[], extraAdminUsername?: string) {
  const adminUser = usernames.find(u => isAdminAccount(u, extraAdminUsername))
  if (adminUser) {
    throw new UserGroupServiceError(`管理员账号「${adminUser}」默认拥有全站权限，不参与分组`, 400)
  }
}

function ensureSiteUserRecord(username: string) {
  const clean = username.trim()
  if (!clean) return
  db.insert(schema.siteUsers)
    .values({ username: clean, createdAt: now(), lastSeenAt: '', disabled: false })
    .onConflictDoNothing()
    .run()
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
    const groupIds = res.ownerGroupIds?.length
      ? res.ownerGroupIds
      : res.ownerGroupId ? [res.ownerGroupId] : []
    if (groupIds.length) {
      for (const gid of groupIds) {
        resourceCountByGroup.set(gid, (resourceCountByGroup.get(gid) ?? 0) + 1)
      }
    } else {
      ungroupedResourceCount++
    }
  }

  const staticUsers = new Set(listStaticCredentialUsernames())
  const userMap = new Map<string, AdminUserSummary>()
  for (const u of knownUsers) {
    if (isAdminAccount(u.username, extraAdminUsername)) continue
    userMap.set(u.username, {
      username: u.username,
      lastSeenAt: u.lastSeenAt,
      groupIds: groupsByUser.get(u.username) ?? [],
      disabled: Boolean(u.disabled),
      hasPassword: Boolean(u.passwordHash),
      source: staticUsers.has(u.username) ? 'static' : 'managed',
    })
  }
  for (const username of staticUsers) {
    if (isAdminAccount(username, extraAdminUsername) || userMap.has(username)) continue
    userMap.set(username, {
      username,
      lastSeenAt: '',
      groupIds: groupsByUser.get(username) ?? [],
      disabled: false,
      hasPassword: false,
      source: 'static',
    })
  }
  for (const s of db.select({ username: schema.siteSessions.username }).from(schema.siteSessions).all()) {
    if (isAdminAccount(s.username, extraAdminUsername) || userMap.has(s.username)) continue
    userMap.set(s.username, {
      username: s.username,
      lastSeenAt: '',
      groupIds: groupsByUser.get(s.username) ?? [],
      disabled: false,
      hasPassword: false,
      source: staticUsers.has(s.username) ? 'static' : 'managed',
    })
  }
  for (const [username, groupIds] of groupsByUser.entries()) {
    if (isAdminAccount(username, extraAdminUsername) || userMap.has(username)) continue
    userMap.set(username, {
      username,
      lastSeenAt: '',
      groupIds,
      disabled: false,
      hasPassword: false,
      source: staticUsers.has(username) ? 'static' : 'managed',
    })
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
  for (const username of usernames) ensureSiteUserRecord(username)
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
  ensureSiteUserRecord(username)
  const removedGroupIds = previousGroupIds.filter(gid => !uniqueGroupIds.includes(gid))
  const emptiedGroupIds = removedGroupIds.filter(gid => listMembersOfGroup(gid).length === 0)
  const releasedResourceCount = emptiedGroupIds.length ? await releaseGroupResourcesToPool(store, emptiedGroupIds) : 0
  return { groupIds: uniqueGroupIds, releasedResourceCount }
}

export async function createSiteUserAccount(
  input: { username: string; password: string; groupIds: string[] },
  extraAdminUsername?: string,
): Promise<AdminUserSummary> {
  const username = input.username.trim()
  assertAssignableUsernames([username], extraAdminUsername)
  const uniqueGroupIds = [...new Set(input.groupIds)]
  for (const gid of uniqueGroupIds) {
    if (!groupExists(gid)) throw new UserGroupServiceError(`分组不存在：${gid}`, 400)
  }
  const existing = db.select({ username: schema.siteUsers.username }).from(schema.siteUsers)
    .where(eq(schema.siteUsers.username, username)).get()
  if (existing || isStaticCredentialUser(username)) {
    throw new UserGroupServiceError('该用户名已存在，如需修改密码请直接在下方用户列表点击「改密」', 409)
  }
  const passwordHash = await hashSitePassword(input.password)
  const ts = now()
  db.transaction(tx => {
    tx.insert(schema.siteUsers).values({
      username,
      passwordHash,
      disabled: false,
      createdAt: ts,
      lastSeenAt: '',
    }).run()
    for (const groupId of uniqueGroupIds) {
      tx.insert(schema.userGroupMembers).values({ groupId, username, createdAt: ts }).onConflictDoNothing().run()
    }
  })
  return { username, lastSeenAt: '', groupIds: uniqueGroupIds, disabled: false, hasPassword: true, source: 'managed' }
}

export async function resetSiteUserPassword(username: string, password: string, extraAdminUsername?: string) {
  const clean = username.trim()
  assertAssignableUsernames([clean], extraAdminUsername)
  const passwordHash = await hashSitePassword(password)
  const ts = now()
  db.insert(schema.siteUsers)
    .values({ username: clean, passwordHash, disabled: false, createdAt: ts, lastSeenAt: '' })
    .onConflictDoUpdate({
      target: schema.siteUsers.username,
      set: { passwordHash },
    })
    .run()
  revokeUserSessions(clean)
  return { username: clean }
}

export function setSiteUserDisabled(username: string, disabled: boolean, extraAdminUsername?: string) {
  const clean = username.trim()
  assertAssignableUsernames([clean], extraAdminUsername)
  const ts = now()
  db.insert(schema.siteUsers)
    .values({ username: clean, disabled, createdAt: ts, lastSeenAt: '' })
    .onConflictDoUpdate({
      target: schema.siteUsers.username,
      set: { disabled },
    })
    .run()
  if (disabled) revokeUserSessions(clean)
  return { username: clean, disabled }
}

export async function deleteSiteUserAccount(store: ScriptVideoStore, username: string, extraAdminUsername?: string) {
  const clean = username.trim()
  assertAssignableUsernames([clean], extraAdminUsername)
  if (isStaticCredentialUser(clean)) {
    throw new UserGroupServiceError('该账号来自外部静态配置，无法直接删除；请使用「停用」阻止其登录', 400)
  }
  const existing = db.select({ username: schema.siteUsers.username }).from(schema.siteUsers)
    .where(eq(schema.siteUsers.username, clean)).get()
  const previousGroupIds = db.select({ groupId: schema.userGroupMembers.groupId })
    .from(schema.userGroupMembers)
    .where(eq(schema.userGroupMembers.username, clean))
    .all()
    .map(r => r.groupId)
  if (!existing && !previousGroupIds.length) {
    throw new UserGroupServiceError('用户不存在', 404)
  }
  db.transaction(tx => {
    tx.delete(schema.userGroupMembers).where(eq(schema.userGroupMembers.username, clean)).run()
    tx.delete(schema.siteSessions).where(eq(schema.siteSessions.username, clean)).run()
    tx.delete(schema.siteUsers).where(eq(schema.siteUsers.username, clean)).run()
  })
  const emptiedGroupIds = previousGroupIds.filter(gid => listMembersOfGroup(gid).length === 0)
  let releasedResourceCount = emptiedGroupIds.length ? await releaseGroupResourcesToPool(store, emptiedGroupIds) : 0
  releasedResourceCount += await releasePersonalResourcesToPool(store, clean)
  return { username: clean, releasedResourceCount }
}
