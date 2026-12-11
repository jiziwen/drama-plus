import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('video canvas rotation reserves quota safely and recovers uncertain creation', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'video-canvas-rotation-'))
  const environment = {
    NODE_ENV: 'test', SQLITE_PATH: path.join(root, 'test.sqlite3'), HUOBAO_DATA_DIR: root,
    STORAGE_PATH: path.join(root, 'static'), MYSQL_AUTO_IMPORT: 'false',
  }
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  Object.assign(process.env, environment)
  let closeDatabase: (() => void) | undefined
  t.after(async () => {
    closeDatabase?.()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  // db/index opens SQLite on import; set all paths first and verify the isolated path.
  const { db, dbPath, schema } = await import('../src/db/index.js')
  assert.equal(dbPath, environment.SQLITE_PATH)
  closeDatabase = () => db.$client.close()
  const { withRotatingVideoCanvas, getRotatingVideoCanvas } = await import('../src/services/video-canvas-rotation.js')
  const now = new Date().toISOString()
  function seed(provider: 'jimeng' | 'libtv', projectId: string, count: number) {
    db.insert(schema.sysTask).values(Array.from({ length: count }, (_, i) => ({
      type: 'video', provider, status: 'completed', createdAt: now, updatedAt: now,
      params: JSON.stringify({ [provider]: { projectId, [provider === 'jimeng' ? 'nodeId' : 'nodeKey']: `node-${i}` } }),
    }))).run()
  }
  type Canvas = { id: string; title: string; recoverOnly: boolean; markDispatched: () => void }
  const options = (provider: 'jimeng' | 'libtv', scope: string, old: string, next: string) => {
    const creations: Canvas[] = []
    return {
      creations,
      args: { provider, scope, initial: async () => old, title: 'fixture canvas',
        create: async (canvas: Canvas) => { creations.push(canvas); canvas.markDispatched(); return next } },
    }
  }
  const use = async (id: string, markUsed: () => void) => { markUsed(); return id }

  // The 200th submission may finish in the old canvas; a concurrent 201st rotates exactly once.
  seed('jimeng', '00000000-0000-4000-8000-000000000011', 199)
  const concurrent = options('jimeng', 'account-a', '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012')
  const result = await Promise.all([
    withRotatingVideoCanvas(concurrent.args, use),
    withRotatingVideoCanvas(concurrent.args, use),
  ])
  assert.deepEqual(result.sort(), ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012'])
  assert.equal(concurrent.creations.length, 1)
  assert.equal(getRotatingVideoCanvas('jimeng', 'account-a'), '00000000-0000-4000-8000-000000000012')
  assert.equal(await withRotatingVideoCanvas(concurrent.args, use), '00000000-0000-4000-8000-000000000012')
  assert.equal(concurrent.creations.length, 1)

  // A failure before dispatch releases its reservation; a failure after dispatch consumes it.
  seed('libtv', '00000000-0000-4000-8000-000000000008', 199)
  const preparation = options('libtv', 'account-preparation', '00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000009')
  await assert.rejects(withRotatingVideoCanvas(preparation.args, async () => { throw new Error('preparation failed') }), /preparation failed/u)
  assert.equal(await withRotatingVideoCanvas(preparation.args, use), '00000000-0000-4000-8000-000000000008')
  assert.equal(await withRotatingVideoCanvas(preparation.args, use), '00000000-0000-4000-8000-000000000009')

  seed('libtv', '00000000-0000-4000-8000-000000000003', 199)
  const dispatched = options('libtv', 'account-dispatched', '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004')
  await assert.rejects(withRotatingVideoCanvas(dispatched.args, async (_id, markUsed) => {
    markUsed(); throw new Error('response lost')
  }), /response lost/u)
  assert.equal(await withRotatingVideoCanvas(dispatched.args, use), '00000000-0000-4000-8000-000000000004')

  seed('jimeng', '00000000-0000-4000-8000-000000000005', 198)
  const idempotent = options('jimeng', 'account-idempotent', '00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000006')
  assert.equal(await withRotatingVideoCanvas(idempotent.args, async (id, markUsed) => { markUsed(); markUsed(); return id }), '00000000-0000-4000-8000-000000000005')
  assert.equal(await withRotatingVideoCanvas(idempotent.args, use), '00000000-0000-4000-8000-000000000005')
  assert.equal(await withRotatingVideoCanvas(idempotent.args, use), '00000000-0000-4000-8000-000000000006')

  // Provider and account are distinct namespaces even when scope names match.
  const otherProvider = options('libtv', 'account-a', '00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000002')
  const otherAccount = options('jimeng', 'account-b', '00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000001')
  assert.equal(await withRotatingVideoCanvas(otherProvider.args, use), '00000000-0000-4000-8000-000000000010')
  assert.equal(await withRotatingVideoCanvas(otherAccount.args, use), '00000000-0000-4000-8000-000000000007')
  assert.equal(getRotatingVideoCanvas('jimeng', 'account-a'), '00000000-0000-4000-8000-000000000012')
  assert.equal(getRotatingVideoCanvas('libtv', 'account-a'), '00000000-0000-4000-8000-000000000010')
  assert.equal(getRotatingVideoCanvas('jimeng', 'account-b'), '00000000-0000-4000-8000-000000000007')

  const invalid = { provider: 'libtv' as const, scope: 'account-invalid',
    initial: async () => undefined, create: async () => '' }
  await assert.rejects(withRotatingVideoCanvas(invalid, use))

  // A read failure before dispatch is safe to retry as a fresh creation.
  const earlyAttempts: boolean[] = []
  const earlyFailure = { provider: 'jimeng' as const, scope: 'account-early-failure',
    initial: async () => undefined, create: async (canvas: Canvas) => {
      earlyAttempts.push(canvas.recoverOnly)
      if (earlyAttempts.length === 1) throw new Error('read failed before create')
      canvas.markDispatched()
      return canvas.id
    } }
  await assert.rejects(withRotatingVideoCanvas(earlyFailure, use), /read failed before create/u)
  await withRotatingVideoCanvas(earlyFailure, use)
  assert.deepEqual(earlyAttempts, [false, false])

  // A lost create response must reuse the proposed identity and title on recovery.
  const attempts: Canvas[] = []
  const uncertain = { provider: 'jimeng' as const, scope: 'account-uncertain', title: 'recover fixture',
    initial: async () => undefined, create: async (canvas: Canvas) => {
      attempts.push(canvas)
      if (!canvas.recoverOnly) { canvas.markDispatched(); throw new Error('ambiguous create') }
      return canvas.id
    } }
  await assert.rejects(withRotatingVideoCanvas(uncertain, use), /ambiguous create/u)
  const recovered = await withRotatingVideoCanvas(uncertain, use)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].recoverOnly, false)
  assert.equal(attempts[1].recoverOnly, true)
  assert.equal(attempts[1].id, attempts[0].id)
  assert.equal(attempts[1].title, attempts[0].title)
  assert.equal(recovered, attempts[0].id)
})
