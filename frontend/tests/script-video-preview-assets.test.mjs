import test from 'node:test'
import assert from 'node:assert/strict'
import {
  importPreviewAssets,
  planPreviewAssetImport,
  resolvePreviewAssetNames,
} from '../app/utils/scriptVideoPreviewAssets.ts'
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

test('导入资产始终只取最后文件名并自动去重（含已有资产补图与批内去重）', async () => {
  const { assets } = await importPreviewAssets([
    file('天下第一要跑路-资产/角色/夏叶_探亲易容.png'),
    file('天下第一要跑路-资产/角色/方闲_白袍.png'),
    file('天下第一要跑路-资产/角色/方闲_白袍.png'),
    file('天下第一要跑路-资产/场景/客栈大堂.png'),
    file('天下第一要跑路-资产/场景/分镜目录/客栈大堂.png'),
  ])

  const plan = planPreviewAssetImport(assets, [
    { id: 'exist-1', name: '夏叶_探亲易容', kind: 'character', image: '/static/uploads/old.png' },
    { id: 'exist-2', name: '方闲_白袍', kind: 'character', image: '' },
  ])

  // 同名已有图 -> 去重跳过（绝不拼路径改名）
  assert.deepEqual(plan.duplicates.map(item => [item.asset.name, item.reason]), [
    ['夏叶_探亲易容', 'existing'],
    ['方闲_白袍', 'batch'],
    ['客栈大堂', 'batch'],
  ])
  // 同名无图 -> 复用已有资产补图
  assert.deepEqual(plan.fillExisting.map(item => [item.targetId, item.asset.name]), [
    ['exist-2', '方闲_白袍'],
  ])
  // 全新资产 -> 仅保留最后文件名，不含父目录路径
  assert.deepEqual(plan.create.map(item => item.name), ['客栈大堂'])
  assert.ok(!plan.create[0].name.includes('/'))

  // resolvePreviewAssetNames 同样不拼接路径并按已有名称去重
  const named = resolvePreviewAssetNames(assets, ['夏叶_探亲易容'])
  assert.deepEqual(named.map(a => a.name), ['方闲_白袍', '客栈大堂'])
  assets.forEach(asset => URL.revokeObjectURL(asset.image))
})

test('importPreviewAssets 在读取文件和解压 ZIP 时触发实时进度回调', async () => {
  const events = []
  const zip = makeZip([
    { name: '资产包/角色/燕庆.png', data: 'png1' },
    { name: '资产包/场景/茶楼.jpg', data: 'jpg2', method: 0 },
  ])
  const result = await importPreviewAssets([zip, file('资产包/道具/令牌.png')], {
    onProgress: event => events.push({ ...event }),
  })
  assert.equal(result.assets.length, 3)
  assert.ok(events.some(event => event.inArchive === true && event.foundImages >= 1))
  assert.equal(events.at(-1).processed, 2)
  assert.equal(events.at(-1).total, 2)
  assert.equal(events.at(-1).foundImages, 3)
  result.assets.forEach(asset => URL.revokeObjectURL(asset.image))
})

test('at signs in filenames stay distinguishable from @ reference syntax without adding parent path', async () => {
  const { assets } = await importPreviewAssets([file('七天/角色/林@夜_造型.png')])
  assert.equal(assets[0].name, '林＠夜_造型')
  assert.equal(assets[0].originalName, '林@夜_造型')
  assert.equal(assets[0].sourcePath, '七天/角色/林@夜_造型.png')
  assert.deepEqual(resolvePreviewAssetNames([{ ...assets[0], sourcePath: '七天/角色@组/林@夜_造型.png' }], ['林＠夜_造型']), [])
  assets.forEach(asset => URL.revokeObjectURL(asset.image))
})
