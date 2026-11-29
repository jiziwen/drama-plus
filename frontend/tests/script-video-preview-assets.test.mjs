import test from 'node:test'
import assert from 'node:assert/strict'
import { importPreviewAssets, resolvePreviewAssetNames } from '../app/utils/scriptVideoPreviewAssets.ts'
import { makeZip } from './fixtures/zip.mjs'
function file(path, bytes = 'image') { const f = new File([bytes], path.split('/').pop()); Object.defineProperty(f, 'webkitRelativePath', { value: path }); return f }

test('directory and loose files retain Chinese paths, variants, and categories', async () => {
  const result = await importPreviewAssets([file('七天_素材/角色/顾凌天/顾凌天_黑衣.png'), file('七天_素材/背景/院落.jpg'), file('七天_素材/道具/毒酒碗.webp'), file('七天_素材/生物/妖兽.png'), file('散图.png'), file('七天_素材/角色/._忽略.png'), file('七天_素材/readme.txt')])
  assert.deepEqual(result.assets.map(a => [a.name, a.kind]), [['顾凌天_黑衣', 'character'], ['院落', 'scene'], ['毒酒碗', 'prop'], ['妖兽', 'creature'], ['散图', 'character']])
  assert.equal(result.assets[0].sourcePath, '七天_素材/角色/顾凌天/顾凌天_黑衣.png')
  assert.ok(result.assets[0].image.startsWith('blob:'))
  assert.equal(await (await fetch(result.assets[0].image)).text(), 'image')
  result.assets.forEach(asset => URL.revokeObjectURL(asset.image))
  assert.equal(result.skipped.length, 2)
  assert.deepEqual(result.errors, [])
})

test('reads real ZIP deflate and stored entries and reports unsafe or corrupt entries', async () => {
  const zip = makeZip([{ name: '七天_素材/角色/顾凌天_黑衣.png', data: 'png data' }, { name: '七天_素材/背景/院落.jpg', data: 'jpeg data', method: 0 }, { name: '__MACOSX/._院落.jpg', data: 'hidden' }, { name: '七天_素材/readme.txt', data: 'note' }, { name: '../escape.png', data: 'bad' }, { name: '七天_素材/角色/损坏.png', data: 'bad crc', badCrc: true }])
  const result = await importPreviewAssets([zip])
  assert.deepEqual(result.assets.map(a => [a.name, a.kind]), [['顾凌天_黑衣', 'character'], ['院落', 'scene']])
  assert.equal(await (await fetch(result.assets[0].image)).text(), 'png data')
  result.assets.forEach(asset => URL.revokeObjectURL(asset.image))
  assert.equal(result.skipped.length, 2)
  assert.equal(result.errors.length, 2)
  assert.match(result.errors.join('\n'), /路径无效/)
  assert.match(result.errors.join('\n'), /校验失败/)
})

test('素材 ZIP 的目录损坏时报告该文件，其他选中的图片仍可导入', async () => {
  const archive = makeZip([{ name: '松院/角色/小禾.png', data: 'image' }])
  const truncated = new File([archive.slice(0, -5)], '坏素材.zip')
  const result = await importPreviewAssets([truncated, file('松院/背景/庭院.png')])
  assert.match(result.errors.join('\n'), /坏素材\.zip.*(?:目录不存在|损坏)/)
  assert.deepEqual(result.assets.map(asset => asset.sourcePath), ['松院/背景/庭院.png'])
  result.assets.forEach(asset => URL.revokeObjectURL(asset.image))
})

test('collision names retain variant and distinguish same path and existing names', async () => {
  const { assets } = await importPreviewAssets([file('七天/角色/A/造型_一.png'), file('七天/角色/B/造型_一.png'), file('七天/角色/B/造型_一.png')])
  const named = resolvePreviewAssetNames(assets, ['造型_一'])
  assert.deepEqual(named.map(a => a.name), ['七天/角色/A/造型_一', '七天/角色/B/造型_一', '七天/角色/B/造型_一-2'])
  assert.ok(named.every(a => a.originalName === '造型_一'))
  assets.forEach(asset => URL.revokeObjectURL(asset.image))
})


test('at signs in filenames stay distinguishable from @ reference syntax', async () => {
  const { assets } = await importPreviewAssets([file('七天/角色/林@夜_造型.png')])
  assert.equal(assets[0].name, '林＠夜_造型')
  assert.equal(assets[0].originalName, '林@夜_造型')
  assert.equal(assets[0].sourcePath, '七天/角色/林@夜_造型.png')
  const qualified = resolvePreviewAssetNames([{ ...assets[0], sourcePath: '七天/角色@组/林@夜_造型.png' }], ['林＠夜_造型'])
  assert.equal(qualified[0].name, '七天/角色＠组/林＠夜_造型')
  assets.forEach(asset => URL.revokeObjectURL(asset.image))
})
