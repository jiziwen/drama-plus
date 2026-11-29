import assert from 'node:assert/strict'
import test from 'node:test'
import { createOpenAI } from '@ai-sdk/openai'
import { receiveScriptVideoModelStream } from '../src/services/script-video-model-stream.js'

const options: Parameters<typeof receiveScriptVideoModelStream>[1] = { prompt: [] }
type Model = Parameters<typeof receiveScriptVideoModelStream>[0]
type StreamPart = Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer Part> ? Part : never

function wireChunk(delta: object, finishReason: string | null = null) {
  return 'data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1,
    choices: [{ index: 0, delta, finish_reason: finishReason }] }) + '\n\n'
}

function localProvider(sse: string) {
  let calls = 0
  return {
    model: createOpenAI({
      apiKey: 'fixture', baseURL: 'https://fixture.invalid/v1',
      fetch: async () => {
        calls++
        return new Response(sse + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      },
    }).chat('fixture'),
    calls: () => calls,
  }
}

function partProvider(...parts: StreamPart[]): Model {
  return {
    async doStream(call) {
      assert.equal(call.includeRawChunks, true)
      const stream = new ReadableStream<StreamPart>({
        start(controller) {
          for (const part of parts) controller.enqueue(part)
          controller.close()
        },
      })
      return { stream }
    },
  }
}

test('reasoning-only compatible SSE reports unconfirmed completion and counts the raw reasoning', async () => {
  const thought = '甲'.repeat(13_010) + '🪶'
  const local = localProvider(wireChunk({ reasoning_content: thought }))
  await assert.rejects(receiveScriptVideoModelStream(local.model, options), {
    code: 'MODEL_STREAM_INTERRUPTED',
    message: /未返回可确认的完成状态.*仅收到推理过程.*正文 0 字.*工具参数 0 字.*推理过程 13011 字/u,
  })
  assert.equal(local.calls(), 1)
})

test('missing finish counts partial text and tool arguments without counting overlapping reasoning twice', async () => {
  const model = partProvider(
    { type: 'raw', rawValue: { choices: [{ delta: { reasoning_content: '推演' } }, null, {}] } },
    { type: 'reasoning-delta', id: 'reasoning', delta: '推演' },
    { type: 'text-delta', id: 'text', delta: '正文' },
    { type: 'tool-input-start', id: 'draft', toolName: 'submit_draft' },
    { type: 'tool-input-delta', id: 'draft', delta: '{"卡' },
  )
  await assert.rejects(receiveScriptVideoModelStream(model, options), error => {
    assert.ok(error instanceof Error && 'code' in error && 'partialResponse' in error)
    assert.equal(error.code, 'MODEL_STREAM_INTERRUPTED')
    assert.match(error.message, /未返回可确认的完成状态.*正文 2 字.*工具参数 3 字.*推理过程 2 字/u)
    assert.deepEqual(error.partialResponse, [
      { type: 'text', text: '正文' },
      { type: 'tool-call', toolCallId: 'draft', toolName: 'submit_draft', input: '{"卡' },
    ])
    assert.equal(Object.keys(error).includes('partialResponse'), false)
    return true
  })
})

test('a read failure retains the network cause and the draft received after native reasoning', async () => {
  const failure = new Error('socket closed')
  const parts: StreamPart[] = [
    { type: 'reasoning-delta', id: 'reasoning', delta: '推演' },
    { type: 'text-delta', id: 'text', delta: '正文' },
  ]
  const stream = new ReadableStream<StreamPart>({
    pull(controller) {
      const part = parts.shift()
      if (part) controller.enqueue(part)
      else controller.error(failure)
    },
  })
  const model: Model = { doStream: async () => ({ stream }) }
  await assert.rejects(receiveScriptVideoModelStream(model, options), {
    code: 'MODEL_STREAM_INTERRUPTED', cause: failure,
    message: /连接在交付完成前中断.*正文 2 字.*工具参数 0 字.*推理过程 2 字/u,
    partialResponse: [{ type: 'text', text: '正文' }],
  })
})

test('request failures before a stream and explicit cancellation keep their original errors', async () => {
  const rejected = Object.assign(new Error('too many requests'), { statusCode: 429 })
  const model: Model = { doStream: async () => { throw rejected } }
  await assert.rejects(receiveScriptVideoModelStream(model, options), error => error === rejected)

  const abort = new AbortController()
  const abortError = new DOMException('已取消', 'AbortError')
  const stream = new ReadableStream<StreamPart>({
    pull(controller) {
      abort.abort(abortError)
      controller.error(new Error('read canceled'))
    },
  })
  const canceled: Model = { doStream: async () => ({ stream }) }
  await assert.rejects(receiveScriptVideoModelStream(canceled, { ...options, abortSignal: abort.signal }), error => error === abortError)
})

test('raw reasoning stays outside the draft and explicit finish reasons remain valid', async () => {
  const thought = wireChunk({ reasoning_content: '写作过程' })
  const stopped = localProvider(thought + wireChunk({ content: '完成的正文' }, 'stop'))
  const text = await receiveScriptVideoModelStream(stopped.model, options)
  assert.equal(text.finishReason.unified, 'stop')
  assert.deepEqual(text.content, [{ type: 'text', text: '完成的正文' }])

  const called = localProvider(thought + wireChunk({ tool_calls: [{ index: 0, id: 'draft', type: 'function',
    function: { name: 'submit_draft', arguments: '{"cards":[]}' },
  }] }) + wireChunk({}, 'tool_calls'))
  const tool = await receiveScriptVideoModelStream(called.model, options)
  assert.equal(tool.finishReason.unified, 'tool-calls')
  assert.equal(tool.content.find(part => part.type === 'tool-call')?.input, '{"cards":[]}')

  for (const [wireReason, finishReason] of [['length', 'length'], ['content_filter', 'content-filter']]) {
    const local = localProvider(thought + wireChunk({}, wireReason))
    const result = await receiveScriptVideoModelStream(local.model, options)
    assert.equal(result.finishReason.unified, finishReason)
    assert.deepEqual(result.content, [{ type: 'text', text: '' }])
    assert.equal(local.calls(), 1)
  }
})
