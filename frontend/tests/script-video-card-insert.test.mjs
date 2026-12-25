import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { buildInsertedSegmentCard, insertSegmentCardAt } from '../app/utils/scriptVideoCardInsert.ts'
import { applyScriptVideoChanges, diffScriptVideoChanges } from '../../backend/src/services/script-video-sync.ts'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require(resolve('frontend/node_modules/@vue/compiler-sfc'))

test('insertSegmentCardAt 支持在任意分镜前、后与末尾插入，并沿用相邻分镜场景资产', () => {
  const assets = [
    { id: 'scene-1', kind: 'scene', name: '地牢牢房', image: '' },
    { id: 'scene-2', kind: 'scene', name: '安渔卧室', image: '' },
    { id: 'char-1', kind: 'character', name: '安渔', image: '' },
  ]
  const cards = [
    { id: 'c1', title: '片段1', assetIds: ['scene-1'] },
    { id: 'c2', title: '片段2', assetIds: ['scene-2', 'char-1'] },
    { id: 'c3', title: '片段3', assetIds: ['scene-1'] },
  ]

  const inserted = buildInsertedSegmentCard({ id: 'c-new', assets, referenceCard: cards[1] })
  assert.deepEqual(inserted.assetIds, ['scene-2'])
  assert.equal(inserted.manuallyAdded, true)

  const beforeC2 = insertSegmentCardAt(cards, inserted, { mode: 'before', cardId: 'c2' })
  assert.equal(beforeC2.insertIndex, 1)
  assert.deepEqual(beforeC2.nextCards.map(c => c.id), ['c1', 'c-new', 'c2', 'c3'])

  const afterC2 = insertSegmentCardAt(cards, inserted, { mode: 'after', cardId: 'c2' })
  assert.equal(afterC2.insertIndex, 2)
  assert.deepEqual(afterC2.nextCards.map(c => c.id), ['c1', 'c2', 'c-new', 'c3'])

  const beforeFirst = insertSegmentCardAt(cards, { id: 'c-head', title: '最前', assetIds: [] }, { mode: 'before', cardId: 'c1' })
  assert.equal(beforeFirst.insertIndex, 0)
  assert.deepEqual(beforeFirst.nextCards.map(c => c.id), ['c-head', 'c1', 'c2', 'c3'])

  const atEnd = insertSegmentCardAt(cards, { id: 'c-tail', title: '末尾', assetIds: [] }, { mode: 'end' })
  assert.equal(atEnd.insertIndex, 3)
  assert.deepEqual(atEnd.nextCards.map(c => c.id), ['c1', 'c2', 'c3', 'c-tail'])
})

test('在任意分镜前/后插入片段经 diff/apply 同步后完整保留插入顺序', () => {
  const base = {
    id: 'p1', title: '剧目', assets: [],
    episodes: [{ id: 'ep1', cards: [{ id: 'c1', title: '一', shots: [] }, { id: 'c2', title: '二', shots: [] }, { id: 'c3', title: '三', shots: [] }] }],
  }
  const current = structuredClone(base)
  current.episodes[0].cards.splice(1, 0, { id: 'c-mid', title: '插在第二段前', shots: [], manuallyAdded: true })

  const changes = diffScriptVideoChanges(base, current)
  assert.ok(changes.some(c => c.target === 'card' && c.id === 'c-mid' && c.value))
  assert.ok(changes.some(c => c.target === 'card' && Array.isArray(c.order)))

  const synced = applyScriptVideoChanges(base, changes)
  assert.deepEqual(synced.episodes[0].cards.map(c => c.id), ['c1', 'c-mid', 'c2', 'c3'])
})

test('ScriptVideoSegmentInsertButton.vue 编译通过且使用统一 AppMenu / AppMenuItem（在前面/后面插入）', () => {
  const btnPath = resolve('frontend/app/components/ScriptVideoSegmentInsertButton.vue')
  const source = readFileSync(btnPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: btnPath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'segment-insert-btn-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: btnPath,
    id: 'segment-insert-btn-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])
  assert.doesNotMatch(source, /<select\b/u)
  assert.match(source, /<AppMenu\b/)
  assert.match(source, /<AppMenuItem\b/)
  assert.match(source, /在前面插入/)
  assert.match(source, /在后面插入/)
})
