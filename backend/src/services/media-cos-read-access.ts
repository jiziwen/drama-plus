import { z } from 'zod'
import { canAccessResource, resolveAccessContext, type ResourceOwner } from './user-access.js'
import { isSafeMediaPath } from './media-object-key.js'
import type { MediaReadAccess } from './media-cos-read.js'

const grant = z.strictObject({
  path: z.string().refine(isSafeMediaPath),
  projectId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  signed: z.boolean().optional(),
})

type ProjectLookup = (projectId: string) => Promise<(ResourceOwner & { revision: number }) | null>

/** 试点仅放行人工核对过的文件与项目版本。后续由逐对象的有效引用索引提供相同授权判断。 */
export function createCosReadAccess(project: ProjectLookup, raw = process.env.MEDIA_COS_READ_ALLOWLIST): MediaReadAccess {
  const grants = new Map<string, z.infer<typeof grant>[]>()
  if (raw) {
    try {
      for (const item of z.array(grant).parse(JSON.parse(raw))) {
        const entries = grants.get(item.path) ?? []
        entries.push(item)
        grants.set(item.path, entries)
      }
    } catch { return async () => false }
  }
  return async (c, stable, mode) => {
    const entries = grants.get(stable)
    if (!entries) return false
    const actor = mode === 'site' ? resolveAccessContext(c) : undefined
    if (actor && (!actor.enforce || !actor.username)) return false
    for (const entry of entries) {
      if (mode === 'signed' && !entry.signed) continue
      const current = await project(entry.projectId)
      // 修改、移除素材或删除整个项目后，旧清单不能继续授权。
      if (!current || current.revision !== entry.revision) continue
      if (!actor || canAccessResource(actor, current)) return true
    }
    return false
  }
}
