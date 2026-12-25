import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { eq } from 'drizzle-orm'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-batch-status-'))
process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.MYSQL_AUTO_IMPORT = 'false'

const { db, schema } = await import('../src/db/index.js')
const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
const { AUTO_BLOCKING_FRAME_ID } = await import('../src/utils/video-blocking-frame.js')

after(() => fs.rm(root, { recursive: true, force: true }))

async function createBatchFixture() {
  const nowIso = new Date().toISOString()
  const configId = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'aicost',
    name: 'Batch Status Test Video',
    baseUrl: 'https://api.example.test',
    apiKey: 'sk-test',
    model: JSON.stringify(['seedance2.5-ae-480p']),
    isDefault: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  }).returning({ id: schema.aiServiceConfigs.id }).get().id

  const store = new ScriptVideoStore(path.join(root, randomUUID()))
  const { id, episodeId } = await store.create('批量排队状态验收')
  const staticDir = path.join(root, 'static')
  await fs.mkdir(staticDir, { recursive: true })
  await fs.writeFile(path.join(staticDir, 'scene.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const mockTailJpgUrl = '/static/mock_tail_lighting.jpg'
  await fs.writeFile(path.join(staticDir, 'mock_tail_lighting.jpg'), Buffer.from([255, 216, 255, 217]))

  await store.mutate(id, (record) => {
    record.project.assets = [
      { id: 'sc-hotpot', name: '火锅包厢_室内_夜', kind: 'scene', image: '/static/scene.png', description: '火锅包厢' },
      { id: 'sc-study', name: '书房_室内_夜', kind: 'scene', image: '/static/scene.png', description: '书房' },
    ] as any
    const ep = record.project.episodes[0]!
    ep.stage = 'production'
    ep.script = '**场景**：火锅包厢_室内_夜\n**场景**：书房_室内_夜'
    ep.confirmedScript = ep.script
    ep.confirmed = true
    ep.cards = [
      {
        id: 'seg-1',
        title: '火锅段1',
        scene: '火锅包厢_室内_夜',
        prompt: '场景：@火锅包厢_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜火锅首段\n【复合运镜】：@火锅包厢_室内_夜。',
        preservePromptFormat: true,
        assetIds: ['sc-hotpot'],
        duration: 5,
        shots: [],
        version: 1,
        status: 'draft',
      },
      {
        id: 'seg-2',
        title: '火锅段2',
        scene: '火锅包厢_室内_夜',
        prompt: '场景：@火锅包厢_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜火锅续段\n【复合运镜】：@火锅包厢_室内_夜。',
        preservePromptFormat: true,
        assetIds: ['sc-hotpot'],
        duration: 5,
        shots: [],
        version: 1,
        status: 'draft',
      },
      {
        id: 'seg-3',
        title: '火锅段3',
        scene: '火锅包厢_室内_夜',
        prompt: '场景：@火锅包厢_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜火锅三段\n【复合运镜】：@火锅包厢_室内_夜。',
        preservePromptFormat: true,
        assetIds: ['sc-hotpot'],
        duration: 5,
        shots: [],
        version: 1,
        status: 'draft',
      },
      {
        id: 'seg-4',
        title: '书房段4',
        scene: '书房_室内_夜',
        prompt: '场景：@书房_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜书房首段\n【复合运镜】：@书房_室内_夜。',
        preservePromptFormat: true,
        assetIds: ['sc-study'],
        duration: 5,
        shots: [],
        version: 1,
        status: 'draft',
      },
    ] as any
    return { result: null, documentChanged: true }
  })

  const launched: Array<{ cardId: string; autoBlockingSource?: string }> = []
  const taskByCard = new Map<string, number>()
  const taskStates = new Map<number, { status: 'processing' | 'completed' | 'failed'; videoUrl?: string; error?: string }>()

  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal() {},
    startScriptVideoGeneration: async (input, control) => {
      const now = new Date().toISOString()
      const taskId = db.insert(schema.sysTask).values({
        type: 'video',
        status: 'processing',
        stage: 'polling',
        provider: 'volcengine',
        model: input.model,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: schema.sysTask.id }).get().id
      control?.onTaskCreated(taskId)
      taskByCard.set(input.card.id, taskId)
      taskStates.set(taskId, { status: 'processing' })
      launched.push({
        cardId: input.card.id,
        autoBlockingSource: input.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]?.sourceCardId,
      })
      return { taskId, status: 'processing', lightingRanges: input.lightingRanges?.slice() }
    },
    getScriptVideoGeneration: async (tid) => {
      const st = taskStates.get(tid) || { status: 'processing' as const }
      return { taskId: tid, stage: st.status === 'completed' ? 'completed' : 'polling', ...st } as any
    },
    selectTailTimestamp: async () => ({ seconds: 4.1, imageUrl: mockTailJpgUrl }),
    extractReferenceFrame: async () => mockTailJpgUrl,
  })

  const headers = { 'Content-Type': 'application/json', 'X-Script-Video-Session': randomUUID() }
  const epRoute = `/projects/${id}/episodes/${episodeId}`
  assert.equal((await app.request(`${epRoute}/lock`, { method: 'POST', headers, body: '{}' })).status, 200)

  return { store, app, id, episodeId, epRoute, headers, launched, taskByCard, taskStates, configId }
}

