import { and, count, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { isUpdreamProjectId } from './updream-project-settings.js'

export const UPDREAM_PROJECT_SUBMISSION_LIMIT = 200
export type UpdreamProjectTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

const tasks = schema.sysTask
const settings = schema.appSettings
const updreamVideo = and(eq(tasks.type, 'video'), eq(tasks.provider, 'updream'))
// Old task rows may have no params, or malformed JSON. They cannot establish a project or submission.
const savedProject = sql<string | null>`case when json_valid(${tasks.params}) then json_extract(${tasks.params}, '$.updreamProject') end`
const savedIdempotencyKey = sql<string | null>`nullif(case when json_valid(${tasks.params}) then json_extract(${tasks.params}, '$.updreamIdempotencyKey') end, '')`

function submissionKey(projectId: string) {
  if (!isUpdreamProjectId(projectId)) throw new Error('Updream 项目 ID 无效')
  return `updream.project-submissions.${projectId}`
}

function storeCount(tx: UpdreamProjectTransaction, key: string, count: number, updatedAt: string) {
  const value = String(count)
  tx.insert(settings).values({ key, value, updatedAt })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } }).run()
}

function submissionCount(tx: UpdreamProjectTransaction, projectId: string, key: string, updatedAt: string) {
  const existing = tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()
  if (existing) {
    const value = Number(existing.value)
    if (!/^\d+$/u.test(existing.value) || !Number.isSafeInteger(value)) throw new Error('Updream 项目提交计数无效')
    return value
  }

  // Backfill once so that deleting an old local task cannot reopen a used slot.
  const receipt = tx.select({ total: count() }).from(tasks).where(and(
    updreamVideo, eq(savedProject, projectId), isNotNull(savedIdempotencyKey),
    or(isNull(tasks.errorCode), ne(tasks.errorCode, 'submission_not_sent')),
  )).get()
  const total = receipt?.total ?? 0
  storeCount(tx, key, total, updatedAt)
  return total
}

function taskInTransaction(tx: UpdreamProjectTransaction, taskId: number) {
  return tx.select({ status: tasks.status, params: tasks.params, configId: tasks.configId })
    .from(tasks).where(and(updreamVideo, eq(tasks.id, taskId))).get()
}

function activeTaskParams(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Updream 任务参数无效')
  return value as Record<string, unknown>
}

export function tryReserveUpdreamProject(
  taskId: number,
  projectId: string,
  configId: number,
  apply?: (tx: UpdreamProjectTransaction) => void,
): 'reserved' | 'full' | 'waiting' {
  const key = submissionKey(projectId)
  return db.transaction(tx => {
    const task = taskInTransaction(tx, taskId)
    if (!task || task.status === 'canceled') throw new DOMException('视频生成已取消', 'AbortError')
    if (task.status !== 'processing' || task.configId !== configId) throw new Error('Updream 任务已变更，请重新提交')
    const params = activeTaskParams(task.params)
    if (params.updreamIdempotencyKey || (params.updreamProject && params.updreamProject !== projectId)) {
      throw new Error('Updream 任务已绑定提交项目')
    }

    const updatedAt = new Date().toISOString()
    const submitted = submissionCount(tx, projectId, key, updatedAt)
    if (submitted >= UPDREAM_PROJECT_SUBMISSION_LIMIT) return 'full'
    const reservations = tx.select({ total: count() }).from(tasks).where(and(
      updreamVideo, eq(tasks.status, 'processing'), eq(savedProject, projectId), isNull(savedIdempotencyKey), ne(tasks.id, taskId),
    )).get()
    if (submitted + (reservations?.total ?? 0) >= UPDREAM_PROJECT_SUBMISSION_LIMIT) return 'waiting'

    tx.update(tasks).set({ params: JSON.stringify({ ...params, updreamProject: projectId }), updatedAt })
      .where(eq(tasks.id, taskId)).run()
    apply?.(tx)
    return 'reserved'
  }, { behavior: 'immediate' })
}

export function commitUpdreamSubmission(taskId: number, projectId: string, idempotencyKey: string): string | null {
  const key = submissionKey(projectId)
  if (!isUpdreamProjectId(idempotencyKey)) throw new Error('Updream 幂等键无效')
  return db.transaction(tx => {
    const task = taskInTransaction(tx, taskId)
    if (!task || task.status !== 'processing') return null
    const params = activeTaskParams(task.params)
    if (params.updreamProject !== projectId) throw new Error('Updream 任务没有预留该项目的提交名额')
    if (params.updreamIdempotencyKey) {
      if (params.updreamIdempotencyKey === idempotencyKey) return task.params
      throw new Error('Updream 任务已登记其他幂等键')
    }

    const updatedAt = new Date().toISOString()
    const submitted = submissionCount(tx, projectId, key, updatedAt)
    if (submitted >= UPDREAM_PROJECT_SUBMISSION_LIMIT) throw new Error('Updream 项目提交名额已满，请重试')
    const serialized = JSON.stringify({ ...params, updreamIdempotencyKey: idempotencyKey })
    tx.update(tasks).set({ params: serialized, stage: 'submitting', updatedAt }).where(eq(tasks.id, taskId)).run()
    // Count before dispatch so a crash cannot silently reuse a possibly consumed slot.
    storeCount(tx, key, submitted + 1, updatedAt)
    return serialized
  }, { behavior: 'immediate' })
}
