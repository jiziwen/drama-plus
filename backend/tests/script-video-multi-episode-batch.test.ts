import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import type { ScriptVideoGenerationInput } from '../src/services/script-video-generation.js'

test('多集批量生成视频（全选 / 多选）：汇总各集进度、按集序串联跨集同场景排队、新场景跨集并发', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-ep-video-batch-'))
  process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = path.join(root, 'static')
  process.env.MYSQL_AUTO_IMPORT = 'false'

  const { AUTO_BLOCKING_FRAME_ID } = await import('../src/utils/video-blocking-frame.js')
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const { db, schema } = await import('../src/db/index.js')
  const { STORAGE_ROOT } = await import('../src/utils/paths.js')

  const store = new ScriptVideoStore(path.join(root, 'projects'))
  const videosDir = path.join(STORAGE_ROOT, 'videos')
  const uploadsDir = path.join(STORAGE_ROOT, 'uploads')
  await fs.mkdir(videosDir, { recursive: true })
  await fs.mkdir(uploadsDir, { recursive: true })

  const nonce = randomUUID().slice(0, 8)
  const mockSceneUrl = `/static/uploads/multi_${nonce}_scene.jpg`
  const mockVideoUrl = `/static/videos/multi_${nonce}_done.mp4`
  const mockFrameUrl = `/static/videos/multi_${nonce}_tail_lighting.jpg`
  const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  await fs.writeFile(path.join(uploadsDir, `multi_${nonce}_scene.jpg`), tinyJpeg)
  await fs.writeFile(path.join(videosDir, `multi_${nonce}_done.mp4`), Buffer.from('mp4'))
  await fs.writeFile(path.join(videosDir, `multi_${nonce}_tail_lighting.jpg`), tinyJpeg)

  t.after(async () => {
    await store.close()
    db.$client.close()
    await fs.rm(path.join(uploadsDir, `multi_${nonce}_scene.jpg`), { force: true }).catch(() => {})
    await fs.rm(path.join(videosDir, `multi_${nonce}_done.mp4`), { force: true }).catch(() => {})
    await fs.rm(path.join(videosDir, `multi_${nonce}_tail_lighting.jpg`), { force: true }).catch(() => {})
    await fs.rm(root, { recursive: true, force: true }).catch(() => {})
  })

  const nowIso = new Date().toISOString()
  assert.equal(db.$client.name, process.env.SQLITE_PATH)
  db.insert(schema.aiServiceConfigs).values({
    id: 1,
    serviceType: 'video',
    provider: 'aicost',
    name: 'Test Video',
    baseUrl: 'https://api.example.test',
    apiKey: 'sk-test',
    model: JSON.stringify(['seedance2.5-ae-480p']),
    isDefault: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  }).run()

  const { id } = await store.create('五六集多选批量测试')
  await store.mutate(id, (record) => {
    record.project.assets = [
      { id: 'sc-hall', name: '王府前厅_室内_日', kind: 'scene', image: mockSceneUrl },
      { id: 'sc-yard', name: '后院竹林_室外_夜', kind: 'scene', image: mockSceneUrl },
    ]
    const mk = (cid: string, sceneName: string, title: string, done = false) => ({
      id: cid,
      title,
      scene: sceneName,
      prompt: `场景：@${sceneName}\n[镜头1] 0.0–5.0s｜5.0s｜${title}\n【复合运镜】：@${sceneName} 全景。`,
      preservePromptFormat: true,
      assetIds: [sceneName === '王府前厅_室内_日' ? 'sc-hall' : 'sc-yard'],
      duration: 5,
      shots: [],
      version: 1,
      status: done ? 'ready' : 'draft',
      ...(done ? { videoUrl: mockVideoUrl } : {}),
    })

    const ep1 = record.project.episodes[0]!
    ep1.id = 'ep-1'
    ep1.number = 1
    ep1.title = '第一集'
    ep1.confirmed = true
    ep1.confirmedScript = '**场景**：王府前厅_室内_日'
    ep1.cards = [
      mk('e1-c1', '王府前厅_室内_日', '一集已完成段', true),
      mk('e1-c2', '王府前厅_室内_日', '一集末段前厅'),
    ]

    record.project.episodes.push(
      {
        id: 'ep-2',
        number: 2,
        title: '第二集',
        script: '**场景**：王府前厅_室内_日',
        confirmedScript: '**场景**：王府前厅_室内_日\n**场景**：后院竹林_室外_夜',
        confirmed: true,
        cards: [
          mk('e2-c1', '王府前厅_室内_日', '二集开场跨集同场景前厅'),
          mk('e2-c2', '后院竹林_室外_夜', '二集竹林新场景'),
        ],
        tasks: [],
      } as any,
      {
        id: 'ep-3',
        number: 3,
        title: '第三集（未出分镜）',
        script: '**场景**：后院竹林_室外_夜',
        confirmedScript: '',
        confirmed: false,
        cards: [],
        tasks: [],
      } as any,
    )
    return { result: null, documentChanged: true }
  })

  const launched: ScriptVideoGenerationInput[] = []
  const taskByCard = new Map<string, number>()
  const taskStates = new Map<number, { status: 'processing' | 'completed'; videoUrl?: string }>()
  let tidSeq = 900
  const unused = () => { throw new Error('unexpected') }

  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused,
    generateScriptVideoCards: unused,
    reviseScriptVideoCard: unused,
    recoverVideoTask: unused,
    assertScriptVideoFormal() {},
    startScriptVideoGeneration: async (input) => {
      const tid = ++tidSeq
      launched.push(input)
      taskByCard.set(input.card.id, tid)
      taskStates.set(tid, { status: 'processing' })
      return { taskId: tid, status: 'processing', lightingRanges: input.lightingRanges?.slice() }
    },
    getScriptVideoGeneration: async (tid) => ({ taskId: tid, ...(taskStates.get(tid) || { status: 'processing' }) } as any),
    selectTailTimestamp: async () => ({ seconds: 4.1, imageUrl: mockFrameUrl }),
    extractReferenceFrame: async () => mockFrameUrl,
  })

  // 1) Inspect GET /projects/:id/video-batch/episodes summary
  const sumRes = await app.request(`/projects/${id}/video-batch/episodes`)
  assert.equal(sumRes.status, 200)
  const summary = ((await sumRes.json()) as { data: { episodes: any[]; totals: any } }).data
  assert.equal(summary.episodes.length, 3)
  assert.equal(summary.episodes[0].completedCards, 1)
  assert.equal(summary.episodes[0].pendingCards, 1)
  assert.equal(summary.episodes[1].pendingCards, 2)
  assert.equal(summary.episodes[2].hasStoryboard, false)

  // 2) Submit multi-select [ep-2, ep-1] (intentionally reverse order -> backend must sort [ep-1, ep-2]!)
  const submitRes = await app.request(`/projects/${id}/video-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Script-Video-Session': randomUUID() },
    body: JSON.stringify({
      episodeIds: ['ep-2', 'ep-1'],
      mode: 'pending',
      configId: 1,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      resolution: '480p',
    }),
  })
  assert.equal(submitRes.status, 201, await submitRes.clone().text())
  const submitData = ((await submitRes.json()) as { data: any }).data
  assert.equal(submitData.scheduledEpisodeCount, 2)
  assert.equal(submitData.skippedCompleted, 1, 'e1-c1 already has videoUrl and must be skipped in pending mode')
  assert.equal(submitData.startedCount, 2, 'e1-c2 (前厅, uses completed e1-c1 tail immediately!) and e2-c2 (竹林 new scene) start in parallel')
  assert.equal(submitData.queuedCount, 1, 'e2-c1 (same scene 前厅 as running e1-c2) queues across episodes!')
  assert.deepEqual(launched.map(i => i.card.id).sort(), ['e1-c2', 'e2-c2'])

  // 3) Complete e1-c2 -> e2-c1 must automatically extract e1-c2 tail frame across episodes and launch!
  const e1c2Tid = taskByCard.get('e1-c2')!
  taskStates.set(e1c2Tid, { status: 'completed', videoUrl: mockVideoUrl })
  await app.request(`/projects/${id}/video/${e1c2Tid}`)

  const e2c1Launch = launched.find(i => i.card.id === 'e2-c1')
  assert.ok(e2c1Launch, 'e2-c1 must launch automatically after e1-c2 completes')
  assert.equal(e2c1Launch.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]?.sourceEpisodeId, 'ep-1')
  assert.equal(e2c1Launch.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]?.sourceCardId, 'e1-c2')

  // 4) Upload local video onto an ungenerated card (e2-c2) -> replaced=false; then replace on already-generated card (e1-c1) -> replaced=true & preserves old version!
  const mkVideoForm = (name: string) => {
    const fd = new FormData()
    fd.set('file', new File([Buffer.from('fake-mp4-bytes')], name, { type: 'video/mp4' }))
    return fd
  }
  const uploadNewRes = await app.request(`/projects/${id}/episodes/ep-1/cards/e1-c1/video-upload`, {
    method: 'POST',
    body: mkVideoForm('replace_ep1.mp4'),
  })
  assert.equal(uploadNewRes.status, 200, await uploadNewRes.clone().text())
  const replaceData = ((await uploadNewRes.json()) as { data: { url: string; replaced: boolean; versions: any[] } }).data
  assert.equal(replaceData.replaced, true, 'e1-c1 already had official video -> replaced must be true')
  assert.ok(replaceData.url.startsWith('/static/videos/'))
  assert.ok(replaceData.versions.length >= 2, 'previous version must be preserved in videoVersions history')
  assert.equal(replaceData.versions.at(-1)?.modelLabel, '本地替换')
  t.after(() => fs.rm(path.join(STORAGE_ROOT, replaceData.url.replace(/^\/static\//u, '')), { force: true }).catch(() => {}))

  // Active running card e2-c2 must reject upload with 409 VIDEO_ACTIVE
  const activeUploadRes = await app.request(`/projects/${id}/episodes/ep-2/cards/e2-c2/video-upload`, {
    method: 'POST',
    body: mkVideoForm('blocked.mp4'),
  })
  assert.equal(activeUploadRes.status, 409)

  // Add a fresh draft card e2-c3 -> upload -> replaced=false & status becomes ready
  await store.mutateEpisode(id, 'ep-2', (rec) => {
    const ep2 = rec.project.episodes.find((e: any) => e.id === 'ep-2')!
    ep2.cards.push({
      id: 'e2-c3',
      title: '未生成测试段',
      scene: '后院竹林_室外_夜',
      prompt: '场景：@后院竹林_室外_夜',
      preservePromptFormat: true,
      assetIds: ['sc-yard'],
      duration: 6,
      shots: [],
      version: 1,
      status: 'draft',
    })
    return { result: null, documentChanged: true }
  })
  const firstUploadRes = await app.request(`/projects/${id}/episodes/ep-2/cards/e2-c3/video-upload`, {
    method: 'POST',
    body: mkVideoForm('first_upload.mp4'),
  })
  assert.equal(firstUploadRes.status, 200, await firstUploadRes.clone().text())
  const firstUploadData = ((await firstUploadRes.json()) as { data: { url: string; replaced: boolean; versions: any[] } }).data
  assert.equal(firstUploadData.replaced, false, 'ungenerated card must report replaced=false')
  assert.equal(firstUploadData.versions.at(-1)?.modelLabel, '本地上传')
  t.after(() => fs.rm(path.join(STORAGE_ROOT, firstUploadData.url.replace(/^\/static\//u, '')), { force: true }).catch(() => {}))

  // Invalid file format must fail with 400
  const badForm = new FormData()
  badForm.set('file', new File(['not a video'], 'notes.txt', { type: 'text/plain' }))
  const badRes = await app.request(`/projects/${id}/episodes/ep-2/cards/e2-c3/video-upload`, {
    method: 'POST',
    body: badForm,
  })
  assert.equal(badRes.status, 400)

  // 5) Custom uploaded image in continuity reference frames (mode: 'image') -> validates, loads ready, and injects @图片N!
  const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
  const { planScriptVideoLighting, prepareScriptVideoLighting } = await import('../src/services/script-video-lighting.js')
  const { scriptVideoReferenceSettings } = await import('../src/services/script-video-reference-settings.js')
  const customRefSettings = scriptVideoReferenceSettings({
    frames: {
      'frame-custom-1': {
        mode: 'image',
        imageUrl: mockSceneUrl,
        imageName: '自定义站位图.jpg',
        instruction: '参考这张自定义图片里的空间布局和打光方向。',
      },
    },
  })
  assert.equal(customRefSettings?.frames?.['frame-custom-1']?.mode, 'image')
  await store.mutateEpisode(id, 'ep-2', (rec) => {
    const c = rec.project.episodes.find((e: any) => e.id === 'ep-2')!.cards.find((x: any) => x.id === 'e2-c3')!
    c.referenceFrameSettings = customRefSettings
    return { result: null, documentChanged: true }
  })
  const refFramesRes = await app.request(`/projects/${id}/episodes/ep-2/cards/e2-c3/reference-frames`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'selected' }),
  })
  assert.equal(refFramesRes.status, 200)
  const refFramesData = ((await refFramesRes.json()) as { data: { frames: any[] } }).data
  const customRow = refFramesData.frames.find(f => f.frameId === 'frame-custom-1')
  assert.equal(customRow?.mode, 'image')
  assert.equal(customRow?.state, 'ready')
  assert.equal(customRow?.imageUrl, mockSceneUrl)
  assert.equal(customRow?.sourceLabel, '自定义站位图.jpg')

  const projAfterCustom = await store.get(id)
  const plan = planScriptVideoLighting(projAfterCustom, 'ep-2')['e2-c3'] || []
  const preparedCustom = await prepareScriptVideoLighting(plan)
  assert.equal(preparedCustom.warnings.length, 0)
  const c3Card = projAfterCustom.episodes.find(e => e.id === 'ep-2')!.cards.find((x: any) => x.id === 'e2-c3')!
  const c3Delivery = buildScriptVideoDelivery(c3Card as any, projAfterCustom.assets as any, {
    promptMode: 'inline',
    lightingRanges: preparedCustom.ranges,
  })
  assert.match(c3Delivery.prompt, /参考这张自定义图片里的空间布局和打光方向/u)
})
