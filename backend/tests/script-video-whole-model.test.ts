import test from 'node:test'
import assert from 'node:assert/strict'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { createClaudeMessagesModel } from '../src/agents/anthropic-model.js'
import { runScriptVideoWholeModel } from '../src/services/script-video-whole-model.js'
import { ScriptVideoAIError } from '../src/services/script-video-types.js'

const request = {
  instructions: '测试',
  message: '写本集',
  schema: z.object({ production: z.object({}), cards: z.array(z.object({})) }),
}
const timingPlan = { durations: [24, 29] }
const production = { title: '制作规格' }
const card = { title: '括号 } ]、引号" 与反斜线\\', shots: [{ action: '甲起身。' }] }

function completion(message: object, finish = 'stop', usage?: object) {
  return {
    id: 'fixture-studio',
    object: 'chat.completion',
    model: 'test-model',
    created: 1,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
    usage,
  }
}
/** Exercises the actual OpenAI-compatible SDK without a network connection. */
function localProvider() {
  let requests = 0
  let sent: Record<string, unknown> = {}
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  const model = createOpenAI({
    apiKey: 'test', baseURL: 'http://fixture.invalid',
    fetch: async (_input, init) => {
      requests++
      sent = JSON.parse(String(init?.body))
      started.resolve()
      return reply.promise
    },
  }).chat('test-model')
  return {
    started: started.promise, reply: reply.resolve,
    resolveModel: async () => ({ model }), requests: () => requests, sent: () => sent,
  }
}

type ObjectResponseSchema = { type: 'object'; required?: string[]; properties: Record<string, object> }
type UnionResponseSchema = { anyOf: ObjectResponseSchema[] }
type ChatResponseFormat = { type: string; json_schema: { name: string; strict: boolean; schema: ObjectResponseSchema } }

test('a single nonstreaming request checkpoints the timing plan, production, and cards after the full response', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request,
    onTimingPlan: (value) => { saved.push(value) },
    onProduction: (value) => { saved.push(value) },
    onCard: (value, index) => {
      assert.equal(saved.length - 2, index)
      saved.push(value)
    },
  }, local.resolveModel)
  await local.started
  const draft = { cards: [card, { title: '第二段' }], production, timingPlan }
  const bytes = new TextEncoder().encode(JSON.stringify(completion({ content: JSON.stringify(draft) })))
  const body = new TransformStream<Uint8Array, Uint8Array>()
  const writer = body.writable.getWriter()
  local.reply(new Response(body.readable, { headers: { 'Content-Type': 'application/json' } }))
  await writer.write(bytes)
  assert.deepEqual(saved, [])
  await writer.close()
  assert.deepEqual(await response, draft)
  assert.deepEqual(saved, [timingPlan, production, ...draft.cards])
  assert.equal(local.requests(), 1)
  assert.notEqual(local.sent().stream, true)
  assert.equal((local.sent().response_format as ChatResponseFormat).type, 'json_schema')
  assert.ok(!('tools' in local.sent()) && !('tool_choice' in local.sent()))
  assert.ok(!('max_tokens' in local.sent()) && !('max_completion_tokens' in local.sent()))
})

test('a broken JSON response reports the disconnect without invoking callbacks or replaying the request', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request,
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  const rejected = assert.rejects(response, (error: Error) => {
    assert.match(String(error.cause ?? error), /connection closed/)
    return true
  })
  await local.started
  const bytes = new TextEncoder().encode(JSON.stringify(completion({ content: JSON.stringify({ cards: [card] }) })))
  const body = new TransformStream<Uint8Array, Uint8Array>()
  const writer = body.writable.getWriter()
  local.reply(new Response(body.readable, { headers: { 'Content-Type': 'application/json' } }))
  await writer.write(bytes.slice(0, -15))
  await writer.abort(new Error('connection closed'))
  await rejected
  assert.deepEqual(saved, [])
  assert.equal(local.requests(), 1)
  assert.notEqual(local.sent().stream, true)
})

