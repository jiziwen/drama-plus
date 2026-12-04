import { ScriptVideoAIError } from './script-video-types.js'
import { isTextModelInputLimit } from './text-model-input-limit.js'

const UNBILLED_EMPTY_STATUSES = new Set([500, 502, 503])
const EMPTY_RESPONSE_MARKER = /^empty_response$/iu
const UNBILLED_NOTICE = /本次不计费/u

/**
 * Only returns true when an upstream 500/502/503 explicitly declares an
 * unbilled empty-response failure (e.g. AICost's `empty_response` / `本次不计费`).
 * Generic 502/503 or gateway timeouts (504/524) stay non-retryable to avoid
 * risking duplicate billing.
 */
export function isUnbilledEmptyUpstreamError(error: unknown): boolean {
  if (error instanceof ScriptVideoAIError) return error.code === 'MODEL_EMPTY_RESPONSE'
  const pending: unknown[] = [error]
  const seen = new Set<unknown>()
  let hasRetryable5xx = false
  let hasClientError = false
  let hasEmptyResponseCode = false
  let hasUnbilledNotice = false

  while (pending.length && seen.size < 18) {
    const value = pending.shift()
    if (!value || seen.has(value)) continue
    seen.add(value)
    if (typeof value === 'string') {
      const snippet = value.slice(0, 3200)
      if (UNBILLED_NOTICE.test(snippet)) hasUnbilledNotice = true
      if (value.length <= 16_000 && value.trim().startsWith('{')) {
        try {
          pending.push(JSON.parse(value))
        } catch {
          /* Plain error text. */
        }
      }
      continue
    }
    if (typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    const status = Number(entry.statusCode ?? entry.status)
    if (Number.isInteger(status) && status >= 400 && status <= 599) {
      if (status < 500) hasClientError = true
      else if (UNBILLED_EMPTY_STATUSES.has(status)) hasRetryable5xx = true
    }
    if (typeof entry.code === 'string' && EMPTY_RESPONSE_MARKER.test(entry.code.trim())) {
      hasEmptyResponseCode = true
    }
    if (typeof entry.type === 'string' && EMPTY_RESPONSE_MARKER.test(entry.type.trim())) {
      hasEmptyResponseCode = true
    }
    pending.push(entry.cause, entry.lastError, entry.error, entry.data, entry.responseBody, entry.message)
  }

  return hasRetryable5xx && !hasClientError && (hasEmptyResponseCode || hasUnbilledNotice)
}

function attachCause(target: ScriptVideoAIError, cause: unknown): ScriptVideoAIError {
  if (cause !== undefined) target.cause = cause
  return target
}

export function classifyScriptVideoModelError(step: string, reason: unknown): ScriptVideoAIError {
  if (reason instanceof ScriptVideoAIError) return reason
  if (isTextModelInputLimit(reason)) {
    return attachCause(
      new ScriptVideoAIError(
        'INPUT_CONTEXT_LIMIT',
        `${step}的完整输入超过所选文字模型的上下文上限。请选择支持更大上下文的文字模型后继续。`,
        [],
        422,
      ),
      reason,
    )
  }
  const unbilledEmpty = isUnbilledEmptyUpstreamError(reason)
  const pending: unknown[] = [reason]
  const seen = new Set<unknown>()
  let timedOut = false
  let closed = false
  while (pending.length && seen.size < 16) {
    const value = pending.pop()
    if (!value || typeof value !== 'object' || seen.has(value)) continue
    seen.add(value)
    const error = value as Record<string, unknown>
    const status = Number(error.statusCode ?? error.status)
    if (status === 524) {
      return attachCause(
        new ScriptVideoAIError(
          'MODEL_TIMEOUT',
          `${step}的文字模型服务返回 HTTP 524（网关等待上游响应超时）。本站没有收到本次生成内容。供应商端可能已生成或计费，再试会发起新请求。`,
          [],
          504,
        ),
        reason,
      )
    }
    if (Number.isInteger(status) && status >= 400 && status <= 599) {
      if (unbilledEmpty && UNBILLED_EMPTY_STATUSES.has(status)) {
        return attachCause(
          new ScriptVideoAIError(
            'MODEL_EMPTY_RESPONSE',
            `${step}的文字模型服务返回 HTTP ${status}（上游返回空响应，本次不计费）。`,
            [],
            502,
          ),
          reason,
        )
      }
      const timeout = [408, 504].includes(status)
      const detail = status === 408 ? '（请求超时）' : timeout ? '（网关等待上游响应超时）' : ''
      return attachCause(
        new ScriptVideoAIError(
          timeout ? 'MODEL_TIMEOUT' : 'MODEL_FAILED',
          `${step}的文字模型服务返回 HTTP ${status}${detail}。`,
          [],
          timeout ? 504 : 502,
        ),
        reason,
      )
    }
    const code = String(error.code)
    timedOut ||= error.name === 'TimeoutError' ||
      ['ETIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
    closed ||= ['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE', 'ConnectionClosed'].includes(code) ||
      /^(?:cannot connect to api:\s*)?(?:other side closed|socket hang up|terminated)$/iu.test(String(error.message))
    pending.push(error.cause, error.lastError)
  }
  if (timedOut) {
    return attachCause(new ScriptVideoAIError('MODEL_TIMEOUT', `${step}等待文字模型响应超时。`, [], 504), reason)
  }
  if (closed) {
    return attachCause(
      new ScriptVideoAIError('MODEL_CONNECTION_CLOSED', `${step}与文字模型服务之间的连接中断，未收到完整结果。`, [], 502),
      reason,
    )
  }
  return attachCause(new ScriptVideoAIError('MODEL_FAILED', `${step}调用文字模型失败，请查看接口调用记录。`, [], 502), reason)
}

export function isRetryableScriptVideoModelError(error: unknown): boolean {
  return error instanceof ScriptVideoAIError &&
    (error.code === 'MODEL_STREAM_INTERRUPTED' || error.code === 'MODEL_EMPTY_RESPONSE')
}
