import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { ScriptVideoGenerationStatus } from '../src/services/script-video-generation.js'

test('reopening an episode checks a timed-out original video and attaches its late result', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'script-video-video-recovery-'))
  const oldPath = process.env.SQLITE_PATH
  const oldData = process.env.HUOBAO_DATA_DIR
  const oldImport = process.env.MYSQL_AUTO_IMPORT
  process.env.SQLITE_PATH = join(directory, 'tasks.sqlite3')
  process.env.HUOBAO_DATA_DIR = directory
  process.env.MYSQL_AUTO_IMPORT = 'false'
  const { db } = await import('../src/db/index.js')
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const { createScriptVideoRoutes, scriptVideoStore } = await import('../src/routes/script-video.js')
  const store = new ScriptVideoStore(join(directory, 'projects'))
  t.after(async () => {
    await store.close()
    await scriptVideoStore.close()
    db.$client.close()
    for (const [key, previous] of Object.entries({ SQLITE_PATH: oldPath, HUOBAO_DATA_DIR: oldData, MYSQL_AUTO_IMPORT: oldImport })) {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    }
    await rm(directory, { recursive: true, force: true })
  })
  let project = await store.create('隔夜成片')
  const episode = project.episodes[0]
  episode.script = episode.confirmedScript = '甲推开门。'
  episode.confirmed = episode.outlineConfirmed = true
  episode.cards = [{ id: 'card-1', title: '开门', prompt: '甲推开门', duration: 5,
    shots: [], assetIds: [], status: 'draft', version: 1, manuallyAdded: true }]
  project = await store.update(project.id, project, project.revision)
  const taskId = 312
  let submissions = 0
  let state: ScriptVideoGenerationStatus = { taskId, status: 'failed', stage: 'polling', code: 'VIDEO_FAILED', error: 'Timeout' }
  const checkedOriginal: number[] = []
  let holdRecovery: { started: () => void; gate: Promise<void> } | undefined
  const unused = () => { throw new Error('unexpected generation') }
  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused, generateScriptVideoCards: unused,
    reviseScriptVideoCard: unused, assertScriptVideoFormal: () => 0, recoverVideoTask: unused,
    startScriptVideoGeneration: async () => { submissions++; return { taskId, status: 'processing' } },
    getScriptVideoGeneration: async (id, options) => {
      if (options?.resumeOriginal) {
        checkedOriginal.push(id)
        if (holdRecovery) {
          holdRecovery.started()
          await holdRecovery.gate
        }
      }
      return state
    },
  })
  const root = `/projects/${project.id}/episodes/${episode.id}`
  const post = (route: string, body: object) => app.request(route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Script-Video-Session': session }, body: JSON.stringify(body),
  })
  const session = randomUUID()
  assert.equal((await post(`${root}/lock`, {})).status, 200)
  const started = await post(`${root}/cards/card-1/video`, { expectedCardVersion: 1, configId: 1, model: 'fixture', aspectRatio: '16:9', resolution: '480P' })
  assert.equal(started.status, 201, await started.clone().text())
  await app.request(`/projects/${project.id}/video/${taskId}`)
  assert.equal((await store.getVideoJob(project.id, taskId)).status, 'failed')
  checkedOriginal.length = 0

  state = { taskId, status: 'processing', stage: 'polling' }
  assert.equal((await app.request(root)).status, 200)
  assert.deepEqual(checkedOriginal, [taskId])
  assert.equal((await store.getVideoJob(project.id, taskId)).status, 'running')

  const videoUrl = '/static/videos/overnight.mp4'
  state = { taskId, status: 'completed', stage: 'completed', videoUrl }
  checkedOriginal.length = 0
  const lookupStarted = Promise.withResolvers<void>()
  const releaseLookup = Promise.withResolvers<void>()
  holdRecovery = { started: lookupStarted.resolve, gate: releaseLookup.promise }
  const reads: Promise<Response>[] = []
  const read = (path: string) => {
    const pending = Promise.resolve(app.request(path))
    reads.push(pending)
    return pending
  }
  try {
    const snapshot = await Promise.race([read(`${root}?view=snapshot`), lookupStarted.promise.then(() => 'provider lookup started')])
    assert.ok(snapshot instanceof Response, '分集快照不得启动或等待服务商查询')
    assert.equal(snapshot.status, 200)
    assert.deepEqual(checkedOriginal, [])

    const first = read(`${root}/activity?refresh=background`)
    await lookupStarted.promise
    const second = read(`${root}/activity?refresh=background`)
    const activity = await Promise.race([Promise.all([first, second]), setImmediate('provider lookup still pending')])
    assert.ok(Array.isArray(activity), '活动轮询不得等待服务商查询完成')
    assert.ok(activity.every(response => response.status === 200))

    let legacyDone = false
    const legacyRead = read(`${root}/activity`).then(response => { legacyDone = true; return response })
    await setImmediate()
    assert.equal(legacyDone, false, '旧接口仍等待恢复结果')
    assert.deepEqual(checkedOriginal, [taskId], '并发轮询和旧接口共用同一次服务商查询')
    releaseLookup.resolve()
    assert.equal((await legacyRead).status, 200)
  } finally {
    releaseLookup.resolve()
    await Promise.allSettled(reads)
  }
  const { episode: reopened } = await store.episode(project.id, episode.id)
  assert.equal(reopened.cards[0].videoUrl, videoUrl)
  assert.equal(reopened.tasks[0].status, 'completed')
  assert.equal(reopened.tasks[0].error, undefined)
  assert.equal(submissions, 1)
})