test('output token exhaustion keeps completed cards, reports reasoning usage, and never starts another request', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request,
    onProduction: (value) => { saved.push(value) },
    onCard: (value) => { saved.push(value) },
  }, local.resolveModel)
  const rejected = assert.rejects(response, (error: any) => {
    assert.equal(error.code, 'OUTPUT_TRUNCATED')
    const message = error.message.replaceAll(',', '')
    assert.match(message, /32768/)
    assert.match(message, /32767/)
    return true
  })
  const partial = '{"production":' + JSON.stringify(production) + ',"cards":[' + JSON.stringify(card) + ',{"title":"未完'
  local.reply(Response.json(completion({ content: partial }, 'length', {
    prompt_tokens: 75804, completion_tokens: 32768, total_tokens: 108572,
    completion_tokens_details: { reasoning_tokens: 32767 },
  })))
  await rejected
  assert.deepEqual(saved, [production, card])
  assert.equal(local.requests(), 1)
})

test('repair and continuity review send their own JSON Schema and accept their result', async () => {
  for (const [mode, schema, draft, expected] of [
    ['repair', z.object({ patches: z.array(z.object({})) }), { patches: [] }, /\bpatches\b/u],
    ['continuity_review', z.object({
      passed: z.boolean(), continuityReview: z.string(), issues: z.array(z.object({})),
    }), { passed: true, continuityReview: '衔接完整', issues: [] }, /\bpassed\b.*\bcontinuityReview\b.*\bissues\b/u],
  ] as const) {
    const local = localProvider()
    const response = runScriptVideoWholeModel({ ...request, mode, schema }, local.resolveModel)
    await local.started
    local.reply(Response.json(completion({ content: JSON.stringify(draft) })))
    assert.deepEqual(await response, draft)
    const format = local.sent().response_format as ChatResponseFormat
    assert.equal(format.type, 'json_schema')
    assert.equal(format.json_schema.schema.type, 'object')
    assert.deepEqual(Object.keys(format.json_schema.schema.properties), [...Object.keys(draft), 'question'])
    const messages = local.sent().messages as { role: string; content: string }[]
    assert.match(messages[0].content, expected)
    assert.doesNotMatch(messages[0].content, /\b(?:timingPlan|cards)\b/u)
    assert.ok(!('tools' in local.sent()) && !('tool_choice' in local.sent()))
  }
})

test('nonstreaming JSON preserves the actual card index', async () => {
  const local = localProvider()
  const saved: number[] = []
  const response = runScriptVideoWholeModel({
    ...request, onCard: (_card, index) => { saved.push(index) },
  }, local.resolveModel)
  local.reply(Response.json(completion({ content: '{"cards":[null,' + JSON.stringify(card) + ']}' }, 'stop')))
  assert.deepEqual(await response, { cards: [null, card] })
  assert.deepEqual(saved, [1])
  assert.equal(local.requests(), 1)
  assert.ok(!('max_tokens' in local.sent()) && !('max_completion_tokens' in local.sent()))
})

test('a provider HTTP 429 is returned after exactly one HTTP request', async () => {
  let count = 0
  const model = createOpenAI({ apiKey: 'test', fetch: async () => {
    count++
    return Response.json({ error: { message: 'rate limited', type: 'rate_limit_error', code: 'rate_limit_error', param: null } }, { status: 429 })
  } }).chat('test-model')
  await assert.rejects(runScriptVideoWholeModel(request, async () => ({ model })), /rate limited/)
  assert.equal(count, 1)
})

test('a provider that rejects JSON Schema is reported without falling back to tools', async () => {
  const local = localProvider()
  const response = runScriptVideoWholeModel({ ...request, stream: true }, local.resolveModel)
  const rejected = assert.rejects(response, { code: 'MODEL_FAILED', message: /JSON Schema/u })
  local.reply(Response.json({
    error: { message: 'response_format json_schema is not supported', type: 'invalid_request_error', param: 'response_format' },
  }, { status: 400 }))
  await rejected
  assert.equal(local.requests(), 1)
  assert.equal((local.sent().response_format as ChatResponseFormat).type, 'json_schema')
  assert.ok(!('tools' in local.sent()))
})

