import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eq } from 'drizzle-orm'

test('Updream retries safely, chooses a project and rotates once for concurrent submissions', {
  skip: process.platform === 'win32' && 'The fake CLI uses a POSIX script executable',
  timeout: 25_000,
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'drama-updream-'))
  const databasePath = path.join(root, 'test.sqlite3')
  const cli = path.join(root, 'updream')
  const log = path.join(root, 'commands.jsonl')
  const preflightLog = path.join(root, 'preflight.jsonl')
  const freeAccount = path.join(root, 'free-account')
  const project = '1900000000000000123'
  const legacyProject = 'legacy-environment-project'
  const listedProject = '1900000000000000111'
  const rotatedProject = '1900000000000000999'
  const retryMarker = path.join(root, 'retried')
  const ambiguousMarker = path.join(root, 'ambiguous-create')
  const recoveredProject = '1900000000000000888'
  const recoveryData = path.join(root, 'recovery.json')
  const emptySearch = path.join(root, 'empty-search')
  const apiKey = 'sk-test-updream-config'
  const upstreamId = 'test-updream-task'
  const resultUrl = 'https://1.1.1.1/fixture.mp4'
  const video = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)])
  const environment = {
    NODE_ENV: 'test', HUOBAO_DATA_DIR: root, STORAGE_PATH: path.join(root, 'static'), SQLITE_PATH: databasePath,
    MYSQL_AUTO_IMPORT: 'false', UPDREAM_CLI_PATH: cli, UPDREAM_PROJECT: legacyProject, UPDREAM_API_KEY: 'sk-test-other-account',
  }
  const previousEnvironment = Object.entries(environment).map(([name]) => [name, process.env[name]] as const)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let closeDatabase: (() => void) | undefined
  t.after(async () => {
    closeDatabase?.()
    Object.defineProperty(process, 'platform', platform)
    for (const [name, value] of previousEnvironment) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  Object.assign(process.env, environment)

  const downloads: string[] = []
  const registeredIds: number[] = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = String(input)
    assert.equal(url, resultUrl)
    downloads.push(url)
    // Seed the optional poster cache so this task-lifecycle fixture needs no FFmpeg process.
    assert.ok(registeredIds.length)
    for (const id of registeredIds) await writeFile(path.join(root, 'static', 'videos', `task-${id}_poster.jpg`), Buffer.from([0xff, 0xd8, 0, 0xff, 0xd9]))
    return new Response(new Uint8Array(video), { headers: { 'content-type': 'video/mp4' } })
  })
  await writeFile(cli, `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
const args = process.argv.slice(2)
const entry = { args, usesSelectedKey: process.env.UPDREAM_API_KEY === ${JSON.stringify(apiKey)} }
let data
if (args.join(' ') === 'auth status' || args[0] === 'model' && args[1] === 'get' && args[3] === '--type' && args[4] === 'video') {
  appendFileSync(${JSON.stringify(preflightLog)}, JSON.stringify(entry) + '\\n')
  const preflight = args[0] === 'auth'
    ? { user: { user_level: existsSync(${JSON.stringify(freeAccount)}) ? 0 : 2 } }
    : { model: { min_tier: args[2] === 'sed2' ? 'pro' : 'free' } }
  console.log(JSON.stringify({ schema: 'updream.cli/v1', ok: true, data: preflight }))
  process.exit(0)
}
if (args[2] === 'generate' && args[3] === 'video') {
  const db = new DatabaseSync(${JSON.stringify(databasePath)}, { readOnly: true })
  entry.task = db.prepare('select stage, params from sys_task order by id desc limit 1').get()
  db.close()
  if (!existsSync(${JSON.stringify(retryMarker)})) {
    writeFileSync(${JSON.stringify(retryMarker)}, '1')
    appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + '\\n')
    console.log(JSON.stringify({ schema: 'updream.cli/v1', ok: false, error: { code: 'NETWORK_ERROR' } }))
    process.exit(1)
  }
  data = { task_id: ${JSON.stringify(upstreamId)} }
} else if (args[0] === 'project' && args[1] === 'list') {
  const recovered = existsSync(${JSON.stringify(recoveryData)}) ? JSON.parse(readFileSync(${JSON.stringify(recoveryData)}, 'utf8')) : null
  const isSearch = args.some(arg => arg.startsWith('--search='))
  const projects = isSearch && existsSync(${JSON.stringify(emptySearch)}) ? [] : isSearch && recovered ? [recovered] : [{ project_id: ${JSON.stringify(listedProject)}, name: 'fixture project' }]
  data = { page: 1, size: 100, total: projects.length, projects }
} else if (args[0] === 'project' && args[1] === 'create' && args[2].startsWith('--name=')) {
  if (existsSync(${JSON.stringify(ambiguousMarker)})) {
    unlinkSync(${JSON.stringify(ambiguousMarker)})
    writeFileSync(${JSON.stringify(recoveryData)}, JSON.stringify({ project_id: ${JSON.stringify(recoveredProject)}, name: args[2].slice(7) }))
    appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + '\\n')
    console.log(JSON.stringify({ schema: 'updream.cli/v1', ok: false, error: { code: 'NETWORK_ERROR' } }))
    process.exit(1)
  }
  data = { project_id: ${JSON.stringify(rotatedProject)}, name: args[2].slice(7) }
} else if (args[2] === 'task' && args[3] === 'get') {
  data = { status: 'completed', result_urls: [${JSON.stringify(resultUrl)}] }
} else {
  process.exit(1)
}
appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + '\\n')
console.log(JSON.stringify({ schema: 'updream.cli/v1', ok: true, data }))
`, { mode: 0o700 })

  const { db, dbPath, schema } = await import('../src/db/index.js')
  assert.equal(dbPath, databasePath)
  closeDatabase = () => db.$client.close()
  const { generateVideo, isGenerationTaskActive } = await import('../src/services/generation.js')
  // Exercise the CLI path on Linux CI with a fake executable and the macOS availability branch.
  if (process.platform !== 'darwin') Object.defineProperty(process, 'platform', { value: 'darwin' })

  const model = 'test-video-model'
  const now = new Date().toISOString()
  const { id: configId } = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video', provider: 'updream', name: 'Updream test', model: JSON.stringify([model, 'sed2']),
    baseUrl: '', apiKey, settings: '{}', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  const params = { configId, model, prompt: '镜头缓慢掠过湖面。', duration: 5, aspectRatio: '16:9' }
  await assert.rejects(generateVideo(params), { code: 'PERMISSION_DENIED', message: /本机.*剧本转视频/u })
  assert.deepEqual(db.select({ id: schema.sysTask.id }).from(schema.sysTask).all(), [])
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  await writeFile(freeAccount, '1')
  await assert.rejects(generateVideo({ ...params, model: 'sed2', allowUpdream: true }), {
    code: 'MODEL_LEVEL_INSUFFICIENT', message: /Pro|Origin/u,
  })
  assert.deepEqual(db.select({ id: schema.sysTask.id }).from(schema.sysTask).all(), [])
  await assert.rejects(readFile(log), { code: 'ENOENT' })
  assert.deepEqual(downloads, [])
  const preflight = (await readFile(preflightLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(preflight.map(entry => entry.args.join(' ')).sort(), ['auth status', 'model get sed2 --type video'])
  assert.ok(preflight.every(entry => entry.usesSelectedKey))
  await unlink(freeAccount)
  db.update(schema.aiServiceConfigs).set({ settings: JSON.stringify({ updreamProjectId: project }) })
    .where(eq(schema.aiServiceConfigs.id, configId)).run()

  const id = await generateVideo({ ...params, allowUpdream: true }, {
    signal: new AbortController().signal,
    onTaskCreated: taskId => { registeredIds.push(taskId) },
  })
  assert.deepEqual(registeredIds, [id])
  const deadline = Date.now() + 8_000
  while (isGenerationTaskActive(id) && Date.now() < deadline) await delay(10)
  assert.equal(isGenerationTaskActive(id), false)
  const row = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!
  assert.equal(row.status, 'completed', row.errorMsg || undefined)
  assert.equal(row.taskId, upstreamId)
  assert.equal(row.resultUrl, resultUrl)
  assert.deepEqual(downloads, [resultUrl])
  assert.deepEqual(await readFile(path.join(root, row.localPath!)), video)

  const commands = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(commands.length, 3)
  assert.ok(commands.every(command => command.usesSelectedKey && !command.args.some((arg: string) => arg.includes(apiKey))))
  assert.ok(!row.params!.includes(apiKey))
  const [firstSubmit, submit, poll] = commands
  assert.deepEqual(firstSubmit, submit)
  const { updreamProject, updreamIdempotencyKey } = JSON.parse(row.params!)
  assert.equal(updreamProject, project)
  assert.match(updreamIdempotencyKey, /^[\da-f-]{36}$/u)
  assert.equal(submit.task.stage, 'submitting')
  assert.equal(JSON.parse(submit.task.params).updreamProject, project)
  assert.equal(JSON.parse(submit.task.params).updreamIdempotencyKey, updreamIdempotencyKey)
  assert.deepEqual(submit.args.slice(0, 6), ['--project', project, 'generate', 'video', '--model', model])
  assert.equal(submit.args[submit.args.indexOf('--idempotency-key') + 1], updreamIdempotencyKey)
  assert.deepEqual(poll.args, ['--project', project, 'task', 'get', upstreamId])


  async function submitAndWait(expected: 'completed' | 'failed' = 'completed') {
    const taskId = await generateVideo({ ...params, allowUpdream: true }, {
      signal: new AbortController().signal,
      onTaskCreated: created => { registeredIds.push(created) },
    })
    const stop = Date.now() + 8_000
    while (isGenerationTaskActive(taskId) && Date.now() < stop) await delay(10)
    assert.equal(isGenerationTaskActive(taskId), false)
    const task = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, taskId)).get()!
    assert.equal(task.status, expected, task.errorMsg || undefined)
    return task
  }

  // A legacy project is still usable when the service has no explicit choice.
  db.update(schema.aiServiceConfigs).set({ settings: '{}' }).where(eq(schema.aiServiceConfigs.id, configId)).run()
  const legacyTask = await submitAndWait()
  assert.equal(JSON.parse(legacyTask.params!).updreamProject, legacyProject)

  // With no chosen or environment project, a unique listed project can be selected without creating one.
  delete process.env.UPDREAM_PROJECT
  db.update(schema.aiServiceConfigs).set({ settings: '{}' }).where(eq(schema.aiServiceConfigs.id, configId)).run()
  const listedTask = await submitAndWait()
  assert.equal(JSON.parse(listedTask.params!).updreamProject, listedProject)

  // Simulate a legacy database containing 200 historical submissions for the original project.
  db.update(schema.aiServiceConfigs).set({ settings: JSON.stringify({ updreamProjectId: project }) })
    .where(eq(schema.aiServiceConfigs.id, configId)).run()
  db.delete(schema.appSettings).where(eq(schema.appSettings.key, `updream.project-submissions.${project}`)).run()
  db.insert(schema.sysTask).values(Array.from({ length: 199 }, (_, index) => ({
    type: 'video', provider: 'updream', configId, status: 'completed', createdAt: now, updatedAt: now,
    params: JSON.stringify({ updreamProject: project, updreamIdempotencyKey: `historical-${index}` }),
  }))).run()
  const beforeRotation = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(beforeRotation.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create').length, 0)
  const rotated = await Promise.all([submitAndWait(), submitAndWait()])
  assert.deepEqual(rotated.map(task => JSON.parse(task.params!).updreamProject), [rotatedProject, rotatedProject])
  const afterRotation = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const creates = afterRotation.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create')
  assert.equal(creates.length, 1, 'concurrent requests must reuse the same newly created project')
  assert.match(creates[0].args[2], /^--name=.+/u)
  const rotatedSubmits = afterRotation.filter(entry => entry.args[0] === '--project' && entry.args[1] === rotatedProject && entry.args[2] === 'generate')
  assert.equal(rotatedSubmits.length, 2)
  assert.ok(rotatedSubmits.every(entry => entry.usesSelectedKey))
  const saved = db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).get()!
  assert.equal(JSON.parse(saved.settings!).updreamProjectId, rotatedProject)
  assert.equal(JSON.parse(db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!.params!).updreamProject, project)
  const count = (id: string) => db.select().from(schema.appSettings).where(eq(schema.appSettings.key, `updream.project-submissions.${id}`)).get()?.value
  assert.equal(Number(count(project)), 200)
  assert.equal(Number(count(rotatedProject)), 2)

  // Deleting task history cannot reset the persisted quota and bypass the 200 cap.
  for (const historical of db.select().from(schema.sysTask).all()) {
    if (historical.params && JSON.parse(historical.params).updreamProject === project) {
      db.delete(schema.sysTask).where(eq(schema.sysTask.id, historical.id)).run()
    }
  }
  assert.equal(Number(count(project)), 200)
  db.update(schema.aiServiceConfigs).set({ settings: JSON.stringify({ updreamProjectId: project }) })
    .where(eq(schema.aiServiceConfigs.id, configId)).run()
  const afterDeletion = await submitAndWait()
  assert.equal(JSON.parse(afterDeletion.params!).updreamProject, rotatedProject)
  let entries = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create').length, 2)

  // A create may succeed remotely while its response is lost. The next attempt must
  // recover by the persisted unique name instead of issuing another create.
  const saturated = '1900000000000000777'
  db.update(schema.aiServiceConfigs).set({ settings: JSON.stringify({ updreamProjectId: saturated }) })
    .where(eq(schema.aiServiceConfigs.id, configId)).run()
  db.insert(schema.appSettings).values({ key: `updream.project-submissions.${saturated}`, value: '200', updatedAt: now }).run()
  await writeFile(ambiguousMarker, '1')
  await submitAndWait('failed')
  entries = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const lostCreate = entries.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create').at(-1)
  assert.ok(lostCreate?.args[2].startsWith('--name='))
  await delay(1_100) // Wait for the short recovery lease to expire.
  const recovered = await submitAndWait()
  assert.equal(JSON.parse(recovered.params!).updreamProject, recoveredProject)
  entries = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create').length, 3)
  assert.ok(entries.some(entry => entry.args[0] === 'project' && entry.args[1] === 'list' &&
    entry.args.includes(`--search=${lostCreate.args[2].slice(7)}`)))

  // An empty reconciliation search is inconclusive (e.g. delayed indexing), so it
  // must not cause a second create for the same uncertain write.
  const unresolved = '1900000000000000666'
  db.update(schema.aiServiceConfigs).set({ settings: JSON.stringify({ updreamProjectId: unresolved }) })
    .where(eq(schema.aiServiceConfigs.id, configId)).run()
  db.insert(schema.appSettings).values({ key: `updream.project-submissions.${unresolved}`, value: '200', updatedAt: now }).run()
  await writeFile(ambiguousMarker, '1')
  await submitAndWait('failed')
  await writeFile(emptySearch, '1')
  await delay(1_100)
  await submitAndWait('failed')
  entries = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.filter(entry => entry.args[0] === 'project' && entry.args[1] === 'create').length, 4,
    'an empty search cannot prove the first create failed')
})
