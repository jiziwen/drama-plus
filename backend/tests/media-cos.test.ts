import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { PassThrough, Readable } from 'node:stream'
import { buffer, text } from 'node:stream/consumers'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createCosMediaStore } from '../src/services/media-cos.js'

const key = 'migration/images/test.png'
const digest = (data: string) => createHash('sha256').update(data).digest('hex')
const upload = () => ({
  body: Readable.from(['ab', 'cd']), size: 4, contentType: 'image/png', sha256: digest('abcd'),
})

function reply(statusCode: number, headers: Record<string, string> = {}, data?: string) {
  const stream = new PassThrough()
  if (data !== undefined) stream.end(data)
  return Object.assign(stream, { statusCode, headers }) as unknown as IncomingMessage
}

test('HEAD 仅返回对象元数据，GET 在收齐内容前提供流', async () => {
  const headers = { 'content-length': '4', 'content-type': 'image/png', etag: '"opaque"', 'x-cos-meta-note': 'private' }
  const source = reply(200, headers)
  const store = createCosMediaStore(async input => {
    assert.equal(input.key, key)
    return input.method === 'HEAD' ? reply(200, headers, '') : source
  })
  const expected = { statusCode: 200, size: 4, contentLength: 4, contentRange: undefined, contentType: 'image/png', etag: '"opaque"' }
  assert.deepEqual(await store.head(key), expected)
  const { body, ...meta } = await store.read(key)
  assert.deepEqual(meta, expected)
  const chunks = body[Symbol.asyncIterator]()
  source.push(Buffer.from('ab'))
  assert.equal((await chunks.next()).value.toString(), 'ab')
  source.push(Buffer.from('cd'))
  source.push(null)
  assert.equal((await chunks.next()).value.toString(), 'cd')
  assert.equal((await chunks.next()).done, true)
})

test('范围读取校验真实字节区间，兼容服务端整对象 200 响应', async () => {
  for (const range of ['bytes=2-3', 'bytes=2-', 'bytes=2-99', 'bytes=-2']) {
    const store = createCosMediaStore(async input => {
      assert.deepEqual(input.headers, { range })
      return reply(206, { 'content-range': 'bytes 2-3/4', 'content-length': '2' }, 'cd')
    })
    const part = await store.read(key, { range })
    assert.equal(part.statusCode, 206)
    assert.equal(part.size, 4)
    assert.equal(part.contentLength, 2)
    assert.equal(part.contentRange, 'bytes 2-3/4')
    assert.equal(await text(part.body), 'cd')
  }
  const store = createCosMediaStore(async () => reply(200, { 'content-length': '4' }, 'abcd'))
  const all = await store.read(key, { range: 'bytes=0-' })
  assert.equal(all.statusCode, 206)
  assert.equal(all.contentRange, 'bytes 0-3/4')
  assert.equal(await text(all.body), 'abcd')
  await assert.rejects(store.read(key, { range: 'bytes=1-2' }), { code: 'INVALID_RESPONSE' })
})

test('拒绝多段、倒序和非法范围，识别 416 与不一致的响应头', async () => {
  let attempts = 0
  const store = createCosMediaStore(async () => {
    attempts++
    return reply(416, { 'content-range': 'bytes */4' })
  })
  for (const range of ['bytes=1-0', 'bytes=-', 'bytes=-0', 'bytes=0-2,5-7', 'bytes=0-\r\nx-extra:x', 'x=0-1']) {
    await assert.rejects(store.read(key, { range }), { code: 'INVALID_RANGE', statusCode: 416 })
  }
  assert.equal(attempts, 0)
  await assert.rejects(store.read(key, { range: 'bytes=4-' }), { statusCode: 416, contentRange: 'bytes */4' })
  const bad = createCosMediaStore(async () => reply(206, { 'content-range': 'bytes 1-2/4', 'content-length': '2' }))
  await assert.rejects(bad.read(key, { range: 'bytes=2-3' }), { code: 'INVALID_RESPONSE' })
  await assert.rejects(bad.read(key), { code: 'INVALID_RESPONSE' })
  await assert.rejects(createCosMediaStore(async () => reply(200)).read(key), { code: 'INVALID_RESPONSE' })
})

