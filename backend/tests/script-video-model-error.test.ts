import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyScriptVideoModelError,
  isRetryableScriptVideoModelError,
  isUnbilledEmptyUpstreamError,
} from '../src/services/script-video-model-error.js'
import { ScriptVideoAIError } from '../src/services/script-video-types.js'

test('isUnbilledEmptyUpstreamError only matches explicit unbilled 500/502/503 empty responses', () => {
  const aicost502 = Object.assign(new Error('Gemini 上游返回错误，本次不计费'), {
    statusCode: 502,
    responseBody: JSON.stringify({
      error: {
        message: 'Gemini 上游返回错误，本次不计费',
        type: 'empty_response',
        param: '',
        code: 'empty_response',
      },
    }),
  })
  assert.equal(isUnbilledEmptyUpstreamError(aicost502), true)

  const nestedData502 = Object.assign(new Error('Bad Gateway'), {
    statusCode: 502,
    data: { error: { code: 'empty_response', type: 'empty_response', message: 'empty' } },
  })
  assert.equal(isUnbilledEmptyUpstreamError(nestedData502), true)

  const classified = classifyScriptVideoModelError('第3段分镜', aicost502)
  assert.equal(classified.code, 'MODEL_EMPTY_RESPONSE')
  assert.equal(classified.status, 502)
  assert.match(classified.message, /第3段分镜.*HTTP 502.*本次不计费/)
  assert.equal(isRetryableScriptVideoModelError(classified), true)
  assert.equal(isUnbilledEmptyUpstreamError(classified), true)

  // Generic 502/503/504/524 without explicit unbilled empty_response must stay non-retryable.
  for (const unsafe of [
    Object.assign(new Error('Bad Gateway'), { statusCode: 502 }),
    Object.assign(new Error('The service is temporarily unavailable.'), {
      statusCode: 502,
      responseBody: JSON.stringify({ error: { type: 'upstream_error', code: 'upstream_error' } }),
    }),
    Object.assign(new Error('Gateway Timeout'), {
      statusCode: 524,
      responseBody: JSON.stringify({ error: { code: 'empty_response', message: '本次不计费' } }),
    }),
    Object.assign(new Error('Bad Request'), {
      statusCode: 400,
      responseBody: JSON.stringify({ error: { code: 'empty_response', message: '本次不计费' } }),
    }),
  ]) {
    assert.equal(isUnbilledEmptyUpstreamError(unsafe), false)
    const err = classifyScriptVideoModelError('第1段分镜', unsafe)
    assert.notEqual(err.code, 'MODEL_EMPTY_RESPONSE')
    assert.equal(isRetryableScriptVideoModelError(err), false)
  }
})

test('classifyScriptVideoModelError distinguishes socket close, timeout, HTTP status, and preserves cause', () => {
  const socketErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
  })
  const closed = classifyScriptVideoModelError('第2段分镜', socketErr)
  assert.equal(closed.code, 'MODEL_CONNECTION_CLOSED')
  assert.match(closed.message, /第2段分镜.*连接中断/)
  assert.equal(closed.cause, socketErr)

  const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  const timedOut = classifyScriptVideoModelError('第2段分镜', timeoutErr)
  assert.equal(timedOut.code, 'MODEL_TIMEOUT')
  assert.equal(timedOut.status, 504)

  const existing = new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '流中断')
  assert.equal(classifyScriptVideoModelError('第2段分镜', existing), existing)
  assert.equal(isRetryableScriptVideoModelError(existing), true)
})
