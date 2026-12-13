import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createMediaMirror } from '../src/services/media-cos-mirror.js'
import { createCosMediaStore } from '../src/services/media-cos.js'

function reply(statusCode: number, data: Buffer = Buffer.alloc(0)) {
  return Object.assign(new PassThrough().end(data), {
    statusCode, headers: { 'content-length': String(data.length) },
  }) as unknown as IncomingMessage
}

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-mirror-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const folder = path.join(root, 'uploads')
  await fs.mkdir(folder)
  const file = path.join(folder, 'private.png')
  const bytes = Buffer.alloc(256 * 1024, 42)
  await fs.writeFile(file, bytes)
  const warnings: string[] = []
  const options = { retryMs: 1, warn: (warning: string) => warnings.push(warning) }
  return { root, folder, file, bytes, warnings, options, relative: 'static/uploads/private.png' }
}

test('镜像仅写生产媒体前缀，强制防覆盖并读回复核，重复调度共享正在传输的任务', async t => {
  const { root, file, bytes, options, warnings, relative } = await fixture(t)
  const calls: string[] = []
  let stored: Buffer | undefined
  const store = createCosMediaStore(async ({ key, method, headers, body }) => {
    calls.push(method)
    assert.equal(key, 'prod/server/' + relative)
    if (method === 'PUT') {
      assert.equal(headers?.['x-cos-forbid-overwrite'], 'true')
      assert.equal(headers?.['content-type'], 'image/png')
      assert.equal(headers?.['content-length'], String(bytes.length))
      const incoming = await buffer(body!)
      if (stored) return reply(409)
      assert.ok(incoming.equals(bytes))
      stored = incoming
      return reply(200)
    }
    return reply(200, stored!)
  })
  const schedule = createMediaMirror(root, async () => store, options)
  const first = schedule(relative)
  assert.equal(schedule(relative), first)
  assert.equal(await first, 'uploaded')
  assert.equal(await schedule(relative), 'verified')
  assert.deepEqual(calls, ['PUT', 'GET', 'PUT', 'GET'])
  assert.deepEqual(warnings, [])
  await fs.writeFile(file, Buffer.alloc(bytes.length, 7))
  assert.equal(await schedule(relative), 'failed')
  assert.match(warnings.join(), /CONFLICT/u)
  assert.doesNotMatch(warnings.join(), /private|uploads/u)
  assert.ok(stored?.equals(bytes))
  assert.ok((await fs.readFile(file)).equals(Buffer.alloc(bytes.length, 7)))
})

test('提交响应丢失时先读回，只有确认对象不存在才重新上传', async t => {
  const { root, relative, options, warnings, bytes } = await fixture(t)
  for (const committed of [true, false]) {
    const calls: string[] = []
    const store = createCosMediaStore(async ({ method, body }) => {
      calls.push(method)
      if (method === 'PUT') {
        assert.ok((await buffer(body!)).equals(bytes))
        if (calls.length === 1) throw Error('secret-credential')
        return reply(200)
      }
      if (!committed && calls.length === 2) return reply(404)
      return reply(200, bytes)
    })
    const schedule = createMediaMirror(root, async () => store, options)
    assert.equal(await schedule(relative), committed ? 'verified' : 'uploaded')
    assert.deepEqual(calls, committed ? ['PUT', 'GET'] : ['PUT', 'GET', 'PUT', 'GET'])
  }
  assert.deepEqual(warnings, [])
})

test('服务端在接收请求体前返回 409，也要核实相同内容并释放本地句柄', async t => {
  const { root, relative, options, file, bytes } = await fixture(t)
  const calls: string[] = []
  const store = createCosMediaStore(async ({ method }) => {
    calls.push(method)
    return method === 'PUT' ? reply(409) : reply(200, bytes)
  })
  const schedule = createMediaMirror(root, async () => store, options)
  assert.equal(await schedule(relative), 'verified')
  assert.deepEqual(calls, ['PUT', 'GET'])
  await fs.rename(file, file + '.checked')
})