function toolSubmission(name: string, args: string) {
  return { tool_calls: [{ id: 'legacy-tool', type: 'function', function: { name, arguments: args } }] }
}

test('a valid unsolicited draft tool response is saved from the JSON Schema request', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const draft = { production, cards: [card] }
  const response = runScriptVideoWholeModel({
    ...request, onCard: value => { saved.push(value) },
  }, local.resolveModel)
  local.reply(Response.json(completion(toolSubmission('submit_draft', JSON.stringify(draft)), 'tool_calls')))
  assert.deepEqual(await response, draft)
  assert.deepEqual(saved, [card])
  assert.equal((local.sent().response_format as ChatResponseFormat).type, 'json_schema')
  assert.ok(!('tools' in local.sent()) && !('tool_choice' in local.sent()))
  assert.equal(local.requests(), 1)
})

test('JSON in the response body takes precedence over unsolicited tool arguments', async () => {
  const local = localProvider()
  const draft = { production, cards: [card] }
  const response = runScriptVideoWholeModel(request, local.resolveModel)
  local.reply(Response.json(completion({
    content: JSON.stringify(draft),
    ...toolSubmission('submit_draft', '{"production":{},"cards":[{"title":"不用"}]}'),
  }, 'tool_calls')))
  assert.deepEqual(await response, draft)
  assert.equal(local.requests(), 1)
})

test('an unknown or unreadable tool response and an empty reply fail without another request', async () => {
  for (const [message, finish] of [
    [toolSubmission('unrecognized', JSON.stringify({ production, cards: [card] })), 'tool_calls'],
    [toolSubmission('submit_draft', '{"cards":'), 'tool_calls'],
    [toolSubmission('request_clarification', '{"question":""}'), 'tool_calls'],
    [{ content: '' }, 'stop'],
  ] as const) {
    const local = localProvider()
    const response = runScriptVideoWholeModel({
      ...request, onCard: () => assert.fail('无有效交付数据不得保存片段'),
    }, local.resolveModel)
    const rejected = assert.rejects(response, { code: 'MODEL_FAILED', message: /JSON Schema/u })
    local.reply(Response.json(completion(message, finish)))
    await rejected
    assert.equal(local.requests(), 1)
  }
})

test('user cancellation aborts the provider HTTP request and never writes draft checkpoints', async () => {
  const controller = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  let calls = 0
  const model = createOpenAI({ apiKey: 'test', fetch: async (_input, init) => {
    calls++
    const signal = init?.signal
    assert.ok(signal)
    started.resolve(signal)
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  } }).chat('test-model')
  const resolve = async () => ({ model })
  let checkpoints = 0
  const response = runScriptVideoWholeModel({ ...request, signal: controller.signal, onCard: () => { checkpoints++ } }, resolve)
  const rejected = assert.rejects(response, { name: 'AbortError' })
  const fetchSignal = await started.promise
  controller.abort()
  await rejected
  assert.equal(fetchSignal.aborted, true)
  assert.equal(calls, 1)
  assert.equal(checkpoints, 0)
  await assert.rejects(runScriptVideoWholeModel({ ...request, signal: controller.signal }, resolve), { name: 'AbortError' })
  assert.equal(calls, 1)
})

function streamChunk(delta: object, finish: string | null = null, usage?: object) {
  const chunk = {
    id: 'fixture-stream', model: 'test-model', created: 1,
    choices: [{ index: 0, delta, finish_reason: finish }], usage,
  }
  return 'data: ' + JSON.stringify(chunk) + '\n\n'
}

const sseHeaders = { 'Content-Type': 'text/event-stream' }
const streamEnd = 'data: [DONE]\n\n'

