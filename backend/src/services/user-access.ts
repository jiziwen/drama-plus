import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context, MiddlewareHandler } from 'hono'
import { asc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import {
  hasLoopbackAccess,
  hasPrivateGatewayAccess,
  hasVerifiedPrivateProxySecret,
  isReleaseNotesAdministrator,
  isSiteAdministratorUsername,
  localSiteCredentials,
  trustedGatewayUser,
} from '../utils/private-access.js'
import { withApiCallContext } from './api-call-log.js'
import { verifyBridgeTokenFromRequest } from './bridge-token-auth.js'

export const ACTIVE_GROUP_HEADER = 'X-Drama-Active-Group'
export const UNGROUPED_FILTER = 'ungrouped'

export interface AccessGroup {
  id: string
  name: string
  memberCount?: number
}

export interface ResourceOwner {
  ownerUsername?: string | null
  ownerGroupId?: string | null
  ownerGroupIds?: readonly string[] | null
}

export interface AccessContext {
  /** Whether multi-user isolation is enforced (true under private gateway or local site login). */
  enforce: boolean
  username: string
  isAdmin: boolean
  /** True when the HTTP request originated directly from loopback (localhost / 127.0.0.1 / ::1). */
  isLoopback?: boolean
  isPrivateGateway?: boolean
  groups: AccessGroup[]
  groupIds: Set<string>
  /**
   * Optional view/create filter from X-Drama-Active-Group header:
   * - undefined: all accessible resources
   * - 'ungrouped': only ungrouped resources (ownerGroupId IS NULL)
   * - '<groupId>': only resources belonging to that group
   */
  activeGroupHeader?: string
}

export class AccessControlError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 404 = 403,
    readonly code = 'FORBIDDEN',
  ) {
    super(message)
  }
}

const SITE_USER_TOUCH_INTERVAL_MS = 5 * 60 * 1000
const lastTouchedUsers = new Map<string, number>()
const accessContextStorage = new AsyncLocalStorage<AccessContext>()

export function runWithAccessContext<T>(ctx: AccessContext, fn: () => T): T {
  return accessContextStorage.run(ctx, fn)
}

export function getCurrentAccessContext(): AccessContext | undefined {
  return accessContextStorage.getStore()
}

export function touchSiteUser(username: string, force = false) {
  const clean = username.trim()
  if (!clean) return
  const nowMs = Date.now()
  if (!force) {
    const prev = lastTouchedUsers.get(clean)
    if (prev !== undefined && nowMs - prev < SITE_USER_TOUCH_INTERVAL_MS) return
  }
  const iso = new Date(nowMs).toISOString()
  try {
    db.insert(schema.siteUsers)
      .values({ username: clean, createdAt: iso, lastSeenAt: iso })
      .onConflictDoUpdate({
        target: schema.siteUsers.username,
        set: { lastSeenAt: iso },
      })
      .run()
    lastTouchedUsers.set(clean, nowMs)
  } catch {
    // Never fail a user request if touch-tracking hits transient contention.
  }
}

export function resetSiteUserTouchCache() {
  lastTouchedUsers.clear()
}

export function listUserGroups(username: string): AccessGroup[] {
  const clean = username.trim()
  if (!clean || isSiteAdministratorUsername(clean)) return []
  return db
    .select({ id: schema.userGroups.id, name: schema.userGroups.name })
    .from(schema.userGroupMembers)
    .innerJoin(schema.userGroups, eq(schema.userGroups.id, schema.userGroupMembers.groupId))
    .where(eq(schema.userGroupMembers.username, clean))
    .orderBy(asc(schema.userGroups.name), asc(schema.userGroups.id))
    .all()
}

export function listAllGroups(): AccessGroup[] {
  const groups = db
    .select({ id: schema.userGroups.id, name: schema.userGroups.name })
    .from(schema.userGroups)
    .orderBy(asc(schema.userGroups.name), asc(schema.userGroups.id))
    .all()
  const memberRows = db
    .select({ groupId: schema.userGroupMembers.groupId })
    .from(schema.userGroupMembers)
    .all()
  const counts = new Map<string, number>()
  for (const row of memberRows) counts.set(row.groupId, (counts.get(row.groupId) ?? 0) + 1)
  return groups.map(g => ({ ...g, memberCount: counts.get(g.id) ?? 0 }))
}

export function groupExists(groupId: string): boolean {
  return !!db
    .select({ id: schema.userGroups.id })
    .from(schema.userGroups)
    .where(eq(schema.userGroups.id, groupId))
    .get()
}

export function groupHasMembers(groupId: string): boolean {
  return !!db
    .select({ groupId: schema.userGroupMembers.groupId })
    .from(schema.userGroupMembers)
    .where(eq(schema.userGroupMembers.groupId, groupId))
    .get()
}

