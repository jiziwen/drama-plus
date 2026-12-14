import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { setImmediate as nextTickImmediate } from 'node:timers/promises'
import { ScriptVideoLockManager } from '../src/services/script-video-locks.js'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-concurrency-perf-'))
process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'

const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')

after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

test('ScriptVideoLockManager allows parallel episode locks while serializing same-episode and project locks', async () => {
  const locks = new ScriptVideoLockManager()
  let activeEpisodes = 0
  let maxConcurrentEpisodes = 0
  const events: string[] = []
  const ep1Gate = Promise.withResolvers<void>()
  const ep2Entered = Promise.withResolvers<void>()

  const p1 = locks.exclusiveEpisode('proj-1', 'ep-1', async () => {
    activeEpisodes++
    maxConcurrentEpisodes = Math.max(maxConcurrentEpisodes, activeEpisodes)
    events.push('ep1:start')
    await ep1Gate.promise
    events.push('ep1:end')
    activeEpisodes--
  })
  const p2 = locks.exclusiveEpisode('proj-1', 'ep-2', async () => {
    activeEpisodes++
    maxConcurrentEpisodes = Math.max(maxConcurrentEpisodes, activeEpisodes)
    events.push('ep2:start')
    ep2Entered.resolve()
    await nextTickImmediate()
    events.push('ep2:end')
    activeEpisodes--
  })

  // ep-2 must enter before ep-1 releases!
  await ep2Entered.promise
  assert.equal(maxConcurrentEpisodes, 2)

  // Queue a project-wide lock while ep-1 is still active, and an ep-3 lock behind it.
  let projectStarted = false
  let ep3Started = false
  const proj = locks.exclusiveProject('proj-1', async () => {
    assert.equal(activeEpisodes, 0, 'project lock must wait for all active episode locks')
    projectStarted = true
    events.push('project:start')
    await nextTickImmediate()
    assert.equal(ep3Started, false, 'new episode lock must wait behind queued project lock')
    events.push('project:end')
  })
  const p3 = locks.exclusiveEpisode('proj-1', 'ep-3', async () => {
    assert.equal(projectStarted, true)
    ep3Started = true
    events.push('ep3:start')
    events.push('ep3:end')
  })

  await nextTickImmediate()
  assert.equal(projectStarted, false, 'project lock must not start while ep-1 holds its lock')
  ep1Gate.resolve()
  await Promise.all([p1, p2, proj, p3])
  assert.ok(events.indexOf('ep1:end') < events.indexOf('project:start'))
  assert.ok(events.indexOf('ep2:end') < events.indexOf('project:start'))
  assert.ok(events.indexOf('project:end') < events.indexOf('ep3:start'))
})

