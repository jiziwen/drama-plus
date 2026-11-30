import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'

const root = await mkdtemp(path.join(os.tmpdir(), 'jimeng-agent-config-'))
process.env.SQLITE_PATH = path.join(root, 'db.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
const { db, schema } = await import('../src/db/index.js')
const { default: routes } = await import('../src/routes/aiConfigs.js')
const { requestLogger } = await import('../src/middleware/logger.js')
after(async () => { db.$client.close(); await rm(root, { recursive: true, force: true }) })

const call = (path: string, method = 'GET', body?: unknown) => routes.request(path, {
  method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const credentials = JSON.stringify({ accessKey: 'ak-example', secretKey: 'sk-very-secret' })
const config = { service_type: 'video', provider: 'jimeng-agent', model: ['jimeng-agent'], api_key: credentials }

test('即梦 Agent credentials are validated, saved privately, and preserved when an edit leaves them blank', async () => {
  for (const api_key of ['', 'invalid', JSON.stringify({ accessKey: 'ak' }), JSON.stringify({ accessKey: ' ', secretKey: 'sk' })]) {
    assert.equal((await call('/', 'POST', { ...config, api_key })).status, 400)
  }
  assert.equal((await call('/', 'POST', { ...config, base_url: 'https://evil.example' })).status, 400)
  const response = await call('/', 'POST', config)
  assert.equal(response.status, 201)
  const created = (await response.json() as any).data
  assert.equal(created.base_url, 'https://jimeng.jianying.com')
  assert.equal(created.access_key, 'ak-example')
  assert.equal(created.has_secret_key, true)
  assert.equal('api_key' in created, false)
  const id = created.id
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()?.apiKey, credentials)
  for (const route of ['/', `/${id}`]) {
    const text = await (await call(route)).text()
    assert.doesNotMatch(text, /sk-very-secret|api_key/)
  }
  assert.equal((await call(`/${id}`, 'PUT', { name: 'renamed', api_key: '' })).status, 200)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()?.apiKey, credentials)
  assert.equal((await call(`/${id}`, 'PUT', { api_key: JSON.stringify({ accessKey: 'new' }) })).status, 400)
  assert.equal((await call(`/${id}`, 'PUT', { base_url: 'https://evil.example' })).status, 400)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()?.apiKey, credentials)
  const replacement = JSON.stringify({ accessKey: 'next-ak', secretKey: 'next-secret' })
  assert.equal((await call(`/${id}`, 'PUT', { api_key: replacement })).status, 200)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()?.apiKey, replacement)
  assert.equal((await call('/test', 'POST', { ...config, base_url: 'https://evil.example' })).status, 400)
  assert.equal((await call(`/${id}`, 'PUT', { provider: 'volcengine' })).status, 200)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()?.apiKey, '')
})

test('request logger never prints AI configuration bodies', async t => {
  const output: string[] = []
  t.mock.method(console, 'log', (...args: unknown[]) => { output.push(args.join(' ')) })
  const app = new Hono().use('*', requestLogger).post('/api/v1/ai-configs', c => c.json({ ok: true }))
  const response = await app.request('/api/v1/ai-configs', { method: 'POST', body: JSON.stringify(config) })
  assert.equal(response.status, 200)
  assert.doesNotMatch(output.join('\n'), /ak-example|sk-very-secret/)
})
