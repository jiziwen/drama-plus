import { setTimeout as delay } from 'node:timers/promises'
import { JimengCliError, type JimengVideoStatus } from './jimeng-cli.js'
import { safeTaskError } from './video-download.js'

export const JIMENG_VIDEO_WAIT_MS = 50 * 60_000
export const JIMENG_DRAFT_WAIT_MS = 4 * 60 * 60_000

type PollResult = Extract<JimengVideoStatus, { state: 'failed' | 'completed' }>
  | { state: 'stopped' }
  | { state: 'unconfirmed'; message: string }

export async function waitForJimengVideo(
  inspect: (signal: AbortSignal) => Promise<JimengVideoStatus>,
  isActive: () => boolean,
  { waitMs = JIMENG_VIDEO_WAIT_MS, intervalMs = 10_000, queryMs = 30_000, maxUnknown = 3, timeoutMessage }: {
    waitMs?: number
    intervalMs?: number
    queryMs?: number
    maxUnknown?: number
    timeoutMessage?: string
  } = {},
): Promise<PollResult> {
  const deadline = performance.now() + waitMs
  let first = true
  let unknown = 0
  let detail: string | undefined
  const unconfirmed = (): PollResult => ({
    state: 'unconfirmed',
    message: detail
      ? `${detail.slice(0, 540).replace(/[。；]+$/u, '')}。结果待确认，可稍后点击「查询原任务」。`
      : timeoutMessage || '等待即梦原任务结果超时，可稍后点击「查询原任务」。',
  })
  while (isActive()) {
    const remaining = deadline - performance.now()
    if (!first && remaining <= 0) return unconfirmed()
    first = false
    let status: JimengVideoStatus
    try {
      // Recovering an older task still gets one bounded read of its original submission.
      const timeout = remaining > 0 ? Math.min(Math.max(1, Math.ceil(remaining)), queryMs) : queryMs
      status = await inspect(AbortSignal.timeout(timeout))
    } catch (error) {
      detail = safeTaskError(error)
      if (error instanceof JimengCliError && (
        [2, 3, 40003, 40016].includes(error.code ?? 0) ||
        ['auth_required', 'unavailable', 'account_changed'].includes(error.reason ?? '')
      )) return unconfirmed()
      status = { state: 'unknown', message: detail }
    }
    if (!isActive()) break
    if (status.state === 'failed' || status.state === 'completed') return status
    if (status.state === 'unknown') {
      detail = status.message ?? detail
      if (++unknown >= maxUnknown) return unconfirmed()
    } else {
      unknown = 0
      detail = undefined
    }
    const left = deadline - performance.now()
    if (left <= 0) return unconfirmed()
    await delay(Math.min(intervalMs, left))
  }
  return { state: 'stopped' }
}
