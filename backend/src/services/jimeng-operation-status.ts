import { videoCliFailure } from './video-cli-errors.js'

type Data = Record<string, unknown>

export type JimengVideoStatus =
  | { state: 'pending' }
  | { state: 'unknown'; message?: string }
  | { state: 'completed'; resourceId: string; duration?: number }
  | { state: 'failed'; message: string }

const failed = new Set(['failed', 'failure', 'rejected', 'error', 'canceled', 'cancelled'])
const ready = new Set(['succeeded', 'success', 'completed'])
const running = new Set(['pending', 'running', 'queued', 'processing', 'accepted', 'in_progress'])

function state(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function object(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
}

function resources(value: unknown): Data[] {
  return Array.isArray(value) ? value.map(object) : []
}

function failedVideo(info: unknown, fallback = '即梦视频生成失败（平台未提供具体原因）'): JimengVideoStatus {
  return { state: 'failed', message: videoCliFailure('jimeng', info, fallback) }
}

function completedVideo(resource: Data, resourceId: string): JimengVideoStatus {
  const duration = object(resource.video).durationSeconds
  return { state: 'completed', resourceId, duration: typeof duration === 'number' ? duration : undefined }
}

export async function inspectJimengOperation(
  operation: Data,
  readResource: (resourceId: string) => Promise<Data>,
  mediaType: 'video' | 'image' = 'video',
): Promise<JimengVideoStatus> {
  const operationState = state(operation.state)
  const outputs = resources(operation.resources)
  const submissionState = state(object(operation.submission).state)
  const submissionOutcome = state(operation.submissionOutcome)
  const failedOutputs = outputs.filter(item => failed.has(state(item.state ?? item.status)))
  const failureInfo = { ...operation, resources: failedOutputs }
  if (operationState === 'awaiting_confirmation') return failedVideo(failureInfo, '即梦未受理生成，请检查积分授权后重试')
  if (submissionOutcome === 'rejected' || submissionState === 'rejected') return failedVideo(failureInfo, '即梦未受理原视频生成任务')
  if (failed.has(operationState)) return failedVideo(failureInfo)

  const failures: Data[] = []
  for (const item of outputs) {
    const status = state(item.state ?? item.status)
    if (failed.has(status)) {
      failures.push(item)
      continue
    }
    if (!ready.has(status) && !ready.has(operationState)) continue
    const id = item.resourceId
    if (typeof id !== 'string' || !id) continue
    const resource = await readResource(id)
    if (resource.resourceId !== id || state(resource.type) !== mediaType) continue
    const resourceState = state(resource.status)
    if (ready.has(resourceState)) return completedVideo(resource, id)
    if (failed.has(resourceState)) failures.push(resource)
  }
  if (failures.length && failures.length === outputs.length) return failedVideo({ ...operation, resources: failures })
  if (outputs.some(item => running.has(state(item.state ?? item.status))) ||
      running.has(operationState) && submissionState !== 'absent' && submissionOutcome !== 'unknown') return { state: 'pending' }
  return { state: 'unknown', message: videoCliFailure('jimeng', operation, '即梦尚未确认原视频任务的结果') }
}

/** Only a resource bound to this exact submission can settle an ambiguous operation. */
export function inspectJimengNodeOutput(node: Data, submitId: string): JimengVideoStatus | undefined {
  const outputs = resources(node.resources).filter(item =>
    item.submitId === submitId && state(item.type) === 'video')
  for (const item of outputs) {
    if (ready.has(state(item.status)) && typeof item.resourceId === 'string' && item.resourceId) {
      return completedVideo(item, item.resourceId)
    }
  }
  if (outputs.length && outputs.every(item => failed.has(state(item.status)))) {
    return failedVideo({ resources: outputs })
  }
}

/** Watch a draft-only canvas node created via CLI for any video generated on Jimeng Web UI. */
export function inspectJimengDraftNodeOutput(node: Data): JimengVideoStatus {
  const generated = resources(node.resources).filter(item =>
    state(item.type) === 'video' && (!state(item.source) || state(item.source) === 'generated'))
  const completed = generated
    .filter(item => ready.has(state(item.status)) && typeof item.resourceId === 'string' && item.resourceId)
    .sort((a, b) => (typeof b.createdAt === 'number' ? b.createdAt : 0) - (typeof a.createdAt === 'number' ? a.createdAt : 0))
  const latest = completed[0]
  if (latest && typeof latest.resourceId === 'string') {
    return completedVideo(latest, latest.resourceId)
  }
  return { state: 'pending' }
}
