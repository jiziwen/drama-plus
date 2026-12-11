import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

test('Jimeng polling distinguishes unknown, live, terminal and canceled states within a short budget', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'jimeng-operation-poll-'))
  const environment = { NODE_ENV: 'test', SQLITE_PATH: path.join(root, 'test.sqlite3'),
    HUOBAO_DATA_DIR: root, STORAGE_PATH: path.join(root, 'static'), MYSQL_AUTO_IMPORT: 'false' }
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  Object.assign(process.env, environment)
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  const { waitForJimengVideo } = await import('../src/services/jimeng-operation-poll.js')
  const budget = { waitMs: 500, intervalMs: 1, queryMs: 100, maxUnknown: 3 }
  let calls = 0
  const unknown = await waitForJimengVideo(async () => { calls++; return { state: 'unknown', message: '状态未知' } }, () => true, budget)
  assert.equal(calls, 3)
  assert.equal(unknown.state, 'unconfirmed')
  if (unknown.state === 'unconfirmed') assert.match(unknown.message, /结果待确认.*查询原任务/u)

  // A genuinely active response resets the consecutive-unknown budget.
  const states = ['unknown', 'unknown', 'pending', 'unknown', 'unknown', 'completed'] as const
  calls = 0
  const completed = await waitForJimengVideo(async () => {
    const state = states[calls++]
    return state === 'completed' ? { state, resourceId: 'fixture-video' } : { state }
  }, () => true, budget)
  assert.deepEqual(completed, { state: 'completed', resourceId: 'fixture-video' })
  assert.equal(calls, states.length)

  calls = 0
  const expired = await waitForJimengVideo(async () => { calls++; return { state: 'pending' } }, () => true, { ...budget, waitMs: 0 })
  assert.equal(calls, 1, 'an old task must still receive one bounded read')
  assert.equal(expired.state, 'unconfirmed')
  let querySignal: AbortSignal | undefined
  const stalled = await waitForJimengVideo(async signal => {
    querySignal = signal
    await delay(1_000, undefined, { signal })
    return { state: 'pending' }
  }, () => true, { ...budget, waitMs: 40 })
  assert.equal(stalled.state, 'unconfirmed')
  assert.equal(querySignal?.aborted, true, 'the remaining budget must stop a slow CLI query')
  const failed = await waitForJimengVideo(async () => ({ state: 'failed', message: '平台明确失败' }), () => true, budget)
  assert.deepEqual(failed, { state: 'failed', message: '平台明确失败' })
  calls = 0
  assert.deepEqual(await waitForJimengVideo(async () => { calls++; return { state: 'pending' } }, () => false, budget), { state: 'stopped' })
  assert.equal(calls, 0)
})
