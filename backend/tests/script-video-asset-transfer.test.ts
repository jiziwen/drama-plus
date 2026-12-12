import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assetOnlyPack, buildAssetTransfer, transferEpisodeLinks } from '../src/services/script-video-asset-transfer.js'
import { buildDramaPackDownloadResponse, buildDramaPackExport } from '../src/services/script-video-pack-export.js'
import { commitDramaPackImport, parseDramaPackUpload, previewDramaPackImport } from '../src/services/script-video-pack-import.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import type { ScriptVideoProject, ScriptVideoStore } from '../src/services/script-video-store.js'

function project(): ScriptVideoProject {
  return {
    title: '测试项目', settings: { stylePreset: { name: '保留画风' } },
    assets: [
      { id: 'variant', kind: 'character', name: '甲-换装', imagePrompt: '衣服', baseAssetId: 'hero', sourceEpisodes: [2] },
      { id: 'hero', kind: 'character', name: '甲', imagePrompt: '新的提示词', voiceDescription: { text: '新的声音' }, sourceEpisodes: [1] },
      { id: 'tree', kind: 'prop', name: '树', imagePrompt: '新树', sourceEpisodes: [1] },
    ],
    episodes: [1, 2].map(number => ({ number, id: 'e' + number, title: '测试', script: '本地正文',
      assetSourceDigest: episodeAssetSourceDigest('本地正文'), cards: [], tasks: [] })),
  } as unknown as ScriptVideoProject
}

test('资产数据包按集、按资产筛选并携带底图，不导出剧本、视频或画风', async () => {
  const src = project()
  const full = await buildDramaPackExport(src, { episodeIds: [] })
  assert.equal(full.pack.episodes.length, 0)
  for (const selection of [{ scope: 'episodes' as const, ids: ['e2'] }, { scope: 'assets' as const, ids: ['variant'] }]) {
    const { parts } = await buildAssetTransfer(src, selection)
    const zip = await buildDramaPackDownloadResponse(parts[0]!)
    const { pack } = await parseDramaPackUpload(Buffer.from(await zip.arrayBuffer()), 'assets.zip')
    assert.deepEqual(pack.assets.map(a => a.name), ['甲', '甲-换装'])
    assert.equal(pack.assets[1]?.baseAssetName, '甲')
    assert.deepEqual(pack.assets[1]?.episodeNumbers, [2])
    assert.deepEqual(pack.assets[0]?.episodeNumbers, selection.scope === 'assets' ? [1] : [])
    assert.equal(pack.project, undefined)
    assert.deepEqual(pack.episodes, [])
    assert.ok(!JSON.stringify(pack).includes('本地正文'))
  }
  await assert.rejects(buildAssetTransfer(src, { scope: 'episodes', ids: ['missing'] }), /已变更/)
})

test('完整制作包和资产包均可增量导入，保留已有分镜及任务，仅覆盖勾选项', async () => {
  for (const legacy of [true, false]) {
    const src = project()
    src.settings = {}
    const input = legacy ? await buildDramaPackExport(src) : (await buildAssetTransfer(src, { scope: 'all' })).parts[0]!
    const parsed = { pack: assetOnlyPack(input.pack), mediaFiles: new Map() }
    const dest = project()
    dest.episodes.pop()
    const ep = dest.episodes[0]!
    delete ep.assetSourceDigest
    ep.cards = [{ id: 'card', prompt: '线上分镜', videoUrl: '原视频' }] as any
    ep.tasks = [{ id: 'task' }] as any
    ep.allowedAssetIds = ['original']
    dest.assets.shift()
    Object.assign(dest.assets[0]!, { id: 'old', imagePrompt: '原提示词', voiceDescription: { text: '原声音' }, sourceEpisodes: [] })
    Object.assign(dest.assets[1]!, { imagePrompt: '原树', sourceEpisodes: [] })
    const before = structuredClone(dest)
    const store = { mutate: async (_id: string, fn: Function) => (await fn({ project: dest, jobs: [] })).result } as unknown as ScriptVideoStore
    assert.deepEqual(transferEpisodeLinks(dest, parsed.pack), { matched: [1], missing: [2] })
    const preview = previewDramaPackImport(dest, parsed)
    assert.equal(preview.assets.reuseCount, 2)
    const transfer = { overwriteIds: new Set<string>(), restoreLinks: true }
    const first = await commitDramaPackImport(store, 'id', parsed, { transfer })
    assert.equal(first.summary.createdAssets, 1)
    assert.equal(first.summary.linkedEpisodes, 1)
    assert.equal(dest.assets[0]!.imagePrompt, '原提示词')
    assert.equal(dest.assets[2]!.baseAssetId, 'old')
    assert.equal(ep.assetSourceDigest, episodeAssetSourceDigest(ep.script))
    assert.deepEqual(new Set(ep.allowedAssetIds), new Set(['original', 'old', 'tree']))
    transfer.overwriteIds.add('old')
    const second = await commitDramaPackImport(store, 'id', parsed, { transfer })
    assert.equal(second.summary.createdAssets, 0)
    assert.equal(dest.assets[0]!.imagePrompt, '新的提示词')
    assert.equal(dest.assets[0]!.voiceDescription.text, '新的声音')
    assert.equal(dest.assets[1]!.imagePrompt, '原树')
    assert.deepEqual(dest.settings, before.settings)
    assert.deepEqual(ep.cards, before.episodes[0]!.cards)
    assert.deepEqual(ep.tasks, before.episodes[0]!.tasks)
    assert.equal(dest.episodes.length, 1)
  }
})

test('分卷不丢资产，部分导入不误标整集完成', async () => {
  const src = project()
  const dest = project()
  delete dest.episodes[0]!.assetSourceDigest
  dest.assets = []
  const part = (await buildAssetTransfer(src, { scope: 'assets', ids: ['tree'] })).parts[0]!
  assert.deepEqual(part.pack.assetTransfer?.ready, [])
  const store = { mutate: async (_id: string, fn: Function) => (await fn({ project: dest, jobs: [] })).result } as unknown as ScriptVideoStore
  await commitDramaPackImport(store, 'id', { pack: part.pack, mediaFiles: new Map() },
    { transfer: { overwriteIds: new Set(), restoreLinks: true } })
  assert.equal(dest.episodes[0]!.assetSourceDigest, undefined)
  src.assets = Array.from({ length: 1001 }, (_, i) => ({ id: 'id'+i, kind: 'prop', name: '物件'+i, image: '' }))
  const { parts } = await buildAssetTransfer(src, { scope: 'all' })
  assert.deepEqual(parts.map(p => p.stats.assetCount), [1000, 1])
})
