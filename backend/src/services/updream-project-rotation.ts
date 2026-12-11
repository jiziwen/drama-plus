import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { createUpdreamProject, listUpdreamProjects, UpdreamCliError } from './updream-cli.js'
import { isUpdreamProjectId, parseUpdreamProjectId } from './updream-project-settings.js'
import { tryReserveUpdreamProject, type UpdreamProjectTransaction } from './updream-project-quota.js'

type ProjectDatabase = typeof db | UpdreamProjectTransaction
type Service = { id: number; apiKey: string }
type Creation = { name: string; source: string | null; account: string; owner: string; expiresAt: number; dispatched: boolean }
const configs = schema.aiServiceConfigs
const settings = schema.appSettings
// The CLI can spend up to 60 seconds creating a project.
const creationLeaseMs = 90_000
const selectionChanged = Symbol('Updream project selection changed')

function activeConfig(database: ProjectDatabase, service: Service) {
  const row = database.select().from(configs).where(eq(configs.id, service.id)).get()
  if (!row?.isActive || row.provider !== 'updream' || row.serviceType !== 'video' || row.apiKey !== service.apiKey) {
    throw new UpdreamCliError('Updream 服务配置已变更，请重新提交', 'UPDREAM_CONFIG_CHANGED')
  }
  return row
}

function selectedProject(settingsRaw: string | null): string | null {
  const fallback = process.env.UPDREAM_PROJECT?.trim()
  return parseUpdreamProjectId(settingsRaw) ?? (isUpdreamProjectId(fallback) ? fallback : null)
}

function assertTaskProcessing(taskId: number, database: ProjectDatabase = db) {
  const task = schema.sysTask
  if (!database.select({ id: task.id }).from(task).where(and(eq(task.id, taskId), eq(task.status, 'processing'))).get()) {
    throw new DOMException('视频生成已取消', 'AbortError')
  }
}

function readCreation(database: ProjectDatabase, key: string): Creation | undefined {
  const value = database.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()?.value
  if (!value) return
  try { return JSON.parse(value) } catch { /* Ignore unreadable state. */ }
}

function writeCreation(database: ProjectDatabase, key: string, creation: Creation) {
  const updates = { value: JSON.stringify(creation), updatedAt: now() }
  database.insert(settings).values({ key, ...updates })
    .onConflictDoUpdate({ target: settings.key, set: updates }).run()
}

async function selectReplacement(taskId: number, service: Service, source: string | null) {
  const key = `updream.project-creation.${service.id}`
  if ((readCreation(db, key)?.expiresAt ?? 0) > Date.now()) return false
  const account = createHash('sha256').update(service.apiKey || process.env.UPDREAM_API_KEY || '').digest('hex')
  const claim = db.transaction(tx => {
    if (selectedProject(activeConfig(tx, service).settings) !== source) return
    const previous = readCreation(tx, key)
    if (previous && previous.expiresAt > Date.now()) return
    const recovering = previous?.dispatched === true && previous.account === account && previous.source === source
    const creation: Creation = {
      name: recovering ? previous.name : `小李短剧 · 视频 ${randomUUID()}`,
      source, account, owner: randomUUID(), expiresAt: Date.now() + creationLeaseMs, dispatched: recovering,
    }
    writeCreation(tx, key, creation)
    return { creation, recovering }
  }, { behavior: 'immediate' })
  if (!claim) return false

  const { creation, recovering } = claim
  function stillOwnsClaim(tx: UpdreamProjectTransaction) {
    return readCreation(tx, key)?.owner === creation.owner
  }
  let mayHaveCreated = recovering
  try {
    let nextProject: string | undefined
    if (recovering) {
      // A lost create response can leave an upstream project without a local binding.
      const matches = (await listUpdreamProjects(service.apiKey, creation.name)).filter(p => p.name === creation.name)
      if (matches.length !== 1) {
        throw new UpdreamCliError('Updream 项目创建结果待确认，请稍后重试或在 AI 服务中选择其他项目', 'UPDREAM_PROJECT_CREATION_PENDING')
      }
      nextProject = matches[0].id
    }
    if (!nextProject && !source && !recovering) {
      const existing = await listUpdreamProjects(service.apiKey)
      if (existing.length === 1) nextProject = existing[0].id
    }
    if (!nextProject) {
      const canCreate = db.transaction(tx => {
        assertTaskProcessing(taskId, tx)
        if (!stillOwnsClaim(tx) || selectedProject(activeConfig(tx, service).settings) !== source) return false
        creation.expiresAt = Date.now() + creationLeaseMs
        creation.dispatched = true
        writeCreation(tx, key, creation)
        return true
      }, { behavior: 'immediate' })
      if (!canCreate) return false
      mayHaveCreated = true
      nextProject = (await createUpdreamProject(creation.name, service.apiKey)).id
    }
    return db.transaction(tx => {
      if (!stillOwnsClaim(tx)) return false
      const row = activeConfig(tx, service)
      if (selectedProject(row.settings) !== source) return false
      let savedSettings: Record<string, unknown> = {}
      try {
        const value = JSON.parse(row.settings || '{}')
        if (value && typeof value === 'object' && !Array.isArray(value)) savedSettings = value
      } catch { /* Replace unreadable settings. */ }
      tx.update(configs).set({
        settings: JSON.stringify({ ...savedSettings, updreamProjectId: nextProject }),
        updatedAt: now(),
      }).where(eq(configs.id, service.id)).run()
      tx.delete(settings).where(eq(settings.key, key)).run()
      return true
    }, { behavior: 'immediate' })
  } catch (error) {
    if (!recovering && error instanceof UpdreamCliError && ['AUTH_INVALID', 'INVALID_ARGUMENT', 'PERMISSION_DENIED',
      'UPGRADE_REQUIRED', 'UPDREAM_UNAVAILABLE'].includes(error.code)) mayHaveCreated = false
    throw error
  } finally {
    db.transaction(tx => {
      if (!stillOwnsClaim(tx)) return
      if (!mayHaveCreated) tx.delete(settings).where(eq(settings.key, key)).run()
      // Release the lease after the command returns, keeping its name for reconciliation.
      else writeCreation(tx, key, { ...creation, expiresAt: Date.now() + 1_000 })
    }, { behavior: 'immediate' })
  }
}

export async function reserveUpdreamProject(taskId: number, service: Service): Promise<string> {
  for (;;) {
    assertTaskProcessing(taskId)
    const current = selectedProject(activeConfig(db, service).settings)
    if (current) {
      try {
        const slot = tryReserveUpdreamProject(taskId, current, service.id, tx => {
          if (selectedProject(activeConfig(tx, service).settings) !== current) throw selectionChanged
        })
        if (slot === 'reserved') return current
        if (slot === 'waiting') {
          await delay(250)
          continue
        }
      } catch (error) {
        if (error === selectionChanged) continue
        throw error
      }
    }
    if (!await selectReplacement(taskId, service, current)) await delay(250)
  }
}