test('compatible structured output keeps draft fields and clarification at the root and assembles streamed JSON once', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const draft = { timingPlan, production, cards: [card] }
  const instructions = '执行本集编排。\n\n完整 Skill 原文：保留已确认对白。'
  const response = runScriptVideoWholeModel({
    ...request, instructions, stylePrefix: '本次风格。', stream: true,
    schema: request.schema.extend({ timingPlan: z.object({ durations: z.array(z.number()) }).optional() }),
    onTimingPlan: value => { saved.push(value) },
    onProduction: value => { saved.push(value) },
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  await local.started
  assert.ok(!('tools' in local.sent()) && !('tool_choice' in local.sent()))
  const format = local.sent().response_format as ChatResponseFormat
  assert.equal(format.type, 'json_schema')
  assert.equal(format.json_schema.name, 'storyboard')
  assert.equal(format.json_schema.strict, false)
  const sentSchema = format.json_schema.schema
  assert.equal(sentSchema.type, 'object')
  assert.ok(!('anyOf' in sentSchema))
  assert.deepEqual(Object.keys(sentSchema.properties), ['production', 'cards', 'timingPlan', 'question'])
  assert.deepEqual(sentSchema.required ?? [], [])
  const messages = local.sent().messages as { role: string; content: string }[]
  assert.ok(messages[0].content.startsWith(instructions))
  assert.match(messages[0].content.slice(instructions.length), /直接交付单个 JSON 对象.*不调用工具/u)
  assert.equal(messages.at(-1)?.content, '本次风格。')

  const json = JSON.stringify(draft)
  local.reply(new Response(
    streamChunk({ content: json.slice(0, 19) }) + streamChunk({ content: json.slice(19) }, 'stop') + streamEnd,
    { headers: sseHeaders },
  ))
  assert.deepEqual(await response, draft)
  assert.deepEqual(saved, [timingPlan, production, card])
  assert.equal(local.requests(), 1)
  assert.equal(local.sent().stream, true)
})

for (const modelId of ['gpt-6.2-sol', 'gemini-4-carbon']) test(`${modelId} on the compatible gateway sends a root object JSON Schema and streams draft or clarification on one request`, async () => {
  const schema = z.object({ cards: z.array(z.object({ title: z.string() })) })
  const draft = { cards: [{ title: '抵达客栈' }] }
  const question = '客栈外说话的是谁？'
  for (const answer of [draft, { question }]) {
    const requests: Array<Record<string, unknown> & { response_format?: {
      type: string
      json_schema: { strict: boolean; schema: { type?: string; anyOf?: unknown[]; properties?: Record<string, unknown> } }
    } }> = []
    const model = createOpenAI({
      apiKey: 'test', baseURL: 'https://api.302ai.com/v1',
      fetch: async (url, init) => {
        assert.equal(String(url), 'https://api.302ai.com/v1/chat/completions')
        const outgoing = JSON.parse(String(init?.body))
        requests.push(outgoing)
        const outgoingSchema = outgoing.response_format?.json_schema?.schema
        const supported = outgoingSchema?.type === 'object' && !('anyOf' in outgoingSchema)
        const content = supported ? JSON.stringify(answer) : ''
        return new Response(streamChunk({ role: 'assistant', content }) +
          streamChunk({}, 'stop', { prompt_tokens: 20_446, completion_tokens: supported ? 20 : 0 }) + streamEnd,
        { headers: sseHeaders })
      },
    }).chat(modelId)

    const result = runScriptVideoWholeModel({
      ...request, schema, mode: 'outline', stream: true,
    }, async () => ({ model }))
    if ('question' in answer) await assert.rejects(result, { code: 'USER_INPUT_REQUIRED', message: question })
    else assert.deepEqual(await result, draft)
    assert.equal(requests.length, 1)
    const [sent] = requests
    assert.equal(sent.model, modelId)
    assert.equal(sent.stream, true)
    assert.equal(sent.response_format?.type, 'json_schema')
    assert.equal(sent.response_format.json_schema.strict, false)
    const outgoingSchema = sent.response_format.json_schema.schema
    assert.equal(outgoingSchema.type, 'object')
    assert.ok(!('anyOf' in outgoingSchema))
    assert.ok(outgoingSchema.properties && 'cards' in outgoingSchema.properties && 'question' in outgoingSchema.properties)
    for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens', 'tools', 'tool_choice']) {
      assert.ok(!(key in sent), key)
    }
  }
})

