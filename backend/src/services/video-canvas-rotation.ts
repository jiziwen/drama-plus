import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { and, countDistinct, eq, isNotNull, sql } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'

type Provider = 'jimeng' | 'libtv'
type CandidateId = ReturnType<typeof randomUUID>
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Database = typeof db | Transaction
type Claim = { id: CandidateId; title: string; owner: string; expiresAt: number; dispatched: boolean }
type Binding = { active?: string; pending?: Claim }
type Quota = { used: number; reservations: Record<string, number> }
type CanvasCreation = {
  id: CandidateId
  title: string
  recoverOnly: boolean
  markDispatched: () => void
}

type Rotation = {
  provider: Provider
  scope: string
  title?: string
  initial?: () => Promise<string | undefined>
  create: (candidate: CanvasCreation) => Promise<string>
}

const settings = schema.appSettings
const tasks = schema.sysTask
const canvasIdPattern = /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/iu
const canvasLimit = 200
const leaseMs = 120_000
const waitMs = 200

function bindingKey(provider: Provider, scope: string) {
  const digest = createHash('sha256').update(scope).digest('hex')
  return `video-canvas.binding.${provider}.${digest}`
}

function normalizeCanvasId(id: string) {
  return id.replace(/-/gu, '').toLowerCase()
}

function quotaKey(provider: Provider, id: string) {
  return `video-canvas.quota.${provider}.${normalizeCanvasId(id)}`
}

function readSetting<T>(database: Database, key: string): T | undefined {
  const row = database.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()
  return row && JSON.parse(row.value)
}

function saveSetting(tx: Transaction, key: string, value: unknown) {
  const updates = { value: JSON.stringify(value), updatedAt: now() }
  tx.insert(settings).values({ key, ...updates })
    .onConflictDoUpdate({ target: settings.key, set: updates }).run()
}

export function getRotatingVideoCanvas(provider: Provider, scope: string): string | undefined {
  return readSetting<Binding>(db, bindingKey(provider, scope))?.active
}

function readQuota(tx: Transaction, provider: Provider, id: string, key: string): Quota {
  const stored = readSetting<Quota>(tx, key)
  if (stored) return stored
  // Existing video tasks already retain the canvas and original node ID.
  const path = `$.${provider}`
  const project = sql<string>`case when json_valid(${tasks.params}) then lower(replace(json_extract(${tasks.params}, ${`${path}.projectId`}), '-', '')) end`
  const node = sql<string>`case when json_valid(${tasks.params}) then nullif(json_extract(${tasks.params}, ${`${path}.${provider === 'jimeng' ? 'nodeId' : 'nodeKey'}`}), '') end`
  const result = tx.select({ used: countDistinct(node) }).from(tasks).where(and(
    eq(tasks.type, 'video'), eq(tasks.provider, provider), eq(project, normalizeCanvasId(id)), isNotNull(node),
  )).get()
  const quota = { used: result?.used ?? 0, reservations: {} }
  // Backfill once so deleting local history cannot restore used slots.
  saveSetting(tx, key, quota)
  return quota
}

function liveReservations(quota: Quota, time: number) {
  const reservations = quota.reservations
  for (const id of Object.keys(reservations)) {
    if (reservations[id] <= time) delete reservations[id]
  }
  return reservations
}

function claimCanvas(options: Rotation, key: string, owner: string) {
  return db.transaction(tx => {
    const binding = readSetting<Binding>(tx, key) ?? {}
    const time = Date.now()
    if (binding.active) {
      const quotaId = quotaKey(options.provider, binding.active)
      const quota = readQuota(tx, options.provider, binding.active, quotaId)
      if (quota.used < canvasLimit) {
        const reservations = liveReservations(quota, time)
        if (quota.used + Object.keys(reservations).length >= canvasLimit) return { kind: 'wait' } as const
        reservations[owner] = time + leaseMs
        saveSetting(tx, quotaId, quota)
        return { kind: 'reserved', canvasId: binding.active, quotaId } as const
      }
    }
    if (binding.pending && binding.pending.expiresAt > time) return { kind: 'wait' } as const
    const id = binding.pending?.id ?? randomUUID()
    const pending: Claim = {
      id, owner, expiresAt: time + leaseMs, dispatched: binding.pending?.dispatched ?? false,
      title: binding.pending?.title ?? `${options.title ?? '小李短剧 · 剧本转视频'} ${id}`,
    }
    saveSetting(tx, key, { ...binding, pending })
    return { kind: 'create', pending, initial: !binding.active && !pending.dispatched } as const
  }, { behavior: 'immediate' })
}

