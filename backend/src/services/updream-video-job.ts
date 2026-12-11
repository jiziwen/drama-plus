import { setTimeout as delay } from 'node:timers/promises'
import { readUpdreamVideo, submitUpdreamVideo, UpdreamCliError, type PreparedUpdreamVideo } from './updream-cli.js'

const transientCliErrors = ['NETWORK_ERROR', 'UPSTREAM_ERROR', 'TASK_TIMEOUT', 'UPDREAM_INVALID_RESPONSE']

export async function submitUpdreamVideoJob(input: PreparedUpdreamVideo, idempotencyKey: string, apiKey?: string) {
  try {
    return await submitUpdreamVideo(input, idempotencyKey, apiKey)
  } catch (error) {
    if (!(error instanceof UpdreamCliError) || !transientCliErrors.includes(error.code)) throw error
    // The first request may have reached Updream. Replay the same inputs and key once.
    return submitUpdreamVideo(input, idempotencyKey, apiKey).catch(() => { throw error })
  }
}

export function isUpdreamModelKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._:/-]{0,159}$/iu.test(value)
}

export function isUpdreamModelList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 30 && value.every(isUpdreamModelKey)
}

export function updreamSubmissionFailure(error: unknown, dispatched: boolean) {
  if (!dispatched || error instanceof UpdreamCliError && error.code === 'UPDREAM_UNAVAILABLE') return 'submission_not_sent'
  if (error instanceof UpdreamCliError && ['AUTH_INVALID', 'INVALID_ARGUMENT', 'UPGRADE_REQUIRED', 'PERMISSION_DENIED',
    'NOT_FOUND', 'INSUFFICIENT_CREDIT', 'WORKSPACE_MISMATCH'].includes(error.code)) return 'submission_rejected'
  return 'submission_unknown'
}

export async function pollUpdreamVideoJob(taskId: string, project: string, callbacks: {
  canceled(): boolean
  complete(url: string): Promise<void>
  fail(message: string, code: string): Promise<void>
}, { attempts, intervalMs }: { attempts: number; intervalMs: number }, apiKey?: string) {
  let pendingMessage = 'Updream 还在生成视频，可稍后查询原任务'
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await delay(intervalMs)
    if (callbacks.canceled()) return
    let result: Awaited<ReturnType<typeof readUpdreamVideo>>
    try {
      result = await readUpdreamVideo(taskId, project, apiKey)
    } catch (error) {
      pendingMessage = error instanceof UpdreamCliError ? error.message : 'Updream 查询任务失败'
      if (error instanceof UpdreamCliError && !transientCliErrors.includes(error.code)) {
        return callbacks.fail(pendingMessage, 'recovery_failed')
      }
      continue
    }
    if (result.state === 'completed' && result.url) return callbacks.complete(result.url)
    if (result.state === 'failed') return callbacks.fail(result.message || 'Updream 视频生成失败', 'generation_failed')
    pendingMessage = 'Updream 还在生成视频，可稍后查询原任务'
  }
  await callbacks.fail(pendingMessage, 'poll_timeout')
}
