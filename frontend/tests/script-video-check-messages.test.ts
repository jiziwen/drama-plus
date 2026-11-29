import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeScriptVideoCheckMessages } from '../app/utils/scriptVideoCheckMessages'

test('同一资产的缺图提示合并并保留镜号，音色和文件问题独立保留', () => {
  const assets = [{ id: 'lamp', name: '油灯' }]
  const notices = mergeScriptVideoCheckMessages([
    { message: '请补齐「油灯」对应的素材。', imageAssetId: 'lamp', shotNumber: 5, blocking: true },
    { message: '找不到分镜绑定的资产或图片：油灯' },
    { message: '缺少「油灯」的配图，请补齐素材。' },
    { message: '请补齐「油灯」对应的素材。', imageAssetId: 'lamp', shotNumber: 2 },
    { message: '缺少角色参考音频：店小二、掌柜。' },
    { message: '缺少角色参考音频：掌柜、店小二。请检查角色绑定。', blocking: true },
    { message: '油灯的本地文件无法读取。' },
  ], assets)

  assert.deepEqual(notices, [
    { key: 'image:lamp', message: '「油灯」缺少参考图。', imageAssetId: 'lamp', blocking: true, shotNumbers: [2, 5] },
    { key: 'voices', message: '缺少角色参考音频：店小二、掌柜。请检查角色绑定。', blocking: true, shotNumbers: [] },
    { key: 'text:油灯的本地文件无法读取', message: '油灯的本地文件无法读取。', blocking: false, shotNumbers: [] },
  ])
})

test('同名资产按各自的 ID 保留，未知素材不误归为配图', () => {
  const assets = [{ id: 'day', name: '客房' }, { id: 'night', name: '客房' }, { id: 'guard', name: '侍卫' }]
  const notices = mergeScriptVideoCheckMessages([
    { message: '请补齐「客房」对应的素材。', imageAssetId: 'day', shotNumber: 1 },
    { message: '请补齐「客房」对应的素材。', imageAssetId: 'night', shotNumber: 2 },
    { message: '请补齐「侍卫」对应的素材。' },
  ], assets)

  assert.deepEqual(notices.map(({ key, shotNumbers }) => [key, shotNumbers]), [
    ['image:day', [1]], ['image:night', [2]], ['text:请补齐「侍卫」对应的素材', []],
  ])
})
