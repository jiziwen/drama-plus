import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DATA_ROOT } from '../utils/paths.js'
import { getRotatingVideoCanvas, withRotatingVideoCanvas } from './video-canvas-rotation.js'

export const libtvProjectIdPattern = /^[\da-f]{32}$|^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu
const defaultCanvasName = '小李短剧 · 剧本转视频'

interface Canvas {
  id: string
  name?: string
}

const preparingCanvases = new Map<string, Promise<Canvas>>()
const unsavedCanvases = new Map<string, Canvas>()

export function configuredLibTVCanvas(): Canvas | undefined {
  const id = process.env.LIBTV_PROJECT_ID?.trim()
  if (id && libtvProjectIdPattern.test(id)) return { id }
}

function savedLibTVCanvas(file: string): Canvas | undefined {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<Canvas> | null
    if (saved && typeof saved.id === 'string' && libtvProjectIdPattern.test(saved.id)) {
      return { id: saved.id, name: typeof saved.name === 'string' ? saved.name : undefined }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function accountCanvasFile(accountId: string) {
  const hash = createHash('sha256').update(accountId).digest('hex')
  return path.join(DATA_ROOT, 'libtv', `drama-canvas-${hash}.json`)
}

export function activeLibTVCanvas(accountId: string): Canvas | undefined {
  const configured = configuredLibTVCanvas()
  const id = getRotatingVideoCanvas('libtv', libtvCanvasRotationScope(accountId, configured?.id))
  if (id && libtvProjectIdPattern.test(id)) return { id }
  return configured ?? savedLibTVCanvas(accountCanvasFile(accountId))
}

export function libtvAccountIdentifier(accountInfo: Record<string, unknown>) {
  const user = accountInfo.user
  if (!user || typeof user !== 'object') return
  const { uuid, id } = user as { uuid?: unknown; id?: unknown }
  if (typeof uuid === 'string' && uuid.trim()) return uuid.trim()
  if (typeof id === 'string' && id.trim()) return id.trim()
  if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id)
}

async function saveCanvas(canvasFile: string, canvas: Canvas) {
  await mkdir(path.dirname(canvasFile), { recursive: true, mode: 0o700 })
  const temporaryPath = `${canvasFile}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, JSON.stringify(canvas), { flag: 'wx', mode: 0o600 })
    await rename(temporaryPath, canvasFile)
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => {})
  }
}

type Invoke = (args: string[]) => Promise<Record<string, unknown>>
export type LibTVCanvasLocation = { teamId: number; workspaceId: number }
const personalCanvasLocation: LibTVCanvasLocation = { teamId: 0, workspaceId: 0 }

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function locationId(value: unknown, field: string) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  throw new Error(`LibTV 原画布返回了无效的${field}编号`)
}

/** The official canvas/detail response exposes the IDs used by `project use`. */
export function parseLibTVCanvasLocation(output: Record<string, unknown>): LibTVCanvasLocation {
  const meta = object(object(output.data)?.projectMeta)
  if (!meta) throw new Error('LibTV 未返回原画布所属空间信息')
  return {
    teamId: locationId(meta.teamId ?? 0, '团队'),
    workspaceId: locationId(meta.projectSpaceId ?? 0, '工作区'),
  }
}

export function libtvCanvasRotationScope(accountId: string, initialEnvId?: string) {
  const configured = initialEnvId?.trim()
  const seed = configured && libtvProjectIdPattern.test(configured) ? configured.replace(/-/gu, '').toLowerCase() : null
  return JSON.stringify([accountId, seed])
}

async function findLibTVCanvas(invoke: Invoke, name: string, locationArgs: string[], unique = false): Promise<Canvas | undefined> {
  const result = await invoke(['project', 'list', '--name', name, ...locationArgs])
  if (!Array.isArray(result.projectMetaList)) throw new Error('LibTV 未返回可用的画布列表')
  const matches = result.projectMetaList.filter(item => item && item.name === name &&
    typeof item.uuid === 'string' && libtvProjectIdPattern.test(item.uuid))
  if (unique && matches.length > 1) throw new Error('LibTV 找到多个同名画布，无法确认原创建结果')
  const [match] = matches
  if (match) return { id: match.uuid, name }
}

function canvasLocationArgs(location: LibTVCanvasLocation) {
  return ['--team-id', String(locationId(location.teamId, '团队')), '--workspace', String(locationId(location.workspaceId, '工作区'))]
}

async function createLibTVCanvas(invoke: Invoke, name: string, locationArgs: string[], unique = false,
  markDispatched?: () => void): Promise<Canvas> {
  markDispatched?.()
  try {
    const result = await invoke(['project', 'create', name, ...locationArgs])
    const id = result.uuid ?? result.projectUuid
    if (typeof id === 'string' && libtvProjectIdPattern.test(id)) {
      return { id, name }
    }
  } catch (error) {
    // The request may have reached LibTV even if the CLI did not return a result.
    const recovered = await findLibTVCanvas(invoke, name, locationArgs, unique).catch(recoveryError => {
      if (unique) throw recoveryError
      return undefined
    })
    if (recovered) return recovered
    throw error
  }
  const created = await findLibTVCanvas(invoke, name, locationArgs, unique)
  if (!created) throw new Error('LibTV 没有返回可用的画布编号')
  return created
}

async function prepareLibTVCanvas(invoke: Invoke): Promise<Canvas> {
  const locationArgs = canvasLocationArgs(personalCanvasLocation)
  return await findLibTVCanvas(invoke, defaultCanvasName, locationArgs)
    ?? createLibTVCanvas(invoke, defaultCanvasName, locationArgs)
}

/** Rotation persists this unique title before a new canvas is created. */
export async function createLibTVRotationCanvas(
  candidate: { title: string; recoverOnly?: boolean; markDispatched?: () => void },
  invoke: Invoke,
  location = personalCanvasLocation,
): Promise<string> {
  const args = canvasLocationArgs(location)
  const existing = await findLibTVCanvas(invoke, candidate.title, args, true)
  if (existing) return existing.id
  if (candidate.recoverOnly) throw new Error('LibTV 原画布创建结果仍待确认，请稍后重试')
  return (await createLibTVCanvas(invoke, candidate.title, args, true, candidate.markDispatched)).id
}

export function withLibTVVideoCanvas<T>(
  accountId: string,
  invoke: Invoke,
  readCanvasLocation: (canvasId: string) => Promise<LibTVCanvasLocation>,
  work: (canvasId: string, markUsed: () => void) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const configured = configuredLibTVCanvas()
  const scope = libtvCanvasRotationScope(accountId, configured?.id)
  return withRotatingVideoCanvas({
    provider: 'libtv',
    scope,
    initial: async () => (configured ?? savedLibTVCanvas(accountCanvasFile(accountId)))?.id,
    create: async candidate => {
      const sourceId = configured ? getRotatingVideoCanvas('libtv', scope) ?? configured.id : undefined
      const location = sourceId ? await readCanvasLocation(sourceId) : personalCanvasLocation
      return createLibTVRotationCanvas(candidate, invoke, location)
    },
  }, work, signal)
}

/** Provision once per account after official browser authorization completes. */
export async function ensureLibTVCanvas(
  accountId: string,
  invoke: Invoke,
): Promise<Canvas> {
  const existing = activeLibTVCanvas(accountId)
  if (existing) return existing
  const file = accountCanvasFile(accountId)
  const pending = preparingCanvases.get(file)
  if (pending) return pending
  const prepare = (async () => {
    let canvas = unsavedCanvases.get(file)
    if (!canvas) {
      canvas = await prepareLibTVCanvas(invoke)
      unsavedCanvases.set(file, canvas)
    }
    await saveCanvas(file, canvas)
    unsavedCanvases.delete(file)
    return canvas
  })().finally(() => { preparingCanvases.delete(file) })
  preparingCanvases.set(file, prepare)
  return prepare
}
