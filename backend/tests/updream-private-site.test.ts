import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'

test('私有站点的 Updream 只允许已登录用户使用有权限的配置和独立密钥', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'updream-site-'))
  const origin = 'https://private.example.test'
  const marker = 'updream-test-private-gateway-marker-12345'
  const previous = { ...process.env }
  Object.assign(process.env, {
    NODE_ENV: 'production', HUOBAO_DATA_DIR: root, STORAGE_PATH: path.join(root, 'static'),
    SQLITE_PATH: path.join(root, 'fixture.sqlite3'), MYSQL_AUTO_IMPORT: 'false',
    JIMENG_PRIVATE_ORIGIN: origin, JIMENG_PRIVATE_PROXY_SECRET: marker, RELEASE_NOTES_ADMIN_USER: 'admin',
    UPDREAM_CLI_PATH: process.execPath, UPDREAM_API_KEY: 'sk-fixture-environment', UPDREAM_PROJECT: '',
  })
  const { db, dbPath, schema } = await import('../src/db/index.js')
  assert.equal(dbPath, process.env.SQLITE_PATH)
  const { default: aiConfigs } = await import('../src/routes/aiConfigs.js')
  const { attachRequestOwnerContext, runWithAccessContext } = await import('../src/services/user-access.js')
  const { generateVideo } = await import('../src/services/generation.js')
  const { createScriptVideoRoutes, scriptVideoStore: store } = await import('../src/routes/script-video.js')
  t.after(async () => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    await store.close()
    db.$client.close()
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous)
    await rm(root, { recursive: true, force: true })
  })
  // 拦截进程边界，在所有平台校验实际传递给命令行工具的密钥。
  const keys: string[] = []
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.equal(file, process.execPath)
    keys.push(options.env.UPDREAM_API_KEY)
    const data = args[0] === 'model' ? { data: [{ value: 'sed2' }] }
      : args[0] === 'project' ? { page: 1, size: 100, total: 0, projects: [] } : {}
    done(null, JSON.stringify({ schema: 'updream.cli/v1', ok: true, data }))
    return {}
  })
  syncBuiltinESMExports()
  const app = new Hono().use('*', attachRequestOwnerContext).route('/ai-configs', aiConfigs)
  const submissions: boolean[] = []
  app.route('/script-video', createScriptVideoRoutes(store, {
    async startScriptVideoGeneration(input: { allowUpdream?: boolean }) {
      submissions.push(input.allowUpdream === true)
      return { taskId: 1, status: 'processing' }
    },
  } as Parameters<typeof createScriptVideoRoutes>[1]))
  const headers = {
    Host: new URL(origin).host, Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json',
    'X-Drama-Jimeng-Private-Proxy': marker, 'X-Drama-Authenticated-User': 'alice',
  }
  const call = (url: string, body: unknown, overrides: Record<string, string> = {}, method = 'POST') =>
    app.request(origin + url, { method, headers: { ...headers, ...overrides }, body: JSON.stringify(body) })
  const draft = { service_type: 'video', provider: 'updream', model: ['sed2'], owner_group_ids: [] }
  const key = 'sk-fixture-saved'
  const other = { 'X-Drama-Authenticated-User': 'bob' }
  const untrusted = { 'X-Drama-Jimeng-Private-Proxy': 'invalid' }
  const models = '/ai-configs/updream/models'
  const projects = '/ai-configs/updream/projects'
  const check = '/ai-configs/test'
  for (const invalid of [untrusted, { 'X-Drama-Authenticated-User': '' }, { Origin: 'https://other.example.test' },
    { Cookie: '__Host-drama-plus-session=invalid' }]) {
    assert.equal((await call('/ai-configs', { ...draft, api_key: key }, invalid)).status, 403)
    assert.equal((await call(models, { api_key: key }, invalid)).status, 403)
  }
  for (const url of ['/ai-configs', models, projects, check]) {
    const denied = await call(url, draft)
    assert.equal(denied.status, 400)
    assert.match(await denied.text(), /API Key/u)
  }
  const saved = await call('/ai-configs', { ...draft, api_key: key })
  assert.equal(saved.status, 201)
  const { data } = await saved.json()
  assert.equal(data.has_api_key, true)
  assert.equal(data.api_key, '')
  assert.equal(data.owner_username, 'alice')
  const configId = data.id
  const selected = { config_id: configId }
  const url = '/ai-configs/' + configId
  assert.equal((await call(url, { api_key: '' }, {}, 'PUT')).status, 200)
  for (const method of ['PUT', 'DELETE']) {
    assert.equal((await call(url, {}, other, method)).status, 404)
    assert.equal((await call(url, {}, untrusted, method)).status, 403)
  }
  for (const endpoint of [models, projects, check]) {
    assert.equal((await call(endpoint, { ...draft, ...selected }, other)).status, 404)
    assert.equal((await call(endpoint, { ...draft, ...selected }, untrusted)).status, 403)
  }
  assert.deepEqual(keys, [])
  assert.equal((await call(models, selected)).status, 200)
  assert.equal((await call(projects, { ...selected, api_key: 'sk-fixture-draft' })).status, 200)
  const connection = await call(check, { ...selected, ...draft, model: [] })
  assert.equal((await connection.json()).data.ok, true)
  assert.deepEqual(keys, [key, 'sk-fixture-draft', key])

  const project = await store.create('站点视频', undefined, { ownerUsername: 'alice' })
  await store.mutate(project.id, record => {
    Object.assign(record.project.episodes[0], { cards: [{ id: 'one', title: '一', duration: 5, prompt: '镜头掠过水面。',
      shots: [], manuallyAdded: true, assetIds: [], version: 1, status: 'draft', promptNeedsSync: false }] })
    return { result: null, documentChanged: true }
  })
  const video = '/script-video/projects/' + project.id + '/episodes/' + project.episodeId + '/cards/one/video'
  const job = { configId, model: 'sed2', expectedCardVersion: 1, aspectRatio: '16:9' }
  assert.equal((await call(video, job, untrusted)).status, 403)
  // 本机配置可以只依赖本地登录，站点请求不能退回该账号。
  const configs = schema.aiServiceConfigs
  db.update(configs).set({ apiKey: '' }).where(eq(configs.id, configId)).run()
  assert.equal((await call(url, {}, {}, 'PUT')).status, 400)
  assert.equal((await call(models, selected)).status, 400)
  assert.equal((await call(video, job)).status, 400)
  assert.deepEqual(submissions, [])
  await assert.rejects(runWithAccessContext({
    enforce: true, username: 'alice', isAdmin: false, isLoopback: false, groups: [], groupIds: new Set(),
  }, () => generateVideo({ ...job, prompt: '镜头掠过水面。', allowUpdream: true })), { code: 'UPDREAM_API_KEY_REQUIRED' })
  assert.deepEqual(keys, [key, 'sk-fixture-draft', key])
  const local = await app.request('http://127.0.0.1' + models, {
    method: 'POST', headers: { Host: '127.0.0.1', 'Content-Type': 'application/json' }, body: '{}',
  }, { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 12345, remoteFamily: 'IPv4' } } })
  assert.equal(local.status, 200)
  assert.equal(keys.at(-1), 'sk-fixture-environment')
  assert.equal((await call(url, { api_key: key }, {}, 'PUT')).status, 200)
  const submitted = await call(video, job)
  assert.equal(submitted.status, 201, await submitted.text())
  assert.deepEqual(submissions, [true])
  assert.equal((await call(url, {}, {}, 'DELETE')).status, 200)
})
