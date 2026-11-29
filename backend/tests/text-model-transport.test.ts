import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { generateStructuredAgent } from '../src/services/structured-agent.js'

const providers = [
  { provider: '302ai', baseUrl: 'https://api.302ai.com', model: 'gpt-4o', endpoint: '/v1/chat/completions' },
  { provider: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-6.1-terra', endpoint: '/v1/responses' },
  { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', endpoint: '/v1beta/models/gemini-2.5-flash:generateContent' },
  { provider: 'volcengine', baseUrl: 'https://ark.cn-beijing.volces.com', model: 'doubao-seed-1-6-250615', endpoint: '/api/v3/chat/completions' },
  { provider: 'aicost', baseUrl: 'https://www.aicost.me', model: 'gemini-4-neon', endpoint: '/v1/chat/completions' },
]
const claudeProviders = [
  { provider: '302ai', baseUrl: 'https://api.302ai.com', model: 'claude-haiku-5-5', endpoint: '/v1/messages' },
  { provider: 'aicost', baseUrl: 'https://www.aicost.me', model: 'claude-opus-5-5', endpoint: '/v1/messages' },
]
const wolfClaude = { provider: 'openai', baseUrl: 'https://wolfai.top', model: 'claude-opus-5-5', endpoint: '/v1/messages' }
const reply = '测试回复'

function chatReply(model: string, stream: boolean, content = reply, finishReason: string | null = 'stop') {
  const base = { id: 'chat_test', created: 1, model }
  if (!stream) return Response.json({
    ...base, object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
  })
  const chunk = { ...base, object: 'chat.completion.chunk' }
  const first = (content.startsWith('{"answer":"') ? '{"answer":"'.length : 0) + 2
  const frames = [
    { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: content.slice(0, first) }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: { content: content.slice(first) }, finish_reason: null }] },
    ...(finishReason ? [{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }] : []),
  ]
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function claudeMessage(model: string, content: object[], stopReason = 'end_turn') {
  return Response.json({
    id: 'msg_test', type: 'message', role: 'assistant', model, stop_sequence: null, stop_reason: stopReason,
    content, usage: { input_tokens: 1, output_tokens: 2 },
  })
}

