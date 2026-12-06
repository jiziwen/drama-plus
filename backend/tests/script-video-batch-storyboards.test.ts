import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'

const isolatedDbDir = mkdtempSync(join(tmpdir(), 'sv-batch-sb-db-'))
process.env.SQLITE_PATH = join(isolatedDbDir, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = isolatedDbDir
process.env.MYSQL_AUTO_IMPORT = 'false'
const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
after(async () => {
  const { db } = await import('../src/db/index.js')
  db.$client.close()
  try { rmSync(isolatedDbDir, { recursive: true, force: true }) } catch { /* Windows temp lock */ }
})

function mockProduction() {
  return {
    coreRhythm: '快节奏',
    visualSpecs: '16:9',
    shotRhythm: '紧凑',
    dialogueRules: '清晰',
    interfaceRules: '自然衔接',
    costumeRules: '统一服饰',
    sceneAndCamera: '中景为主',
    soundAndEditing: '自然声效',
    continuityReview: '连贯',
    characters: [{ name: '楚逸', appearance: '黑袍', voice: '沉稳男声' }],
  }
}

function mockCards(epNum: number) {
  return [{
    id: `ep${epNum}-c1`,
    title: `第${epNum}集第1段`,
    duration: 10,
    summary: '开场推进',
    assetIds: ['hero'],
    combat: false,
    opening: '承接开场',
    scene: '客栈',
    characters: '楚逸',
    independentGeneration: '独立生成',
    ending: '定格收尾',
    shots: [{
      id: `ep${epNum}-s1`,
      duration: 10,
      camera: '中景推进',
      action: '楚逸推门步入客栈。',
      dialogue: '无对白',
    }],
    prompt: `第${epNum}集分镜提示词：@楚逸 推门步入客栈。`,
    status: 'draft' as const,
    version: 1,
  }]
}

test('summary 正确标记未加载分集的 hasScript 与 hasStoryboard，且批量生成分镜支持并发上限、跳过未提取资产集与一键取消', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-batch-sb-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('四集批量分镜')
    const baseEp = project.episodes[0]!
    project.assets = [{ id: 'hero', kind: 'character', name: '楚逸', image: '/static/images/hero.png' }]

    // Ep1..3 have scripts + extracted assets (not yet confirmed!); Ep4 has script but NOT extracted yet
    baseEp.script = '第1集剧本：楚逸步入客栈。'
    baseEp.assetSourceDigest = episodeAssetSourceDigest(baseEp.script)
    for (let num = 2; num <= 4; num++) {
      const script = `第${num}集剧本：楚逸推进剧情 ${num}。`
      project.episodes.push({
        ...structuredClone(baseEp),
        id: `ep-${num}`,
        number: num,
        title: `第 ${num} 集`,
        script,
        confirmed: false,
        confirmedScript: '',
        cards: [],
        assetSourceDigest: num <= 3 ? episodeAssetSourceDigest(script) : undefined,
      })
    }
    await store.update(project.id, project, project.revision)
    await store.mutate(project.id, record => {
      for (const ep of record.project.episodes) {
        if (ep.number <= 3) ep.assetSourceDigest = episodeAssetSourceDigest(ep.script)
      }
      return { result: undefined }
    })

    // Verify summary() exposes hasScript & hasStoryboard for unloaded episodes
    const summary = await store.summary(project.id)
    assert.equal(summary.episodes.length, 4)
    assert.deepEqual(summary.episodes.map((e: any) => e.hasScript), [true, true, true, true])
    assert.deepEqual(summary.episodes.map((e: any) => e.hasStoryboard), [false, false, false, false])
    assert.deepEqual(summary.episodes.map((e: any) => Boolean(e.assetExtractionReady)), [true, true, true, false])

    let active = 0
    let peak = 0
    const generatedEpisodes: number[] = []
    const app = createScriptVideoRoutes(store, {
      assertScriptVideoFormal: () => {},
      generateScriptVideoCards: async (input: any) => {
        active++
        peak = Math.max(peak, active)
        const epNum = input.episodeNumber as number
        await pause(45)
        input.signal?.throwIfAborted()
        generatedEpisodes.push(epNum)
        active--
        return { cards: mockCards(epNum), production: mockProduction(), attempts: 1, warnings: [] }
      },
    })

    // Launch batch with concurrency=2: Ep1..3 should run (max 2 at once), Ep4 skippedUnextracted
    const batchRes = await app.request(`/projects/${project.id}/storyboards/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: 2, storyboardMode: 'cultivation' }),
    })
    assert.equal(batchRes.status, 201)
    const batchBody = (await batchRes.json()) as { data: { status: string; started: number; concurrency: number; skippedUnextracted: number; jobs: any[] } }
    assert.equal(batchBody.data.status, 'running')
    assert.equal(batchBody.data.started, 3)
    assert.equal(batchBody.data.concurrency, 2)
    assert.equal(batchBody.data.skippedUnextracted, 1)

    // Poll /storyboards/jobs until all 3 complete
    for (let i = 0; i < 80; i++) {
      const jobsRes = await app.request(`/projects/${project.id}/storyboards/jobs`)
      const jobsBody = (await jobsRes.json()) as { data: { jobs: Array<{ status: string }> } }
      if (jobsBody.data.jobs.length === 3 && jobsBody.data.jobs.every(j => j.status === 'completed')) break
      await pause(20)
    }

    assert.equal(peak, 2, `期望并发峰值 2，实际 ${peak}`)
    assert.deepEqual([...generatedEpisodes].sort((a, b) => a - b), [1, 2, 3])

    // Summary now marks Ep1..3 as hasStoryboard=true, Ep4 still false
    const afterSummary = await store.summary(project.id)
    assert.deepEqual(afterSummary.episodes.map((e: any) => e.hasStoryboard), [true, true, true, false])

    // Calling batch again when only Ep4 (unextracted) remains returns 400 ASSETS_NOT_EXTRACTED
    const retryRes = await app.request(`/projects/${project.id}/storyboards/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: 'cultivation' }),
    })
    assert.equal(retryRes.status, 400)
    const retryBody = (await retryRes.json()) as { errorCode?: string; message?: string }
    assert.equal(retryBody.errorCode, 'ASSETS_NOT_EXTRACTED')
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('一键停止全部分镜生成（cancel-all）会取消队列与运行中任务', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-batch-sb-cancel-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('取消批量分镜')
    const baseEp = project.episodes[0]!
    project.assets = [{ id: 'hero', kind: 'character', name: '楚逸', image: '/static/images/hero.png' }]
    baseEp.script = '第1集剧本：楚逸。'
    baseEp.assetSourceDigest = episodeAssetSourceDigest(baseEp.script)
    for (let num = 2; num <= 3; num++) {
      const script = `第${num}集剧本：楚逸 ${num}。`
      project.episodes.push({
        ...structuredClone(baseEp),
        id: `ep-${num}`,
        number: num,
        title: `第 ${num} 集`,
        script,
        confirmed: false,
        confirmedScript: '',
        cards: [],
        assetSourceDigest: episodeAssetSourceDigest(script),
      })
    }
    await store.update(project.id, project, project.revision)
    await store.mutate(project.id, record => {
      for (const ep of record.project.episodes) {
        ep.assetSourceDigest = episodeAssetSourceDigest(ep.script)
      }
      return { result: undefined }
    })

    const app = createScriptVideoRoutes(store, {
      assertScriptVideoFormal: () => {},
      generateScriptVideoCards: async (input: any) => {
        await pause(5_000, undefined, { signal: input.signal })
        return { cards: mockCards(input.episodeNumber), production: mockProduction(), attempts: 1, warnings: [] }
      },
    })

    const startRes = await app.request(`/projects/${project.id}/storyboards/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: 1, storyboardMode: 'cultivation' }),
    })
    assert.equal(startRes.status, 201)
    await pause(30)

    const cancelRes = await app.request(`/projects/${project.id}/storyboards/cancel-all`, { method: 'POST' })
    assert.equal(cancelRes.status, 200)
    const cancelBody = (await cancelRes.json()) as { data: { canceledCount: number; jobs: Array<{ status: string }> } }
    assert.equal(cancelBody.data.canceledCount, 3)
    assert.ok(cancelBody.data.jobs.every(job => job.status === 'canceled'))
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