function normalizeActiveGroupHeader(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed === 'all') return undefined
  return trimmed
}

export function resolveAccessContext(c: Context): AccessContext {
  const explicitGroupHeader = normalizeActiveGroupHeader(c.req.header(ACTIVE_GROUP_HEADER))
  const isLoopback = hasLoopbackAccess(c)
  const bridge = c.get('bridgeIdentity') ?? verifyBridgeTokenFromRequest(c)
  if (bridge && !bridge.bootstrapOnly) {
    const activeGroupHeader = explicitGroupHeader ?? normalizeActiveGroupHeader(bridge.defaultGroupId ?? undefined)
    if (!bridge.username) {
      return {
        enforce: false,
        username: '',
        isAdmin: true,
        isLoopback,
        groups: [],
        groupIds: new Set(),
        activeGroupHeader,
      }
    }
    touchSiteUser(bridge.username)
    const groups = bridge.administrator ? [] : listUserGroups(bridge.username)
    return {
      enforce: true,
      username: bridge.username,
      isAdmin: bridge.administrator,
      isLoopback,
      ...(hasVerifiedPrivateProxySecret(c) ? { isPrivateGateway: true } : {}),
      groups,
      groupIds: new Set(groups.map(g => g.id)),
      activeGroupHeader,
    }
  }

  const activeGroupHeader = explicitGroupHeader
  const localIdentity = c.get('localSiteIdentity')
  if (localIdentity) {
    touchSiteUser(localIdentity.username)
    const groups = localIdentity.administrator ? [] : listUserGroups(localIdentity.username)
    return {
      enforce: true,
      username: localIdentity.username,
      isAdmin: localIdentity.administrator,
      isLoopback,
      groups,
      groupIds: new Set(groups.map(g => g.id)),
      activeGroupHeader,
    }
  }

  const localCreds = localSiteCredentials()
  if (localCreds) {
    return {
      enforce: true,
      username: '',
      isAdmin: false,
      isLoopback,
      groups: [],
      groupIds: new Set(),
      activeGroupHeader,
    }
  }

  if (hasPrivateGatewayAccess(c)) {
    const username = trustedGatewayUser(c)
    if (username) touchSiteUser(username)
    const isAdmin = isReleaseNotesAdministrator(username)
    const groups = !isAdmin && username ? listUserGroups(username) : []
    return {
      enforce: true,
      username,
      isAdmin,
      isLoopback: false,
      isPrivateGateway: true,
      groups,
      groupIds: new Set(groups.map(g => g.id)),
      activeGroupHeader,
    }
  }

  // Local development (without site login) or desktop standalone mode: single-user full access.
  return {
    enforce: false,
    username: '',
    isAdmin: true,
    isLoopback,
    groups: [],
    groupIds: new Set(),
    activeGroupHeader,
  }
}

export function assertSiteAdmin(c: Context): AccessContext {
  const ctx = resolveAccessContext(c)
  if (!ctx.isAdmin) {
    throw new AccessControlError('仅站点管理员可管理用户分组', 403, 'ADMIN_REQUIRED')
  }
  return ctx
}

function resourceGroupIds(owner: ResourceOwner): string[] {
  const list: string[] = []
  if (owner.ownerGroupIds) {
    for (const gid of owner.ownerGroupIds) {
      if (gid && !list.includes(gid)) list.push(gid)
    }
  }
  if (owner.ownerGroupId && !list.includes(owner.ownerGroupId)) {
    list.unshift(owner.ownerGroupId)
  }
  return list
}

/**
 * Core authorization predicate for reading or mutating a resource:
 * - Unenforced local/desktop mode or administrator -> always allowed.
 * - Grouped resource -> allowed for any member of any of its groups.
 * - Ungrouped resource (no owner groups) -> allowed only for its creator (legacy rows with null ownerUsername are admin-only).
 */
export function canAccessResource(ctx: AccessContext, owner: ResourceOwner): boolean {
  if (!ctx.enforce || ctx.isAdmin) return true
  if (!ctx.username) return false
  const groupIds = resourceGroupIds(owner)
  if (groupIds.length) {
    return groupIds.some(gid => ctx.groupIds.has(gid))
  }
  return Boolean(owner.ownerUsername && owner.ownerUsername === ctx.username)
}

/**
 * Whether the caller may mutate/delete a potentially multi-group shared AI config.
 * Cross-group configs shared with groups the caller does not belong to are admin-managed.
 */
