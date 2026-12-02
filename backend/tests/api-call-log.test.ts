import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { eq } from 'drizzle-orm'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-api-logs-'))
process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
process.env.MYSQL_AUTO_IMPORT = 'false'
const { recordedFetch, withApiCallContext, sanitizeCallData } = await import('../src/services/api-call-log.js')
const { db, schema } = await import('../src/db/index.js')
const route = (await import('../src/routes/apiCallLogs.js')).default
const server = http.createServer(async (req, res) => {
  for await (const _chunk of req) { /* consume body */ }
  if (req.url === '/redirect-to-stream') {
    res.writeHead(307, { Location: '/stream' }).end()
    return
  }
  if (req.url?.startsWith('/stream')) {
    res.setHeader('Content-Type', 'text/event-stream')
    res.write('data: {"choices":[{"delta":{"content":"中文提示词"}}]}\n\n')
    res.end('data: [DONE]\n\n'); return
  }
  if (req.url?.startsWith('/fail')) res.statusCode = 400
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Set-Cookie', 'session=private-value')
  res.end(JSON.stringify({ prompt_id: 'upstream-id', url: 'https://files.example/image.png?token=secret-signed-value', b64_json: 'private-base64-value', usage: { total_tokens: 123 } }))
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${(server.address() as any).port}`
async function completed() {
  for (let i = 0; i < 100; i++) {
    const rows = db.select().from(schema.apiCallLogs).all()
    if (rows.length && rows.every(row => row.status !== 'pending')) return rows
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('call logs did not finish')
}

test('captures full JSON bodies with task context and strips secrets before persistence', async () => {
  const prompt = '角色设定参考图，纯白背景，正面侧面背面。'.repeat(80)
  const resp = await withApiCallContext({ provider: 'comfyui', category: 'image', taskId: 42, model: 'wf-image' }, () => recordedFetch(`${base}/prompt?api_key=url-private`, {
    method: 'POST', headers: { Authorization: 'Bearer private-key', 'x-goog-api-key': 'google-private', 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, seed: 42 }),
  }))
  assert.equal((await resp.json()).prompt_id, 'upstream-id')
  const [row] = await completed()
  assert.equal(row.taskId, 42)
  assert.equal(row.provider, 'comfyui')
  assert.equal(JSON.parse(row.request!).body.prompt, prompt)
  const serialized = JSON.stringify(row)
  for (const secret of ['private-key', 'url-private', 'google-private', 'private-base64-value', 'secret-signed-value', 'session=private-value']) assert.ok(!serialized.includes(secret), secret)
  assert.equal(JSON.parse(row.response!).body.usage.total_tokens, 123)
  assert.equal(JSON.parse(row.response!).rawResponseFile, undefined)
  const list = await (await route.request('/?provider=comfyui&task_id=42')).json() as any
  assert.equal(list.data.total, 1)
  assert.equal(list.data.items[0].request, undefined)
  const detail = await (await route.request(`/${row.id}`)).json() as any
  assert.equal(detail.data.request.body.prompt, prompt)
})

test('SSE stays consumable and is recorded as structured events; multipart records file metadata', async () => {
  const stream = await recordedFetch(`${base}/redirect-to-stream`)
  const clone = stream.clone()
  for (const response of [stream, clone]) {
    assert.equal(response.url, `${base}/stream`)
    assert.equal(response.redirected, true)
    assert.equal(response.type, 'basic')
  }
  const [text, copy] = await Promise.all([stream.text(), clone.text()])
  assert.equal(copy, text)
  assert.match(text, /中文提示词/)
  assert.match(text, /\[DONE\]/)
  const form = new FormData()
  form.append('image', new File([Buffer.from('binary-image')], 'reference.png', { type: 'image/png' }))
  await (await recordedFetch(`${base}/upload/image`, { method: 'POST', body: form })).text()
  await completed()
  const rows = db.select().from(schema.apiCallLogs).all()
  const upload = rows.find(row => row.url.endsWith('/upload/image'))!
  assert.equal(JSON.parse(upload.request!).body.fields.image[0].name, 'reference.png')
  assert.ok(!upload.request!.includes('binary-image'))
  const record = rows.find(row => row.url.endsWith('/redirect-to-stream'))!
  assert.equal(JSON.parse(record.response!).body.events[0].choices[0].delta.content, '中文提示词')
})

test('Claude Messages logs only a complete confirmed empty stream as an error', async t => {
  const event = (value: object) => `data: ${JSON.stringify(value)}\n\n`
  const empty = event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } })
    + event({ type: 'message_stop' })
  const fixtures = [
    { name: 'empty', data: empty, error: true },
    { name: 'empty-with-start', data: event({ type: 'ping' }) + event({ type: 'message_start', message: { content: [] } }) + empty, error: true },
    { name: 'text', data: event({ type: 'content_block_delta', delta: { type: 'text_delta', text: '正文' } }) + empty, error: false },
    { name: 'tool', data: event({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'read' } }) + empty, error: false },
    { name: 'start-with-content', data: event({ type: 'message_start', message: { content: [{ type: 'text', text: '正文' }] } }) + empty, error: false },
    { name: 'missing-stop', data: event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } }), error: false },
    { name: 'truncated-preview', data: event({ type: 'ping', padding: 'x'.repeat(1024 * 1024) }) + empty, error: false },
  ]
  let fixture = fixtures[0]
  t.mock.method(globalThis, 'fetch', async () => new Response(fixture.data, { headers: { 'Content-Type': 'text/event-stream' } }))
  for (fixture of fixtures) {
    const url = `https://example.test/v1/messages?fixture=${fixture.name}`
    const response = await withApiCallContext({ category: 'text', model: 'claude-opus-5-5' }, () => recordedFetch(url))
    assert.equal(await response.text(), fixture.data)
    const row = (await completed()).find(item => item.url === url)!
    assert.equal(row.statusCode, 200, fixture.name)
    assert.equal(row.status, fixture.error ? 'error' : 'success', fixture.name)
    if (fixture.error) assert.match(row.error!, /空响应/)
    const details = JSON.parse(row.response!)
    assert.equal(details.rawResponseIncomplete, undefined)
    assert.equal(await fs.readFile(path.join(root, details.rawResponseFile), 'utf8'), fixture.data)
  }
})

