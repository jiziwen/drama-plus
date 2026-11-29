import assert from 'node:assert/strict'
import test from 'node:test'
import { scriptVideoAssetsForEpisode } from '../app/utils/scriptVideoEpisodeAssets'

const assets = [
  { id: 'shared', sourceEpisodes: [1, 2] },
  { id: 'first', sourceEpisodes: [1] },
  { id: 'second', sourceEpisodes: [2] },
  { id: 'manual' },
  { id: 'unbound' },
]

test('分集只展示提取来源和明确绑定的资产，切换分集后更新', () => {
  assert.deepEqual(scriptVideoAssetsForEpisode(assets, {
    number: 1, assetPlan: { assetIds: ['manual', 'deleted'] }, cards: [],
  }).map(asset => asset.id), ['manual'])
  assert.deepEqual(scriptVideoAssetsForEpisode(assets, {
    number: 2, cards: [{ assetIds: ['manual'] }],
  }).map(asset => asset.id), ['shared', 'second', 'manual'])
})

test('尚无资产计划时使用提取来源和分镜绑定，没有关联时为空', () => {
  assert.deepEqual(scriptVideoAssetsForEpisode(assets, { number: 3 }), [])
  assert.deepEqual(scriptVideoAssetsForEpisode(assets, {
    number: 1, cards: [{ manualAssetIds: ['manual'] }],
  }).map(asset => asset.id), ['shared', 'first', 'manual'])
  assert.deepEqual(scriptVideoAssetsForEpisode(assets, { number: 1, allowedAssetIds: [] }), [])
})
