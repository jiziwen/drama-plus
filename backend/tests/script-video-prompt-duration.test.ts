import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import {
  extractScriptVideoPromptDuration,
  extractScriptVideoPromptShotTimings,
  resolveScriptVideoCardDuration,
} from '../src/services/script-video-capabilities.js'
import { scriptVideoStoryboardBody } from '../src/services/script-video-format.js'
import { renderScriptVideoCultivationTimeline, scriptVideoCultivationFinalShot } from '../src/services/script-video-cultivation.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { replacePreviewPrompt } from '../../frontend/app/utils/scriptVideoPreview.ts'

const isolatedDbDir = mkdtempSync(join(tmpdir(), 'sv-prompt-duration-db-'))
process.env.SQLITE_PATH = join(isolatedDbDir, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = isolatedDbDir
process.env.MYSQL_AUTO_IMPORT = 'false'
after(async () => {
  const { db } = await import('../src/db/index.js')
  db.$client.close()
  rmSync(isolatedDbDir, { recursive: true, force: true })
})

test('分镜与修仙时间轴统一输出（start-end秒）小括号格式，同时兼容解析旧格式', () => {
  const body = scriptVideoStoryboardBody({
    duration: 12,
    shots: [
      { duration: 8, camera: '中景缓推', action: '人物开门。\n情绪提示：镇定。', dialogue: '无台词\n音效：门轴声。' },
      { duration: 4, camera: '近景固定', action: '人物抬头。\n情绪提示：警觉。', dialogue: '无台词\n音效：风声。' },
    ],
  })
  assert.match(body, /^镜头 01（0-8秒）$/mu)
  assert.match(body, /^镜头 02（8-12秒）$/mu)

  const cultivation = renderScriptVideoCultivationTimeline(body)
  assert.ok(cultivation)
  assert.match(cultivation, /^（0-8秒）$/mu)
  assert.match(cultivation, /^（8-12秒）$/mu)
  assert.deepEqual(scriptVideoCultivationFinalShot(cultivation), { number: 2, start: 8, end: 12 })
  assert.deepEqual(scriptVideoCultivationFinalShot('【0s-8s】\n运镜：中景\n【8s-12s】\n运镜：近景'), { number: 2, start: 8, end: 12 })

  const delivery = buildScriptVideoDelivery({
    prompt: body,
    duration: 12,
    assetIds: [],
    shots: [{ duration: 8 }, { duration: 4 }],
  }, [], { provider: 'volcengine', model: 'doubao-seedance-2-5-260628', duration: 10 })
  assert.match(delivery.prompt, /^（0-6\.666667秒）$/mu)
  assert.match(delivery.prompt, /^（6\.666667-10秒）$/mu)
})

test('extractScriptVideoPromptDuration 与 resolveScriptVideoCardDuration 正确解析手改后的提示词时间', () => {
  assert.deepEqual(
    extractScriptVideoPromptShotTimings('镜头 01（0-8秒）\n动作：站定。\n镜头 02（8-12秒）\n动作：转身。'),
    [{ start: 0, end: 8, duration: 8 }, { start: 8, end: 12, duration: 4 }],
  )
  assert.equal(extractScriptVideoPromptDuration('总时长：15秒\n（0-8秒）\n运镜：中景\n（8-12秒）\n运镜：近景', 15), 12)
  assert.equal(extractScriptVideoPromptDuration('总时长：10秒\n镜头 01（0-8秒）\n镜头 02（8-15秒）', 15), 10)
  assert.equal(extractScriptVideoPromptDuration('（0-4.5秒）\n运镜：推近\n（4.5-9.5秒）\n运镜：定格'), 9.5)
  assert.equal(extractScriptVideoPromptDuration('【0s-5s】\n运镜：中景\n【5s-11s】\n运镜：近景'), 11)
  assert.equal(extractScriptVideoPromptDuration('纯文本没有时间标记'), undefined)

  assert.equal(
    resolveScriptVideoCardDuration({
      duration: 15,
      prompt: '总时长：15秒\n镜头 01（0-15秒）',
      finalPromptEdit: { text: '（0-8秒）\n运镜：中景\n（8-12秒）\n运镜：近景' },
    }),
    12,
  )
  assert.equal(
    resolveScriptVideoCardDuration({
      duration: 15,
      prompt: '镜头 01（0-6秒）\n镜头 02（6-10秒）',
    }),
    10,
  )
})

test('replacePreviewPrompt 在修改源提示词连续时码时同步更新逐镜和片段时长', () => {
  const card: any = {
    id: 'card-1',
    title: '片段1',
    duration: 15,
    assetIds: [],
    prompt: '总时长：15秒\n镜头 01（0-8秒）\n画面与动作：甲开门。\n镜头 02（8-15秒）\n画面与动作：甲停步。',
    shots: [
      { id: 's1', duration: 8, camera: '中景', action: '甲开门。', dialogue: '' },
      { id: 's2', duration: 7, camera: '近景', action: '甲停步。', dialogue: '' },
    ],
  }
  const updated = replacePreviewPrompt(
    card,
    '总时长：15秒\n镜头 01（0-8秒）\n画面与动作：甲开门。\n镜头 02（8-12秒）\n画面与动作：甲停步。',
  )
  assert.equal(updated.duration, 12)
  assert.deepEqual(updated.shots.map(shot => shot.duration), [8, 4])
})

test('视频生成路由在未手动覆盖时长时使用提示词中修改后的时长', async () => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const storeDir = mkdtempSync(join(tmpdir(), 'sv-prompt-duration-store-'))
  const store = new ScriptVideoStore(storeDir)
  try {
    const project = await store.create('提示词时长同步')
    const { episodeId } = project
    await store.mutate(project.id, ({ project: current }) => {
      const episode = current.episodes[0]
      episode.script = episode.confirmedScript = '人物站在窗前。'
      episode.confirmed = true
      episode.cards = [{
        id: 'card-edit',
        title: '改时长',
        duration: 15,
        version: 1,
        assetIds: [],
        shots: [],
        prompt: '（0-8秒）\n运镜：中景\n（8-15秒）\n运镜：近景',
        finalPromptEdit: { text: '（0-8秒）\n运镜：中景\n（8-12秒）\n运镜：近景', references: [] },
        manuallyAdded: true,
      }]
      return { result: null, documentChanged: true }
    })
    const captured: Array<{ duration: number | undefined; card: any }> = []
    const app = createScriptVideoRoutes(store, {
      startScriptVideoGeneration: async (input) => {
        captured.push({ duration: input.duration, card: input.card })
        return { taskId: 14100 + captured.length, status: 'processing' }
      },
    })
    const root = `http://localhost/projects/${project.id}/episodes/${episodeId}`
    const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
    assert.equal((await app.request(`${root}/lock`, { method: 'POST', headers })).status, 200)

    const response = await app.request(`${root}/cards/card-edit/video`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ expectedCardVersion: 1, configId: 14100, model: 'fixture-video', aspectRatio: '16:9' }),
    })
    const body = await response.json() as any
    assert.equal(response.status, 201, JSON.stringify(body))
    assert.equal(body.data.duration, 12)
    assert.equal(resolveScriptVideoCardDuration(captured[0].card), 12)
  } finally {
    await store.close()
    rmSync(storeDir, { recursive: true, force: true })
  }
})
