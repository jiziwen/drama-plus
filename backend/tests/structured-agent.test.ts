import assert from 'node:assert/strict'
import test from 'node:test'
import { createOpenAI } from '@ai-sdk/openai'
import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { generateStructuredAgent } from '../src/services/structured-agent.js'

function openAIReply(message: object, finishReason = 'stop') {
  return Response.json({
    id: 'fixture', object: 'chat.completion', model: 'test', created: 1,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  })
}

function toolReply(name: string, input: object) {
  return openAIReply({ content: null, tool_calls: [{
    id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(input) },
  }] }, 'tool_calls')
}

test('每个智能体请求均附 JSON Schema，读取与保存工具按顺序执行且无格式化追加请求', async () => {
  const toolRuns: string[] = []
  const read = createTool({ id: 'read_fixture', description: '读取原始内容', inputSchema: z.object({}),
    execute: async () => {
      toolRuns.push('read')
      return { content: '完整原文' }
    },
  })
  const save = createTool({ id: 'save_fixture', description: '保存修改内容', inputSchema: z.object({ content: z.string() }),
    execute: async ({ content }) => {
      assert.equal(content, '修改稿')
      toolRuns.push('save')
      return { saved: true }
    },
  })
  const requests: { response_format: { type: string; json_schema: { schema: unknown; strict: boolean } };
    tools: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = []
  const model = createOpenAI({ apiKey: 'fixture', baseURL: 'http://fixture.invalid', fetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body))
    requests.push(request)
    if (requests.length === 1) return toolReply('read_fixture', {})
    if (requests.length === 2) return toolReply('save_fixture', { content: '修改稿' })
    return openAIReply({ content: '{"answer":""}' })
  } }).chat('test')
  const agent = new Agent({ id: 'fixture', name: 'fixture', model, maxRetries: 0,
    instructions: '这里保留原 Skill 的完整正文。', tools: { read_fixture: read, save_fixture: save },
  })
  const result = await generateStructuredAgent(agent, '读取后保存', { maxSteps: 3 })
  assert.equal(result.text, '已保存。')
  assert.deepEqual(toolRuns, ['read', 'save'])
  assert.equal(requests.length, 3)
  for (const request of requests) {
    assert.equal(request.response_format.type, 'json_schema')
    assert.equal(request.response_format.json_schema.strict, false)
    assert.deepEqual(request.response_format.json_schema.schema, {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false,
    })
    assert.deepEqual(request.tools.map(tool => tool.function.name), ['read_fixture', 'save_fixture'])
    assert.ok(request.messages.some(message => message.role === 'system' && message.content.includes('这里保留原 Skill 的完整正文。')))
  }
  assert.ok(requests[1]!.messages.some(message => message.role === 'tool' && message.content.includes('完整原文')))
  assert.ok(requests[2]!.messages.some(message => message.role === 'tool' && message.content.includes('"saved":true')))
})

test('无工具的智能体回复兼容原调用，空正文和截断输出均失败', async () => {
  let content = '{"answer":"有效回复"}'
  let finish = 'stop'
  const model = createOpenAI({ apiKey: 'fixture', baseURL: 'http://fixture.invalid',
    fetch: async () => openAIReply({ content }, finish),
  }).chat('test')
  const agent = new Agent({ id: 'fixture', name: 'fixture', model, instructions: '写作。', maxRetries: 0 })
  assert.equal((await generateStructuredAgent(agent, '回复', { maxSteps: 1 })).text, '有效回复')
  content = '{"answer":"  "}'
  await assert.rejects(generateStructuredAgent(agent, '回复', { maxSteps: 1 }), /未返回完整的结构化回复/u)
  content = '{"answer":"已返回完整字段"}'
  finish = 'length'
  await assert.rejects(generateStructuredAgent(agent, '回复', { maxSteps: 1 }), /结构化回复/u)
})
