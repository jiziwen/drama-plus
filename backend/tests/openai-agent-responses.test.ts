import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpenAI } from '@ai-sdk/openai'
import { adapt302JsonObjectFetch, adaptOfficialOpenAIFetch, requires302JsonObject, selectAgentOpenAIModel } from '../src/agents/openai-model.js'
import { receiveScriptVideoModelStream } from '../src/services/script-video-model-stream.js'

test('official agent serializes tool calls and results using Responses', async () => {
  const requests: { url: string; body: any }[] = []
  const provider = createOpenAI({
    apiKey: 'test-key', baseURL: 'https://api.openai.com/v1',
    fetch: adaptOfficialOpenAIFetch(async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return Response.json({
        id: 'resp_test', object: 'response', created_at: 1, model: 'gpt-6.1-terra',
        output: requests.length === 1
          ? [{ type: 'function_call', id: 'fc_test', call_id: 'call_test', name: 'read_script', arguments: '{}' }]
          : [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      })
    }),
  })
  const model = selectAgentOpenAIModel(provider, 'gpt-6.1-terra', 'https://api.openai.com/v1')
  const prompt: any[] = [{ role: 'user', content: [{ type: 'text', text: 'Read script' }] }]
  const first = await model.doGenerate({ prompt, temperature: 0, tools: [{ type: 'function', name: 'read_script', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] })
  const call = first.content.find(item => item.type === 'tool-call')
  assert.ok(call && call.type === 'tool-call')
  prompt.push({ role: 'assistant', content: [call] })
  prompt.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: call.toolCallId, toolName: call.toolName, output: { type: 'text', value: 'script content' } }] })
  const second = await model.doGenerate({ prompt })
  assert.ok(requests.every(r => r.url === 'https://api.openai.com/v1/responses'))
  assert.equal(requests[0].body.tools[0].type, 'function')
  assert.equal('temperature' in requests[0].body, false)
  assert.ok(requests[1].body.input.some((item: any) => item.type === 'function_call_output' && item.call_id === 'call_test'))
  assert.ok(second.content.some(item => item.type === 'text' && item.text === 'done'))
})

test('compatible endpoints keep Chat Completions', () => {
  const provider = createOpenAI({ apiKey: 'test-key' })
  assert.equal(selectAgentOpenAIModel(provider, 'model', 'https://example.com/v1').provider, 'openai.chat')
  assert.equal(selectAgentOpenAIModel(provider, 'model', 'https://api.302.ai/v1').provider, 'openai.chat')
  assert.equal(selectAgentOpenAIModel(provider, 'model', 'https://api.302ai.com/v1').provider, 'openai.chat')
  assert.equal(selectAgentOpenAIModel(provider, 'model', 'https://api.openai.com.example.com/v1').provider, 'openai.chat')
})

test('302 chat sends the selected model and bearer key to the chat completions endpoint', async () => {
  let request: { url: string; headers: Headers; body: any } | undefined
  const provider = createOpenAI({
    apiKey: 'test-key', baseURL: 'https://api.302ai.com/v1',
    fetch: async (url, init) => {
      request = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) }
      return Response.json({ id: 'test', object: 'chat.completion', created: 1, model: 'gpt-4o',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
    },
  })
  const model = selectAgentOpenAIModel(provider, 'gpt-4o', 'https://api.302ai.com/v1')
  await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })
  assert.equal(request?.url, 'https://api.302ai.com/v1/chat/completions')
  assert.equal(request?.headers.get('authorization'), 'Bearer test-key')
  assert.equal(request?.body.model, 'gpt-4o')
  assert.equal(request?.body.messages[0].content, 'hello')
})

test('302 uses JSON mode only for the models verified to need it', () => {
  assert.ok(requires302JsonObject('deepseek-flash'))
  assert.ok(requires302JsonObject('gemini-3.8-flash'))
  for (const model of ['gemini-4-carbon', 'gemini-4-hydrogen', 'gpt-6.2-sol', 'claude-haiku-5-5'])
    assert.ok(!requires302JsonObject(model))
})

test('302 JSON mode retains the schema instructions and makes one streaming request', async () => {
  const requests: any[] = []
  const schema = { type: 'object' as const, properties: { answer: { type: 'string' as const } }, required: ['answer'] }
  const provider = createOpenAI({
    apiKey: 'test-key', baseURL: 'https://api.302ai.com/v1',
    fetch: adapt302JsonObjectFetch(async (url, init) => {
      assert.equal(String(url), 'https://api.302ai.com/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      assert.deepEqual(body.response_format, { type: 'json_object' })
      const common = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash' }
      const frames = [
        { ...common, choices: [{ index: 0, delta: { reasoning_content: '内部推理' }, finish_reason: null }] },
        { ...common, choices: [{ index: 0, delta: { content: '{"answer":"OK"}' }, finish_reason: 'stop' }] },
      ]
      return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } })
    }),
  })
  const result = await receiveScriptVideoModelStream(provider.chat('deepseek-flash'), {
    prompt: [{ role: 'system', content: '模型任务说明' }, { role: 'user', content: [{ type: 'text', text: '测试' }] }],
    responseFormat: { type: 'json', schema },
  })
  assert.equal(result.finishReason.unified, 'stop')
  assert.deepEqual(result.content, [{ type: 'text', text: '{"answer":"OK"}' }])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].stream, true)
  assert.equal(requests[0].messages[0].role, 'system')
  assert.ok(requests[0].messages[0].content.startsWith('模型任务说明'))
  assert.ok(requests[0].messages[0].content.includes(JSON.stringify(schema)))
  assert.ok(!('max_completion_tokens' in requests[0]) && !('max_tokens' in requests[0]))
})