test('5 concurrent users editing different episodes succeed without conflict and omit unchanged assets when digest matches', async t => {
  const store = new ScriptVideoStore(path.join(root, randomUUID()))
  t.after(() => store.close())

  const created = await store.create('多人并发大项目')
  const projectId = created.id
  await store.mutate(projectId, record => {
    const template = record.project.episodes[0]
    record.project.assets = Array.from({ length: 200 }, (_, i) => ({
      id: `asset-${i + 1}`,
      name: `角色${i + 1}`,
      kind: i % 3 === 0 ? 'scene' : i % 3 === 1 ? 'prop' : 'character',
      image: `/static/uploads/asset-${i + 1}.png`,
      description: '详细外观设定。'.repeat(20),
    }))
    record.project.episodes = Array.from({ length: 30 }, (_, i) => ({
      ...structuredClone(template),
      id: `ep-${i + 1}`,
      number: i + 1,
      title: `第${i + 1}集`,
      confirmed: true,
      stage: 'production',
      script: `第${i + 1}集剧本`,
      confirmedScript: `第${i + 1}集剧本`,
      cards: [{
        id: `card-${i + 1}-1`,
        title: `片段1`,
        duration: 15,
        prompt: `第${i + 1}集初始提示词`,
        shots: [],
        manuallyAdded: true,
        assetIds: [],
        version: 1,
        status: 'draft',
        promptNeedsSync: false,
      }],
    }))
    return { result: null, documentChanged: true }
  })

  const app = createScriptVideoRoutes(store)
  const summaryRes = await app.request(`/projects/${projectId}?view=summary&includeAssetsDigest=1`)
  assert.equal(summaryRes.status, 200)
  const summaryJson = (await summaryRes.json()).data
  const initialDigest = summaryJson.assetsDigest
  assert.equal(typeof initialDigest, 'string')
  assert.equal(summaryRes.headers.get('X-Script-Video-Assets-Digest'), initialDigest)
  assert.equal(summaryJson.assets.length, 200)

  // 5 concurrent clients edit 5 different episodes simultaneously with knownAssetsDigest
  const responses = await Promise.all([1, 2, 3, 4, 5].map(idx =>
    app.request(`/projects/${projectId}/changes`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: `user-${idx}`,
        sequence: 1,
        loadedEpisodeIds: [`ep-${idx}`],
        knownAssetsDigest: initialDigest,
        changes: [{
          target: 'card',
          episodeId: `ep-${idx}`,
          id: `card-${idx}-1`,
          fields: { prompt: `第${idx}集并发修改后提示词` },
        }],
      }),
    }),
  ))

  for (const res of responses) {
    assert.equal(res.status, 200, await res.clone().text())
    const payload = (await res.json()).data
    assert.equal(payload.assetsDigest, initialDigest)
    assert.equal(payload.project.assets, undefined, 'unchanged assets should be omitted when digest matches')
    assert.equal(payload.project.assetPackage, undefined, 'unchanged assetPackage should be omitted when digest matches')
  }

  // Verify all 5 edits persisted cleanly
  for (const idx of [1, 2, 3, 4, 5]) {
    const ep = (await store.episode(projectId, `ep-${idx}`)).episode
    assert.equal(ep.cards[0].prompt, `第${idx}集并发修改后提示词`)
  }

  // User B updates an asset -> digest changes; User A saving with stale digest receives full updated assets
  const assetUpdateRes = await app.request(`/projects/${projectId}/changes`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: 'user-asset-editor',
      sequence: 1,
      knownAssetsDigest: initialDigest,
      changes: [{
        target: 'asset',
        id: 'asset-1',
        fields: { description: '更新后的外观描述' },
      }],
    }),
  })
  assert.equal(assetUpdateRes.status, 200)
  const assetUpdateData = (await assetUpdateRes.json()).data
  assert.notEqual(assetUpdateData.assetsDigest, initialDigest)
  assert.equal(assetUpdateData.project.assets.length, 200)
  assert.equal(assetUpdateData.project.assets[0].description, '更新后的外观描述')

  const staleDigestSave = await app.request(`/projects/${projectId}/changes`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: 'user-1',
      sequence: 2,
      loadedEpisodeIds: ['ep-1'],
      knownAssetsDigest: initialDigest,
      changes: [{
        target: 'card',
        episodeId: 'ep-1',
        id: 'card-1-1',
        fields: { prompt: '第1集第二次修改' },
      }],
    }),
  })
  assert.equal(staleDigestSave.status, 200)
  const staleData = (await staleDigestSave.json()).data
  assert.equal(staleData.assetsDigest, assetUpdateData.assetsDigest)
  assert.equal(staleData.project.assets.length, 200, 'stale knownAssetsDigest must return full updated assets')
  assert.equal(staleData.project.assets[0].description, '更新后的外观描述')
})

