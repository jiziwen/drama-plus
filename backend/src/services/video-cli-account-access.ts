import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { canAccessResource, type AccessContext, type ResourceOwner } from './user-access.js'
import { getAiConfigGroupIdsMap } from './ai-config-groups.js'
import type { listVideoCliAccounts } from './video-cli-accounts.js'

type VideoCliProvider = 'jimeng' | 'libtv'
type VideoCliAccount = ReturnType<typeof listVideoCliAccounts>[number]

const createdUnboundOwners = new Map<string, { ownerUsername: string | null; ownerGroupId: string | null }>()

function cacheKey(provider: VideoCliProvider, accountId: string) {
  return `${provider}:${accountId}`
}

export function rememberCreatedVideoCliAccountOwner(
  provider: VideoCliProvider,
  accountId: string,
  owner: { ownerUsername: string | null; ownerGroupId: string | null },
) {
  createdUnboundOwners.set(cacheKey(provider, accountId), owner)
}

export function forgetVideoCliAccountOwner(provider: VideoCliProvider, accountId: string) {
  createdUnboundOwners.delete(cacheKey(provider, accountId))
}

function boundConfigOwners(provider: VideoCliProvider): Map<string, ResourceOwner[]> {
  const groupMap = getAiConfigGroupIdsMap()
  const rows = db.select({
    id: schema.aiServiceConfigs.id,
    accountId: schema.aiServiceConfigs.videoCliAccountId,
    ownerUsername: schema.aiServiceConfigs.ownerUsername,
    ownerGroupId: schema.aiServiceConfigs.ownerGroupId,
  })
    .from(schema.aiServiceConfigs)
    .where(and(eq(schema.aiServiceConfigs.serviceType, 'video'), eq(schema.aiServiceConfigs.provider, provider)))
    .all()
  const map = new Map<string, ResourceOwner[]>()
  for (const row of rows) {
    const id = row.accountId || 'default'
    const list = map.get(id) ?? []
    const ownerGroupIds = groupMap.get(row.id) ?? (row.ownerGroupId ? [row.ownerGroupId] : [])
    list.push({ ownerUsername: row.ownerUsername ?? null, ownerGroupId: row.ownerGroupId ?? null, ownerGroupIds })
    map.set(id, list)
  }
  return map
}

export function canAccessVideoCliAccount(
  ctx: AccessContext,
  provider: VideoCliProvider,
  accountId?: string | null,
): boolean {
  if (!ctx.enforce || ctx.isAdmin) return true
  if (!ctx.username) return false
  const id = (accountId || 'default').trim() || 'default'
  const owners = boundConfigOwners(provider).get(id)
  if (owners?.length) {
    return owners.some(owner => canAccessResource(ctx, owner))
  }
  const created = createdUnboundOwners.get(cacheKey(provider, id))
  if (created) {
    return canAccessResource(ctx, created)
  }
  return false
}

export function filterAccessibleVideoCliAccounts(
  ctx: AccessContext,
  provider: VideoCliProvider,
  accounts: VideoCliAccount[],
): VideoCliAccount[] {
  if (!ctx.enforce || ctx.isAdmin) return accounts
  const bound = boundConfigOwners(provider)
  return accounts.filter(account => {
    const owners = bound.get(account.id)
    if (owners?.length) return owners.some(owner => canAccessResource(ctx, owner))
    const created = createdUnboundOwners.get(cacheKey(provider, account.id))
    return created ? canAccessResource(ctx, created) : false
  })
}