test('GET /activity reports exact queuedCardIds for same-scene followers, upstream pending tasks, and clears immediately on cancel', async () => {
  const f = await createBatchFixture()

  const batchRes = await f.app.request(`${f.epRoute}/video-batch`, {
    method: 'POST',
    headers: f.headers,
    body: JSON.stringify({
      requestId: 'req-status-1',
      configId: f.configId,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      promptMode: 'inline',
      items: [
        { cardId: 'seg-1', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-2', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-3', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-4', expectedCardVersion: 1, resolution: '480p' },
      ],
    }),
  })
  assert.equal(batchRes.status, 201, await batchRes.clone().text())

  // 1) Immediately check GET /activity: seg-2 and seg-3 must be queued; seg-1 and seg-4 must be running (NOT queued)
  const act1Res = await f.app.request(`${f.epRoute}/activity?refresh=background`, { headers: f.headers })
  assert.equal(act1Res.status, 200)
  const act1 = ((await act1Res.json()) as { data: { queuedCardIds: string[]; activeCardIds: string[]; jobs: any[] } }).data
  assert.deepEqual([...act1.queuedCardIds].sort(), ['seg-2', 'seg-3'])
  assert.deepEqual([...act1.activeCardIds].sort(), ['seg-1', 'seg-2', 'seg-3', 'seg-4'])
  assert.equal(act1.jobs.find(j => j.cardId === 'seg-1')?.status, 'running')
  assert.equal(act1.jobs.find(j => j.cardId === 'seg-2')?.status, 'queued')
  assert.equal(act1.jobs.find(j => j.cardId === 'seg-2')?.videoWaitingForCardId, 'seg-1')
  assert.equal(act1.jobs.find(j => j.cardId === 'seg-3')?.videoWaitingForCardId, 'seg-2')

  // 2) Upstream sys_task marked pending/queued must ALSO surface that card in queuedCardIds
  const seg4TaskId = f.taskByCard.get('seg-4')!
  db.update(schema.sysTask).set({ status: 'pending', stage: 'queued' }).where(eq(schema.sysTask.id, seg4TaskId)).run()
  const actPending = ((await (await f.app.request(`${f.epRoute}/activity?refresh=background`, { headers: f.headers })).json()) as { data: { queuedCardIds: string[] } }).data
  assert.deepEqual([...actPending.queuedCardIds].sort(), ['seg-2', 'seg-3', 'seg-4'])

  db.update(schema.sysTask).set({ status: 'processing', stage: 'polling' }).where(eq(schema.sysTask.id, seg4TaskId)).run()

  // 3) Complete seg-1 -> seg-2 promotes from queued to running; only seg-3 remains queued
  const seg1TaskId = f.taskByCard.get('seg-1')!
  f.taskStates.set(seg1TaskId, { status: 'completed', videoUrl: '/static/videos/seg1.mp4' })
  assert.equal((await f.app.request(`/projects/${f.id}/video/${seg1TaskId}`, { headers: f.headers })).status, 200)

  const act2 = ((await (await f.app.request(`${f.epRoute}/activity?refresh=background`, { headers: f.headers })).json()) as { data: { queuedCardIds: string[]; activeCardIds: string[]; jobs: any[] } }).data
  assert.deepEqual(act2.queuedCardIds, ['seg-3'])
  assert.deepEqual([...act2.activeCardIds].sort(), ['seg-2', 'seg-3', 'seg-4'])
  assert.equal(act2.jobs.find(j => j.cardId === 'seg-2')?.status, 'running')

  // 4) Episode-wide cancel using active jobIds clears both running and queued jobs synchronously from GET /activity
  const activeJobIds = act2.jobs.filter(j => j.action === 'video').map(j => j.id)
  const cancelRes = await f.app.request(`${f.epRoute}/video-cancel`, {
    method: 'POST',
    headers: f.headers,
    body: JSON.stringify({ jobIds: activeJobIds }),
  })
  assert.equal(cancelRes.status, 200)
  const act3 = ((await (await f.app.request(`${f.epRoute}/activity?refresh=background`, { headers: f.headers })).json()) as { data: { queuedCardIds: string[]; activeCardIds: string[] } }).data
  assert.deepEqual(act3.queuedCardIds, [])
  assert.deepEqual(act3.activeCardIds, [])

  const seg3Job = (await f.store.listJobs(f.id)).find(j => j.cardId === 'seg-3')
  assert.equal(seg3Job?.status, 'canceled', 'canceled queued follower stays canceled rather than PREDECESSOR_FAILED')
})

test('POST /video-batch with skipCompleted skips already-generated cards while using their video for same-scene tail framing', async () => {
  const f = await createBatchFixture()

  await f.store.mutate(f.id, (record) => {
    const card1 = record.project.episodes[0]!.cards[0]!
    card1.status = 'ready'
    card1.videoUrl = '/static/videos/seg1-ready.mp4'
    return { result: null, documentChanged: true }
  })

  const res = await f.app.request(`${f.epRoute}/video-batch`, {
    method: 'POST',
    headers: f.headers,
    body: JSON.stringify({
      requestId: 'req-skip-1',
      configId: f.configId,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      promptMode: 'inline',
      skipCompleted: true,
      items: [
        { cardId: 'seg-1', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-2', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-3', expectedCardVersion: 1, resolution: '480p' },
      ],
    }),
  })
  assert.equal(res.status, 201, await res.clone().text())
  const data = ((await res.json()) as { data: { startedCount: number; queuedCount: number; skippedCompleted: number; startedCardIds: string[]; queuedCardIds: string[] } }).data
  assert.equal(data.skippedCompleted, 1)
  assert.deepEqual(data.startedCardIds, ['seg-2'])
  assert.deepEqual(data.queuedCardIds, ['seg-3'])
  assert.deepEqual(f.launched.map(item => item.cardId), ['seg-2'])
  assert.equal(f.launched[0]?.autoBlockingSource, 'seg-1', 'seg-2 must automatically inherit tail frame from skipped ready seg-1')

  // All-completed batch with skipCompleted returns cleanly without launching anything
  const noopRes = await f.app.request(`${f.epRoute}/video-batch`, {
    method: 'POST',
    headers: f.headers,
    body: JSON.stringify({
      requestId: 'req-skip-2',
      configId: f.configId,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      promptMode: 'inline',
      skipCompleted: true,
      items: [{ cardId: 'seg-1', expectedCardVersion: 1, resolution: '480p' }],
    }),
  })
  assert.equal(noopRes.status, 201)
  const noopData = ((await noopRes.json()) as { data: { startedCount: number; queuedCount: number; skippedCompleted: number } }).data
  assert.deepEqual(noopData, { startedCount: 0, queuedCount: 0, skippedCompleted: 1, startedCardIds: [], queuedCardIds: [] })

  // Supplementary skipCompleted batch on unstarted/failed cards coexists cleanly while other cards in the episode are still running/queued
  const suppRes = await f.app.request(`${f.epRoute}/video-batch`, {
    method: 'POST',
    headers: f.headers,
    body: JSON.stringify({
      requestId: 'req-skip-3',
      configId: f.configId,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      promptMode: 'inline',
      skipCompleted: true,
      items: [{ cardId: 'seg-4', expectedCardVersion: 1, resolution: '480p' }],
    }),
  })
  assert.equal(suppRes.status, 201, await suppRes.clone().text())
  const suppData = ((await suppRes.json()) as { data: { startedCardIds: string[]; queuedCardIds: string[] } }).data
  assert.deepEqual(suppData.startedCardIds, ['seg-4'])
  assert.deepEqual(suppData.queuedCardIds, [])
})
