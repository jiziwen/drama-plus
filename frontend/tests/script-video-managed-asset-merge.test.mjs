import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatManagedAssetMergeOption,
  orderManagedAssetMergeCandidates,
} from '../app/utils/scriptVideoManagedAssetMerge.ts'
import { findPreviewAssetMentions } from '../app/utils/scriptVideoPreviewMentions.ts'

test('合并目标候选按「自己的主图 → 同主体形态 → 相关资产 → 其他主资产 → 其他子形态」排序并保留全部同类型资产', () => {
  const allAssets = [
    { id: 'dungeon-child', kind: 'scene', name: '地牢最里间牢房_室内_雨夜', versionLabel: '雨夜' },
    { id: 'dungeon-main', kind: 'scene', name: '地牢最里间牢房_室内_夜', versionLabel: '夜' },
    { id: 'bedroom-related-child', kind: 'scene', name: '安渔卧室_室内_雪夜', versionLabel: '雪夜' },
    { id: 'bedroom-related-main', kind: 'scene', name: '安渔卧室_外景_黄昏', versionLabel: '黄昏' },
    { id: 'bedroom-dawn', kind: 'scene', name: '安渔卧室_室内_凌晨', versionLabel: '凌晨' },
    { id: 'bedroom-dusk', kind: 'scene', name: '安渔卧室_室内_傍晚', versionLabel: '傍晚' },
    { id: 'bedroom-morning', kind: 'scene', name: '安渔卧室_室内_晨', versionLabel: '晨' },
    { id: 'char-1', kind: 'character', name: '安渔' },
  ]
  const primaryAssetIds = new Set(['dungeon-main', 'bedroom-related-main', 'bedroom-morning', 'char-1'])
  const current = allAssets[4] // 安渔卧室_室内_凌晨
  const ordered = orderManagedAssetMergeCandidates(allAssets, current, {
    parentAssetId: 'bedroom-morning',
    subjectAssetIds: ['bedroom-morning', 'bedroom-dawn', 'bedroom-dusk'],
    primaryAssetIds,
  })

  assert.deepEqual(
    ordered.map(item => item.id),
    [
      'bedroom-morning',       // 0: 自己的主图
      'bedroom-dusk',          // 2: 同主体兄弟形态
      'bedroom-related-main',  // 3: 同前缀相关的其他主资产
      'bedroom-related-child', // 4: 同前缀相关的其他子形态
      'dungeon-main',          // 5: 其他主资产
      'dungeon-child',         // 6: 其他子形态
    ],
  )
  assert.deepEqual(
    formatManagedAssetMergeOption(ordered[0], { parentAssetId: 'bedroom-morning' }),
    { value: 'bedroom-morning', label: '安渔卧室_室内_晨（晨 · 主图）' },
  )
  assert.deepEqual(
    formatManagedAssetMergeOption(ordered[1], { parentAssetId: 'bedroom-morning' }),
    { value: 'bedroom-dusk', label: '安渔卧室_室内_傍晚（傍晚）' },
  )
})

test('未归入同主体但设置了 baseAssetId 时，参考底图排在第一位，其余主资产优先于子形态', () => {
  const allAssets = [
    { id: 'guard-child', kind: 'character', name: '侍卫_甲胄' },
    { id: 'guard-main', kind: 'character', name: '侍卫' },
    { id: 'base', kind: 'character', name: '安渔' },
    { id: 'derived', kind: 'character', name: '安渔_夜行衣', baseAssetId: 'base' },
  ]
  const ordered = orderManagedAssetMergeCandidates(allAssets, allAssets[3], {
    primaryAssetIds: new Set(['guard-main', 'base']),
  })
  assert.deepEqual(ordered.map(item => item.id), ['base', 'guard-main', 'guard-child'])
})

test('findPreviewAssetMentions 合并写入确认别名后仍可识别旧名引用，且主名优先于同名别名', () => {
  const assets = [
    { id: 'bedroom-morning', kind: 'scene', name: '安渔卧室_室内_晨', aliases: ['安渔卧室_室内_凌晨'], image: '/static/a.png' },
    { id: 'char-anyun', kind: 'character', name: '安渔', image: '/static/b.png' },
    { id: 'char-anyun-alt', kind: 'character', name: '安渔_礼服', aliases: ['安渔'], image: '/static/c.png' },
  ]
  const result = findPreviewAssetMentions('场景：@安渔卧室_室内_凌晨，人物：@安渔 推窗。', assets)
  assert.deepEqual(result.unknown, [])
  assert.deepEqual(result.assetIds, ['bedroom-morning', 'char-anyun'])
})
