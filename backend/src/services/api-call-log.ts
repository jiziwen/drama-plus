import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { db, dbPath, schema, getInsertId } from '../db/index.js'
import { eq, sql } from 'drizzle-orm'
import { redactUrl } from '../utils/task-logger.js'
import { requestFingerprint, requestParameters } from '../utils/api-call-request.js'
import { isClaudeModel } from './claude-messages.js'

interface CallContext {
  provider?: string
  category?: string
  model?: string
  taskId?: number
  dramaId?: number
  ownerUsername?: string | null
  ownerGroupId?: string | null
}
const context = new AsyncLocalStorage<CallContext>()
const LIMIT = 1024 * 1024
const IMAGE_PREVIEW_LIMIT = 32 * 1024
const TRUNCATED_PREVIEW_CHARS = 8 * 1024

export function getCurrentCallOwner(): { ownerUsername: string | null; ownerGroupId: string | null } {
  const store = context.getStore()
  return {
    ownerUsername: store?.ownerUsername ?? null,
    ownerGroupId: store?.ownerGroupId ?? null,
  }
}

function scrubRawBase64Preview(text: string): string {
  return text
    .replace(/"(b64_json|base64|audiohex)"\s*:\s*"[A-Za-z0-9+/=\r\n]{64,}(")?/gi, '"$1":"[二进制编码已省略]"')
    .replace(/data:[^;,\s"']+;base64,[A-Za-z0-9+/=]{64,}/gi, '[二进制编码已省略]')
}

export function withApiCallContext<T>(values: CallContext, job: () => T): T {
  return context.run({ ...context.getStore(), ...values }, job)
}

export function bindApiCallFetch(values: CallContext, inner: typeof fetch): typeof fetch {
  return (input, init) => withApiCallContext(values, () => inner(input, init))
}

export function sanitizeCallData(value: any, key = '', depth = 0): any {
  if (depth > 35) return '[内容层级过深]'
  const normalized = key.replace(/[-_]/g, '').toLowerCase()
  if (/apikey|authorization|cookie|secret|password|signature|credential|accesskey|xagentnonce|xagentbodysha256/.test(normalized) || /^(token|accesstoken|refreshtoken)$/.test(normalized)) return '[已隐藏]'
  if (normalized === 'base64array' && Array.isArray(value)) return `[参考图内容已省略，共 ${value.length} 张]`
  if (typeof value === 'string') {
    if (/^data:[^;]+;base64,/i.test(value) || /^(b64_json|base64|audiohex)$/i.test(key)) return `[二进制编码已省略，${value.length} 字符]`
    if (/^https?:\/\//i.test(value)) return redactUrl(value)
    const bounded = value.length > LIMIT ? value.slice(0, LIMIT) : value
    const scrubbed = bounded.includes('base64') || bounded.includes('b64_json') ? scrubRawBase64Preview(bounded) : bounded
    const safe = scrubbed.replace(/https?:\/\/[^\s"'<>]+/gi, redactUrl).replace(/\bBearer\s+[^\s"',}]+/gi, 'Bearer [已隐藏]').replace(/\bsk-[\w-]+/g, '[已隐藏]')
    return value.length > LIMIT ? `${safe}\n[内容超过 1MB，已截断]` : safe
  }
  if (Array.isArray(value)) return value.map(v => sanitizeCallData(v, '', depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeCallData(v, k, depth + 1)]))
  return value
}

type RawResponseDetails = { rawResponseFile: string; rawResponseIncomplete?: true }

function serialize(value: unknown, raw?: RawResponseDetails) {
  const safe = sanitizeCallData(value)
  const json = JSON.stringify(raw ? { ...safe, ...raw } : safe)
  return json.length <= LIMIT ? json : JSON.stringify({ ...raw, truncated: true, preview: json.slice(0, LIMIT), message: '详情超过 1MB，已截断' })
}

function safeWrite(job: () => void) {
  try { job() } catch (error) { console.warn('[ApiCallLog] 记录写入失败', error instanceof Error ? error.name : 'UnknownError') }
}

function networkFailure(error: any, depth = 0): Record<string, unknown> {
  return {
    message: String(error?.message || error),
    ...(typeof error?.name === 'string' ? { name: error.name } : {}),
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    ...(error?.cause && depth < 3 ? { cause: networkFailure(error.cause, depth + 1) } : {}),
  }
}

async function bodySummary(body: BodyInit | null | undefined) {
  if (body == null) return null
  if (typeof body === 'string') {
    try { return JSON.parse(body) } catch { return body }
  }
  if (body instanceof FormData) {
    const entries: Record<string, unknown[]> = {}
    for (const [key, value] of body.entries()) {
      ;(entries[key] ||= []).push(typeof value === 'string' ? value : { name: value.name, type: value.type, size: value.size })
    }
    return { contentType: 'multipart/form-data', fields: entries }
  }
  if (body instanceof URLSearchParams) return Object.fromEntries(body)
  return { binary: true, message: '文件或流内容已省略' }
}

async function requestBodyIdentity(body: BodyInit | null | undefined, summary: unknown) {
  if (body instanceof FormData) {
    const fields = []
    for (const [name, value] of body.entries()) {
      fields.push([name, typeof value === 'string' ? value : { name: value.name, type: value.type, size: value.size,
        content: value.size <= 30 * 1024 * 1024 ? createHash('sha256').update(Buffer.from(await value.arrayBuffer())).digest('hex') : randomUUID() }])
    }
    return fields
  }
  if (body instanceof URLSearchParams) return body.toString()
  if (body != null && typeof body !== 'string') return { binary: true, id: randomUUID() }
  return summary
}

// A constructed Response has an empty URL and a default type. These public
// properties must also survive a consumer cloning the observed response.
function withResponseMetadata(response: Response, original: Response): Response {
  return Object.defineProperties(response, {
    url: { value: original.url }, type: { value: original.type }, redirected: { value: original.redirected },
    clone: { value() { return withResponseMetadata(Response.prototype.clone.call(this), this) } },
  })
}

function logRawResponseFailure(error: unknown) {
  console.warn('[ApiCallLog] 原始文字响应写入失败', error instanceof Error ? error.name : 'UnknownError')
}

async function openRawResponse(logId: number) {
  const directory = join(dirname(dbPath), 'api-call-responses')
  const filename = `${logId}.response`
  const rawResponseFile = `api-call-responses/${filename}`
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const file = await open(join(directory, filename), 'wx', 0o600)
    safeWrite(() => {
      db.update(schema.apiCallLogs).set({ response: serialize({}, { rawResponseFile, rawResponseIncomplete: true }) })
        .where(eq(schema.apiCallLogs.id, logId)).run()
    })
    return { file, rawResponseFile }
  } catch (error) {
    logRawResponseFailure(error)
    return undefined
  }
}

type ObservedResponse = { summary: unknown; raw?: RawResponseDetails; failure?: { reason: unknown } }

// Only classify the specific complete empty stream seen from a Messages gateway.
// A bounded preview, unknown event, or partial response is insufficient evidence.
function isEmptyClaudeStream(summary: unknown): boolean {
  if (!summary || typeof summary !== 'object') return false
  const body = summary as { truncated?: boolean; events?: unknown[] }
  if (body.truncated || !Array.isArray(body.events)) return false
  let start = 0, delta = 0, stop = 0
  for (const event of body.events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return false
    const value = event as Record<string, any>
    if (value.type === 'ping') continue
    if (value.type === 'message_start' && !delta && !stop && ++start === 1 &&
        Array.isArray(value.message?.content) && value.message.content.length === 0) continue
    if (value.type === 'message_delta' && !stop && ++delta === 1 &&
        value.delta?.stop_reason === 'end_turn' && value.usage?.output_tokens === 0) continue
    if (value.type === 'message_stop' && delta === 1 && ++stop === 1) continue
    return false
  }
  return delta === 1 && stop === 1
}

function observeResponse(response: Response, body: ReadableStream<Uint8Array>, contentType: string, sse: boolean, rawLogId?: number) {
  const decoder = new TextDecoder()
  const previewsText = sse || /json|text|xml|event-stream/i.test(contentType)
  const file = rawLogId === undefined ? undefined : openRawResponse(rawLogId)
  let fileFailed = false
  let text = '', retained = 0, truncated = false
  // A single consumer path preserves backpressure for both the SDK and storage.
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      if (previewsText && !truncated) {
        const prefix = chunk.subarray(0, LIMIT - retained)
        text += decoder.decode(prefix, { stream: true })
        retained += prefix.byteLength
        truncated = prefix.byteLength < chunk.byteLength
      }
      if (file && !fileFailed) {
        try { await (await file)?.file.writeFile(chunk) }
        catch (error) { fileFailed = true; logRawResponseFailure(error) }
      }
      controller.enqueue(chunk)
    },
  })
  const observed = withResponseMetadata(new Response(tap.readable, response), response)
  function summarize() {
    if (!previewsText) return { contentType, size: response.headers.get('content-length'), message: '二进制响应，仅记录文件元信息' }
    text += decoder.decode()
    if (truncated) return { truncated: true, contentType, text, message: '响应超过 1MB，已截断' }
    if (!sse) {
      try { return JSON.parse(text) } catch { return text }
    }
    const events = text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => {
      const data = line.slice(5).trim()
      try { return JSON.parse(data) } catch { return data }
    })
    return { contentType, events }
  }
  async function finish(failure?: { reason: unknown }): Promise<ObservedResponse> {
    const opened = await file
    if (opened) {
      try { await opened.file.close() }
      catch (error) { fileFailed = true; logRawResponseFailure(error) }
    }
    const raw = opened ? { rawResponseFile: opened.rawResponseFile,
      ...(failure || fileFailed ? { rawResponseIncomplete: true as const } : {}) } : undefined
    return { summary: summarize(), raw, failure }
  }
  const result = body.pipeTo(tap.writable).then(() => finish(), reason => finish({ reason }))
  return { response: observed, result }
}

