import { buildScriptVideoRoute, safeElapsedSec, type ActiveTaskItem } from './active-tasks-board-types.js'

type Entry = {
  owner: { projectId: string; assetId: string; requestId: string }
  selection: { model: string }
  queuedAt: number
  taskId?: number
}
type Source = {
  queue: readonly Entry[]
  running: ReadonlySet<Entry>
  owned: ReadonlySet<string>
  load: { readonly limit: number; reason?: string }
}
type Project = { title: string; assetNames: Map<string, string>; ownerUsername: string | null }

// 使用调度器本身的队列。仅凭持久化的 generating 标记无法判断重启后任务是否还在。
const sources = new WeakMap<object, Source>()

export function registerImageQueue(store: object, source: Source) {
  sources.set(store, source)
}

function waitLabel(load: Source['load']) {
  if (!load.limit) return '等待服务恢复派发'
  if (load.reason === 'latency') return '服务响应较慢，限流排队中'
  if (load.reason === 'memory' || load.reason === 'cpu') return '服务器限流排队中'
  return '资产生图排队中，等待派发'
}

export function pendingImageItems(store: object, projects: ReadonlyMap<string, Project>,
  activeRequests: ReadonlySet<string>, now: number): ActiveTaskItem[] {
  const source = sources.get(store)
  if (!source) return []
  const result: ActiveTaskItem[] = []
  const add = (item: Entry, dispatching: boolean) => {
    const { projectId, assetId, requestId } = item.owner
    const project = projects.get(projectId)
    if (!project || !source.owned.has(requestId) || activeRequests.has(requestId)) return
    result.push({
      id: 'image-queue-' + requestId, type: 'image', status: 'queued',
      title: '资产参考图 · ' + (project.assetNames.get(assetId) || assetId),
      projectId, projectTitle: project.title, episodeLabel: '项目资产库', episodeId: null, cardId: null,
      stage: dispatching ? '正在提交资产生图' : waitLabel(source.load),
      provider: '生图队列', model: item.selection.model, owner: project.ownerUsername || '系统',
      elapsedSec: safeElapsedSec(item.queuedAt, now), startedAt: new Date(item.queuedAt).toISOString(),
      slow: false, progress: null, upstreamId: '', targetRoute: buildScriptVideoRoute(projectId),
    })
  }
  for (const item of source.queue) add(item, false)
  for (const item of source.running) if (item.taskId == null) add(item, true)
  return result
}