function emptyClaudeStream() {
  return new Response('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":0}}\n\n' +
    'event: message_stop\ndata: {"type":"message_stop"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

function claudeReply(model: string, stream: boolean, content: string) {
  if (!stream) return claudeMessage(model, [{ type: 'text', text: content }])
  const message = { id: 'msg_test', type: 'message', role: 'assistant', model, stop_sequence: null }
  const split = '{"answer":"'.length + 2
  const frames = [
    { type: 'message_start', message: { ...message, stop_reason: null, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...[content.slice(0, split), content.slice(split)].map(text => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ]
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

test('text provider transport keeps only interactive assistant replies streaming', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'text-transport-'))
  const oldPath = process.env.SQLITE_PATH
  const oldMysql = process.env.MYSQL_AUTO_IMPORT
  process.env.SQLITE_PATH = join(dir, 'fixture.sqlite3')
  process.env.MYSQL_AUTO_IMPORT = 'false'
  let closeDatabase: (() => void) | undefined
  t.after(async () => {
    closeDatabase?.()
    if (oldPath === undefined) delete process.env.SQLITE_PATH
    else process.env.SQLITE_PATH = oldPath
    if (oldMysql === undefined) delete process.env.MYSQL_AUTO_IMPORT
    else process.env.MYSQL_AUTO_IMPORT = oldMysql
    await rm(dir, { recursive: true, force: true })
  })

  const sent: { endpoint: string; stream?: boolean; query: string; outputLimitKeys: string[] }[] = []
  const novelRequests: { schema: { type: string; required: string[] }; toolKeys: string[] }[] = []
  const chatSchemas: { type: string; required: string[]; properties: Record<string, { type: string }> }[] = []
  const nativeRequests: { model: string; stream?: boolean; max_tokens: number; tools?: { name: string }[];
    output_config: { format: { type: string; schema: { required: string[] } } } }[] = []
  let nextChatReply: { content: string; finishReason: string | null } | undefined
  let emptyNativeReply = false
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const originFixtures = [...providers, ...claudeProviders, wolfClaude].filter(provider => provider.baseUrl === url.origin)
    assert.ok(originFixtures.length, 'no provider request may leave the mock')
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    if (method === 'GET') {
      const id = decodeURIComponent(url.pathname.split('/').at(-1)!)
      return Response.json({ id, max_output_tokens: id === 'claude-haiku-5-5' ? 128_000 : 16_384, max_input_tokens: 100_000 })
    }
    const body = JSON.parse(String(init?.body))
    const fixture = originFixtures.find(provider => provider.model === body.model) ?? originFixtures.find(provider => provider.provider === 'gemini')
    assert.ok(fixture, `no fixture for model ${body.model}`)
    assert.equal(url.pathname, fixture.endpoint)
    const outputSchema = body.response_format?.json_schema?.schema ??
      body.text?.format?.schema ?? body.generationConfig?.responseSchema ?? body.output_config?.format?.schema
    const isNovel = !!outputSchema?.properties?.storyboardTitle
    if (isNovel) novelRequests.push({ schema: outputSchema, toolKeys: ['tools', 'tool_choice', 'toolConfig'].filter(key => key in body) })
    const chatKey = outputSchema?.properties?.answer ? 'answer' : outputSchema?.properties?.summary ? 'summary' : undefined
    if (chatKey) chatSchemas.push(outputSchema)
    const content = chatKey === 'summary' ? '```json\n' + JSON.stringify({ summary: reply }) + '\n```'
      : chatKey === 'answer' ? JSON.stringify({ answer: reply }) : isNovel ? JSON.stringify({ storyboardTitle: reply }) : reply
    const outputLimitKeys = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'].filter(key => key in body)
    if ('maxOutputTokens' in (body.generationConfig ?? {})) outputLimitKeys.push('generationConfig.maxOutputTokens')
    sent.push({ endpoint: url.pathname, stream: body.stream, query: url.search, outputLimitKeys })
    if (fixture.endpoint.endsWith('/messages')) {
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('authorization'), 'Bearer fixture')
      assert.equal(headers.get('anthropic-version'), '2023-06-01')
      for (const key of ['temperature', 'top_p', 'top_k', 'response_format']) assert.ok(!(key in body), key)
      nativeRequests.push(body)
      if (chatKey === 'answer' && (emptyNativeReply || (fixture === wolfClaude && body.stream))) return emptyClaudeStream()
      if (body.tools) {
        assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ['read_fixture', 'save_fixture'])
        const messages: { content: { type: string; tool_use_id?: string; content?: string }[] }[] = body.messages
        const receipts = messages.flatMap(message => message.content).filter(part => part.type === 'tool_result')
        if (!receipts.length) return claudeMessage(fixture.model, [{ type: 'tool_use', id: 'toolu_read', name: 'read_fixture', input: {} }], 'tool_use')
        assert.equal(receipts[0]?.tool_use_id, 'toolu_read')
        assert.deepEqual(JSON.parse(receipts[0]?.content ?? ''), { text: '完整原文' })
        if (receipts.length === 1) return claudeMessage(fixture.model, [{
          type: 'tool_use', id: 'toolu_save', name: 'save_fixture', input: { text: '修改稿' },
        }], 'tool_use')
        assert.equal(receipts[1]?.tool_use_id, 'toolu_save')
        assert.deepEqual(JSON.parse(receipts[1]?.content ?? ''), { saved: true })
      }
      return claudeReply(fixture.model, body.stream === true, content)
    }
    if (fixture.endpoint.endsWith('/chat/completions')) {
      const override = chatKey === 'answer' ? nextChatReply : undefined
      if (override) nextChatReply = undefined
      return chatReply(fixture.model, body.stream === true, override?.content ?? content, override ? override.finishReason : 'stop')
    }
    if (fixture.provider === 'openai') return Response.json({
      id: 'resp_test', object: 'response', created_at: 1, model: fixture.model,
      output: [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: content, annotations: [] }] }],
      usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
    })
    return Response.json({
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: content }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 },
    })
  })

  const { db, schema } = await import('../src/db/index.js')
  closeDatabase = () => db.$client.close()
  const [{ Agent }, { resolveScriptVideoTextModel }, { createAiChatRoutes }, { createChatRunner }, { createNovelTextRunner }] = await Promise.all([
    import('@mastra/core/agent'),
    import('../src/agents/index.js'),
    import('../src/routes/ai-chat.js'),
    import('../src/services/ai-chat-service.js'),
    import('../src/services/novel-storyboard-agent.js'),
  ])
  const timestamp = new Date().toISOString()
  function registerConfig({ provider, baseUrl, model, endpoint }: typeof providers[number]) {
    const row = db.insert(schema.aiServiceConfigs).values({
      serviceType: 'text', provider, baseUrl, model: JSON.stringify([model]),
      name: provider, isActive: true, apiKey: 'fixture', createdAt: timestamp, updatedAt: timestamp,
      ...(endpoint.endsWith('/messages') ? { settings: '{"temperature":0.7}' } : {}),
    }).returning().get()
    return { provider, model, configId: row.id, endpoint }
  }
  const configs = providers.map(registerConfig)
  const nativeConfigs = claudeProviders.map(registerConfig)
  const wolfConfig = registerConfig(wolfClaude)

  for (const { provider, model, configId, endpoint } of configs) {
    await t.test(provider + ' Agent.generate sends one JSON request', async () => {
      const resolved = await resolveScriptVideoTextModel(model, configId, false)
      const agent = new Agent({ id: 'generate-fixture', name: 'Generate fixture', model: resolved.model, instructions: '写一句回复。' })
      const before = sent.length
      const output = await agent.generate('测试', { maxSteps: 1 })
      assert.equal(output.text, reply)
      assert.equal(sent.length, before + 1)
      const request = sent[before]
      assert.equal(request.endpoint, endpoint)
      assert.equal(request.query, '')
      assert.equal(request.stream, provider === 'gemini' ? undefined : false)
      assert.deepEqual(request.outputLimitKeys, [])
    })
  }

  const { model, configId, endpoint } = configs[0]
  const selection = { model, configId }
  const app = createAiChatRoutes()
  const json = (body: unknown) => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function openChat(modelSelection = selection) {
    const created = await app.request('/sessions', json({ model: modelSelection }))
    assert.equal(created.status, 201)
    const { data: session } = await created.json()
    return session.id
  }

  await t.test('chat sends a JSON Schema upstream and streams just the answer through SSE', async () => {
    const sessionId = await openChat()
    const before = sent.length
    const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '测试' }))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    const events = await response.text()
    assert.match(events, /event: delta\s+data: \{"delta":"测试"\}/u)
    assert.match(events, /event: delta\s+data: \{"delta":"回复"\}/u)
    assert.match(events, /event: done/u)
    assert.doesNotMatch(events, /"answer"/u)
    assert.deepEqual(sent.slice(before), [{ endpoint, stream: true, query: '', outputLimitKeys: [] }])
    assert.deepEqual(chatSchemas.at(-1)?.required, ['answer'])
    assert.equal(chatSchemas.at(-1)?.properties.answer?.type, 'string')
  })

  await t.test('chat streams a fenced provider response and saves just the decoded answer', async () => {
    const sessionId = await openChat()
    const before = sent.length
    nextChatReply = { content: '```json\n' + JSON.stringify({ answer: reply }) + '\n```', finishReason: 'stop' }
    const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '保留原话' }))
    const events = await response.text()
    assert.match(events, /event: delta\s+data: \{"delta":"测试回复"\}/u)
    assert.match(events, /event: done/u)
    assert.doesNotMatch(events, /"answer"|```/u)
    assert.equal(sent.length - before, 1)
  })

  await t.test('chat retains only the answer prefix when the provider disconnects or returns invalid JSON', async () => {
    for (const finishReason of [null, 'stop']) {
      const sessionId = await openChat()
      const before = sent.length
      const openingFence = finishReason === null ? '```json\n' : ''
      nextChatReply = { content: openingFence + '{"answer":"已有正文', finishReason }
      const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '保留原话' }))
      const events = await response.text()
      assert.match(events, /event: error/u)
      assert.doesNotMatch(events, /event: done/u)
      const row = await app.request('/sessions/' + sessionId)
      const { data } = await row.json()
      assert.deepEqual(data.messages.map(({ role, content }: { role: string; content: string }) => [role, content]), [
        ['user', '保留原话'], ['assistant', '已有正文'],
      ])
      assert.ok(data.messages[1].error)
      assert.deepEqual(sent.slice(before), [{ endpoint, stream: true, query: '', outputLimitKeys: [] }])
    }
  })

  await t.test('an invalid free-form response cannot become a completed answer', async () => {
    const sessionId = await openChat()
    nextChatReply = { content: '这是模型未包裹的文本', finishReason: 'stop' }
    const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '保留原话' }))
    const events = await response.text()
    assert.match(events, /event: error/u)
    assert.doesNotMatch(events, /event: done|event: delta|未包裹/u)
  })

  await t.test('Wolf Claude chat delivers and saves the answer from non-streaming Messages in one request', async () => {
    const sessionId = await openChat(wolfConfig)
    const before = nativeRequests.length
    const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '测试' }))
    const events = await response.text()
    assert.match(events, /event: delta\s+data: \{"delta":"测试回复"\}/u)
    assert.match(events, /event: done/u)
    assert.doesNotMatch(events, /event: error|"answer"/u)
    const { data } = await (await app.request('/sessions/' + sessionId)).json()
    assert.equal(data.messages.at(-1).content, reply)
    assert.deepEqual(nativeRequests.slice(before).map(request => request.stream === true), [false])
    assert.deepEqual(nativeRequests.at(-1)?.output_config.format.schema.required, ['answer'])
  })

  await t.test('a completed Messages stream without text reports an empty response', async () => {
    const sessionId = await openChat(nativeConfigs[0])
    emptyNativeReply = true
    try {
      const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '测试' }))
      const events = await response.text()
      assert.match(events, /event: error\s+data: .*文字模型未返回回复正文/u)
      assert.doesNotMatch(events, /event: done|event: delta/u)
    } finally {
      emptyNativeReply = false
    }
  })

  for (const config of configs) {
    await t.test(config.provider + ' chat context summary sends a JSON Schema and accepts fenced JSON', async () => {
      const runner = await createChatRunner({ model: config.model, configId: config.configId })
      const before = sent.length
      const text = await runner.summarize({ instructions: '总结。', prompt: '测试', signal: new AbortController().signal })
      assert.equal(text, reply)
      assert.deepEqual(sent.slice(before), [{ endpoint: config.endpoint, stream: config.provider === 'gemini' ? undefined : false, query: '', outputLimitKeys: [] }])
      assert.deepEqual(chatSchemas.at(-1)?.required, ['summary'])
      assert.equal(chatSchemas.at(-1)?.properties.summary?.type.toLowerCase(), 'string')
    })
  }

  for (const { provider, model, configId } of nativeConfigs) {
    const maxTokens = model === 'claude-haiku-5-5' ? 125_000 : 16_384
    await t.test(`${provider} Claude 聊天流式正文和非流式摘要均使用 Messages JSON Schema`, async () => {
      const nativeSelection = { model, configId }
      const sessionId = await openChat(nativeSelection)
      const before = nativeRequests.length
      const response = await app.request('/sessions/' + sessionId + '/messages', json({ content: '测试' }))
      assert.equal(response.status, 200)
      const events = await response.text()
      assert.match(events, /event: delta\s+data: \{"delta":"测试"\}/u)
      assert.match(events, /event: delta\s+data: \{"delta":"回复"\}/u)
      assert.match(events, /event: done/u)
      assert.doesNotMatch(events, /"answer"/u)
      const runner = await createChatRunner(nativeSelection)
      const summary = await runner.summarize({ instructions: '总结。', prompt: '测试', signal: new AbortController().signal })
      assert.equal(summary, reply)
      const requests = nativeRequests.slice(before)
      assert.deepEqual(requests.map(request => request.model), [model, model])
      assert.deepEqual(requests.map(request => request.stream === true), [true, false])
      assert.deepEqual(requests.map(request => request.max_tokens), [maxTokens, maxTokens])
      assert.deepEqual(requests.map(request => request.output_config.format.type), ['json_schema', 'json_schema'])
      assert.deepEqual(requests.map(request => request.output_config.format.schema.required), [['answer'], ['summary']])
      assert.ok(requests.every(request => request.tools === undefined))
    })

    await t.test(`${provider} Claude 智能体在每个 Messages 请求发送 JSON Schema 并执行读存工具`, async () => {
      const { model: sdkModel } = await resolveScriptVideoTextModel(model, configId, false)
      const saved: string[] = []
      const agent = new Agent({ id: 'claude-tools-fixture', name: '读存测试', model: sdkModel, maxRetries: 0, instructions: '读取后提交修改稿。', tools: {
        read_fixture: createTool({ id: 'read_fixture', description: '读取完整原文', inputSchema: z.object({}),
          execute: async () => ({ text: '完整原文' }),
        }),
        save_fixture: createTool({ id: 'save_fixture', description: '保存修改稿', inputSchema: z.object({ text: z.string() }),
          execute: async ({ text }) => { saved.push(text); return { saved: true } },
        }),
      } })
      const before = nativeRequests.length
      const result = await generateStructuredAgent(agent, '先读取，再保存。', { maxSteps: 3 })
      assert.equal(result.text, reply)
      assert.deepEqual(saved, ['修改稿'])
      const requests = nativeRequests.slice(before)
      assert.equal(requests.length, 3)
      assert.ok(requests.every(request => !request.stream && request.max_tokens === maxTokens))
      assert.ok(requests.every(request => request.output_config.format.type === 'json_schema'))
      assert.ok(requests.every(request => request.output_config.format.schema.required[0] === 'answer'))
    })
  }

  for (const { provider, model, configId, endpoint } of configs) {
    await t.test(provider + ' novel storyboarding sends a JSON Schema without an output limit', async () => {
      const runner = await createNovelTextRunner({ model, configId })
      const before = sent.length
      const schemasBefore = novelRequests.length
      const schema = z.object({ storyboardTitle: z.string() })
      const text = await runner({ instructions: '生成分镜。', message: '测试', schema, signal: new AbortController().signal })
      assert.deepEqual(JSON.parse(text), { storyboardTitle: reply })
      assert.deepEqual(sent.slice(before), [{ endpoint, stream: provider === 'gemini' ? undefined : false, query: '', outputLimitKeys: [] }])
      assert.equal(novelRequests.length, schemasBefore + 1)
      assert.deepEqual(novelRequests[schemasBefore]!.schema.required, ['storyboardTitle'])
      assert.deepEqual(novelRequests[schemasBefore]!.toolKeys, [])
    })
  }
})