test('OpenAI Responses uses the same root object schema for a non-GPT model', async () => {
  const draft = { production, cards: [card] }
  const requests: { url: string; body: Record<string, unknown> & {
    text: { format: { type: string; strict: boolean; schema: ObjectResponseSchema } }
  } }[] = []
  const model = createOpenAI({
    apiKey: 'test', baseURL: 'https://api.openai.com/v1',
    async fetch(url, init) {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return Response.json({
        id: 'resp_fixture', object: 'response', created_at: 1, model: 'o4-mini',
        output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(draft), annotations: [] }] }],
        usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
      })
    },
  }).responses('o4-mini')

  assert.deepEqual(await runScriptVideoWholeModel(request, async () => ({ model })), draft)
  assert.equal(requests.length, 1)
  const [{ url, body }] = requests
  assert.equal(url, 'https://api.openai.com/v1/responses')
  assert.equal(body.text.format.type, 'json_schema')
  assert.equal(body.text.format.strict, false)
  const schema = body.text.format.schema
  assert.equal(schema.type, 'object')
  assert.ok(!('anyOf' in schema))
  assert.deepEqual(Object.keys(schema.properties), ['production', 'cards', 'question'])
  assert.ok(!('max_output_tokens' in body) && !('tools' in body) && !('tool_choice' in body))
})

test('structured JSON clarification uses the same error and never installs a draft', async () => {
  const question = '门外说话的是谁？'
  const json = JSON.stringify({ question })
  for (const [message, finish] of [
    [{ content: json }, 'stop'],
    [toolSubmission('request_clarification', json), 'tool_calls'],
  ] as const) {
    const local = localProvider()
    const response = runScriptVideoWholeModel({ ...request,
      onCard: () => assert.fail('澄清没有分镜可保存'),
      onProduction: () => assert.fail('澄清没有制作规格可保存'),
    }, local.resolveModel)
    const rejected = assert.rejects(response, {
      code: 'USER_INPUT_REQUIRED', message: question, issues: [{ code: 'USER_INPUT_REQUIRED', message: question }],
    })
    local.reply(Response.json(completion(message, finish)))
    await rejected
    assert.equal(local.requests(), 1)
  }
})

test('native Google uses a JSON response schema for both a draft and a clarification', async () => {
  let outgoing: {
    endpoint: string
    body: Record<string, unknown> & { generationConfig: { responseMimeType: string; responseSchema: UnionResponseSchema } }
  } | undefined
  const draft = { production, cards: [card] }
  const model = createGoogleGenerativeAI({
    apiKey: 'test',
    baseURL: 'https://fixture.invalid/v1beta',
    fetch: async (url, init) => {
      outgoing = { endpoint: String(url), body: JSON.parse(String(init?.body)) }
      return new Response('data: ' + JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(draft) }] }, finishReason: 'STOP' }],
      }) + '\n\n', { headers: sseHeaders })
    },
  })('gemini-fixture')
  assert.deepEqual(await runScriptVideoWholeModel({ ...request, stream: true }, async () => ({ model })), draft)
  assert.ok(outgoing)
  assert.match(outgoing.endpoint, /:streamGenerateContent\?/u)
  const { body } = outgoing
  assert.equal(body.generationConfig.responseMimeType, 'application/json')
  assert.deepEqual(body.generationConfig.responseSchema.anyOf.map(branch => branch.required), [['production', 'cards'], ['question']])
  assert.ok(!('tools' in body) && !('toolConfig' in body))
})