async function responseSummary(response: Response, category?: string) {
  const contentType = response.headers.get('content-type') || ''
  if (!/json|text|xml|event-stream/i.test(contentType)) {
    void response.body?.cancel().catch(() => {})
    return { contentType, size: response.headers.get('content-length'), message: '二进制响应，仅记录文件元信息' }
  }
  const reader = response.body?.getReader()
  if (!reader) return null
  const readLimit = category === 'image' ? IMAGE_PREVIEW_LIMIT : LIMIT
  const decoder = new TextDecoder()
  let text = '', bytes = 0, truncated = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.length
      if (bytes > readLimit) {
        const remaining = Math.max(0, readLimit - (bytes - value.length))
        if (remaining > 0) text += decoder.decode(value.subarray(0, remaining), { stream: true })
        truncated = true
        void reader.cancel().catch(() => {})
        break
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally { reader.releaseLock() }
  if (truncated) {
    const preview = scrubRawBase64Preview(text).slice(0, TRUNCATED_PREVIEW_CHARS)
    return {
      truncated: true,
      contentType,
      text: preview,
      message: category === 'image' ? '图片响应已省略二进制数据' : '响应超过 1MB，已截断',
    }
  }
  try { return JSON.parse(text) } catch { return text }
}

export const recordedFetch: typeof globalThis.fetch = async (input, init) => {
  const started = Date.now()
  const rawUrl = input instanceof Request ? input.url : String(input)
  const method = init?.method || (input instanceof Request ? input.method : 'GET')
  const meta = context.getStore() || {}
  const comfy = /\/(prompt|history|object_info|system_stats|upload\/image|view)(?:[/?]|$)/.test(rawUrl)
  const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined))
  let body = await bodySummary(init?.body)
  if (body === null && input instanceof Request && input.body) {
    body = { message: 'Request 流请求体未复制' }
  }
  const provider = meta.provider || (comfy ? 'comfyui' : /minimax/i.test(rawUrl) ? 'minimax' : /volces|volcengine/i.test(rawUrl) ? 'volcengine' : /aliyun|dashscope/i.test(rawUrl) ? 'aliyun' : /googleapis|gemini/i.test(rawUrl) ? 'gemini' : 'openai')
  const category = meta.category || (comfy ? 'comfyui' : /image/i.test(rawUrl) ? 'image' : /video|generation\/tasks/i.test(rawUrl) ? 'video' : 'text')
  const model = meta.model || (body as any)?.model
  const requestKey = requestFingerprint({ provider, category, model, taskId: meta.taskId, dramaId: meta.dramaId,
    method, url: rawUrl, headers: Object.fromEntries(headers),
    body: input instanceof Request && input.body && init?.body == null ? { stream: randomUUID() } : await requestBodyIdentity(init?.body, body) })
  let id: number | undefined
  safeWrite(() => {
    id = getInsertId(db.insert(schema.apiCallLogs).values({
      provider, category, model, taskId: meta.taskId, dramaId: meta.dramaId,
      ownerUsername: meta.ownerUsername ?? null, ownerGroupId: meta.ownerGroupId ?? null,
      requestKey,
      method, url: redactUrl(rawUrl), status: 'pending', request: serialize({ ...requestParameters(method, redactUrl(rawUrl)), headers: Object.fromEntries(headers), body }), createdAt: new Date().toISOString(),
    }).run())
    if (id! % 100 === 0) db.run(sql`DELETE FROM api_call_logs WHERE id < (SELECT id FROM api_call_logs ORDER BY id DESC LIMIT 1 OFFSET 4999)`)
  })
  try {
    const response = await globalThis.fetch(input, init)
    if (id) {
      safeWrite(() => { db.update(schema.apiCallLogs).set({ statusCode: response.status }).where(eq(schema.apiCallLogs.id, id!)).run() })
      const contentType = response.headers.get('content-type') || ''
      const sse = /^text\/event-stream\b/i.test(contentType)
      const observed = response.body && (sse || category === 'text')
        ? observeResponse(response, response.body, contentType, sse, category === 'text' && dbPath !== ':memory:' ? id : undefined)
        : undefined
      const result: Promise<ObservedResponse> = observed?.result ?? responseSummary(response.clone(), category).then(summary => ({ summary }))
      void result.then(({ summary, raw, failure }) => safeWrite(() => {
        const emptyClaude = !failure && sse && isClaudeModel(model) && /\/v1\/messages\/?(?:\?|$)/i.test(rawUrl) && isEmptyClaudeStream(summary)
        db.update(schema.apiCallLogs).set({ status: response.ok && !failure && !emptyClaude ? 'success' : 'error', durationMs: Date.now() - started,
          ...(!failure || category === 'text' ? { response: serialize({ headers: Object.fromEntries(response.headers), body: summary }, raw) } : {}),
          ...(failure ? { error: String((failure.reason as Error | undefined)?.message ?? failure.reason ?? '响应读取已取消') }
            : emptyClaude ? { error: 'Claude 接口返回空响应，未生成正文或工具调用' } : {}),
        }).where(eq(schema.apiCallLogs.id, id!)).run()
      })).catch(error => safeWrite(() => {
        db.update(schema.apiCallLogs).set({ status: 'error', durationMs: Date.now() - started, error: String(error?.message ?? error ?? '响应读取已取消') }).where(eq(schema.apiCallLogs.id, id!)).run()
      }))
      if (observed) return observed.response
    }
    return response
  } catch (error: any) {
    if (id) safeWrite(() => { db.update(schema.apiCallLogs).set({ status: 'error', durationMs: Date.now() - started, error: serialize(networkFailure(error)) }).where(eq(schema.apiCallLogs.id, id!)).run() })
    throw error
  }
}