for (const interrupted of [false, true]) {
  test(`oversized SSE stays pending until the stream ${interrupted ? 'fails' : 'finishes'}`, async t => {
    const url = `https://example.test/large-stream-${interrupted}`
    const source = new TransformStream<Uint8Array, Uint8Array>()
    t.mock.method(globalThis, 'fetch', async () => new Response(source.readable, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }))
    const stream = await recordedFetch(url)
    const reader = stream.body!.getReader()
    const writer = source.writable.getWriter()
    const prefix = new TextEncoder().encode('data: ' + 'x'.repeat(1024 * 1024) + '\n\n')
    const [first] = await Promise.all([reader.read(), writer.write(prefix)])
    assert.deepEqual(first.value, prefix)
    await new Promise(resolve => setImmediate(resolve))
    const pending = db.select().from(schema.apiCallLogs).where(eq(schema.apiCallLogs.url, url)).get()!
    assert.equal(pending.status, 'pending')
    assert.equal(pending.durationMs, null)
    assert.deepEqual(JSON.parse(pending.response!), {
      rawResponseFile: `api-call-responses/${pending.id}.response`, rawResponseIncomplete: true,
    })

    let expected = Buffer.from(prefix)
    if (interrupted) {
      const interruptedRead = assert.rejects(reader.read(), /fixture connection closed/)
      await writer.abort(new Error('fixture connection closed'))
      await interruptedRead
    } else {
      const last = new TextEncoder().encode('data: private-tail-beyond-log-limit\n\ndata: [DONE]\n\n')
      expected = Buffer.concat([prefix, last])
      const [end] = await Promise.all([reader.read(), writer.write(last)])
      assert.deepEqual(end.value, last)
      await writer.close()
      assert.equal((await reader.read()).done, true)
    }
    const row = (await completed()).find(item => item.id === pending.id)!
    assert.equal(row.status, interrupted ? 'error' : 'success')
    assert.equal(typeof row.durationMs, 'number')
    if (interrupted) assert.match(row.error!, /fixture connection closed/)
    const details = JSON.parse(row.response!)
    assert.equal(details.truncated, true)
    assert.equal(details.rawResponseFile, `api-call-responses/${row.id}.response`)
    assert.equal(details.rawResponseIncomplete, interrupted ? true : undefined)
    assert.ok(!row.response!.includes('private-tail-beyond-log-limit'))
    assert.deepEqual(await fs.readFile(path.join(root, details.rawResponseFile)), expected)
  })
}

test('oversized non-streaming JSON preserves the exact response bytes while the preview stays bounded', async t => {
  const url = 'https://example.test/large-json'
  const upstream = Buffer.from(JSON.stringify({ content: '完整正文'.repeat(100_000) + '模型返回的结尾' }))
  let offset = 0
  let pulls = 0
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++
      if (offset === upstream.length) { controller.close(); return }
      const end = Math.min(offset + 63_991, upstream.length)
      controller.enqueue(upstream.subarray(offset, end))
      offset = end
    },
  }, { highWaterMark: 0 })
  t.mock.method(globalThis, 'fetch', async () => new Response(source, { headers: { 'Content-Type': 'application/json' } }))
  const response = await recordedFetch(url)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(pulls <= 1, 'recording must not drain a cloned branch ahead of the consumer')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), upstream)
  const row = (await completed()).find(item => item.url === url)!
  const logged = (await (await route.request(`/${row.id}`)).json() as any).data.response
  assert.equal(logged.body.truncated, true)
  assert.equal(logged.rawResponseFile, `api-call-responses/${row.id}.response`)
  assert.ok(!row.response!.includes('模型返回的结尾'))
  assert.deepEqual(await fs.readFile(path.join(root, logged.rawResponseFile)), upstream)
})

