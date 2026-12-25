import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('进入同集同场景续接段自动截取上段非黑屏尾帧；手动移除后不复活，上段重生后重新自动截取', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-blocking-enter-card-'))
  process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = path.join(root, 'static')
  process.env.MYSQL_AUTO_IMPORT = 'false'
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const { updateScriptVideoReferenceChoice } = await import('../src/services/script-video-reference-settings.js')
  const { AUTO_BLOCKING_FRAME_ID } = await import('../src/utils/video-blocking-frame.js')
  const { ffmpegPath } = await import('../src/utils/ffmpeg.js')
  const { db } = await import('../src/db/index.js')
  const store = new ScriptVideoStore(path.join(root, 'projects'))
  t.after(async () => {
    await store.close()
    db.$client.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const videos = path.join(root, 'static/videos')
  await fs.mkdir(videos, { recursive: true })
  const v1 = '/static/videos/seg1-v1.mp4', v2 = '/static/videos/seg1-v2.mp4'
  execFileSync(ffmpegPath, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x747474:s=160x90:r=12:d=2',
    '-vf', 'drawgrid=w=12:h=10:t=2:c=0x494949', '-c:v', 'libx264', path.join(videos, 'seg1-v1.mp4')])
  await fs.copyFile(path.join(videos, 'seg1-v1.mp4'), path.join(videos, 'seg1-v2.mp4'))

  const { id } = await store.create('自动截尾帧')
  const episodeId = await store.mutate(id, record => {
    const ep = record.project.episodes[0]!
    ep.confirmed = true
    ep.confirmedScript = '场景：地牢最里间牢房'
    ep.cards = [
      {
        id: 'seg-1', title: '第1段', scene: '地牢最里间牢房', version: 1, status: 'ready', duration: 2,
        prompt: '场景：@地牢最里间牢房\n镜头1', assetIds: [], videoUrl: v1, videoVersions: [{ url: v1, duration: 2 }],
        shots: [{ id: 's1', duration: 2, camera: '全景', action: '全景定格。', dialogue: '无' }],
      },
      {
        id: 'seg-2', title: '第2段', scene: '地牢最里间牢房', version: 1, status: 'draft', duration: 2,
        prompt: '场景：@地牢最里间牢房\n镜头1', assetIds: [],
        shots: [{ id: 's2', duration: 2, camera: '中景', action: '承接上段。', dialogue: '无' }],
      },
      {
        id: 'seg-3', title: '第3段', scene: '现代卧室', version: 1, status: 'draft', duration: 2,
        prompt: '场景：@现代卧室\n镜头1', assetIds: [],
        shots: [{ id: 's3', duration: 2, camera: '近景', action: '切场。', dialogue: '无' }],
      },
    ]
    return { documentChanged: true, result: ep.id }
  })
  const unused = () => { throw new Error('unexpected provider request') }
  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused, generateScriptVideoCards: unused, reviseScriptVideoCard: unused,
    recoverVideoTask: unused, getScriptVideoGeneration: unused, assertScriptVideoFormal() {},
    startScriptVideoGeneration: unused,
  })
  const postFrames = async (cardId: string) => {
    const res = await app.request(`/projects/${id}/episodes/${episodeId}/cards/${cardId}/reference-frames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'selected' }),
    })
    assert.equal(res.status, 200, await res.clone().text())
    return (await res.json()).data
  }

  // 1. Entering same-scene Seg 2 auto-captures Seg 1 tail frame
  const seg2First = await postFrames('seg-2')
  const autoRow = seg2First.frames?.find((row: any) => row.frameId === AUTO_BLOCKING_FRAME_ID)
  assert.ok(autoRow, 'same-scene Seg 2 must auto-capture frame-auto-blocking')
  assert.equal(autoRow.state, 'ready')
  assert.equal(autoRow.videoUrl, v1)
  assert.equal(autoRow.sourceCardId, 'seg-1')
  assert.ok(autoRow.imageUrl)

  // 2. Different-scene Seg 3 does NOT auto-capture
  const seg3First = await postFrames('seg-3')
  assert.equal(seg3First.frames?.length ?? 0, 0)

  // 3. User removes auto-blocking frame -> sets autoBlockingDismissed -> re-entering Seg 2 does NOT resurrect
  await store.mutate(id, record => {
    const card2 = record.project.episodes[0]!.cards[1]!
    card2.referenceFrameSettings = updateScriptVideoReferenceChoice(
      card2.referenceFrameSettings,
      { kind: 'frame', frameId: AUTO_BLOCKING_FRAME_ID },
      undefined,
    )
    assert.equal(card2.referenceFrameSettings?.autoBlockingDismissed, v1)
    return { documentChanged: true, result: null }
  })
  const seg2Dismissed = await postFrames('seg-2')
  assert.equal(seg2Dismissed.frames?.length ?? 0, 0, 'dismissed auto-blocking frame must not resurrect for same predecessor video')

  // 4. Seg 1 regenerated with new video v2 -> entering Seg 2 auto-captures v2 tail frame
  await store.mutate(id, record => {
    const card1 = record.project.episodes[0]!.cards[0]!
    card1.videoUrl = v2
    card1.videoVersions = [{ url: v1, duration: 2 }, { url: v2, duration: 2 }]
    return { documentChanged: true, result: null }
  })
  const seg2Regenerated = await postFrames('seg-2')
  const renewed = seg2Regenerated.frames?.find((row: any) => row.frameId === AUTO_BLOCKING_FRAME_ID)
  assert.ok(renewed, 'new predecessor video must re-trigger auto-capture')
  assert.equal(renewed.state, 'ready')
  assert.equal(renewed.videoUrl, v2)
})
