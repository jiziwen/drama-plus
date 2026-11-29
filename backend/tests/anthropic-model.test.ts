import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { createClaudeMessagesModel } from '../src/agents/anthropic-model.js'
import { claudeMessagesBaseUrl, claudeMessagesMaxTokens, isClaudeModel } from '../src/services/claude-messages.js'
import { receiveScriptVideoModelStream } from '../src/services/script-video-model-stream.js'
import { textModelJsonOptions } from '../src/services/text-model-structured-output.js'

const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: '测试原生消息' }] }]
const schemaOptions = textModelJsonOptions(z.object({
  answer: z.string().min(1).max(80),
  items: z.array(z.object({ title: z.string() })),
}), 'native_fixture')
const responseText = '{"answer":"完整正文","items":[]}'

function responseMessage(content: object[], stop_reason: string | null = 'end_turn') {
  return {
    id: 'msg-fixture', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
    content, stop_reason, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 17 },
  }
}

function localClaude(baseUrl: string, reply: Response, model = 'claude-haiku-5-5') {
  let sent: { url: URL; headers: Headers; body: Record<string, unknown> } | undefined
  const configured = createClaudeMessagesModel({
    model, baseUrl, apiKey: 'fixture',
    async fetch(input, init) {
      assert.equal(sent, undefined, 'one generation is one upstream request')
      sent = { url: new URL(String(input)), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) }
      return reply
    },
  })
  return { model: configured, sent: () => sent! }
}

test('Claude gateway URLs preserve prefixes and normalize the Messages base', () => {
  assert.equal(claudeMessagesBaseUrl('https://api.302.ai/v1/messages/'), 'https://api.302.ai/v1')
  assert.equal(claudeMessagesBaseUrl('https://gateway.invalid/anthropic/v1/chat/completions'), 'https://gateway.invalid/anthropic/v1')
  assert.equal(claudeMessagesBaseUrl('https://gateway.invalid/anthropic/'), 'https://gateway.invalid/anthropic/v1')
  assert.equal(isClaudeModel('anthropic/claude-opus-5.5'), true)
  assert.equal(isClaudeModel('gpt-6.2-sol'), false)
  assert.equal(claudeMessagesMaxTokens('claude-3-haiku-20240307'), 4096)
  assert.equal(claudeMessagesMaxTokens('claude-3-5-sonnet-20241022'), 8192)
  assert.equal(claudeMessagesMaxTokens('claude-opus-4-1-20250805'), 32000)
  assert.equal(claudeMessagesMaxTokens('claude-haiku-5-5'), 125_000)
  assert.equal(claudeMessagesMaxTokens('anthropic/claude-haiku-5.5'), 125_000)
})

test('Claude emits native JSON Schema with the gateway credential, mandatory budget, and no sampling', async () => {
  for (const [base, bearer] of [
    ['https://api.302ai.com/v1/chat/completions', true],
    ['https://www.aicost.me', true],
    ['https://api.anthropic.com/v1/messages', false],
  ] as const) {
    const local = localClaude(base, Response.json(responseMessage([{ type: 'text', text: responseText }])))
    const result = await local.model.doGenerate({ prompt, temperature: 0.7, topK: 5, topP: 0.8, ...schemaOptions })
    assert.equal(result.finishReason.unified, 'stop')
    assert.deepEqual(result.content, [{ type: 'text', text: responseText }])
    const { url, headers, body } = local.sent()
    assert.equal(url.pathname, '/v1/messages')
    assert.equal(headers.get('anthropic-version'), '2023-06-01')
    assert.equal(headers.get('authorization'), bearer ? 'Bearer fixture' : null)
    assert.equal(headers.get('x-api-key'), bearer ? null : 'fixture')
    assert.equal(body.max_tokens, 125_000)
    assert.ok(!['temperature', 'top_p', 'top_k', 'tools', 'tool_choice'].some(key => Object.hasOwn(body, key)))
    const output = body.output_config as { format: { type: string; schema: { additionalProperties: boolean } } }
    assert.equal(output.format.type, 'json_schema')
    assert.equal(output.format.schema.additionalProperties, false)
  }
})

test('Claude tools are forwarded as native function tools for explicitly requested tool calls', async () => {
  const contents = [{ type: 'tool_use', id: 'toolu-fixture', name: 'lookup', input: { id: 'abc' } }]
  const local = localClaude('https://api.302ai.com', Response.json(responseMessage(contents, 'tool_use')))
  const result = await local.model.doGenerate({
    prompt,
    tools: [{ type: 'function', name: 'lookup', inputSchema: {
      type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
    } }],
    toolChoice: { type: 'auto' },
  })
  const tool = result.content.find(part => part.type === 'tool-call')
  assert.equal(result.finishReason.unified, 'tool-calls')
  assert.equal(tool?.toolName, 'lookup')
  assert.deepEqual(JSON.parse(tool!.input), { id: 'abc' })
  assert.equal((local.sent().body.tools as { name: string }[])[0].name, 'lookup')
})

function nativeStream(text: string, stopReason: boolean, messageStop: boolean) {
  const events = [
    { type: 'message_start', message: responseMessage([], null) },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    ...(stopReason ? [{ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 17 } }] : []),
    ...(messageStop ? [{ type: 'message_stop' }] : []),
  ]
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

test('a native stream requires message_stop and allows its legacy form only with complete JSON', async () => {
  const baseUrl = 'https://api.302.ai/v1'
  const options = { prompt, ...schemaOptions }
  for (const stopReason of [true, false]) {
    const local = localClaude(baseUrl, nativeStream(responseText, stopReason, true))
    const result = await receiveScriptVideoModelStream(local.model, options)
    assert.equal(result.finishReason.unified, 'stop')
    assert.deepEqual(result.content, [{ type: 'text', text: responseText }])
  }
  for (const [text, stopReason, messageStop] of [
    [responseText, true, false],
    ['{"answer":"未完成', false, true],
  ] as const) {
    const local = localClaude(baseUrl, nativeStream(text, stopReason, messageStop))
    await assert.rejects(receiveScriptVideoModelStream(local.model, options), {
      code: 'MODEL_STREAM_INTERRUPTED', partialResponse: [{ type: 'text', text }],
    })
  }
})
