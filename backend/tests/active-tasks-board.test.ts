import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { eq } from 'drizzle-orm'
import { db, schema } from '../src/db/index.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { buildActiveTasksBoard } from '../src/services/active-tasks-board.js'
import type { AccessContext } from '../src/services/user-access.js'

const adminCtx: AccessContext = {
  username: 'admin',
  isAdmin: true,
  enforce: true,
  groups: [],
  groupIds: new Set(),
}

const otherUserCtx: AccessContext = {
  username: 'bob',
  isAdmin: false,
  enforce: true,
  groups: [],
  groupIds: new Set(),
}

test('buildActiveTasksBoard 聚合生视频/生图/生分镜/生资产/配音并隔离权限与去重', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'active-tasks-board-'))
  const store = new ScriptVideoStore(dir)
  const insertedTaskIds: number[] = []
  const nowIso = new Date().toISOString()

  try {
    const project = await store.create('测试权谋剧', undefined, { ownerUsername: 'alice', ownerGroupId: null })
    const projectId = project.id
    const episodeId = project.episodes[0]!.id
    const cardId = 'card-board-1'
    const queuedCardId = 'card-board-2'

    await store.mutateEpisode(projectId, episodeId, (record) => {
      record.project.assets.push(
        { id: 'asset-chuyi', name: '楚逸_龙袍', kind: 'character', image: '' },
        { id: 'asset-qianduo', name: '钱多多_官袍', kind: 'character', image: '' },
      )
      const ep = record.project.episodes.find((item) => item.id === episodeId)!
      ep.number = 63
      ep.title = '茶宴交锋'
      ep.cards = [
        { id: cardId, title: '筹建东瀛公司', summary: '', duration: 15, shots: [], assetIds: [], prompt: '', status: 'draft', version: 1 },
        { id: queuedCardId, title: '排队测试片段', summary: '', duration: 15, shots: [], assetIds: [], prompt: '', status: 'draft', version: 1 },
      ]
      return { result: null, recordChanged: true }
    })

    // 插入 3 条 sys_task：1 条生视频（关联 job）、1 条资产生图、1 条角色配音
    const [videoTask] = db
      .insert(schema.sysTask)
      .values({
        type: 'video',
        status: 'processing',
        stage: 'processing',
        provider: 'libtv',
        model: 'seedance_2.5',
        ownerUsername: 'alice',
        taskId: 'libtv_node_test_1',
        createdAt: new Date(Date.now() - 40_000).toISOString(),
        updatedAt: nowIso,
      })
      .returning({ id: schema.sysTask.id })
      .all()
    insertedTaskIds.push(videoTask!.id)

    const [imageTask] = db
      .insert(schema.sysTask)
      .values({
        type: 'image',
        status: 'processing',
        stage: 'processing',
        provider: 'jimeng',
        model: 'jimeng-4.0',
        ownerUsername: 'alice',
        params: JSON.stringify({ scriptVideoAsset: { projectId, assetId: 'asset-chuyi' } }),
        createdAt: new Date(Date.now() - 15_000).toISOString(),
        updatedAt: nowIso,
      })
      .returning({ id: schema.sysTask.id })
      .all()
    insertedTaskIds.push(imageTask!.id)

    const [voiceTask] = db
      .insert(schema.sysTask)
      .values({
        type: 'video',
        status: 'processing',
        stage: 'processing',
        provider: 'minimax',
        model: 'speech-02-hd',
        ownerUsername: 'alice',
        params: JSON.stringify({
          scriptVideoVoice: { projectId, assetId: 'asset-qianduo', profileId: 'p1', memberAssetIds: ['asset-qianduo'] },
        }),
        createdAt: new Date(Date.now() - 10_000).toISOString(),
        updatedAt: nowIso,
      })
      .returning({ id: schema.sysTask.id })
      .all()
    insertedTaskIds.push(voiceTask!.id)

    // 写入 scriptVideo jobs：1 条已绑定 videoTask.id 的视频 job（不应重复计数）、1 条生分镜 running job
    await store.mutateEpisode(projectId, episodeId, (record) => {
      record.jobs.push(
        {
          id: 'job-video-linked',
          projectId,
          episodeId,
          cardId,
          action: 'video',
          status: 'running',
          taskId: videoTask!.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'job-sb-running',
          projectId,
          episodeId,
          action: 'storyboard',
          status: 'running',
          createdAt: nowIso,
          updatedAt: nowIso,
          progress: { completed: 5, total: 10, stage: 'storyboard' } as any,
        },
      )
      return { result: null, recordChanged: true }
    })

    // 写入 1 条视频队列排队卡片
    store.queue.reserve(projectId, episodeId, 'sess-1', 'req-1', [queuedCardId])

    // 管理员可见全部 5 条（含视频、排队视频、生图、配音、生分镜）
    const board = await buildActiveTasksBoard(adminCtx, store)
    const testItems = board.items.filter((i) => i.projectId === projectId)
    assert.equal(testItems.length, 5)
    assert.ok(testItems.some((i) => i.type === 'video' && i.status === 'running' && i.title.includes('筹建东瀛公司')))
    assert.ok(testItems.some((i) => i.type === 'video' && i.status === 'queued' && i.title.includes('排队测试片段')))
    assert.ok(testItems.some((i) => i.type === 'image' && i.title.includes('楚逸_龙袍')))
    assert.ok(testItems.some((i) => i.type === 'voice' && i.title.includes('钱多多_官袍')))
    assert.ok(testItems.some((i) => i.type === 'storyboard' && i.progress === 50))

    // 其他无权用户 bob 不可见 alice 的任务
    const bobBoard = await buildActiveTasksBoard(otherUserCtx, store)
    assert.equal(bobBoard.items.filter((i) => i.projectId === projectId).length, 0)
  } finally {
    for (const id of insertedTaskIds) {
      db.delete(schema.sysTask).where(eq(schema.sysTask.id, id)).run()
    }
    store.queue.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('buildActiveTasksBoard 支持按昨天 / 近7天 / 自定义日期查询历史任务并隔离权限', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'active-tasks-board-hist-'))
  const store = new ScriptVideoStore(dir)
  const insertedTaskIds: number[] = []

  const now = new Date()
  const threeDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 14, 30, 0)
  const threeDaysAgoStart = new Date(threeDaysAgo.getTime() - 95_000)
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const targetYmd = ymd(threeDaysAgo)

  try {
    const project = await store.create('历史回溯测试剧', undefined, { ownerUsername: 'alice', ownerGroupId: null })
    const projectId = project.id
    const episodeId = project.episodes[0]!.id

    const [pastOkTask] = db
      .insert(schema.sysTask)
      .values({
        type: 'image',
        status: 'completed',
        stage: 'completed',
        provider: 'jimeng',
        model: 'jimeng-3.0',
        ownerUsername: 'alice',
        params: JSON.stringify({ scriptVideoAsset: { projectId, assetId: 'a1', assetName: '历史角色图' } }),
        createdAt: threeDaysAgoStart.toISOString(),
        updatedAt: threeDaysAgo.toISOString(),
        completedAt: threeDaysAgo.toISOString(),
      })
      .returning({ id: schema.sysTask.id })
      .all()
    insertedTaskIds.push(pastOkTask!.id)

    await store.mutateEpisode(projectId, episodeId, (record) => {
      record.jobs.push({
        id: 'job-sb-past-fail',
        projectId,
        episodeId,
        action: 'storyboard',
        status: 'failed',
        error: '历史测试模型超时',
        createdAt: threeDaysAgoStart.toISOString(),
        updatedAt: threeDaysAgo.toISOString(),
      })
      return { result: null, recordChanged: true }
    })

    // 1. 今日范围不包含 3 天前的历史任务
    const todayBoard = await buildActiveTasksBoard(adminCtx, store, { range: 'today' })
    assert.equal(todayBoard.historyItems.filter((i) => i.projectId === projectId).length, 0)

    // 2. 近 7 天范围应包含这 2 条 3 天前的历史任务（1 成功 + 1 失败）
    const weekBoard = await buildActiveTasksBoard(adminCtx, store, { range: '7d' })
    const weekHist = weekBoard.historyItems.filter((i) => i.projectId === projectId)
    assert.equal(weekHist.length, 2)
    assert.ok(weekHist.some((i) => i.type === 'image' && i.ok && i.title.includes('历史角色图') && i.targetRoute?.includes(projectId)))
    assert.ok(weekHist.some((i) => i.type === 'storyboard' && !i.ok && i.reason?.includes('历史测试模型超时')))
    assert.equal(weekBoard.range.preset, '7d')
    assert.ok(weekBoard.historyProjects.some((p) => p.title === '历史回溯测试剧' && p.rangeDone === 1 && p.rangeFailed === 1))

    // 3. 自定义单日精确命中 3 天前
    const customBoard = await buildActiveTasksBoard(adminCtx, store, { range: 'custom', from: targetYmd, to: targetYmd })
    assert.equal(customBoard.range.from, targetYmd)
    assert.equal(customBoard.range.to, targetYmd)
    assert.equal(customBoard.historyItems.filter((i) => i.projectId === projectId).length, 2)

    // 4. 无权用户 bob 看不到 alice 的历史任务
    const bobCustom = await buildActiveTasksBoard(otherUserCtx, store, { range: 'custom', from: targetYmd, to: targetYmd })
    assert.equal(bobCustom.historyItems.filter((i) => i.projectId === projectId).length, 0)
  } finally {
    for (const id of insertedTaskIds) {
      db.delete(schema.sysTask).where(eq(schema.sysTask.id, id)).run()
    }
    store.queue.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('资产生图尚未派发时按真实队列统计，组外不可见，取消后立即消失', async t => {
  const { createScriptVideoAssetImages } = await import('../src/routes/script-video-asset-images.js')
  const { ImageServerLoad } = await import('../src/services/script-video-image-load.js')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'board-image-'))
  const store = new ScriptVideoStore(dir)
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const projects = await Promise.all(['甲', '乙'].map(title => store.create(title, undefined,
    { ownerUsername: 'alice', ownerGroupId: 'team' })))
  const serverLoad = new ImageServerLoad()
  serverLoad.observeLag(600, 1)
  const { routes } = createScriptVideoAssetImages(store, {
    workers: 0, serverLoad,
    selectTextImageModel: () => ({ configId: 1, model: 'test' }),
    generateImage: async () => assert.fail('未派发的任务不能发送到上游'),
  })
  const send = async (id: string, assetIds: string[], cancel = false) => {
    const res = await routes.request('/projects/' + id + '/assets/generate' + (cancel ? '/cancel' : ''),
      { method: 'POST', body: JSON.stringify({ assetIds }) })
    assert.equal(res.status, 200, await res.text())
  }
  for (const [index, { id }] of projects.entries()) {
    const ids = index ? ['a','b','c','d'] : ['a']
    await store.mutateAssets(id, () => ({ assets: ids.map(id => ({
      id, name: '角色' + id, kind: 'prop', imagePrompt: id, image: '',
    })), result: undefined }))
    await send(id, ids)
  }
  const group = { ...otherUserCtx, groupIds: new Set(['team']) }
  const board = await buildActiveTasksBoard(group, store)
  assert.equal(board.summary.queuedCount, 5)
  assert.equal(board.summary.runningCount, 0)
  assert.equal(board.typeCounts.image, 5)
  assert.deepEqual(board.projects.map(p => p.queued).sort(), [1, 4])
  assert.ok(board.items.every(item => item.stage.includes('较慢') && item.title.includes('角色')))
  assert.equal((await buildActiveTasksBoard(otherUserCtx, store)).items.length, 0)
  await send(projects[0]!.id, ['a'], true)
  assert.equal((await buildActiveTasksBoard(adminCtx, store)).summary.queuedCount, 4)
  await send(projects[1]!.id, ['a','b','c','d'], true)
  assert.equal((await buildActiveTasksBoard(group, store)).summary.activeTotal, 0)
})

test('生图提交与系统任务交接时按请求去重，已取消的预约不再计数', async () => {
  const { pendingImageItems, registerImageQueue } = await import('../src/services/active-tasks-image-queue.js')
  const store = {}
  const entry = { owner: { projectId: 'p', assetId: 'a', requestId: 'r' }, selection: { model: 'test' }, queuedAt: 1000 }
  const owned = new Set(['r'])
  registerImageQueue(store, { queue: [], running: new Set([entry]), owned, load: { limit: 1 } })
  const projects = new Map([['p', { title: '测试', assetNames: new Map(), ownerUsername: 'test' }]])
  assert.equal(pendingImageItems(store, projects, new Set(), 6000)[0]?.elapsedSec, 5)
  assert.equal(pendingImageItems(store, projects, new Set(['r']), 6000).length, 0)
  owned.clear()
  assert.equal(pendingImageItems(store, projects, new Set(), 6000).length, 0)
})
