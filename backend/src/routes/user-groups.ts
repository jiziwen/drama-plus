import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { badRequest, created, success } from '../utils/response.js'
import { getDefaultScriptVideoStore, type ScriptVideoStore } from '../services/script-video-store.js'
import { assertSiteAdmin, listAllGroups, resolveAccessContext, respondAccessError } from '../services/user-access.js'
import {
  ASSIGNABLE_RESOURCE_KINDS,
  UserGroupServiceError,
  addMembersToGroup,
  assignResourcesToGroup,
  collectAllAdminResources,
  createSiteUserAccount,
  createUserGroupRecord,
  deleteSiteUserAccount,
  deleteUserGroupRecord,
  getUserGroupAdminOverview,
  reconcileUserGroupInvariants,
  removeMemberFromGroup,
  resetSiteUserPassword,
  setAiConfigSharedGroups,
  setSiteUserDisabled,
  setUserGroupMemberships,
  updateUserGroupRecord,
  type AdminResourceItem,
  type AssignableResourceKind,
} from '../services/user-group-service.js'

export type { AdminResourceItem, AssignableResourceKind }

const usernamePattern = /^[a-zA-Z0-9_.@-]{1,128}$/u

const groupBodySchema = z.object({
  name: z.string().trim().min(1, '分组名称必填').max(80, '分组名称不能超过 80 字'),
  description: z.string().trim().max(300, '分组简介不能超过 300 字').optional().default(''),
})

const addMembersSchema = z.object({
  username: z.string().trim().regex(usernamePattern, '用户名格式无效').optional(),
  usernames: z.array(z.string().trim().regex(usernamePattern, '用户名格式无效')).max(100).optional(),
})

const setUserGroupsSchema = z.object({
  groupIds: z.array(z.string().trim().min(1)).max(100),
})

const passwordSchema = z.string().min(6, '密码长度至少 6 位').max(128, '密码长度不能超过 128 位')

const createUserSchema = z.object({
  username: z.string().trim().regex(usernamePattern, '用户名仅支持字母、数字及 ._@-'),
  password: passwordSchema,
  groupIds: z.array(z.string().trim().min(1)).max(100).optional().default([]),
})

const resetPasswordSchema = z.object({
  password: passwordSchema,
})

const userStatusSchema = z.object({
  disabled: z.boolean(),
})

const assignSchema = z.object({
  targetGroupId: z.string().trim().min(1).nullable(),
  mode: z.enum(['replace', 'add']).optional().default('replace'),
  items: z.array(z.object({
    kind: z.enum(ASSIGNABLE_RESOURCE_KINDS),
    id: z.string().trim().min(1),
  })).min(1).max(200),
})

const aiConfigGroupsSchema = z.object({
  groupIds: z.array(z.string().trim().min(1)).max(100),
})

function handleServiceError(c: Context, error: unknown) {
  if (error instanceof UserGroupServiceError) {
    return c.json({ code: error.status, message: error.message }, error.status)
  }
  throw error
}