test('native Claude keeps its stage-specific draft and clarification schema in Messages', async () => {
  const draft = { timingPlan, cards: [card] }
  const requests: { url: string; body: Record<string, unknown> & {
    output_config: { format: { type: string; schema: UnionResponseSchema } }
  } }[] = []
  const model = createClaudeMessagesModel({
    model: 'claude-haiku-5-5', apiKey: 'test', baseUrl: 'https://api.302ai.com/v1',
    async fetch(url, init) {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return Response.json({
        id: 'msg_fixture', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: JSON.stringify(draft) }],
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 2 },
      })
    },
  })
  const claudeSchema = z.object({ timingPlan: z.object({ durations: z.array(z.number()) }), cards: request.schema.shape.cards })

  assert.deepEqual(await runScriptVideoWholeModel({ ...request, claudeSchema }, async () => ({ model })), draft)
  assert.equal(requests.length, 1)
  const [{ url, body }] = requests
  assert.equal(url, 'https://api.302ai.com/v1/messages')
  assert.equal(body.output_config.format.type, 'json_schema')
  assert.deepEqual(body.output_config.format.schema.anyOf.map(branch => branch.required), [['timingPlan', 'cards'], ['question']])
  assert.ok(!('tools' in body) && !('tool_choice' in body))
})

test('structured JSON truncation still saves only complete objects', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({ ...request, stream: true,
    onProduction: value => { saved.push(value) },
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  const partial = '{"production":' + JSON.stringify(production) + ',"cards":[' + JSON.stringify(card) + ',{"title":"未完'
  local.reply(new Response(streamChunk({ content: partial }, 'length', { completion_tokens: 3072 }) + streamEnd, { headers: sseHeaders }))
  await assert.rejects(response, { code: 'OUTPUT_TRUNCATED', message: /3072/u })
  assert.deepEqual(saved, [production, card])
  assert.equal(local.requests(), 1)
})

test('streaming assembles JSON text once and waits for completion before saving', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const draft = { timingPlan, production, cards: [card] }
  const response = runScriptVideoWholeModel({
    ...request, stream: true,
    onTimingPlan: value => { saved.push(value) },
    onProduction: value => { saved.push(value) },
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  await local.started
  const body = new TransformStream<Uint8Array, Uint8Array>()
  const writer = body.writable.getWriter()
  local.reply(new Response(body.readable, { headers: sseHeaders }))
  const encoder = new TextEncoder()
  const json = JSON.stringify(draft)
  await writer.write(encoder.encode(streamChunk({ content: json.slice(0, 15) })))
  await writer.write(encoder.encode(streamChunk({ content: json.slice(15) })))
  assert.deepEqual(saved, [])
  await writer.write(encoder.encode(streamChunk({}, 'stop') + streamEnd))
  await writer.close()
  assert.deepEqual(await response, draft)
  assert.deepEqual(saved, [timingPlan, production, card])
  assert.equal(local.requests(), 1)
  assert.equal(local.sent().stream, true)
  assert.ok(!('max_tokens' in local.sent()) && !('max_completion_tokens' in local.sent()))
  assert.equal((local.sent().response_format as ChatResponseFormat).type, 'json_schema')
  assert.ok(!('tools' in local.sent()) && !('tool_choice' in local.sent()))
})

test('streamed JSON preserves the actual card index', async () => {
  const local = localProvider()
  const saved: number[] = []
  const response = runScriptVideoWholeModel({
    ...request, stream: true, onCard: (_value, index) => { saved.push(index) },
  }, local.resolveModel)
  const draft = { cards: [null, card] }
  const json = JSON.stringify(draft)
  local.reply(new Response(
    streamChunk({ content: json.slice(0, 8) }) + streamChunk({ content: json.slice(8) }, 'stop') + streamEnd,
    { headers: sseHeaders },
  ))
  assert.deepEqual(await response, draft)
  assert.deepEqual(saved, [1])
  assert.equal(local.requests(), 1)
})

test('a stream ending without a provider finish saves complete draft objects without marking completion', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request, stream: true,
    onProduction: value => { saved.push(value) },
    onCard: (value, index) => { saved.push([value, index]) },
  }, local.resolveModel)
  const json = '{"production":' + JSON.stringify(production) + ',"cards":[' + JSON.stringify(card) +
    ',{"title":undefined},{"title":"未完成'
  local.reply(new Response(streamChunk({ content: json }), { headers: sseHeaders }))
  await assert.rejects(response, { code: 'MODEL_STREAM_INTERRUPTED' })
  assert.deepEqual(saved, [production, [card, 0]])
  assert.equal(local.requests(), 1)
})

