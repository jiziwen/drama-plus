import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, effectScope, nextTick, ref, watch } from 'vue'

const source = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const start = source.indexOf('const batchVideoAssetBindingCheck =')
const end = source.indexOf('function indexVideoTasks(', start)
assert.ok(start >= 0 && end > start)
const { outputText } = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
})

function testEditor(t) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const timers = []
  const calls = []
  const episodeKey = ref('project/first')
  const episodeOpen = ref(true)
  const stage = ref('production')
  const assets = ref([{ id: 'scene', name: '初始场景' }])
  const cards = ref(['first', 'running', 'recovering', 'last'].map(id => ({
    id, assetBindingRequirements: [{}], missing: id !== 'first',
  })))
  const videoGenerationTaskByCard = ref(new Map([
    ['running', { status: 'processing' }],
    ['recovering', { recovery: true }],
  ]))
  const { check, blocked } = scope.run(() => runInNewContext(`${outputText}\n({ check: batchVideoAssetBindingCheck, blocked: batchVideoBlocked })`, {
    computed, ref, watch, AbortController, episodeKey, episodeOpen, stage, cards, assets, videoGenerationTaskByCard,
    batchVideoVoicesByCard: ref(new Map()),
    setTimeout(callback) { timers.push(callback) },
    isVideoDeliveryRecovery: task => task?.recovery,
    scriptVideoAssetBindingIssues(card, projectAssets) {
      calls.push([card.id, projectAssets[0].name])
      return card.missing ? [{}] : []
    },
  }))
  return {
    check, blocked, calls, timers, episodeKey, stage, assets, cards, videoGenerationTaskByCard,
    async turn() {
      assert.ok(timers.length > 0)
      timers.shift()()
      await nextTick()
      await nextTick()
    },
  }
}

test('逐段让出主线程，保留受影响的分段标识并跳过处理中和可恢复的任务', async t => {
  const editor = testEditor(t)
  assert.equal(editor.check.value.checking, true)
  assert.equal(editor.calls.length, 0)

  await editor.turn()
  assert.deepEqual(editor.calls, [['first', '初始场景']])
  assert.equal(editor.check.value.checking, true)

  await editor.turn()
  assert.deepEqual(editor.calls, [['first', '初始场景'], ['last', '初始场景']])
  assert.equal(editor.check.value.checking, false)
  assert.deepEqual(Array.from(editor.check.value.cardIds), ['last'])
  assert.equal(editor.blocked.value, false)
  assert.equal(editor.timers.length, 0)
})

test('数据变化或切集会取消旧检查，离开制作页后停止检查', async t => {
  const editor = testEditor(t)
  await editor.turn()

  editor.assets.value[0].name = '更新场景'
  await nextTick()
  await editor.turn()
  assert.equal(editor.calls.length, 1)
  await editor.turn()
  assert.deepEqual(editor.calls.at(-1), ['first', '更新场景'])

  editor.episodeKey.value = 'project/second'
  editor.cards.value = [{ id: 'second', assetBindingRequirements: [{}] }]
  await nextTick()
  await editor.turn()
  assert.equal(editor.calls.length, 2)
  await editor.turn()
  assert.deepEqual(editor.calls.at(-1), ['second', '更新场景'])
  assert.equal(editor.check.value.checking, false)
  assert.equal(editor.check.value.cardIds.length, 0)
  assert.equal(editor.blocked.value, false)

  editor.videoGenerationTaskByCard.value.set('second', { status: 'failed' })
  await nextTick()
  assert.equal(editor.check.value.checking, true)
  editor.stage.value = 'materials'
  await nextTick()
  await editor.turn()
  assert.equal(editor.calls.length, 3)
  assert.equal(editor.check.value.checking, false)
  assert.equal(editor.timers.length, 0)
})

test('新分镜批量检查使用已保存的逐镜计划问题，无需旧稿素材推断', async t => {
  const editor = testEditor(t)
  editor.cards.value = [
    { id: 'valid', assetPlan: { issues: [] }, assetBindingRequirements: [{}], missing: true },
    { id: 'unresolved', assetPlan: { issues: [{ message: '镜头 1 造型待确认' }] } },
  ]
  await nextTick()
  assert.equal(editor.check.value.checking, false)
  assert.deepEqual(Array.from(editor.check.value.cardIds), ['unresolved'])
  assert.deepEqual(editor.calls, [])
  assert.equal(editor.blocked.value, false)
  editor.cards.value.shift()
  await nextTick()
  assert.equal(editor.blocked.value, true)
})
