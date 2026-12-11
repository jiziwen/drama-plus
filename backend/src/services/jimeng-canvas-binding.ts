import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { db, schema } from '../db/index.js'

export function findLegacyJimengCanvas(profileId: string, accountId: string): string | undefined {
  const tasks = schema.sysTask
  const param = (field: string) => sql<string | null>`case when json_valid(${tasks.params}) then json_extract(${tasks.params}, ${`$.jimeng.${field}`}) end`
  const project = param('projectId')
  const row = db.select({ project }).from(tasks).where(and(
    eq(tasks.type, 'video'),
    eq(tasks.provider, 'jimeng'),
    eq(sql<string>`coalesce(${param('profileId')}, 'default')`, profileId),
    eq(param('accountId'), accountId),
    isNotNull(project),
  )).orderBy(desc(tasks.id)).limit(1).get()
  return typeof row?.project === 'string' && /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/iu.test(row.project)
    ? row.project : undefined
}
