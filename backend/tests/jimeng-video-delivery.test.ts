import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { deliverJimengVideoToStorage } from '../src/services/jimeng-video-delivery.js'
import { selectRecoverableJimengDeliveryTasks, type DeliveryTaskRow } from '../src/maintenance/recover-jimeng-delivery.js'

test('deliverJimengVideoToStorage 下载到本地临时目录再流式写入目标并彻底清理临时目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jimeng-delivery-test-'))
  const storageVideos = path.join(root, 'fuse-static', 'videos')
  const localTmpParent = path.join(root, 'local-tmp')
  await fs.mkdir(localTmpParent, { recursive: true })
  const dest = path.join(storageVideos, 'jimeng-11111111-1111-4111-8111-111111111111.mp4')
  const fakeMp4 = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41', 'binary')

  try {
    let cliOutputPath = ''
    await deliverJimengVideoToStorage(dest, async (tempPath) => {
      cliOutputPath = tempPath
      // CLI 必须写到本机临时目录，绝不能直接指向目标存储目录（COS FUSE 挂载卷）
      assert.ok(tempPath.startsWith(localTmpParent + path.sep))
      assert.ok(!tempPath.startsWith(storageVideos))
      await fs.writeFile(tempPath, fakeMp4)
    }, { tempParentDir: localTmpParent })

    // 最终目标文件内容完整一致
    const written = await fs.readFile(dest)
    assert.deepEqual(written, fakeMp4)

    // 目标目录无残留 .part 文件
    const storageEntries = await fs.readdir(storageVideos)
    assert.deepEqual(storageEntries, [path.basename(dest)])

    // 本机临时目录已彻底清理
    const tmpEntries = await fs.readdir(localTmpParent)
    assert.deepEqual(tmpEntries, [])
    assert.ok(cliOutputPath.endsWith('result.mp4'))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('deliverJimengVideoToStorage 下载报错或返回空文件时清理全部临时文件且不生成目标文件', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jimeng-delivery-err-'))
  const storageVideos = path.join(root, 'fuse-static', 'videos')
  const localTmpParent = path.join(root, 'local-tmp')
  await fs.mkdir(localTmpParent, { recursive: true })
  const dest = path.join(storageVideos, 'jimeng-22222222-2222-4222-8222-222222222222.mp4')

  try {
    await assert.rejects(
      deliverJimengVideoToStorage(dest, async (tempPath) => {
        await fs.writeFile(tempPath, Buffer.alloc(0))
      }, { tempParentDir: localTmpParent }),
      /空视频文件/,
    )

    assert.deepEqual(await fs.readdir(storageVideos), [])
    assert.deepEqual(await fs.readdir(localTmpParent), [])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

function makeRow(partial: Partial<DeliveryTaskRow> & { id: number }): DeliveryTaskRow {
  const submitId = '33333333-3333-4333-8333-333333333333'
  const projectId = '44444444-4444-4444-8444-444444444444'
  return {
    id: partial.id,
    configId: 1,
    configBaseUrl: null,
    stage: 'downloading',
    errorCode: 'delivery_failed',
    type: 'video',
    storyboardId: null,
    dramaId: null,
    sceneId: null,
    characterId: null,
    prompt: 'test',
    params: JSON.stringify({
      videoCliAccountId: 'acct-1',
      jimeng: { projectId, submitId, nodeId: 'n1', accountId: 'u1', draftFingerprint: 'fp', profileId: 'acct-1' },
      scriptVideoVoice: { projectId: 'proj-1', assetId: 'asset-a', outputId: '55555555-5555-4555-8555-555555555555', name: 'a.mp3', expectedUrl: null },
    }),
    status: 'failed',
    taskId: submitId,
    resultUrl: null,
    localPath: null,
    errorMsg: '即梦: The output could not be written. (40019)',
    provider: 'jimeng',
    model: 'seedance-2.0-mini',
    ownerUsername: 'jiwen',
    ownerGroupId: null,
    createdAt: '2026-12-14T01:40:00.000Z',
    updatedAt: '2026-12-14T01:45:00.000Z',
    completedAt: null,
    ...partial,
  } as DeliveryTaskRow
}

test('selectRecoverableJimengDeliveryTasks 仅选中可恢复的即梦 delivery_failed 任务并跳过被新任务覆盖的角色', () => {
  const rows: DeliveryTaskRow[] = [
    // 可恢复的 40019 角色音频失败任务
    makeRow({ id: 101 }),
    // 同一个角色已被更新的已完成任务覆盖，不应再恢复旧任务
    makeRow({ id: 102, status: 'failed', params: JSON.stringify({
      videoCliAccountId: 'acct-1',
      jimeng: { projectId: '44444444-4444-4444-8444-444444444444', submitId: '33333333-3333-4333-8333-333333333333' },
      scriptVideoVoice: { projectId: 'proj-1', assetId: 'asset-b', outputId: '66666666-6666-4666-8666-666666666666', name: 'b.mp3', expectedUrl: null },
    }) }),
    makeRow({ id: 103, status: 'completed', errorCode: null, errorMsg: null, params: JSON.stringify({
      videoCliAccountId: 'acct-1',
      jimeng: { projectId: '44444444-4444-4444-8444-444444444444', submitId: '33333333-3333-4333-8333-333333333333' },
      scriptVideoVoice: { projectId: 'proj-1', assetId: 'asset-b', outputId: '66666666-6666-4666-8666-666666666666', name: 'b.mp3', expectedUrl: null },
    }) }),
    // 非 delivery_failed（生成失败）不应选中
    makeRow({ id: 104, errorCode: 'generation_failed', params: JSON.stringify({
      jimeng: { projectId: '44444444-4444-4444-8444-444444444444', submitId: '33333333-3333-4333-8333-333333333333' },
      scriptVideoVoice: { projectId: 'proj-1', assetId: 'asset-c', outputId: '77777777-7777-4777-8777-777777777777', name: 'c.mp3', expectedUrl: null },
    }) }),
  ]

  const selected = selectRecoverableJimengDeliveryTasks(rows, { only40019: true })
  assert.deepEqual(selected.map(item => item.id), [101])
  assert.equal(selected[0]!.isVoice, true)
  assert.equal(selected[0]!.profileId, 'acct-1')
})
