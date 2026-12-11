import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'

test('Updream reservations wait for a slot, release canceled work and count each submission once', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'updream-project-quota-'))
  const environment = {
    SQLITE_PATH: path.join(directory, 'test.sqlite3'), HUOBAO_DATA_DIR: directory, STORAGE_PATH: path.join(directory, 'static'),
    VIDEO_CLI_ACCOUNTS_DIR: path.join(directory, 'accounts'), MYSQL_AUTO_IMPORT: 'false',
  }
  const previous = Object.entries(environment).map(([name]) => [name, process.env[name]] as const)
  Object.assign(process.env, environment)
  let closeDatabase: (() => void) | undefined
  t.after(() => {
    closeDatabase?.()
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(directory, { recursive: true, force: true })
  })
  const { db, schema } = await import('../src/db/index.js')
  closeDatabase = () => db.$client.close()
  const { tryReserveUpdreamProject, commitUpdreamSubmission } = await import('../src/services/updream-project-quota.js')

  const project = 'shared-project'
  const stamp = new Date().toISOString()
  const tasks = schema.sysTask
  const defaults = { provider: 'updream', type: 'video', createdAt: stamp, updatedAt: stamp }
  const history = db.insert(tasks).values(Array.from({ length: 199 }, (_, index) => ({
    ...defaults, status: 'completed', params: JSON.stringify({ updreamProject: project, updreamIdempotencyKey: `history-${index}` }),
  }))).returning({ id: tasks.id }).all()
  db.insert(tasks).values({
    ...defaults, status: 'failed', errorCode: 'submission_not_sent',
    params: JSON.stringify({ updreamProject: project, updreamIdempotencyKey: 'not-sent' }),
  }).run()

  const addTask = (configId: number) => db.insert(tasks).values({
    ...defaults, configId, status: 'processing', stage: 'preparing', params: '{}',
  }).returning({ id: tasks.id }).get().id
  const storedCount = () => db.select({ value: schema.appSettings.value }).from(schema.appSettings)
    .where(eq(schema.appSettings.key, `updream.project-submissions.${project}`)).get()?.value
  const first = addTask(1)
  const second = addTask(2)
  const third = addTask(2)
  const next = addTask(1)

  assert.equal(tryReserveUpdreamProject(first, project, 1), 'reserved')
  assert.equal(tryReserveUpdreamProject(second, project, 2), 'waiting')
  assert.equal(storedCount(), '199')
  db.update(tasks).set({ status: 'canceled' }).where(eq(tasks.id, first)).run()
  assert.equal(commitUpdreamSubmission(first, project, 'canceled-key'), null)

  assert.equal(tryReserveUpdreamProject(second, project, 2), 'reserved')
  assert.equal(tryReserveUpdreamProject(third, project, 2), 'waiting')
  db.update(tasks).set({ status: 'failed', errorCode: 'submission_not_sent' }).where(eq(tasks.id, second)).run()
  assert.equal(storedCount(), '199')

  assert.equal(tryReserveUpdreamProject(third, project, 2), 'reserved')
  const committed = commitUpdreamSubmission(third, project, 'last-slot')
  assert.equal(JSON.parse(committed!).updreamIdempotencyKey, 'last-slot')
  assert.equal(commitUpdreamSubmission(third, project, 'last-slot'), committed)
  assert.equal(storedCount(), '200')

  db.delete(tasks).where(eq(tasks.id, history[0].id)).run()
  assert.equal(tryReserveUpdreamProject(next, project, 1), 'full')
  assert.equal(storedCount(), '200')
})