test('GET /episodes/:eid?refresh=background returns immediately without blocking on upstream video status', async t => {
  const store = new ScriptVideoStore(path.join(root, randomUUID()))
  t.after(() => store.close())

  const project = await store.create('后台刷新不阻塞')
  const eid = project.episodeId
  await store.mutate(project.id, record => {
    Object.assign(record.project.episodes[0], {
      confirmed: true,
      outlineConfirmed: true,
      stage: 'production',
      script: '城门开启。',
      confirmedScript: '城门开启。',
      cards: [{
        id: 'c1',
        title: '第一段',
        duration: 5,
        prompt: '镜头推进。',
        shots: [],
        manuallyAdded: true,
        assetIds: [],
        version: 1,
        status: 'draft',
        promptNeedsSync: false,
      }],
    })
    return { result: null, documentChanged: true }
  })

  const lookupStarted = Promise.withResolvers<void>()
  const releaseLookup = Promise.withResolvers<void>()
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal() {},
    async startScriptVideoGeneration() {
      return { taskId: 77, status: 'processing' }
    },
    async getScriptVideoGeneration(taskId: number) {
      lookupStarted.resolve()
      await releaseLookup.promise
      return { taskId, status: 'completed', stage: 'completed', videoUrl: '/static/videos/bg-done.mp4' }
    },
  } as any)

  const submitRes = await app.request(`/projects/${project.id}/episodes/${eid}/cards/c1/video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedCardVersion: 1, configId: 1, model: 'test-model', aspectRatio: '16:9', resolution: '480p' }),
  })
  assert.equal(submitRes.status, 201)

  let lookupFinished = false
  const epRes = await app.request(`/projects/${project.id}/episodes/${eid}?refresh=background`)
  assert.equal(epRes.status, 200)
  assert.equal(lookupFinished, false)

  await lookupStarted.promise
  releaseLookup.resolve()
  lookupFinished = true

  // Wait briefly for background reconciliation to commit
  for (let i = 0; i < 20; i++) {
    const latest = (await store.episode(project.id, eid)).episode
    if (latest.cards[0].videoUrl === '/static/videos/bg-done.mp4') break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const latest = (await store.episode(project.id, eid)).episode
  assert.equal(latest.cards[0].videoUrl, '/static/videos/bg-done.mp4')
})

test('POST reference-frames catalog skips store.get(id) on large multi-episode project while preserving exact source order', async t => {
  const store = new ScriptVideoStore(path.join(root, randomUUID()))
  t.after(() => store.close())

  const videosDir = path.join(root, 'static/videos')
  await fs.mkdir(videosDir, { recursive: true })
  const ffmpeg = process.env.FFMPEG_BIN || createRequire(import.meta.url)('ffmpeg-static')
  const sampleVideo = path.join(videosDir, 'catalog-fast.mp4')
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x555555:s=160x90:r=12:d=1',
    '-c:v', 'libx264', sampleVideo,
  ])
  const videoUrl = '/static/videos/catalog-fast.mp4'

  const project = await store.create('参考帧快速目录')
  await store.mutate(project.id, record => {
    const template = record.project.episodes[0]
    record.project.episodes = Array.from({ length: 40 }, (_, i) => ({
      ...structuredClone(template),
      id: `ep-${i + 1}`,
      number: i + 1,
      title: `第${i + 1}集`,
      confirmed: true,
      confirmedScript: '室外场景',
      cards: [{
        id: `c-${i + 1}`,
        title: `段${i + 1}`,
        duration: 2,
        prompt: '画面推进。',
        assetIds: [],
        version: 1,
        status: i === 2 || i === 35 ? 'ready' : 'draft',
        ...(i === 2 || i === 35 ? { videoUrl } : {}),
        shots: [{ id: `s-${i + 1}`, duration: 2, camera: '平视', action: '人物站立。', dialogue: '无对白。' }],
      }],
    }))
    return { result: null, documentChanged: true }
  })

  const app = createScriptVideoRoutes(store)
  const getMock = t.mock.method(store, 'get', async () => {
    throw new Error('reference-frames catalog should not call store.get(id)')
  })
  try {
    const res = await app.request(`/projects/${project.id}/episodes/ep-20/cards/c-20/reference-frames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(res.status, 200, await res.clone().text())
    const data = (await res.json()).data
    assert.equal(getMock.mock.callCount(), 0)
    assert.deepEqual(
      data.projectSources.map((s: any) => [s.sourceEpisodeId, s.cardId]),
      [['ep-3', 'c-3'], ['ep-36', 'c-36']],
    )
    assert.equal(data.previousPlayableSource.sourceEpisodeId, 'ep-3')
    assert.match(data.projectSources[0].sourceLabel, /第\s*3\s*集/u)
    assert.match(data.projectSources[1].sourceLabel, /第\s*36\s*集/u)
  } finally {
    getMock.mock.restore()
  }
})