test('区分 403 和 404，丢弃错误响应，不重定向、不重试、不泄露签名', async () => {
  for (const [statusCode, code] of [[403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [307, 'REQUEST_FAILED'], [503, 'REQUEST_FAILED']] as const) {
    const source = reply(statusCode, {}, 'signed-private-data')
    let calls = 0
    const store = createCosMediaStore(async () => { calls++; return source })
    await assert.rejects(store.head(key), { code, statusCode })
    assert.ok(source.destroyed)
    assert.equal(calls, 1)
  }
  const failed = createCosMediaStore(async () => { throw new Error('signed-private-data') })
  await assert.rejects(failed.read(key), error => {
    assert.doesNotMatch(String(error) + JSON.stringify(error), /signed-private-data/)
    return true
  })
})

test('取消、下游主动关闭、上游传输异常和截断均不会返回假成功', async () => {
  const never = createCosMediaStore(async () => { throw new Error('不应发起请求') })
  await assert.rejects(never.read(key, { signal: AbortSignal.abort() }), { code: 'ABORTED' })
  const disconnected = reply(200, { 'content-length': '4' })
  disconnected.destroy()
  await nextTurn()
  await assert.rejects(createCosMediaStore(async () => disconnected).read(key), { code: 'REQUEST_FAILED' })
  for (const action of ['abort', 'destroy', 'upstream']) {
    const response = reply(200, { 'content-length': '4' })
    const controller = new AbortController()
    const { body } = await createCosMediaStore(async () => response).read(key, { signal: controller.signal })
    if (action === 'destroy') body.destroy()
    else {
      const consuming = text(body)
      if (action === 'abort') controller.abort()
      else response.destroy(new Error('signed-private-data'))
      await assert.rejects(consuming, { code: action === 'abort' ? 'ABORTED' : 'REQUEST_FAILED' })
    }
    await nextTurn()
    assert.ok(response.destroyed)
  }
  for (const data of ['a', 'abcdef']) {
    const { body } = await createCosMediaStore(async () => reply(200, { 'content-length': '4' }, data)).read(key)
    await assert.rejects(buffer(body), { code: 'INTEGRITY' })
  }
})

test('单次上传使用防覆盖头，不带 ACL 或存储类型，通过同一传输层读回校验', async () => {
  const operations: string[] = []
  const store = createCosMediaStore(async input => {
    operations.push(input.method)
    assert.equal(input.key, key)
    if (input.method === 'PUT') {
      assert.deepEqual(input.headers, { 'content-length': '4', 'content-type': 'image/png', 'x-cos-forbid-overwrite': 'true' })
      assert.equal(await text(input.body!), 'abcd')
      return reply(200, {}, '')
    }
    return reply(200, { 'content-length': '4', etag: '"not-an-md5"' }, 'abcd')
  })
  const result = await store.put(key, upload())
  assert.equal(result.sha256, digest('abcd'))
  assert.equal(result.size, 4)
  assert.deepEqual(operations, ['PUT', 'GET'])
  assert.deepEqual(Object.keys(store).sort(), ['head', 'put', 'read'])
})

test('源大小或摘要不匹配时不发送足额字节，拒绝云端读回差异', async () => {
  for (const diff of [{ size: 3 }, { size: 5 }, { sha256: digest('bad') }]) {
    let sent = 0
    const store = createCosMediaStore(async input => {
      for await (const bytes of input.body!) sent += bytes.length
      return reply(200, {}, '')
    })
    const params = { ...upload(), ...diff }
    await assert.rejects(store.put(key, params), { code: 'INTEGRITY' })
    assert.ok(sent < params.size)
  }
  for (const data of ['xyz', 'abce']) {
    const store = createCosMediaStore(async input => {
      if (input.method === 'GET') return reply(200, { 'content-length': String(data.length) }, data)
      await buffer(input.body!)
      return reply(200, {}, '')
    })
    await assert.rejects(store.put(key, upload()), { code: 'INTEGRITY' })
  }
})

test('拒绝非法参数和重复上传，提前冲突时关闭源流且不重试', async () => {
  let attempts = 0
  const store = createCosMediaStore(async () => { attempts++; return reply(409) })
  for (const diff of [{ size: 0 }, { size: 6 * 1024 ** 3 }, { sha256: 'xyz' },
    { contentType: 'image/png\r\nX:1' }, { contentType: 'image/' + 'x'.repeat(256) }]) {
    await assert.rejects(store.put(key, { ...upload(), ...diff }), { code: 'INVALID_UPLOAD' })
  }
  assert.equal(attempts, 0)
  const body = new PassThrough()
  await assert.rejects(store.put(key, { ...upload(), body }), { code: 'CONFLICT', statusCode: 409 })
  await nextTurn()
  assert.ok(body.destroyed)
  assert.equal(attempts, 1)
})

test('上传中途取消或源流失败会关闭发送端，错误详情不外泄', async () => {
  for (const abort of [true, false]) {
    const source = new PassThrough()
    const controller = new AbortController()
    let outgoing: Readable | undefined
    const store = createCosMediaStore(async input => {
      outgoing = input.body
      await buffer(outgoing!)
      return reply(200, {}, '')
    })
    const result = store.put(key, { ...upload(), body: source, signal: controller.signal })
    source.write('ab')
    await nextTurn()
    if (abort) controller.abort(new Error('signed-private-data'))
    else source.destroy(new Error('signed-private-data'))
    await assert.rejects(result, { code: abort ? 'ABORTED' : 'REQUEST_FAILED' })
    assert.ok(outgoing?.destroyed)
    assert.ok(source.destroyed)
  }
})

test('服务端未响应时源流中断，仍取消请求、关闭流并隐藏原始异常', { timeout: 2000 }, async () => {
  let calls = 0
  let aborted = false
  const store = createCosMediaStore(input => new Promise((_resolve, reject) => {
    calls++
    input.body!.resume()
    input.signal!.addEventListener('abort', () => {
      aborted = true
      reject(new Error('private-transport-details'))
    })
  }))
  const body = new PassThrough()
  const pending = store.put(key, { ...upload(), body })
  body.write('ab')
  await nextTurn()
  body.destroy(new Error('private-source-details'))
  await assert.rejects(pending, error => {
    assert.equal((error as Error).name, 'CosMediaError')
    assert.equal((error as { code: string }).code, 'REQUEST_FAILED')
    assert.doesNotMatch(String(error) + JSON.stringify(error), /private-/)
    return true
  })
  assert.equal(calls, 1)
  assert.equal(aborted, true)
})

test('请求因源摘要校验失败中止时，传输层报错不能掩盖校验失败', { timeout: 2000 }, async () => {
  const store = createCosMediaStore(input => new Promise((_resolve, reject) => {
    input.body!.once('error', () => reject(new Error('发送中断')))
    input.body!.resume()
  }))
  await assert.rejects(store.put(key, { ...upload(), sha256: digest('bad') }), { code: 'INTEGRITY' })
})

test('不接受错误或超出精确整数范围的长度及分段总大小', async () => {
  const invalidTotal = createCosMediaStore(async () => reply(416, { 'content-range': 'bytes */9007199254740992' }))
  await assert.rejects(invalidTotal.read(key, { range: 'bytes=2-' }), { statusCode: 416, contentRange: undefined })
  for (const length of ['-1', '1.5', '2e3', '10, 12', '9007199254740992']) {
    const store = createCosMediaStore(async () => reply(200, { 'content-length': length }, ''))
    await assert.rejects(store.head(key), { code: 'INVALID_RESPONSE' })
    await assert.rejects(store.read(key), { code: 'INVALID_RESPONSE' })
  }
  for (const value of ['bytes 0-1/1', 'bytes 0-1/9007199254740992', 'bytes 0-1/*', 'bytes 0-0/2']) {
    const source = reply(206, { 'content-length': '2', 'content-range': value })
    const store = createCosMediaStore(async () => source)
    await assert.rejects(store.read(key, { range: 'bytes=0-1' }), { code: 'INVALID_RESPONSE' })
    assert.ok(source.destroyed)
  }
})

test('流式上下行均遵守背压，接收方停读时不读取完整对象', { timeout: 2000 }, async () => {
  const chunk = Buffer.alloc(64 * 1024)
  const count = 128
  for (const method of ['GET', 'PUT']) {
    let generated = 0
    const stream = Readable.from((function* () {
      while (generated < count) { generated++; yield chunk }
    })(), { objectMode: false })
    const size = count * chunk.length
    const source = Object.assign(stream, { statusCode: 200, headers: { 'content-length': String(size) } })
    const store = createCosMediaStore(input => {
      if (method === 'GET') return Promise.resolve(source as unknown as IncomingMessage)
      return new Promise((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(new Error())))
    })
    const controller = new AbortController()
    const { signal } = controller
    const pending = method === 'PUT' ? store.put(key, { ...upload(), body: source, size, signal }) : null
    const read = method === 'GET' ? await store.read(key, { signal }) : null
    await nextTurn()
    assert.ok(generated > 0 && generated < count)
    controller.abort()
    if (pending) await assert.rejects(pending, { code: 'ABORTED' })
    if (read) await assert.rejects(buffer(read.body), { code: 'ABORTED' })
    await nextTurn()
    assert.ok(source.destroyed)
  }
})
