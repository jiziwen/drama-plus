import test from 'node:test'
import assert from 'node:assert/strict'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
process.env.SQLITE_PATH = ':memory:'
const { createDramaTextRunner } = await import('../src/services/downmarket-drama-agent.js')

for (const limit of [128_000, undefined]) {
  test(`下沉剧按 JSON Schema 交付并省略输出上限（模型能力${limit ?? '未知'}）`, async () => {
    let sent: Record<string, unknown> = {}
    const model = createOpenAI({
      apiKey: 'test', baseURL: 'http://fixture.invalid',
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body))
        return Response.json({
          id: 'fixture', object: 'chat.completion', created: 1, model: 'test',
          choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      },
    }).chat('test')
    const runner = await createDramaTextRunner(undefined, async () => ({ model, maxOutputTokens: limit }))
    const schema = z.object({ ok: z.boolean() })
    assert.equal(await runner({ instructions: '完整技能说明', message: '生成', schema, signal: new AbortController().signal }), '{"ok":true}')
    assert.deepEqual(sent.response_format, {
      type: 'json_schema',
      json_schema: { name: 'downmarket_drama', schema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }), strict: false },
    })
    assert.ok(!('tools' in sent) && !('tool_choice' in sent))
    const system = (sent.messages as { role: string; content: string }[]).find(message => message.role === 'system')
    assert.ok(system?.content.startsWith('完整技能说明\n\n'))
    assert.ok(!('max_tokens' in sent) && !('max_completion_tokens' in sent))
    assert.equal(runner.limits?.maxOutputTokens, limit)
  })
}
