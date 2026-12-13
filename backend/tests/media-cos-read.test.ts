import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { after, test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { Hono } from 'hono'
import type { CosMediaRequest } from '../src/services/media-cos-transport.js'

const root = await mkdtemp(path.join(tmpdir(), 'drama-media-read-'))
const storage = path.join(root, 'static')
await mkdir(path.join(storage, 'uploads'), { recursive: true })
after(() => rm(root, { recursive: true, force: true }))
const host = 'media.example.test'
const secret = 'test-private-gateway-marker-'.repeat(2)
Object.assign(process.env, {
  HUOBAO_DATA_DIR: root, STORAGE_PATH: storage, SQLITE_PATH: ':memory:', NODE_ENV: 'production',
  JIMENG_PRIVATE_ORIGIN: 'https://' + host, JIMENG_PRIVATE_PROXY_SECRET: secret,
  PUBLIC_MEDIA_SIGNED_URLS: 'true', RELEASE_NOTES_ADMIN_USER: 'admin', HUOBAO_DESKTOP: '',
})
const { db, schema } = await import('../src/db/index.js')
const { registerStaticMediaRoutes } = await import('../src/routes/static-media.js')
const { createSignedReferenceMediaRoutes, createSignedReferenceMediaUrl } = await import('../src/services/signed-reference-media.js')
const { createCosReadAccess } = await import('../src/services/media-cos-read-access.js')
const { createMissingCosMediaReader } = await import('../src/services/media-cos-read.js')
const { createCosMediaStore } = await import('../src/services/media-cos.js')
const { requireLocalSiteSession } = await import('../src/routes/site-session.js')
const { getConfiguredCosMediaStore } = await import('../src/services/media-cos-configured.js')
const name = '参考 声音.mp3'
const source = 'static/uploads/' + name
const url = 'https://' + host + '/' + encodeURI(source)
const gateway = { Host: host, 'X-Drama-Jimeng-Private-Proxy': secret, 'X-Drama-Authenticated-User': 'member' }
const grant = { path: source, projectId: 'project', revision: 7, signed: true }

function response(statusCode: number, data: string, headers: Record<string, string> = {}) {
  return Object.assign(new PassThrough().end(data), {
    statusCode, headers: { 'content-length': String(data.length), 'content-type': 'text/html', ...headers },
  }) as unknown as IncomingMessage
}

function fixture(raw = JSON.stringify([grant]), handler?: CosMediaRequest) {
  const project = { revision: 7, ownerGroupId: null as string | null, ownerUsername: 'member', deleted: false }
  const calls: Parameters<CosMediaRequest>[0][] = []
  const store = createCosMediaStore(async input => {
    calls.push(input)
    if (handler) return handler(input)
    if (input.method === 'HEAD') return response(200, '', { 'content-length': '5' })
    if (input.headers?.range === 'bytes=1-2') return response(206, 'lo', { 'content-range': 'bytes 1-2/5' })
    if (input.headers?.range) return response(416, 'private')
    return response(200, 'cloud')
  })
  const access = createCosReadAccess(async id => project.deleted || id !== 'project' ? null : project, raw)
  const fallback = createMissingCosMediaReader(access, async () => store)
  const app = new Hono()
  app.use('/static/*', requireLocalSiteSession)
  registerStaticMediaRoutes(app, false, fallback)
  app.route('/api/v1/reference-media', createSignedReferenceMediaRoutes(fallback))
  return { app, calls, project }
}

test('默认不访问 COS，开启后仍先读本地并保留原缓存，测试进程不能读取真实配置', async () => {
  delete process.env.MEDIA_COS_READ_FALLBACK
  const { app, calls } = fixture()
  const off = await app.request(url, { headers: gateway })
  assert.equal(off.status, 404)
  assert.equal(off.headers.get('Cache-Control'), 'no-store')
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  const file = path.join(root, source)
  await writeFile(file, 'local')
  try {
    const local = await app.request(url, { headers: gateway })
    assert.equal(local.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.equal(await local.text(), 'local')
    assert.equal(calls.length, 0)
  } finally { await rm(file) }
  await assert.rejects(getConfiguredCosMediaStore(), /不允许访问/)
})

test('未登录、伪造网关、未列入清单、目录及无效清单一律不触桶', async () => {
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  const { app, calls } = fixture()
  for (const headers of [{}, { ...gateway, 'X-Drama-Jimeng-Private-Proxy': 'fake' },
    { ...gateway, 'X-Drama-Authenticated-User': 'another' }]) {
    assert.equal((await app.request(url, { headers })).status, 404)
  }
  for (const suffix of ['uploads', 'uploads/missing.mp4', 'uploads/.hidden', 'uploads%2Fother.mp3']) {
    assert.equal((await app.request('https://' + host + '/static/' + suffix, { headers: gateway })).status, 404)
  }
  assert.equal(calls.length, 0)
  for (const raw of ['', '{}', '[', JSON.stringify([{ ...grant, path: 'static/../secret' }])]) {
    const bad = fixture(raw)
    assert.equal((await bad.app.request(url, { headers: gateway })).status, 404)
    assert.equal(bad.calls.length, 0)
  }
})

test('站点授权后从同源流式返回，HEAD、206 和 416 保持正确的范围与长度', async () => {
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  const { app, calls } = fixture()
  const full = await app.request(url + '?v=8', { headers: gateway })
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('Location'), null)
  assert.equal(full.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes')
  assert.equal(full.headers.get('Content-Type'), 'audio/mpeg')
  assert.equal(full.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(await full.text(), 'cloud')
  const head = await app.request(url, { method: 'HEAD', headers: { ...gateway, Range: 'bytes=1-2' } })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('Content-Length'), '5')
  assert.equal(await head.text(), '')
  const part = await app.request(url, { headers: { ...gateway, Range: 'bytes=1-2' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('Content-Length'), '2')
  assert.equal(part.headers.get('Content-Range'), 'bytes 1-2/5')
  assert.equal(await part.text(), 'lo')
  const invalid = await app.request(url, { headers: { ...gateway, Range: 'bytes=10-' } })
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('Content-Range'), 'bytes */5')
  assert.deepEqual(calls.map(c => c.method), ['GET', 'HEAD', 'GET', 'GET', 'HEAD'])
  assert.ok(calls.every(c => c.key === 'prod/server/' + source))
})

test('每次回源重查项目权限，跨组、退出组、修订变更和项目删除即时失效', async () => {
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  const { app, calls, project } = fixture()
  project.ownerGroupId = 'team'
  const now = new Date().toISOString()
  db.insert(schema.userGroups).values({ id: 'team', name: '组', createdAt: now, updatedAt: now }).run()
  const fetch = () => app.request(url, { headers: gateway })
  assert.equal((await fetch()).status, 404)
  db.insert(schema.userGroupMembers).values({ groupId: 'team', username: 'member', createdAt: now }).run()
  assert.equal(await (await fetch()).text(), 'cloud')
  db.delete(schema.userGroupMembers).run()
  assert.equal((await fetch()).status, 404)
  project.ownerGroupId = null
  project.revision++
  assert.equal((await fetch()).status, 404)
  project.revision--
  project.deleted = true
  assert.equal((await fetch()).status, 404)
  assert.equal(calls.length, 1)
})

test('签名取材先验签，清单需显式许可且项目修订仍有效', async () => {
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  const { app, calls, project } = fixture()
  const file = path.join(root, source)
  await writeFile(file, 'local')
  const signed = createSignedReferenceMediaUrl('https://' + host, source)
  assert.equal(await (await app.request(signed)).text(), 'local')
  await rm(file)
  const invalid = new URL(signed)
  invalid.searchParams.set('signature', '0'.repeat(64))
  assert.equal((await app.request(invalid)).status, 404)
  assert.equal(calls.length, 0)
  const disabled = fixture(JSON.stringify([{ ...grant, signed: false }]))
  assert.equal((await disabled.app.request(signed)).status, 404)
  assert.equal(disabled.calls.length, 0)
  const part = await app.request(signed, { headers: { Range: 'bytes=1-2' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(part.headers.get('Content-Security-Policy'), 'sandbox')
  assert.equal(await part.text(), 'lo')
  assert.equal((await app.request(signed, { method: 'HEAD' })).status, 200)
  project.revision++
  assert.equal((await app.request(signed)).status, 404)
  assert.deepEqual(calls.map(c => c.method), ['GET', 'HEAD'])
})

test('云端缺失返回 404，线路、权限与重定向异常不暴露上游，取消读取关闭连接', async () => {
  process.env.MEDIA_COS_READ_FALLBACK = 'true'
  for (const status of [404, 403, 302, 503]) {
    const { app, calls } = fixture(undefined, async () => response(status, 'private-credentials'))
    const result = await app.request(url, { headers: gateway })
    assert.equal(result.status, status === 404 ? 404 : 503)
    assert.equal(result.headers.get('Location'), null)
    assert.doesNotMatch(await result.text(), /private-credentials/)
    assert.equal(calls.length, 1)
  }
  const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-length': '50' } })
  const { app } = fixture(undefined, async () => stream as unknown as IncomingMessage)
  const result = await app.request(url, { headers: gateway })
  await result.body!.cancel()
  await nextTurn()
  assert.ok(stream.destroyed)
})
