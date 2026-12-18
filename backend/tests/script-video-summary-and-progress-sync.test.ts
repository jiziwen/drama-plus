import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createScriptVideoRoutes } from '../src/routes/script-video.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { reconcileStoredEpisodeProgressSummaries } from '../src/services/script-video-episode-progress.js'
import { emitVideoTaskSettled } from '../src/services/video-task-events.js'

const noopDeps = {
  generateScriptVideoOutline: async () => { throw new Error('unused') },
  generateScriptVideoCards: async () => { throw new Error('unused') },
  reviseScriptVideoCard: async () => { throw new Error('unused') },
  assertScriptVideoFormal: () => {},
  startScriptVideoGeneration: async () => { throw new Error('unused') },
  getScriptVideoGeneration: async (taskId: number) => ({ taskId, status: 'processing' as const, stage: 'submitting' }),
  recoverVideoTask: async () => { throw new Error('unused') },
}

test('项目摘要支持 assetsDigest 省略未变动资产，且后台视频完成后无需点进分集自动切为已完成', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-summary-sync-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))

  const store = new ScriptVideoStore(dir)
  let taskCompleted = false
  const app = createScriptVideoRoutes(store, {
    ...noopDeps,
    getScriptVideoGeneration: async (taskId: number) => (
      taskCompleted
        ? { taskId, status: 'completed', stage: 'completed', videoUrl: '/static/videos/ep2-done.mp4' }
        : { taskId, status: 'processing', stage: 'polling' }
    ),
  }, { listenForSettledVideos: true })

  const created = await store.create('自动完成测试项目')
  const project = await store.get(created.id)
  const ep1 = project.episodes[0]!
  const ep2Id = 'episode-2-auto'
  const cardId = 'card-ep2-1'
  const updatedProject = {
    ...project,
    assets: [{ id: 'asset-1', name: '陆长青', kind: 'character', image: '/static/uploads/hero.png' }],
    episodes: [
      ep1,
      {
        ...ep1,
        id: ep2Id,
        number: 2,
        title: '第二集',
        script: '测试剧本',
        confirmedScript: '测试剧本',
        confirmed: true,
        outlineConfirmed: true,
        stage: 'production',
        cards: [{
          id: cardId,
          number: 1,
          title: '第1段',
          duration: 10,
          prompt: '远景，陆长青走向山门。',
          status: 'draft',
          version: 1,
          shots: [{ id: 'shot-1', duration: 10, camera: '远景', action: '走向山门', dialogue: '' }],
        }],
        tasks: [],
      },
    ],
  }
  await store.update(project.id, updatedProject as any, project.revision, null)

  // 1. 首次拉摘要不带 assetsDigest -> 返回完整 assets 与 assetsDigest
  const firstRes = await app.request(`/projects/${project.id}?view=summary&includeAssetsDigest=1`)
  assert.equal(firstRes.status, 200)
  const firstJson = await firstRes.json()
  const digest = firstJson.data.assetsDigest
  assert.equal(typeof digest, 'string')
  assert.equal(firstJson.data.assets.length, 1)
  assert.equal(firstJson.data.episodes.find((e: any) => e.id === ep2Id).progress, '制作中-视频制作')

  // 2. 带相同 assetsDigest 拉摘要 -> 省略 assets 字段（大幅减负）
  const omittedRes = await app.request(`/projects/${project.id}?view=summary&includeAssetsDigest=1&assetsDigest=${encodeURIComponent(digest)}`)
  assert.equal(omittedRes.status, 200)
  const omittedJson = await omittedRes.json()
  assert.equal(omittedJson.data.assets, undefined)
  assert.equal(omittedJson.data.assetsDigest, digest)

  // 3. 写入一条 ep2 的 running 视频任务，再模拟后台完成并触发 settled 事件
  const taskId = 90001
  const jobId = 'job-ep2-card1'
  await store.mutate(project.id, record => {
    const ep2 = record.project.episodes.find(e => e.id === ep2Id)!
    const card = ep2.cards[0] as any
    // 让 reconcileVideoResults 通过 digest 校验，这里模拟一条刚入队的任务（先用 task 写入 + card 匹配）
    ep2.tasks = [{ id: jobId, cardId, taskId, status: 'processing', createdAt: new Date().toISOString() }] as any
    record.jobs.push({
      id: jobId,
      episodeId: ep2Id,
      cardId,
      cardVersion: card.version,
      action: 'video',
      status: 'running',
      taskId,
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    } as any)
    return { result: null, recordChanged: true, documentChanged: true }
  }, ep2Id, true)

  // 即使没有点进 ep2（不调用 /episodes/ep2 或 /episodes/ep2/activity），
  // 视频任务一旦完成并触发 emitVideoTaskSettled，项目摘要立刻自动变为「已完成」
  taskCompleted = true
  emitVideoTaskSettled(taskId)
  await new Promise(resolve => setTimeout(resolve, 60))

  const afterRes = await app.request(`/projects/${project.id}?view=summary&includeAssetsDigest=1&assetsDigest=${encodeURIComponent(digest)}`)
  assert.equal(afterRes.status, 200)
  const afterJson = await afterRes.json()
  const ep2Summary = afterJson.data.episodes.find((e: any) => e.id === ep2Id)
  assert.equal(ep2Summary.progress, '已完成')
})

test('reconcileStoredEpisodeProgressSummaries 自动校准历史已生成但未切已完成的缓存摘要，且尊重手动改状态', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-summary-migrate-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = new ScriptVideoStore(dir)
  const created = await store.create('历史摘要校准')
  const project = await store.get(created.id)
  const ep = project.episodes[0]!
  const card = {
    id: 'c1', number: 1, title: '第1段', duration: 8, prompt: '近景，人物说话。', status: 'draft', version: 1,
    videoUrl: '/static/videos/existing.mp4',
    shots: [{ id: 's1', duration: 8, camera: '近景', action: '说话', dialogue: '' }],
  }
  await store.update(project.id, {
    ...project,
    episodes: [
      { ...ep, confirmed: true, confirmedScript: '剧本', script: '剧本', stage: 'production', cards: [card] },
      { ...ep, id: 'ep-manual', number: 2, title: '手动覆盖', confirmed: true, confirmedScript: '剧本', script: '剧本', stage: 'production', progressOverride: '制作中-视频制作', cards: [card] },
    ],
  } as any, project.revision, null)
  // 服务端写入已有成片（保留 status='draft' 模拟编辑提示词后仍有已生成视频的场景）
  await store.mutate(project.id, record => {
    for (const item of record.project.episodes) {
      const c = item.cards[0] as any
      if (c) {
        c.videoUrl = '/static/videos/existing.mp4'
        c.status = 'draft'
      }
    }
    return { result: null, recordChanged: true, documentChanged: true }
  }, undefined, true)

  // 人工把第一集 summary 写回旧版「制作中-视频制作」，模拟升级前数据库存量状态
  const db = (store as any).catalog.db
  db.prepare("UPDATE episodes SET summary = json_set(summary, '$.progress', '制作中-视频制作') WHERE project_id = ? AND id = ?").run(project.id, ep.id)
  const updatedCount = reconcileStoredEpisodeProgressSummaries(db)
  assert.equal(updatedCount, 1)

  const summary = await store.summary(project.id)
  assert.equal(summary.episodes.find((e: any) => e.id === ep.id)?.progress, '已完成')
  assert.equal(summary.episodes.find((e: any) => e.id === 'ep-manual')?.progress, '制作中-视频制作')
})
