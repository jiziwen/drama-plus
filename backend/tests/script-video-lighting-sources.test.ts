import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planScriptVideoLighting, prepareScriptVideoLighting, reviewScriptVideoLighting } from '../src/services/script-video-lighting.js'
import type { ScriptVideoProject } from '../src/services/script-video-store.js'

function fixture() {
  const cards = ['a', 'b', 'c', 'd'].map((id, i) => ({
    id, scene: '廊下（唯一空间）｜日间，散射光', version: 2, prompt: '', assetIds: [],
    shots: [{ camera: '平视', action: '她转身。', duration: 3 }, { camera: '过肩', action: '她停步。', duration: 1 }],
    status: i < 3 ? 'ready' : 'draft', videoUrl: i < 3 ? '/static/videos/task-' + i + '.mp4' : undefined,
  }))
  const tasks = cards.slice(0, 3).map((card, i) => ({
    id: 'job-' + i, cardId: card.id, taskId: i + 10, videoUrl: card.videoUrl,
    status: 'completed', cardVersion: 1, staleResult: false,
  }))
  const episode = { id: 'ep', script: '', confirmedScript: '', cards, tasks }
  const project = { id: 'p', title: '测试', episodeId: 'ep', revision: 1, assets: [], episodes: [episode] }
  const plan = () => planScriptVideoLighting(project as ScriptVideoProject, 'ep')
  return { cards, tasks, plan }
}

test('available adjacent videos do not select a frame; ranges still supply lighting text', async () => {
  const { plan } = fixture()
  const prepared = await prepareScriptVideoLighting(plan().c, async () => assert.fail('unselected frame'))
  assert.equal(prepared.ranges[0].imageUrl, undefined)
  assert.match(prepared.ranges[0].lighting!, /散射光/u)
  assert.deepEqual(prepared.warnings, [])
})

test('manual frames preserve an archived adjacent take and its exact position', async () => {
  const { cards, plan, tasks } = fixture()
  const archived = '/static/videos/archived-b.mp4'
  tasks.push({ ...tasks[1], id: 'archived-b', videoUrl: archived })
  const settings = { lighting: { '1': { mode: 'manual', videoUrl: archived, seconds: 0.125 } } }
  Object.assign(cards[2], { referenceFrameSettings: settings })
  const manual = plan().c
  assert.equal(manual[0].source?.cardId, 'b')
  const generated = await prepareScriptVideoLighting(manual, async (url, seconds) => {
    assert.deepEqual([url, seconds], [archived, 0.125])
    return '/static/manual.jpg'
  })
  assert.equal(generated.ranges[0].imageUrl, '/static/manual.jpg')
  const unreadable = await prepareScriptVideoLighting(manual, async () => { throw new Error('media unavailable') })
  assert.match(unreadable.warnings[0], /重新选帧或移除/u)
  settings.lighting['1'].videoUrl = cards[0].videoUrl!
  const invalid = await prepareScriptVideoLighting(plan().c, async () => assert.fail('unqualified, non-adjacent source'))
  assert.equal(invalid.ranges[0].imageUrl, undefined)
  assert.match(invalid.warnings[0], /手选光线参考帧不可用/u)
  Object.assign(cards[2], { referenceFrameSettings: { lighting: { '1': { mode: 'off' } } } })
  const cleared = await prepareScriptVideoLighting(plan().c, async () => assert.fail('cleared reference'))
  assert.ok(!cleared.ranges[0].imageUrl && cleared.ranges[0].lighting?.includes('散射光'))
  assert.deepEqual(cleared.warnings, [])
  assert.equal(plan().d[0].source, undefined)
})

test('legacy jobs can still report the lighting review they were submitted with', async () => {
  const checks = [{ shot: 1, start: 0, end: 1, reference: '/static/older-light.jpg' }]
  const frame = async () => '/static/result-light.jpg'
  assert.deepEqual(await reviewScriptVideoLighting('/new', checks, frame, async () => 'review'), [1])
  assert.deepEqual(await reviewScriptVideoLighting('/new', checks, frame, async () => 'unknown'), [])
})
