import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { joinProviderUrl } from '../src/services/adapters/url'
import { claudeMessagesBaseUrl, claudeMessagesHeaders, isClaudeModel } from '../src/services/claude-messages.js'
import { normalizeTextModelJson } from '../src/services/text-model-structured-output.js'

const source = readFileSync(new URL('../src/routes/aiConfigs.ts', import.meta.url), 'utf8')
const helpers = source.slice(source.indexOf('function bearerHeaders('), source.indexOf('// GET /ai-configs?'))
const route = source.slice(source.indexOf("app.post('/test',"), source.indexOf('// GET /ai-configs/:id'))

async function probe(status: number, response = '', body: Record<string, unknown> = { service_type: 'video', provider: 'volcengine', base_url: 'https://ark.cn-beijing.volces.com/api/plan/v3', model: ['doubao-seedance-2.0-mini'], api_key: 'test-key' }) {
  let handler: any
  let request: any
  const context = {
    URL, joinProviderUrl,
    claudeMessagesBaseUrl, claudeMessagesHeaders, isClaudeModel, normalizeTextModelJson,
    app: { post: (_path: string, fn: any) => { handler = fn } },
    isOfficialProvider: () => true,
    isMidjourneyImageConfig: () => false,
    withApiCallContext: (_meta: unknown, fn: () => unknown) => fn(),
    redactUrl: (url: string) => url,
    logTaskProgress: () => {}, logTaskSuccess: () => {}, logTaskError: () => {},
    success: (_c: any, payload: any) => payload,
    fetch: async (url: string, options: any) => {
      request = { url, ...options }
      return { ok: status >= 200 && status < 300, status, statusText: String(status), text: async () => response }
    },
  }
  runInNewContext(ts.transpileModule(helpers + route, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
  const result = await handler({ req: { json: async () => body } })
  return { result, request }
}

test('302 text probe uses its documented read-only model listing with bearer auth', async () => {
  for (const baseUrl of ['https://api.302.ai', 'https://api.302.ai/v1/', 'https://api.302ai.com', 'https://api.302ai.com/v1/']) {
    const { request, result } = await probe(200, '{"data":[{"id":"test"}]}', {
      service_type: 'text', provider: '302ai', base_url: baseUrl, model: ['test'], api_key: 'test-key',
    })
    assert.equal(request.method, 'GET')
    assert.equal(request.url, `${new URL(baseUrl).origin}/v1/models?llm=1&include_custom_models=1`)
    assert.equal(request.headers.Authorization, 'Bearer test-key')
    assert.equal(request.body, undefined)
    assert.equal(result.ok, true)
    assert.equal(result.response_preview, '')
    assert.match(result.message, /模型生成权限尚未验证/)
  }
})

test('Claude text probes generate a small JSON Schema reply through native Messages', async () => {
  const nativeResponse = JSON.stringify({ type: 'message', stop_reason: 'end_turn', content: [
    { type: 'thinking', thinking: 'internal reasoning' },
    { type: 'text', text: '```json\n{"answer":' },
    { type: 'text', text: '"OK"}\n```' },
  ] })
  const endpoints = [
    { provider: '302ai', baseUrl: 'https://api.302.ai/v1/chat/completions', model: 'claude-haiku-5-5', auth: 'authorization' },
    { provider: 'aicost', baseUrl: 'https://www.aicost.me/v1', model: 'anthropic/claude-opus-5.5', auth: 'authorization' },
    { provider: 'openai', baseUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-6', auth: 'x-api-key' },
  ]
  for (const { provider, baseUrl, model, auth } of endpoints) {
    const { request, result } = await probe(200, nativeResponse, {
      service_type: 'text', provider, base_url: baseUrl, model: [model, 'another-model'], api_key: 'test-key',
    })
    assert.equal(request.method, 'POST')
    assert.equal(request.url, `${new URL(baseUrl).origin}/v1/messages`)
    const headers = new Headers(request.headers)
    assert.equal(headers.get(auth), auth === 'authorization' ? 'Bearer test-key' : 'test-key')
    assert.equal(headers.get(auth === 'authorization' ? 'x-api-key' : 'authorization'), null)
    assert.equal(headers.get('anthropic-version'), '2023-06-01')
    const body = JSON.parse(request.body)
    assert.equal(body.model, model)
    assert.equal(body.max_tokens, 128)
    assert.equal(body.stream, false)
    assert.ok(!('temperature' in body) && !('thinking' in body))
    assert.deepEqual(body.output_config.format, {
      type: 'json_schema', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false },
    })
    assert.equal(result.ok, true)
    assert.equal(result.reachable, true)
    assert.equal(result.response_preview, 'OK')
    assert.match(result.message, /已返回可用正文/)
  }
})

test('Claude HTTP 200 responses require a usable message body', async () => {
  const options = {
    service_type: 'text', provider: '302ai', base_url: 'https://api.302ai.com/v1', model: 'claude-haiku-5-5', api_key: 'test-key',
  }
  for (const body of [
    { type: 'error', error: { message: 'unexpected success status' } },
    { type: 'message', content: [{ type: 'thinking', thinking: 'internal reasoning' }] },
    { type: 'message', content: [{ type: 'text', text: '{"answer":" "}' }] },
    { type: 'message', content: [{ type: 'text', text: 'malformed reply' }] },
    { type: 'message', stop_reason: 'refusal', content: [{ type: 'text', text: '{"answer":"refused"}' }] },
  ]) {
    const { result } = await probe(200, JSON.stringify(body), options)
    assert.equal(result.ok, false)
    assert.equal(result.reachable, true)
    assert.equal(result.response_preview, '')
    assert.match(result.message, /有效正文/)
  }

  const { result } = await probe(401, '{"type":"error","error":{"message":"invalid key"}}', options)
  assert.equal(result.ok, false)
  assert.match(result.message, /认证失败/)
  assert.match(result.response_preview, /invalid key/)
})

test('a Claude-looking name does not change a non-text probe', async () => {
  const { request, result } = await probe(200, '{}', {
    service_type: 'image', provider: '302ai', base_url: 'https://api.302.ai/v1', model: ['claude-image-test'], api_key: 'test-key',
  })
  assert.equal(request.method, 'GET')
  assert.equal(request.url, 'https://api.302.ai/v1/models?include_custom_models=1')
  assert.equal(result.ok, true)
})

test('a malformed Claude base URL returns a connection failure without sending a request', async () => {
  const { request, result } = await probe(200, '', {
    service_type: 'text', provider: 'openai', base_url: 'api.anthropic.com', model: 'claude-haiku-5-5', api_key: 'test-key',
  })
  assert.equal(request, undefined)
  assert.equal(result.ok, false)
  assert.equal(result.reachable, false)
  assert.match(result.message, /Base URL 无效/)
})

test('302 image probe does not limit listing to text models', async () => {
  const { request } = await probe(200, '{}', {
    service_type: 'image', provider: '302ai', base_url: 'https://api.302ai.com/v1', model: ['gpt-image-1'], api_key: 'test-key',
  })
  assert.equal(request.url, 'https://api.302ai.com/v1/models?include_custom_models=1')
  assert.equal(request.headers.Authorization, 'Bearer test-key')
})

test('Gemini text probe requests a JSON Schema response', async () => {
  const { request, result } = await probe(200, '{}', {
    service_type: 'text', provider: 'gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta', model: ['gemini-2.5-flash'], api_key: 'test-key',
  })
  const body = JSON.parse(request.body)
  assert.equal(body.generationConfig.responseMimeType, 'application/json')
  assert.equal(body.generationConfig.responseSchema.type, 'OBJECT')
  assert.equal(body.generationConfig.responseSchema.properties.answer.type, 'STRING')
  assert.deepEqual(body.generationConfig.responseSchema.required, ['answer'])
  assert.equal(result.ok, true)
})

test('302 video probe checks credentials through the authenticated model listing', async () => {
  const { request, result } = await probe(200, '{}', {
    service_type: 'video', provider: '302ai', base_url: 'https://api.302ai.com/v1/', model: ['test'], api_key: 'test-key',
  })
  assert.equal(request.url, 'https://api.302ai.com/v1/models?include_custom_models=1')
  assert.equal(request.method, 'GET')
  assert.equal(request.headers.Authorization, 'Bearer test-key')
  assert.equal(result.ok, true)
})

test('video probe validates auth with a read-only request and hides historical media', async () => {
  const { result, request } = await probe(200, '{"items":[{"video_url":"private-history"}]}')
  assert.equal(request.method, 'GET')
  assert.equal(request.url, 'https://ark.cn-beijing.volces.com/api/plan/v3/contents/generations/tasks?page_size=1')
  assert.equal(request.headers.Authorization, 'Bearer test-key')
  assert.equal(request.body, undefined)
  assert.equal(result.ok, true)
  assert.equal(result.response_preview, '')
  assert.match(result.message, /未生成视频/)
  assert.match(result.message, /模型生成权限尚未验证/)
})

for (const [status, message] of [[400, /请求被拒绝/], [401, /认证失败/], [403, /访问被拒绝/], [404, /测试未通过/], [429, /测试未通过/]] as const) {
  test(`HTTP ${status} is not a successful configuration test`, async () => {
    const { result } = await probe(status, '{"error":{"message":"upstream error"}}')
    assert.equal(result.ok, false)
    assert.match(result.message, message)
    assert.match(result.response_preview, /upstream error/)
  })
}