export function createUserGroupRoutes(store: ScriptVideoStore = getDefaultScriptVideoStore()) {
  const app = new Hono()
  let initialReconciled = false

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })

  // Current user's group context (for global header switcher and create forms).
  app.get('/mine', async c => {
    const ctx = resolveAccessContext(c)
    if (ctx.isAdmin && !initialReconciled) {
      initialReconciled = true
      await reconcileUserGroupInvariants(store, ctx.username)
    }
    return success(c, {
      enforce: ctx.enforce,
      username: ctx.username,
      administrator: ctx.isAdmin,
      groups: ctx.isAdmin ? [] : ctx.groups,
      allGroups: ctx.isAdmin ? listAllGroups() : ctx.groups,
    })
  })

  // Everything under /admin/* requires site administrator.
  app.use('/admin/*', async (c, next) => {
    try {
      assertSiteAdmin(c)
      return await next()
    } catch (error) {
      const handled = respondAccessError(c, error)
      if (handled) return handled
      throw error
    }
  })

  app.get('/admin/overview', async c => {
    const adminCtx = resolveAccessContext(c)
    return success(c, await getUserGroupAdminOverview(store, adminCtx.username))
  })

  app.post('/admin/groups', async c => {
    const parsed = groupBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '请填写有效的分组名称')
    try {
      return created(c, createUserGroupRecord(parsed.data))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.put('/admin/groups/:id', async c => {
    const parsed = groupBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '请填写有效的分组名称')
    try {
      return success(c, updateUserGroupRecord(c.req.param('id'), parsed.data))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.delete('/admin/groups/:id', async c => {
    const id = c.req.param('id')
    try {
      await deleteUserGroupRecord(store, id)
      return success(c, { id })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.post('/admin/groups/:id/members', async c => {
    const groupId = c.req.param('id')
    const parsed = addMembersSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '请提供有效的用户名')
    const list = [...new Set([
      ...(parsed.data.username ? [parsed.data.username] : []),
      ...(parsed.data.usernames ?? []),
    ])]
    if (!list.length) return badRequest(c, '请至少提供一个用户名')
    const adminCtx = resolveAccessContext(c)
    try {
      return success(c, { groupId, members: addMembersToGroup(groupId, list, adminCtx.username) })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.delete('/admin/groups/:id/members/:username', async c => {
    const groupId = c.req.param('id')
    const username = decodeURIComponent(c.req.param('username'))
    try {
      const result = await removeMemberFromGroup(store, groupId, username)
      return success(c, { groupId, ...result })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.put('/admin/users/:username/groups', async c => {
    const username = decodeURIComponent(c.req.param('username')).trim()
    if (!usernamePattern.test(username)) return badRequest(c, '用户名格式无效')
    const parsed = setUserGroupsSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '分组参数无效')
    const adminCtx = resolveAccessContext(c)
    try {
      const result = await setUserGroupMemberships(store, username, parsed.data.groupIds, adminCtx.username)
      return success(c, { username, ...result })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.post('/admin/users', async c => {
    const parsed = createUserSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '请填写有效的用户名和密码')
    const adminCtx = resolveAccessContext(c)
    try {
      return created(c, await createSiteUserAccount(parsed.data, adminCtx.username))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.put('/admin/users/:username/password', async c => {
    const username = decodeURIComponent(c.req.param('username')).trim()
    if (!usernamePattern.test(username)) return badRequest(c, '用户名格式无效')
    const parsed = resetPasswordSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, parsed.error.issues[0]?.message || '密码长度至少 6 位')
    const adminCtx = resolveAccessContext(c)
    try {
      return success(c, await resetSiteUserPassword(username, parsed.data.password, adminCtx.username))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.patch('/admin/users/:username/status', async c => {
    const username = decodeURIComponent(c.req.param('username')).trim()
    if (!usernamePattern.test(username)) return badRequest(c, '用户名格式无效')
    const parsed = userStatusSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '状态参数无效')
    const adminCtx = resolveAccessContext(c)
    try {
      return success(c, setSiteUserDisabled(username, parsed.data.disabled, adminCtx.username))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.delete('/admin/users/:username', async c => {
    const username = decodeURIComponent(c.req.param('username')).trim()
    if (!usernamePattern.test(username)) return badRequest(c, '用户名格式无效')
    const adminCtx = resolveAccessContext(c)
    try {
      return success(c, await deleteSiteUserAccount(store, username, adminCtx.username))
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.get('/admin/resources', async c => {
    const groupFilter = c.req.query('group')?.trim() || 'all'
    const kindFilter = c.req.query('kind')?.trim() || 'all'
    const adminCtx = resolveAccessContext(c)
    const all = await collectAllAdminResources(store, { extraAdminUsername: adminCtx.username })
    const filtered = all.filter(item => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      if (groupFilter === 'all') return true
      const groupIds = item.ownerGroupIds?.length
        ? item.ownerGroupIds
        : item.ownerGroupId ? [item.ownerGroupId] : []
      if (groupFilter === 'ungrouped') return groupIds.length === 0
      return groupIds.includes(groupFilter)
    })
    return success(c, filtered)
  })

  app.post('/admin/assign', async c => {
    const parsed = assignSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '请选择需要调整分组的资源')
    try {
      const updated = await assignResourcesToGroup(store, parsed.data.targetGroupId, parsed.data.items, parsed.data.mode)
      return success(c, { updated, targetGroupId: parsed.data.targetGroupId, mode: parsed.data.mode })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  app.put('/admin/ai-configs/:id/groups', async c => {
    const configId = Number(c.req.param('id'))
    const parsed = aiConfigGroupsSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return badRequest(c, '共享分组参数无效')
    try {
      const groupIds = setAiConfigSharedGroups(configId, parsed.data.groupIds)
      return success(c, { id: configId, groupIds })
    } catch (error) {
      return handleServiceError(c, error)
    }
  })

  return app
}

export default createUserGroupRoutes()