test('拒绝访问和校验失败不重传，服务端暂时故障有限重试，原文件及诊断信息安全', async t => {
  const { root, file, bytes, relative, options, warnings } = await fixture(t)
  for (const status of [403, 200, 503]) {
    let attempts = 0
    const store = createCosMediaStore(async ({ method, body }) => {
      attempts++
      if (method === 'PUT') await buffer(body!)
      return status === 200 && method === 'GET' ? reply(200, Buffer.alloc(bytes.length)) : reply(status)
    })
    const schedule = createMediaMirror(root, async () => store, options)
    assert.equal(await schedule(relative), 'failed')
    assert.equal(attempts, status === 403 ? 1 : status === 200 ? 2 : 3)
    assert.ok((await fs.readFile(file)).equals(bytes))
  }
  const badConfig = createMediaMirror(root, async () => { throw Error('credential=q-private-key') }, options)
  assert.equal(await badConfig(relative), 'failed')
  assert.equal(warnings.length, 4)
  assert.doesNotMatch(warnings.join(), /credential|private|uploads/u)
})

test('排除空文件、临时文件、链接及目录穿越，不读取配置也不调用对象存储', async t => {
  const { root, folder, file, options } = await fixture(t)
  await fs.writeFile(path.join(folder, 'empty.png'), '')
  await fs.link(file, path.join(folder, 'linked.png'))
  await fs.symlink(folder, path.join(root, 'images'), process.platform === 'win32' ? 'junction' : 'dir')
  let loaded = 0
  const schedule = createMediaMirror(root, async () => { loaded++; throw Error() }, options)
  for (const invalid of ['static/uploads/empty.png', 'static/uploads/linked.png', 'static/images/private.png',
    'static/uploads/../private.png', 'static/.poster-cache/test.mp4', 'static/uploads/x.tmp.jpg',
    'static/keys/key.png', 'static/uploads/a.json', 'static/uploads/private.png?token=x']) {
    assert.equal(await schedule(invalid), 'failed')
  }
  assert.equal(loaded, 0)
})

test('镜像最多同时传输两个对象，重试时拒绝将新内容写入旧键', async t => {
  const { root, folder, file, options, relative, bytes } = await fixture(t)
  const names = ['one.mp3', 'two.mp4', 'three.webp', 'four.png']
  for (const name of names) await fs.writeFile(path.join(folder, name), bytes)
  let active = 0
  let peak = 0
  let changedWrites = 0
  const store = createCosMediaStore(async ({ method, key, body }) => {
    if (method === 'GET') return reply(200, bytes)
    active++
    peak = Math.max(peak, active)
    await buffer(body!)
    await delay(10)
    active--
    if (key.endsWith('/private.png')) {
      changedWrites++
      await fs.writeFile(file, 'changed')
      return reply(503)
    }
    return reply(200)
  })
  const schedule = createMediaMirror(root, async () => store, options)
  assert.deepEqual(await Promise.all(names.map(name => schedule('static/uploads/' + name))), names.map(() => 'uploaded'))
  assert.equal(peak, 2)
  assert.equal(await schedule(relative), 'failed')
  assert.equal(changedWrites, 1)
  assert.equal(await fs.readFile(file, 'utf8'), 'changed')
})

test('本地模式保留上传、生成图片和视频下载的原路径及字节，不加载云端配置', async t => {
  const { STORAGE_ROOT } = await import('../src/utils/paths.js')
  const { saveUploadedFile } = await import('../src/utils/storage.js')
  const { downloadVideo } = await import('../src/services/video-download.js')
  const source = Buffer.from('test-data')
  for (const dir of ['uploads', 'images']) {
    const saved = await saveUploadedFile(source, dir, 'local.png')
    assert.ok(saved.startsWith('static/' + dir + '/'))
    assert.ok((await fs.readFile(path.join(STORAGE_ROOT, saved.slice('static/'.length)))).equals(source))
  }
  const mp4 = new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])
  const request = t.mock.method(globalThis, 'fetch', async () =>
    new Response(mp4, { headers: { 'content-type': 'video/mp4' } }))
  const saved = await downloadVideo('https://example.invalid/video', 42)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(saved, 'static/videos/task-42.mp4')
  assert.ok((await fs.readFile(path.join(STORAGE_ROOT, 'videos/task-42.mp4'))).equals(mp4))
})
