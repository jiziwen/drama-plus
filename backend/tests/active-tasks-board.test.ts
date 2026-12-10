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