test('missing finish preserves a complete unsolicited draft without saving unclosed or unrelated tools', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request, stream: true, onCard: value => { saved.push(value) },
  }, local.resolveModel)
  local.reply(new Response(
    streamChunk({ tool_calls: [
      { index: 0, id: 'other', type: 'function', function: { name: 'unrecognized', arguments: '{"cards":[{"title":"不应保存"}]}' } },
      { index: 1, id: 'draft', type: 'function', function: { name: 'submit_draft', arguments: JSON.stringify({ cards: [card] }) } },
    ] }),
    { headers: sseHeaders },
  ))
  await assert.rejects(response, { code: 'MODEL_STREAM_INTERRUPTED' })
  assert.deepEqual(saved, [card])
  assert.equal(local.requests(), 1)
})

test('an invalid timing hint in an interrupted stream does not prevent checking a complete card', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request, stream: true,
    onTimingPlan: () => { throw new ScriptVideoAIError('TIMING_PLAN_INVALID', '时长无效') },
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  const json = JSON.stringify({ timingPlan: { durations: [0] }, cards: [card] })
  local.reply(new Response(streamChunk({ content: json }), { headers: sseHeaders }))
  await assert.rejects(response, { code: 'MODEL_STREAM_INTERRUPTED' })
  assert.deepEqual(saved, [card])
  assert.equal(local.requests(), 1)
})

test('canceling after a complete card arrives but before finish does not install a checkpoint', async () => {
  const local = localProvider()
  const controller = new AbortController()
  const response = runScriptVideoWholeModel({
    ...request, stream: true, signal: controller.signal, onCard: () => assert.fail('取消后不得保存片段'),
  }, local.resolveModel)
  const rejected = assert.rejects(response, { name: 'AbortError' })
  const body = new TransformStream<Uint8Array, Uint8Array>()
  const writer = body.writable.getWriter()
  local.reply(new Response(body.readable, { headers: sseHeaders }))
  await writer.write(new TextEncoder().encode(streamChunk({ content: JSON.stringify({ cards: [card] }) })))
  controller.abort()
  await writer.close()
  await rejected
  assert.equal(local.requests(), 1)
})

test('a length-limited JSON stream recovers only complete draft objects and reports token usage', async () => {
  const local = localProvider()
  const saved: unknown[] = []
  const response = runScriptVideoWholeModel({
    ...request, stream: true,
    onProduction: value => { saved.push(value) },
    onCard: value => { saved.push(value) },
  }, local.resolveModel)
  const partial = '{"production":' + JSON.stringify(production) + ',"cards":[' + JSON.stringify(card) + ',{"title":"未完'
  const usage = { completion_tokens: 32768, completion_tokens_details: { reasoning_tokens: 32000 } }
  local.reply(new Response(
    streamChunk({ content: partial.slice(0, 12) }) +
    streamChunk({ content: partial.slice(12) }, 'length', usage) + streamEnd,
    { headers: sseHeaders },
  ))
  await assert.rejects(response, (error: any) => {
    assert.equal(error.code, 'OUTPUT_TRUNCATED')
    assert.match(error.message, /32768/)
    assert.match(error.message, /32000/)
    return true
  })
  assert.deepEqual(saved, [production, card])
  assert.equal(local.requests(), 1)
})
