import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'

test('Updream credentials are masked, scoped, retained on blank edits and cleared on provider switch', {
  skip: process.platform === 'win32' && 'The fake CLI requires a POSIX executable', timeout: 15_000,
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'updream-config-route-'))
  const executable = path.join(root, 'fake-updream'), log = path.join(root, 'commands.jsonl')
  const env = {
    NODE_ENV: 'test', SQLITE_PATH: path.join(root, 'test.sqlite3'), HUOBAO_DATA_DIR: root,
    STORAGE_PATH: path.join(root, 'static'), VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'accounts'),
    MYSQL_AUTO_IMPORT: 'false', UPDREAM_CLI_PATH: executable, UPDREAM_PROJECT: 'legacy-test-project', UPDREAM_BASE_URL: '', UPDREAM_API_KEY: 'sk-fixture-environment',
  }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let closeDb: (() => void) | undefined
  Object.assign(process.env, env)
  t.after(async () => {
    closeDb?.()
    Object.defineProperty(process, 'platform', platform)
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, key: process.env.UPDREAM_API_KEY }) + '\\n')
const command = args[0] === '--project' ? args.slice(2) : args
if (command.join(' ') === 'auth status' || command[0] === 'project' && command[1] === 'get') {
  console.log(JSON.stringify({schema:'updream.cli/v1',ok:true,data:{}}))
  process.exit(0)
}
if (command.join(' ') === 'project list --page 1 --size 100') {
  console.log(JSON.stringify({schema:'updream.cli/v1',ok:true,data:{page:1,size:100,total:2,projects:[
    {project_id:'1900000000000000123',name:' 第一项目 ',internal:'not returned'},
    {project_id:'1900000000000000456',name:'第二项目'}
  ]}}))
  process.exit(0)
}
if (command.join(' ') !== 'model list --type video') process.exit(2)
console.log(JSON.stringify({schema:'updream.cli/v1',ok:true,data:{code:0,type:'video',message:'success',data:[
  {value:'fixture-video-id',label:' Fixture display name ',internal:'not returned'},
  {value:'fixture-video-id',label:'duplicate'}, {value:'fallback-id',label:''},
  {value:'../invalid',label:'invalid model'}, {unexpected:'invalid'}
]}}))
`, { mode: 0o700 })
  if (process.platform !== 'darwin') Object.defineProperty(process, 'platform', { value: 'darwin' })

  // Establish isolated paths before importing any application code that opens the database.
  const { db, dbPath, schema } = await import('../src/db/index.js')
  closeDb = () => db.$client.close()
  assert.equal(dbPath, env.SQLITE_PATH)
  const { default: routes } = await import('../src/routes/aiConfigs.js')
  const timestamp = new Date().toISOString()
  db.insert(schema.userGroups).values([
    { id: 'group-a', name: 'Fixture A', createdAt: timestamp, updatedAt: timestamp },
    { id: 'group-b', name: 'Fixture B', createdAt: timestamp, updatedAt: timestamp },
  ]).run()
  db.insert(schema.userGroupMembers).values([
    { groupId: 'group-a', username: 'alice', createdAt: timestamp },
    { groupId: 'group-b', username: 'bob', createdAt: timestamp },
  ]).run()
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.set('localSiteIdentity', { username: c.req.header('X-Fixture-User') || 'alice', administrator: false, canManageFeedback: false })
    await next()
  })
  app.route('/ai-configs', routes)
  const request = (endpoint: string, options: { method?: string; body?: unknown; user?: string; remote?: string } = {}) =>
    app.request(`http://127.0.0.1${endpoint}`, {
      method: options.method ?? 'GET',
      headers: { Host: '127.0.0.1', 'Content-Type': 'application/json', 'X-Fixture-User': options.user ?? 'alice', 'X-Forwarded-For': '127.0.0.1' },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }, { incoming: { socket: { remoteAddress: options.remote ?? '127.0.0.1', remotePort: 12345, remoteFamily: 'IPv4' } } })
  const read = async (response: Response, status = 200) => {
    const text = await response.text()
    assert.equal(response.status, status, text)
    return { raw: text, data: JSON.parse(text).data }
  }
  const savedKey = 'sk-fixture-saved-key', draftKey = 'sk-fixture-draft-key'
  const project = '1900000000000000123', nextProject = '1900000000000000456'
  const create = await read(await request('/ai-configs', { method: 'POST', body: {
    provider: 'updream', service_type: 'video', name: 'Fixture', api_key: savedKey,
    model: ['fixture-video-id'], owner_group_ids: ['group-a'], updream_project_id: project,
  } }), 201)
  const configId = create.data.id as number
  assert.ok(configId > 0)
  const masked = (payload: { raw: string; data: any }) => {
    assert.equal(payload.data.api_key, '')
    assert.equal(payload.data.has_api_key, true)
    assert.doesNotMatch(payload.raw, /sk-fixture-saved-key|sk-fixture-draft-key/u)
  }
  masked(create)
  assert.equal(create.data.updream_project_id, project)
  const detail = await read(await request(`/ai-configs/${configId}`))
  masked(detail)
  assert.equal(detail.data.updream_project_id, project)
  const list = await read(await request('/ai-configs?service_type=video'))
  const listed = list.data.find((row: any) => row.id === configId)
  assert.ok(listed)
  masked({ raw: list.raw, data: listed })
  assert.equal(listed.updream_project_id, project)
  assert.equal(JSON.parse(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()!.settings!).updreamProjectId, project)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()?.apiKey, savedKey)

  const updated = await read(await request(`/ai-configs/${configId}`, { method: 'PUT', body: { api_key: '', model: [] } }))
  masked(updated)
  assert.deepEqual(updated.data.model, [])
  assert.equal(updated.data.updream_project_id, project)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()?.apiKey, savedKey)
  const edited = await read(await request(`/ai-configs/${configId}`, { method: 'PUT', body: { model: ['fixture-video-id'], updream_project_id: nextProject } }))
  masked(edited)
  assert.equal(edited.data.updream_project_id, nextProject)
  assert.equal(JSON.parse(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()!.settings!).updreamProjectId, nextProject)
  const unsafeNumber = await request(`/ai-configs/${configId}`, { method: 'PUT', body: { updream_project_id: 1900000000000000123 } })
  assert.equal(unsafeNumber.status, 400)
  assert.equal((await read(await request(`/ai-configs/${configId}`))).data.updream_project_id, nextProject)
  const connection = await read(await request('/ai-configs/test', { method: 'POST', body: {
    service_type: 'video', provider: 'updream', config_id: configId,
  } }))
  assert.equal(connection.data.ok, true)
  const connectionCommands = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(connectionCommands.map(row => row.args), [
    ['--project', nextProject, 'auth', 'status'], ['--project', nextProject, 'project', 'get', nextProject],
  ])
  assert.ok(connectionCommands.every(row => row.key === savedKey))
  await writeFile(log, '')
  const cleared = await read(await request(`/ai-configs/${configId}`, { method: 'PUT', body: { updream_project_id: '' } }))
  masked(cleared)
  assert.equal(cleared.data.updream_project_id, null)
  assert.equal(JSON.parse(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()!.settings || '{}').updreamProjectId, undefined)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()?.apiKey, savedKey)
  const fallback = await read(await request('/ai-configs/test', { method: 'POST', body: {
    service_type: 'video', provider: 'updream', config_id: configId,
  } }))
  assert.equal(fallback.data.ok, true)
  const fallbackCommands = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(fallbackCommands.map(row => row.args), [
    ['--project', env.UPDREAM_PROJECT, 'auth', 'status'], ['--project', env.UPDREAM_PROJECT, 'project', 'get', env.UPDREAM_PROJECT],
  ])
  await writeFile(log, '')

  delete process.env.UPDREAM_PROJECT // Model and project discovery do not require a selected project.
  const expected = [{ id: 'fixture-video-id', name: 'Fixture display name' }, { id: 'fallback-id', name: 'fallback-id' }]
  for (const body of [{ api_key: draftKey }, { config_id: configId }, { config_id: configId, api_key: draftKey }]) {
    const response = await read(await request('/ai-configs/updream/models', { method: 'POST', body }))
    assert.deepEqual(response.data.models, expected)
    assert.doesNotMatch(response.raw, /sk-fixture-|internal|duplicate|\.\.\/invalid/u)
  }
  const commands = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(commands.map(row => row.args), Array(3).fill(['model', 'list', '--type', 'video']))
  assert.deepEqual(commands.map(row => row.key), [draftKey, savedKey, draftKey])

  const expectedProjects = [{ id: project, name: '第一项目' }, { id: nextProject, name: '第二项目' }]
  for (const body of [{ api_key: draftKey }, { config_id: configId }, { config_id: configId, api_key: draftKey }]) {
    const response = await read(await request('/ai-configs/updream/projects', { method: 'POST', body }))
    assert.deepEqual(response.data.projects, expectedProjects)
    assert.doesNotMatch(response.raw, /sk-fixture-|internal/u)
  }
  const allCommands = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(allCommands.slice(3).map(row => row.args), Array(3).fill(['project', 'list', '--page', '1', '--size', '100']))
  assert.deepEqual(allCommands.slice(3).map(row => row.key), [draftKey, savedKey, draftKey])
  for (const body of [{ api_key: draftKey }, { config_id: configId }]) {
    const denied = await request('/ai-configs/updream/projects', { method: 'POST', body, remote: '203.0.113.8' })
    assert.equal(denied.status, 403)
    assert.doesNotMatch(await denied.text(), /sk-fixture-/u)
  }
  for (const body of [{ config_id: configId }, { config_id: configId, api_key: draftKey }]) {
    const denied = await request('/ai-configs/updream/projects', { method: 'POST', body, user: 'bob' })
    assert.equal(denied.status, 404)
    assert.doesNotMatch(await denied.text(), /sk-fixture-/u)
  }

  const deniedRemote = await request('/ai-configs/updream/models', { method: 'POST', body: { api_key: draftKey }, remote: '203.0.113.8' })
  assert.equal(deniedRemote.status, 403)
  assert.doesNotMatch(await deniedRemote.text(), /sk-fixture-/u)
  const deniedRemoteSaved = await request('/ai-configs/updream/models', { method: 'POST', body: { config_id: configId }, remote: '203.0.113.8' })
  assert.equal(deniedRemoteSaved.status, 403)
  assert.doesNotMatch(await deniedRemoteSaved.text(), /sk-fixture-/u)
  const deniedGroup = await request('/ai-configs/updream/models', { method: 'POST', body: { config_id: configId }, user: 'bob' })
  assert.equal(deniedGroup.status, 404)
  assert.doesNotMatch(await deniedGroup.text(), /sk-fixture-/u)
  const deniedOverride = await request('/ai-configs/updream/models', { method: 'POST', body: { config_id: configId, api_key: draftKey }, user: 'bob' })
  assert.equal(deniedOverride.status, 404)
  const invalidKey = await request('/ai-configs/updream/models', { method: 'POST', body: { api_key: 'not-an-updream-key' } })
  assert.equal(invalidKey.status, 400)
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 6, 'denied calls must not execute the CLI')

  const switched = await read(await request(`/ai-configs/${configId}`, { method: 'PUT', body: { provider: '302ai', model: ['fixture-other'] } }))
  assert.equal(switched.data.provider, '302ai')
  assert.equal(switched.data.api_key, '')
  assert.doesNotMatch(switched.raw, /sk-fixture-/u)
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()?.apiKey, '')
})