function keepLease(renew: () => void) {
  const timer = setInterval(() => {
    try { renew() } catch { /* The commit checks ownership if a renewal cannot be persisted. */ }
  }, leaseMs / 4)
  timer.unref()
  return () => clearInterval(timer)
}

async function provisionCanvas(options: Rotation, key: string, claim: Claim, takeInitial: boolean, signal?: AbortSignal) {
  function updateClaim(patch: Partial<Claim>) {
    return db.transaction(tx => {
      const state = readSetting<Binding>(tx, key)
      if (state?.pending?.owner !== claim.owner) return false
      saveSetting(tx, key, { ...state, pending: { ...state.pending, ...patch } })
      return true
    }, { behavior: 'immediate' })
  }
  const stop = keepLease(() => { updateClaim({ expiresAt: Date.now() + leaseMs }) })
  try {
    const initial = takeInitial ? await options.initial?.() : undefined
    signal?.throwIfAborted()
    const canvas = initial ?? await options.create({
      id: claim.id, title: claim.title, recoverOnly: claim.dispatched,
      markDispatched: () => {
        signal?.throwIfAborted()
        if (!updateClaim({ dispatched: true, expiresAt: Date.now() + leaseMs })) throw new Error('画布准备已由另一任务接管')
      },
    })
    if (!canvasIdPattern.test(canvas)) throw new Error('平台没有返回有效的画布 ID')
    db.transaction(tx => {
      const state = readSetting<Binding>(tx, key)
      if (state?.pending?.owner !== claim.owner) return
      if (state.active && normalizeCanvasId(state.active) === normalizeCanvasId(canvas)) {
        throw new Error('平台返回了已达到上限的原画布，请检查画布创建结果')
      }
      saveSetting(tx, key, { active: canvas })
    }, { behavior: 'immediate' })
  } finally {
    stop()
    updateClaim({ expiresAt: 0 })
  }
}

async function executeWithReservation<T>(quotaId: string, owner: string, canvasId: string,
  work: (id: string, markUsed: () => void) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let used = false
  function updateReservation(action: (quota: Quota) => void) {
    return db.transaction(tx => {
      const quota = readSetting<Quota>(tx, quotaId)
      if (!quota || !Object.hasOwn(quota.reservations, owner)) return false
      action(quota)
      saveSetting(tx, quotaId, quota)
      return true
    }, { behavior: 'immediate' })
  }
  const stop = keepLease(() => {
    updateReservation(quota => { quota.reservations[owner] = Date.now() + leaseMs })
  })
  try {
    signal?.throwIfAborted()
    return await work(canvasId, () => {
      if (used) return
      signal?.throwIfAborted()
      used = updateReservation(quota => {
        if (quota.reservations[owner] <= Date.now() || quota.used >= canvasLimit) throw new Error('画布预留已失效，请重试')
        delete quota.reservations[owner]
        quota.used++
      })
      if (!used) throw new Error('画布预留已失效，请重试')
    })
  } finally {
    stop()
    if (!used) updateReservation(quota => { delete quota.reservations[owner] })
  }
}

export async function withRotatingVideoCanvas<T>(options: Rotation, work: (canvasId: string, markUsed: () => void) => Promise<T>,
  signal?: AbortSignal): Promise<T> {
  const key = bindingKey(options.provider, options.scope)
  const owner = randomUUID()
  for (;;) {
    signal?.throwIfAborted()
    const slot = claimCanvas(options, key, owner)
    if (slot.kind === 'reserved') return executeWithReservation(slot.quotaId, owner, slot.canvasId, work, signal)
    if (slot.kind === 'create') await provisionCanvas(options, key, slot.pending, slot.initial, signal)
    else await delay(waitMs, undefined, { signal })
  }
}
