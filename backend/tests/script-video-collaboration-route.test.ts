import assert from 'node:assert/strict'
import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { after, test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-collaboration-'))
process.env.SQLITE_PATH = path.join(directory, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = directory
process.env.MYSQL_AUTO_IMPORT = 'false'
const { ScriptVideoStore, refreshScriptVideoAssetPlan } = await import('../src/services/script-video-store.js')
const { assertScriptVideoFormal } = await import('../src/services/script-video-types.js')
const { createScriptVideoRoutes, scriptVideoStore } = await import('../src/routes/script-video.js')
after(async () => {
  const { db } = await import('../src/db/index.js')
  await scriptVideoStore.close()
  db.$client.close()
  await fs.rm(directory, { recursive: true, force: true })
})

async function fixture(t: TestContext) {
  const store = new ScriptVideoStore(path.join(directory, randomUUID()))
  t.after(() => store.close())
  const project = await store.create('共享账号多页面')
  const eid = project.episodeId
  await store.mutate(project.id, record => {
    Object.assign(record.project.episodes[0], { confirmed: true, outlineConfirmed: true, stage: 'production', script: '城门开启。', confirmedScript: '城门开启。',
      cards: ['one', 'two'].map(id => ({ id, title: id, duration: 5, prompt: '镜头进入庭院。', shots: [],
        manuallyAdded: true, assetIds: [], version: 1, status: 'draft', promptNeedsSync: false })) })
    return { result: null, documentChanged: true }
  })
  let submissions = 0
  const states = new Map<number, any>()
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal,
    async startScriptVideoGeneration() { const taskId = ++submissions; states.set(taskId, { taskId, status: 'processing' }); return { taskId, status: 'processing' } },
    async getScriptVideoGeneration(taskId: number) { return states.get(taskId) },
  } as any)
  const a = randomUUID(), b = randomUUID()
  const url = `http://localhost/projects/${project.id}`
  async function request(session: string, suffix: string, body?: unknown, method = 'POST') {
    return app.request(url + suffix, { method, headers: { 'Content-Type': 'application/json', 'X-Script-Video-Session': session }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  }
  const payload = (requestId: string, expectedCardVersion = 1) => ({ requestId, expectedCardVersion, configId: 1, model: 'test-model', aspectRatio: '16:9', resolution: '480p' })
  return { store, app, eid, a, b, request, payload, states, submittedCount: () => submissions, url }
}

test('a batch waiting in one page disables that card in another page before paid submission', async t => {
  const f = await fixture(t)
  const suffix = `/episodes/${f.eid}`
  assert.equal((await f.request(f.a, `${suffix}/video-queue`, { requestId: 'batch-a', cardIds: ['one'] })).status, 200)
  assert.equal((await f.request(f.b, `${suffix}/video-queue`, { requestId: 'batch-b', cardIds: ['one'] })).status, 409)
  const activity = (await (await f.request(f.b, `${suffix}/activity`, undefined, 'GET')).json()).data
  assert.deepEqual(activity.queuedCardIds, ['one'])
  assert.deepEqual(activity.activeCardIds, ['one'])
  assert.equal((await f.request(f.b, `${suffix}/cards/one/video`, f.payload('batch-b'))).status, 409)
  assert.equal(f.submittedCount(), 0)
  assert.equal((await f.request(f.a, `${suffix}/cards/one/video`, f.payload('batch-a'))).status, 201)
  assert.equal(f.submittedCount(), 1)
})

test('two pages racing the same card create one task, and editing its prompt cannot bypass the active state', async t => {
  const f = await fixture(t), suffix = `/episodes/${f.eid}`
  const attempts = await Promise.all([
    f.request(f.a, `${suffix}/cards/one/video`, f.payload('request-a')),
    f.request(f.b, `${suffix}/cards/one/video`, f.payload('request-b')),
  ])
  assert.deepEqual(attempts.map(response => response.status).sort(), [201, 409])
  assert.equal(f.submittedCount(), 1)
  const save = await f.request(f.b, '/changes', { clientId: 'writer-b', sequence: 1, changes: [
    { target: 'card', episodeId: f.eid, id: 'one', fields: { prompt: '新提示词' } },
  ] }, 'PATCH')
  assert.equal(save.status, 200)
  const activity = (await (await f.request(f.b, `${suffix}/activity`, undefined, 'GET')).json()).data
  assert.ok(activity.activeCardIds.includes('one'))
  const version = (await f.store.episode(f.url.split('/').at(-1)!, f.eid)).episode.cards[0].version
  assert.equal((await f.request(f.b, `${suffix}/cards/one/video`, f.payload('new-request', version))).status, 409)
  f.states.set(1, { taskId: 1, status: 'completed', videoUrl: '/static/videos/old-input.mp4' })
  const done = (await (await f.request(f.b, `${suffix}/activity`, undefined, 'GET')).json()).data
  assert.deepEqual(done.activeCardIds, [])
  assert.equal(done.tasks[0].videoUrl, '/static/videos/old-input.mp4')
  assert.equal(done.tasks[0].staleResult, true)
})

test('同集缺图、缺音的分镜只拦截各自的提交，独立分镜仍能生成', async t => {
  const f = await fixture(t)
  const projectId = f.url.split('/').at(-1)!
  const root = `/episodes/${f.eid}`
  const card = (id: string, scene: string, action: string, dialogue = '无对白。') => ({
    id, title: scene, summary: action, duration: 5, combat: false, assetIds: [],
    opening: action, scene, characters: dialogue === '无对白。' ? '无人' : '阿宁',
    independentGeneration: '独立起镜。', ending: action, version: 1, status: 'draft',
    prompt: `镜头1（0–5秒）\n画面与动作：${action}\n对白／音效：${dialogue}`,
    shots: [{ id: `${id}-shot`, duration: 5, camera: '固定镜头', action, dialogue }],
  })
  await f.store.mutate(projectId, record => {
    record.project.assets = [
      { id: 'mirror', name: '铜镜', kind: 'prop', image: '' },
      { id: 'ning', name: '阿宁', kind: 'character', image: '/static/uploads/ning.png' },
    ]
    const ep = record.project.episodes[0]
    ep.script = ep.confirmedScript = '铜镜落地。阿宁说：“到了。”云层散开。'
    ep.production = {
      coreRhythm: '三次切景', visualSpecs: '横屏', shotRhythm: '固定镜头', dialogueRules: '保留原话',
      interfaceRules: '独立起镜', costumeRules: '保持造型', sceneAndCamera: '切至各自场景',
      soundAndEditing: '环境声', continuityReview: '分段拍摄',
      characters: [{ name: '阿宁', appearance: '短发', voice: '年轻女声' }],
    }
    ep.cards = [
      card('missing-image', '旧屋', '@铜镜 落地。'),
      card('missing-voice', '街边', '@阿宁 驻足。', '@阿宁：“到了。”'),
      card('ready', '天空', '云层散开。'),
    ]
    refreshScriptVideoAssetPlan(ep, record.project.assets)
    return { result: null, documentChanged: true }
  })
  const submit = (id: string, allowMissingReferences = false) => f.request(f.a, `${root}/cards/${id}/video`,
    { ...f.payload('batch'), allowMissingReferences })
  const image = await submit('missing-image')
  assert.equal(image.status, 422)
  const imageError = await image.json()
  assert.equal(imageError.errorCode, 'ASSET_BINDING_REQUIRED')
  assert.match(imageError.message, /铜镜/u)
  assert.doesNotMatch(imageError.message, /阿宁/u)
  const voice = await submit('missing-voice')
  assert.equal(voice.status, 422)
  const voiceError = await voice.json()
  assert.equal(voiceError.errorCode, 'VOICE_REFERENCE_REQUIRED')
  assert.match(voiceError.message, /阿宁/u)
  assert.doesNotMatch(voiceError.message, /铜镜/u)
  assert.equal(f.submittedCount(), 0)
  const ready = await submit('ready')
  assert.equal(ready.status, 201, await ready.clone().text())
  assert.equal(f.submittedCount(), 1)
  for (const id of ['missing-image', 'missing-voice']) {
    const result = await submit(id, true)
    assert.equal(result.status, 201, await result.clone().text())
  }
  assert.equal(f.submittedCount(), 3)
})

test('editing the script draft preserves existing video inputs and permits further submissions', async t => {
  const f = await fixture(t), suffix = `/episodes/${f.eid}`
  const projectId = f.url.split('/').at(-1)!
  const before = (await f.store.episode(projectId, f.eid)).episode
  assert.equal((await f.request(f.a, `${suffix}/cards/one/video`, f.payload('first'))).status, 201)

  const draft = '城门慢慢开启。'
  const save = await f.request(f.a, '/changes', { clientId: 'writer-a', sequence: 1, changes: [
    { target: 'episode', id: f.eid, fields: { script: draft, confirmed: false } },
  ] }, 'PATCH')
  assert.equal(save.status, 200)
  const edited = (await f.store.episode(projectId, f.eid)).episode
  assert.equal(edited.script, draft)
  assert.equal(edited.confirmed, false)
  assert.equal(edited.confirmedScript, before.confirmedScript)
  assert.deepEqual(edited.cards, before.cards)
  assert.equal((await f.request(f.a, `${suffix}/storyboard`, {})).status, 400)

  const next = await f.request(f.a, `${suffix}/cards/two/video`, f.payload('next'))
  assert.equal(next.status, 201, await next.clone().text())
  f.states.set(1, { taskId: 1, status: 'completed', videoUrl: '/static/videos/current-input.mp4' })
  await f.request(f.a, `${suffix}/activity`, undefined, 'GET')
  const current = (await f.store.episode(projectId, f.eid)).episode
  assert.equal(current.cards[0].status, 'ready')
  assert.equal(current.cards[0].videoUrl, '/static/videos/current-input.mp4')
  assert.equal(current.tasks.find((task: any) => task.taskId === 1).staleResult, undefined)
  assert.equal(f.submittedCount(), 2)
})

test('canceling one browser batch leaves another batch in the same episode running', async t => {
  const f = await fixture(t), suffix = `/episodes/${f.eid}`
  assert.equal((await f.request(f.a, `${suffix}/cards/one/video`, f.payload('batch-a'))).status, 201)
  assert.equal((await f.request(f.b, `${suffix}/cards/two/video`, f.payload('batch-b'))).status, 201)
  const cancel = await f.request(f.a, `${suffix}/video-cancel`, { requestId: 'batch-a' })
  assert.equal(cancel.status, 200)
  const activity = (await (await f.request(f.b, `${suffix}/activity`, undefined, 'GET')).json()).data
  assert.equal(activity.tasks.find((task: any) => task.cardId === 'one').status, 'canceled')
  assert.equal(activity.tasks.find((task: any) => task.cardId === 'two').status, 'processing')
})

test('跨页面可见配音排队，无法从另一页重复提交，停止后可重新领取', async t => {
  const f = await fixture(t)
  const projectId = f.url.split('/').at(-1)!
  const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0, overrideGlobalObjects: false })
  await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const request = (session: string, path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${addr.port}/projects/${projectId}${path}`, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Script-Video-Session': session },
    })
  await f.store.mutateAssets(projectId, assets => ({
    assets: [...assets, { id: 'hero', name: '主角', kind: 'character', image: '/static/uploads/hero.png' }], result: undefined,
  }))
  const reserve = async (session: string) =>
    (await (await request(session, '/assets/voice-batch', { assetIds: ['hero'] })).json()).data
  const claim = await reserve(f.a)
  assert.deepEqual(claim.assetIds, ['hero'])
  const activity = (await (await request(f.b, `/episodes/${f.eid}/activity?refresh=background`)).json()).data
  assert.deepEqual(activity.voiceWork, [{ assetId: 'hero', state: 'queued' }])
  assert.deepEqual((await reserve(f.b)).assetIds, [])
  const release = await request(f.a, '/assets/voice-batch', { assetIds: [], token: claim.token })
  assert.equal(release.status, 200)
  assert.deepEqual((await reserve(f.b)).assetIds, ['hero'])
})

test('排队保留范围限定项目和发起人，旧页面失联过期后不能继续发单', async () => {
  const { ScriptVideoVoiceWork } = await import('../src/services/script-video-voice-work.js')
  let now = 100
  const work = new ScriptVideoVoiceWork(() => now)
  const hero = { id: 'hero', name: '甲', kind: 'character' }
  const claim = work.reserve('p', 'a', [hero], ['hero'])
  assert.deepEqual(work.snapshot('other'), [])
  assert.throws(() => work.renew('p', 'b', claim.token, []), /过期/)
  assert.throws(() => work.begin('other', 'a', claim.token, hero, [hero]), /过期/)
  now += 100000
  work.renew('p', 'a', claim.token, ['hero'])
  now += 30000
  const done = work.begin('p', 'a', claim.token, hero, [hero])
  assert.equal(work.snapshot('p')[0].state, 'preparing')
  now += 120001
  assert.deepEqual(work.reserve('p', 'b', [hero], ['hero']).assetIds, [])
  done()
  assert.deepEqual(work.reserve('p', 'b', [hero], ['hero']).assetIds, ['hero'])
  assert.throws(() => work.begin('p', 'a', claim.token, hero, [hero]), /过期/)
})