export function canManageSharedAiConfig(ctx: AccessContext, owner: ResourceOwner): boolean {
  if (!ctx.enforce || ctx.isAdmin) return true
  if (!canAccessResource(ctx, owner)) return false
  const groupIds = resourceGroupIds(owner)
  if (groupIds.length > 1) {
    return groupIds.every(gid => ctx.groupIds.has(gid))
  }
  return true
}

/**
 * Optional view filter for list endpoints based on X-Drama-Active-Group header.
 * Never expands permissions beyond canAccessResource.
 */
export function matchesActiveGroupFilter(ctx: AccessContext, owner: ResourceOwner): boolean {
  const filter = ctx.activeGroupHeader
  if (!filter) return true
  const groupIds = resourceGroupIds(owner)
  if (filter === UNGROUPED_FILTER) {
    return groupIds.length === 0
  }
  if (!ctx.isAdmin && !ctx.groupIds.has(filter)) {
    return false
  }
  return groupIds.includes(filter)
}

export function canListResource(ctx: AccessContext, owner: ResourceOwner): boolean {
  return canAccessResource(ctx, owner) && matchesActiveGroupFilter(ctx, owner)
}

/**
 * Determines ownerUsername and ownerGroupId for newly created resources.
 * - explicitGroupId (from request body) takes precedence over X-Drama-Active-Group header.
 * - In multi-group mode:
 *   - Non-admin users may pick any group they belong to; if unspecified, defaults to their first group (or ungrouped if in no groups).
 *   - Picking a group the user does not belong to throws 403.
 *   - Admins may pick any existing group or null (ungrouped).
 */
export function resolveCreateOwner(
  ctx: AccessContext,
  explicitGroupId?: string | null,
): { ownerUsername: string | null; ownerGroupId: string | null } {
  const ownerUsername = ctx.username || null
  let requested: string | null | undefined = explicitGroupId
  if (requested === undefined && ctx.activeGroupHeader !== undefined) {
    requested = ctx.activeGroupHeader === UNGROUPED_FILTER ? null : ctx.activeGroupHeader
  }

  if (requested !== undefined) {
    if (requested === null || requested === '') {
      return { ownerUsername, ownerGroupId: null }
    }
    if (!groupExists(requested)) {
      throw new AccessControlError('所选分组不存在', 400, 'GROUP_NOT_FOUND')
    }
    if (!ctx.isAdmin && ctx.enforce && !ctx.groupIds.has(requested)) {
      throw new AccessControlError('你不在所选分组中，无法在该分组创建内容', 403, 'GROUP_FORBIDDEN')
    }
    if (ctx.isAdmin && !groupHasMembers(requested)) {
      if (explicitGroupId !== undefined) {
        throw new AccessControlError('所选分组当前暂无成员，请先添加成员后再创建内容', 400, 'GROUP_EMPTY')
      }
      return { ownerUsername, ownerGroupId: null }
    }
    return { ownerUsername, ownerGroupId: requested }
  }

  if (!ctx.enforce) {
    return { ownerUsername: null, ownerGroupId: null }
  }
  if (ctx.isAdmin) {
    // Admin without an explicit/active group creates ungrouped items by default.
    return { ownerUsername, ownerGroupId: null }
  }
  if (!ctx.username) {
    throw new AccessControlError('请先登录后再创建内容', 401, 'UNAUTHORIZED')
  }
  return {
    ownerUsername,
    ownerGroupId: ctx.groups[0]?.id ?? null,
  }
}

/**
 * Resolves the effective owner metadata for outbound API call logs & background tasks
 * created during this request.
 */
export function resolveRequestCallOwner(ctx: AccessContext): { ownerUsername: string | null; ownerGroupId: string | null } {
  if (!ctx.enforce) return { ownerUsername: null, ownerGroupId: null }
  const ownerUsername = ctx.username || null
  if (ctx.activeGroupHeader && ctx.activeGroupHeader !== UNGROUPED_FILTER) {
    if (ctx.isAdmin ? groupHasMembers(ctx.activeGroupHeader) : ctx.groupIds.has(ctx.activeGroupHeader)) {
      return { ownerUsername, ownerGroupId: ctx.activeGroupHeader }
    }
  }
  return {
    ownerUsername,
    ownerGroupId: ctx.groups[0]?.id ?? null,
  }
}

export const attachRequestOwnerContext: MiddlewareHandler = async (c, next) => {
  const ctx = resolveAccessContext(c)
  const owner = resolveRequestCallOwner(ctx)
  return runWithAccessContext(ctx, () => withApiCallContext(owner, () => next()))
}

export function respondAccessError(c: Context, error: unknown) {
  if (error instanceof AccessControlError) {
    return c.json({ code: error.status, message: error.message, errorCode: error.code }, error.status)
  }
  return null
}