test('an unavailable response archive never interrupts the upstream response or drops its preview', async t => {
  const url = 'https://example.test/archive-unavailable'
  t.mock.method(globalThis, 'fetch', async () => {
    const row = db.select().from(schema.apiCallLogs).where(eq(schema.apiCallLogs.url, url)).get()!
    await fs.mkdir(path.join(root, 'api-call-responses', `${row.id}.response`), { recursive: true })
    return Response.json({ answer: '原回复' })
  })
  const response = await recordedFetch(url)
  assert.deepEqual(await response.json(), { answer: '原回复' })
  const row = (await completed()).find(item => item.url === url)!
  assert.equal(row.status, 'success')
  assert.equal(JSON.parse(row.response!).rawResponseFile, undefined)
  assert.deepEqual(JSON.parse(row.response!).body, { answer: '原回复' })
})

test('a slow SSE consumer applies backpressure and cancellation closes the source', async t => {
  const url = 'https://example.test/cancel-stream'
  let pulled = 0
  const canceled = Promise.withResolvers<unknown>()
  const source = new ReadableStream<Uint8Array>({
    pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024)) },
    cancel: canceled.resolve,
  }, { highWaterMark: 0 })
  t.mock.method(globalThis, 'fetch', async () => new Response(source, {
    headers: { 'Content-Type': 'text/event-stream' },
  }))
  const response = await recordedFetch(url)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(pulled <= 1, 'the logger must not read ahead of the consumer')
  const reason = new Error('fixture consumer stopped')
  await response.body!.cancel(reason)
  assert.equal(await canceled.promise, reason)
  const row = (await completed()).find(item => item.url === url)!
  assert.equal(row.status, 'error')
  assert.match(row.error!, /fixture consumer stopped/)
  const details = JSON.parse(row.response!)
  assert.equal(details.rawResponseFile, `api-call-responses/${row.id}.response`)
  assert.equal(details.rawResponseIncomplete, true)
})

test('records HTTP and network failures and masks nested credentials without hiding token usage', async () => {
  await (await recordedFetch(`${base}/fail`)).text()
  await assert.rejects(recordedFetch('http://127.0.0.1:1/unreachable'))
  const rows = await completed()
  assert.ok(rows.some(row => row.statusCode === 400 && row.status === 'error'))
  assert.ok(rows.some(row => row.error && row.status === 'error'))
  assert.deepEqual(sanitizeCallData({ nested: { 'X-Api-Key': 'secret', access_token: 'token', max_tokens: 512 } }), { nested: { 'X-Api-Key': '[已隐藏]', access_token: '[已隐藏]', max_tokens: 512 } })
})

test('network failures retain the timeout cause code while redacting sensitive text', async () => {
  const original = globalThis.fetch
  const cause = Object.assign(new Error('headers timeout https://example.test?token=private-cause-token'), { code: 'UND_ERR_HEADERS_TIMEOUT' })
  const failure = new TypeError('fetch failed', { cause })
  globalThis.fetch = async () => { throw failure }
  try {
    await assert.rejects(recordedFetch('https://example.test/timeout'), error => error === failure)
  } finally { globalThis.fetch = original }
  const row = db.select().from(schema.apiCallLogs).all().find(row => row.url.endsWith('/timeout'))!
  const detail = JSON.parse(row.error!)
  assert.equal(detail.message, 'fetch failed')
  assert.equal(detail.cause.code, 'UND_ERR_HEADERS_TIMEOUT')
  assert.ok(!row.error!.includes('private-cause-token'))
})
test('oversized base64 image JSON responses stay compact and never store megabytes of raw base64', async t => {
  const url = 'https://example.test/v1/images/generations'
  const bigBase64 = 'A'.repeat(2 * 1024 * 1024)
  const payload = JSON.stringify({ created: 1, data: [{ b64_json: bigBase64 }] })
  t.mock.method(globalThis, 'fetch', async () => new Response(payload, { headers: { 'Content-Type': 'application/json' } }))
  const resp = await withApiCallContext({ provider: 'openai', category: 'image', model: 'gpt-image-2.6-sunburst', taskId: 99 }, () =>
    recordedFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: '测试生图' }) }),
  )
  const parsed = await resp.json() as { data: Array<{ b64_json: string }> }
  assert.equal(parsed.data[0].b64_json.length, bigBase64.length)
  const row = (await completed()).find(item => item.url === url)!
  assert.equal(row.status, 'success')
  assert.ok(row.response!.length < 4096, `expected compact image log, got ${row.response!.length} bytes`)
  assert.ok(!row.response!.includes('A'.repeat(100)))
})

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  db.$client.close()
  await fs.rm(root, { recursive: true, force: true })
})
