import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createScriptVideoAssetImages } from '../src/routes/script-video-asset-images.js'
import { scriptVideoAssetImagePrompt } from '../src/services/script-video-asset-image-prompt.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import type { generateImage } from '../src/services/generation.js'

const imageModel = { configId: 23, model: 'mj_imagine' }

test('生图批次在并发追加、结束和下一轮之间保持可恢复的成员', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: ['a', 'b', 'c', 'd'].map(name => ({ id: name, name, kind: 'prop', image: '', imagePrompt: name })), result: undefined }))
  let finished = false, counter = 0
  const { routes } = createScriptVideoAssetImages(store, {
    selectTextImageModel: () => imageModel,
    generateImage: async () => ++counter,
    readImageTask: (_owner, taskId) => taskId ? { id: taskId, status: finished ? (taskId === 1 ? 'completed' : 'failed') : 'processing',
      localPath: finished && taskId === 1 ? 'static/images/one.png' : null, error: null } : undefined,
    pollIntervalMs: 5, workers: 4,
  })
  const generate = (assetIds: string[]) => routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assetIds }),
  })
  await Promise.all([generate(['a']), generate(['b', 'c'])])
  let assets = (await store.summary(id)).assets
  const first = assets[0].imageBatchId
  assert.ok(first)
  assert.ok(assets.slice(0, 3).every(asset => asset.imageBatchId === first && asset.imageStatus === 'generating'))
  assert.deepEqual((await (await generate(['a'])).json()).data.started, [])
  assert.ok((await store.summary(id)).assets.slice(0, 3).every(asset => asset.imageBatchId === first))
  finished = true
  for (let attempt = 0; attempt < 100; attempt++) {
    assets = (await store.summary(id)).assets
    if (assets.slice(0, 3).every(asset => asset.imageStatus !== 'generating')) break
    await delay(5)
  }
  assert.deepEqual(assets.slice(0, 3).map(asset => asset.imageStatus).sort(), ['completed', 'failed', 'failed'])
  assert.ok(assets.slice(0, 3).every(asset => asset.imageBatchId === first))
  assert.deepEqual((await (await generate(['missing'])).json()).data.started, [])
  assert.ok((await store.summary(id)).assets.slice(0, 3).every(asset => asset.imageBatchId === first))
  finished = false
  await generate(['d'])
  assets = (await store.summary(id)).assets
  assert.ok(assets[3].imageBatchId && assets[3].imageBatchId !== first)
  assert.ok(assets.slice(0, 3).every(asset => !asset.imageBatchId))
  finished = true
  for (let attempt = 0; attempt < 100 && (await store.summary(id)).assets[3].imageStatus === 'generating'; attempt++) await delay(5)
}))

test('旧版运行任务补上批次标记并与新请求合并', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'old', name: '旧任务', kind: 'prop', image: '', imagePrompt: '旧', imageStatus: 'generating', imageRequestId: 'old' },
    { id: 'new', name: '新任务', kind: 'prop', image: '', imagePrompt: '新' },
  ], result: undefined }))
  const { routes, refresh } = createScriptVideoAssetImages(store, {
    selectTextImageModel: () => imageModel,
    generateImage: async () => 2,
    readImageTask: (_owner, taskId) => ({ id: taskId || 1, status: 'processing', localPath: null, error: null }),
    pollIntervalMs: 5, workers: 0,
  })
  assert.equal(await refresh(id), true)
  const batch = (await store.summary(id)).assets[0].imageBatchId
  assert.ok(batch)
  await routes.request(`/projects/${id}/assets/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assetIds: ['new'] }) })
  assert.equal((await store.summary(id)).assets[1].imageBatchId, batch)
}))

test('客户端不能覆盖批次标记，替换图片会清除原任务标记', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'a', name: '道具', kind: 'prop', image: '', imagePrompt: '道具', imageStatus: 'generating', imageRequestId: 'request', imageBatchId: 'batch' },
  ], result: undefined }))
  await store.applyChanges(id, { clientId: 'editor', sequence: 1, changes: [
    { target: 'asset', id: 'a', fields: { imageBatchId: 'fake', name: '新名称' } },
  ] })
  let [asset] = (await store.summary(id)).assets
  assert.equal(asset.imageBatchId, 'batch')
  assert.equal(asset.name, '新名称')
  await store.applyChanges(id, { clientId: 'editor', sequence: 2, changes: [
    { target: 'asset', id: 'a', fields: { image: '/static/uploads/replacement.png', imageBatchId: 'fake' } },
  ] })
  ;[asset] = (await store.summary(id)).assets
  assert.equal(asset.imageBatchId, undefined)
  assert.equal(asset.imageRequestId, undefined)
  assert.equal(asset.imageStatus, 'completed')
}))

test('旧版任务取回恢复为运行时加入已有批次', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'done', name: '已完成', kind: 'prop', image: '/static/images/done.png', imageStatus: 'completed', imageBatchId: 'current' },
    { id: 'old', name: '旧任务', kind: 'prop', image: '', imagePrompt: '旧', imageStatus: 'failed', imageRequestId: 'old', imageTaskId: 1 },
  ], result: undefined }))
  const { refresh } = createScriptVideoAssetImages(store, {
    readImageTask: () => ({ id: 1, status: 'processing', localPath: null, error: null }),
  })
  assert.equal(await refresh(id), true)
  assert.equal((await store.summary(id)).assets[1].imageStatus, 'generating')
  assert.equal(await refresh(id), false)
  const assets = (await store.summary(id)).assets
  assert.equal(assets[0].imageBatchId, 'current')
  assert.equal(assets[1].imageBatchId, 'current')
}))

async function fixture(run: (store: ScriptVideoStore, id: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'script-video-asset-images-'))
  const store = new ScriptVideoStore(directory)
  try {
    const { id } = await store.create('整剧资产')
    await run(store, id)
  } finally {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
}

test('image task metadata does not load episodes or change their revisions', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'prop', name: '道具', kind: 'prop', image: '', imagePrompt: '道具图' },
  ], result: undefined }))
  const before = await store.summary(id)
  const catalog = (store as any).catalog
  const all = catalog.allEpisodes
  // Exercise a warmed store as it is used by subsequent updates in a batch.
  catalog.allEpisodes = () => assert.fail('image task bookkeeping loaded all episodes')
  try {
    await store.mutateImageAssets(id, assets => ({
      assets: assets.map(asset => ({ ...asset, imageTaskId: 101, imageStatus: 'generating' })),
      result: undefined,
    }))
    const after = await store.summary(id)
    assert.equal(after.revision, before.revision + 1)
    assert.equal(after.assets[0].imageTaskId, 101)
    assert.deepEqual(after.episodes, before.episodes)
  } finally { catalog.allEpisodes = all }
}))

test('batch starts each project asset once and a failed redraw preserves the previous image', () => fixture(async (store, id) => {
  const oldImage = '/static/images/cloth-before.png'
  const clothPrompt = '擦桌布，纯白背景。素色柔软方布完整入镜。'
  const creaturePrompt = ' 灰狼，纯白背景，完整入镜。银灰长毛，尾尖一撮白毛。\n'
  const existingScene = '空庭院，庭门在画面右侧'
  const extractedScene = scriptVideoAssetImagePrompt('scene', '空堂，正中有一条通道。', '大堂')
  const characterPrompt = '苏荷，窄脸，深蓝色布衣。'
  const previousPrompt = [
    '角色设定参考图（正脸特写＋三视图）。左侧是正脸特写，完整展示头部和肩部。右侧按正面、90 度侧面、背面排列三张等高全身图，头顶和脚底对齐。',
    '四个视图是同一角色的同一套造型，面容、发型、体型、服装和配饰一致。面部表情中性，全身采用自然 A 字站姿。纯白背景，柔和均匀的光线。画面无文字、水印或其他人物。',
    '构图以以上布局为准，以下描述用于角色设定和画风。',
    characterPrompt,
  ].join('\n')
  const extractedPrompt = scriptVideoAssetImagePrompt('character', '苏荷，窄脸，灰色斗篷。')
  const previousCostume = '苏荷，长发编成辫子，身穿白色披风。'
  const previousCostumePrompt = [
    '角色设定参考图（正脸特写＋服装三视图＋细节特写）。横向 16:9，纯白背景，柔和均匀的棚拍光。画面分为左、中、右三栏。',
    '中栏约占 50%，从左到右并排展示同一角色的正面、90 度侧面、180 度背面。三幅都从头顶到脚底完整入镜，保留完整头部、发型、头饰、服装和鞋靴。',
    '构图采用上述布局，以下描述用于角色设定和画风。',
    previousCostume,
  ].join('\n')
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'court', kind: 'scene', name: '庭院', image: '', imagePrompt: existingScene },
    { id: 'cloth', kind: 'prop', name: '擦桌布', image: oldImage, imagePrompt: clothPrompt },
    { id: 'suhe', kind: 'character', name: '苏荷', image: '', imagePrompt: previousPrompt },
    { id: 'suhe-cloak', kind: 'character', name: '苏荷（斗篷）', image: '', imagePrompt: extractedPrompt },
    { id: 'hall', kind: 'scene', name: '大堂', image: '', imagePrompt: extractedScene },
    { id: 'suhe-white', kind: 'character', name: '苏荷（白色披风）', image: '', imagePrompt: previousCostumePrompt },
    { id: 'wolf', kind: 'creature', name: '灰狼', image: '', imagePrompt: creaturePrompt },
  ], result: undefined }))
  const calls: Parameters<typeof generateImage>[0][] = []
  let complete = false
  const { routes } = createScriptVideoAssetImages(store, {
    selectTextImageModel: selection => selection.configId === imageModel.configId ? imageModel : undefined,
    generateImage: async input => calls.push(input),
    readImageTask: (_owner, taskId) => {
      if (!taskId) return
      if (!complete) return { id: taskId, status: 'processing', localPath: null, error: null }
      if (taskId === 1) return { id: taskId, status: 'completed', localPath: 'static/images/court-after.png', error: null }
      return { id: taskId, status: 'failed', localPath: null, error: '服务暂时不可用' }
    },
    pollIntervalMs: 5,
    workers: 1,
  })
  const generate = () => routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    body: JSON.stringify({ ...imageModel, assetIds: ['court', 'cloth', 'court', 'suhe', 'suhe-cloak', 'hall', 'suhe-white', 'wolf'] }),
    headers: { 'Content-Type': 'application/json' },
  })

  assert.deepEqual((await (await generate()).json()).data.started, ['court', 'cloth', 'suhe', 'suhe-cloak', 'hall', 'suhe-white', 'wolf'])
  assert.deepEqual((await (await generate()).json()).data.started, [])
  const pending = (await store.summary(id)).assets
  assert.ok(pending.every(asset => asset.imageStatus === 'generating'))
  assert.equal(pending[1].image, oldImage)
  assert.equal(calls.length, 1)
  complete = true
  for (let attempt = 0; attempt < 100; attempt++) {
    const assets = (await store.summary(id)).assets
    if (assets.every(asset => asset.imageStatus !== 'generating')) break
    await delay(5)
  }
  const assets = (await store.summary(id)).assets
  const [sceneRequest, propRequest, characterRequest] = calls
  assert.deepEqual([sceneRequest.configId, sceneRequest.model, sceneRequest.galleryAspect], [23, 'mj_imagine', '16:9'])
  assert.deepEqual([propRequest.configId, propRequest.model, propRequest.galleryAspect], [23, 'mj_imagine', '1:1'])
  const savedPrompts = [existingScene, clothPrompt, previousPrompt, extractedPrompt, extractedScene, previousCostumePrompt, creaturePrompt]
  assert.deepEqual(calls.map(call => call.prompt), savedPrompts)
  assert.deepEqual(assets.map(asset => asset.imagePrompt), savedPrompts)
  assert.equal(assets[0].image, '/static/images/court-after.png')
  assert.equal(assets[0].imageStatus, 'completed')
  assert.equal(assets[1].image, oldImage)
  assert.equal(assets[1].imageStatus, 'failed')
  assert.equal(assets[1].imageError, '服务暂时不可用')
  assert.equal(characterRequest.galleryAspect, '16:9')
  assert.equal(calls[6].galleryAspect, '16:9')
}))

test('refresh attaches the matching task after restart and releases an interrupted submission', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'recover', kind: 'character', name: '苏荷', image: '', imagePrompt: '苏荷正面造型', imageStatus: 'generating', imageRequestId: 'attached-after-crash' },
    { id: 'lost', kind: 'prop', name: '徽章', image: '/static/images/badge-before.png', imagePrompt: '金属徽章', imageStatus: 'generating', imageRequestId: 'interrupted' },
  ], result: undefined }))
  const { refresh } = createScriptVideoAssetImages(store, {
    readImageTask: owner => {
      assert.equal(owner.projectId, id)
      if (owner.assetId === 'recover' && owner.requestId === 'attached-after-crash') {
        return { id: 18, status: 'completed', localPath: 'static/images/cast.png', error: null }
      }
    },
  })
  assert.equal(await refresh(id), true)
  assert.equal(await refresh(id), false)
  const assets = (await store.summary(id)).assets
  assert.equal(assets[0].imageTaskId, 18)
  assert.equal(assets[0].imageStatus, 'completed')
  assert.equal(assets[0].image, '/static/images/cast.png')
  assert.equal(assets[1].imageStatus, 'failed')
  assert.equal(assets[1].image, '/static/images/badge-before.png')
}))

test('an already generated project image can be downloaded again and attached to its original asset', () => fixture(async (store, id) => {
  const oldImage = '/static/uploads/previous.png'
  const error = '图片已生成，暂未保存到资产。'
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'street', kind: 'scene', name: '朱雀大街', image: oldImage, imagePrompt: '青石街道',
      imageStatus: 'failed', imageError: error, imageTaskId: 31, imageRequestId: 'street-request' },
    { id: 'unrelated', kind: 'scene', name: '其他场景', image: oldImage, imagePrompt: '宅院',
      imageStatus: 'failed', imageTaskId: 31, imageRequestId: 'other-request' },
  ], result: undefined }))
  let task = { id: 31, status: 'delivery_pending', localPath: null as string | null, error: error as string | null }
  const recoveries: number[] = []
  const { routes, refresh } = createScriptVideoAssetImages(store, {
    readImageTask: (owner, taskId) => owner.assetId === 'street' && owner.requestId === 'street-request' && taskId === 31 ? task : undefined,
    generateImage: async () => assert.fail('recover must not submit a new generation'),
    async recoverImageTask(taskId) {
      recoveries.push(taskId)
      task = { ...task, status: 'processing', error: null }
    },
  })
  assert.equal(await refresh(id), true)
  const [pending] = (await store.summary(id)).assets
  assert.equal(pending.imageStatus, 'delivery_pending')
  assert.equal(pending.imageError, error)
  assert.equal(pending.image, oldImage)
  assert.equal(await refresh(id), false)

  const recover = (assetId: string) => routes.request(`/projects/${id}/assets/${assetId}/recover-image`, { method: 'POST' })
  assert.equal((await recover('unrelated')).status, 400)
  assert.equal((await recover('street')).status, 200)
  assert.equal((await recover('street')).status, 200)
  assert.deepEqual(recoveries, [31])
  assert.equal((await store.summary(id)).assets[0].imageStatus, 'generating')

  task = { ...task, status: 'completed', localPath: 'static/images/street.png' }
  assert.equal(await refresh(id), true)
  const [restored, unrelated] = (await store.summary(id)).assets
  assert.equal(restored.imageStatus, 'completed')
  assert.equal(restored.image, '/static/images/street.png')
  assert.equal(restored.imageError, undefined)
  assert.equal(unrelated.image, oldImage)
  assert.equal(await refresh(id), false)
}))

test('canceling asset image generation resets queued and active items cleanly and invokes cancelImageTask', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'active-with-image', kind: 'character', name: '林墨', image: '/static/images/old.png', imagePrompt: '正面定妆照', imageStatus: 'completed' },
    { id: 'queued-empty', kind: 'prop', name: '玉佩', image: '', imagePrompt: '古玉佩', imageStatus: 'pending' },
  ], result: undefined }))
  const dispatched: string[] = []
  const canceledTaskIds: number[] = []
  let nextTaskId = 100
  const { routes } = createScriptVideoAssetImages(store, {
    selectTextImageModel: () => imageModel,
    async generateImage(params) {
      dispatched.push(params.scriptVideoAsset!.assetId)
      return ++nextTaskId
    },
    readImageTask: (_owner, taskId) => ({ id: taskId!, status: 'processing', localPath: null, error: null }),
    cancelImageTask: taskId => { canceledTaskIds.push(taskId); return true },
    pollIntervalMs: 50,
    workers: 1,
  })
  const startRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...imageModel, assetIds: ['active-with-image', 'queued-empty'] }),
  })
  assert.equal(startRes.status, 200)
  for (let i = 0; i < 40; i++) {
    const a = (await store.summary(id)).assets[0]
    if (a.imageTaskId === 101) break
    await delay(5)
  }
  assert.deepEqual(dispatched, ['active-with-image'])

  // Cancel all generating assets (both active and still-queued)
  const cancelRes = await routes.request(`/projects/${id}/assets/generate/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(cancelRes.status, 200)
  const cancelBody = (await cancelRes.json()) as { data: { canceled: string[] } }
  assert.deepEqual(cancelBody.data.canceled.sort(), ['active-with-image', 'queued-empty'])
  assert.deepEqual(canceledTaskIds, [101])
  await delay(20)
  // Queued item must never be dispatched after cancel
  assert.deepEqual(dispatched, ['active-with-image'])
  const after = (await store.summary(id)).assets
  assert.equal(after[0].imageStatus, 'completed')
  assert.equal(after[0].image, '/static/images/old.png')
  assert.equal(after[0].imageTaskId, undefined)
  assert.equal(after[1].imageStatus, 'pending')
  assert.equal(after[1].imageTaskId, undefined)
}))

test('垫图生成路由支持参考图列表、自定义提示词与模型列表查询，且不覆盖原资产提示词', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'hero', kind: 'character', name: '黑山老妖', image: '/static/images/hero-old.png', imagePrompt: '原始角色完整提示词' },
    { id: 'imported', kind: 'prop', name: '古剑', image: '/static/uploads/sword.png' },
  ], result: undefined }))
  const calls: Parameters<typeof generateImage>[0][] = []
  let finished = false
  let counter = 200
  const refModel = { configId: 5, model: 'gpt-image-2.6-flare' }
  const { routes } = createScriptVideoAssetImages(store, {
    listImageModels: mode => mode === 'reference'
      ? [{ kind: 'image', configId: 5, model: 'gpt-image-2.6-flare', configName: 'AICost' }]
      : [{ kind: 'image', configId: 1, model: 'text-only', configName: 'Text' }],
    selectReferenceImageModel: (selection, count) => {
      if (selection.model === 'mj_blend') return { configId: 12, model: 'mj_blend' }
      if (count >= 1) return refModel
      return undefined
    },
    validateReferenceModel: async (selection, count) => {
      if (selection.model === 'mj_blend') {
        if (count !== 2) throw new Error('Midjourney 图片融合需要两张参考图，纯提示词绘图请选择 mj_imagine')
        return { isBlend: true }
      }
      return { isBlend: false }
    },
    async generateImage(params) {
      calls.push(params)
      return ++counter
    },
    readImageTask: (_owner, taskId) => ({
      id: taskId || 201,
      status: finished ? 'completed' : 'processing',
      localPath: finished ? 'static/images/hero-ref-new.png' : null,
      error: null,
    }),
    pollIntervalMs: 5,
    workers: 2,
  })

  // 1) GET /asset-image-models?mode=reference
  const refModelsRes = await routes.request('/asset-image-models?mode=reference')
  assert.equal(refModelsRes.status, 200)
  const refModelsBody = (await refModelsRes.json()) as { data: Array<{ model: string }> }
  assert.deepEqual(refModelsBody.data.map(item => item.model), ['gpt-image-2.6-flare'])

  const badModeRes = await routes.request('/asset-image-models?mode=invalid')
  assert.equal(badModeRes.status, 400)

  // 2) Reject invalid reference path, empty prompt (non-blend), and mj_blend with 1 image
  const badPathRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetIds: ['hero'], referenceImages: ['/static/../secret.png'], prompt: '改造型' }),
  })
  assert.equal(badPathRes.status, 400)

  const emptyPromptRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetIds: ['imported'], referenceImages: ['/static/uploads/sword.png'], prompt: '   ' }),
  })
  assert.equal(emptyPromptRes.status, 400)

  const badBlendRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetIds: ['hero'], referenceImages: ['/static/images/hero-old.png'], model: 'mj_blend', configId: 12 }),
  })
  assert.equal(badBlendRes.status, 400)

  // 3) Valid reference generation on asset WITH existing image + custom edit prompt
  const startRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetIds: ['hero'],
      referenceImages: ['/static/images/hero-old.png', '/static/uploads/style-ref.png'],
      prompt: '保持角色脸型不变，换为雪夜战甲',
      ...refModel,
    }),
  })
  assert.equal(startRes.status, 200)
  assert.deepEqual(((await startRes.json()) as { data: { started: string[] } }).data.started, ['hero'])

  // 4) Valid reference generation on imported asset WITHOUT stored imagePrompt (uses override prompt)
  const importedRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetIds: ['imported'],
      referenceImages: ['/static/uploads/sword.png'],
      prompt: '古剑缠绕青色雷光，纯白底单品展示',
    }),
  })
  assert.equal(importedRes.status, 200)
  assert.deepEqual(((await importedRes.json()) as { data: { started: string[] } }).data.started, ['imported'])

  for (let i = 0; i < 40 && calls.length < 2; i++) await delay(5)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0]!.referenceImages, ['/static/images/hero-old.png', '/static/uploads/style-ref.png'])
  assert.equal(calls[0]!.prompt, '保持角色脸型不变，换为雪夜战甲')
  assert.equal(calls[0]!.galleryAspect, '16:9')
  assert.deepEqual(calls[1]!.referenceImages, ['/static/uploads/sword.png'])
  assert.equal(calls[1]!.prompt, '古剑缠绕青色雷光，纯白底单品展示')
  assert.equal(calls[1]!.galleryAspect, '1:1')

  // Complete tasks and verify image updated while original stored imagePrompt remains untouched
  finished = true
  for (let i = 0; i < 60; i++) {
    const current = (await store.summary(id)).assets
    if (current.every(asset => asset.imageStatus === 'completed')) break
    await delay(5)
  }
  const doneAssets = (await store.summary(id)).assets
  assert.equal(doneAssets[0]!.image, '/static/images/hero-ref-new.png')
  assert.equal(doneAssets[0]!.imagePrompt, '原始角色完整提示词')
  assert.equal(doneAssets[1]!.image, '/static/images/hero-ref-new.png')
  assert.equal(doneAssets[1]!.imagePrompt, undefined)

  // 5) mj_blend with 2 references allows empty prompt
  finished = false
  const blendRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetIds: ['hero'],
      referenceImages: ['/static/images/hero-ref-new.png', '/static/uploads/sword.png'],
      prompt: '',
      model: 'mj_blend',
      configId: 12,
    }),
  })
  assert.equal(blendRes.status, 200)
  for (let i = 0; i < 40 && calls.length < 3; i++) await delay(5)
  assert.equal(calls[2]!.model, 'mj_blend')
  assert.equal(calls[2]!.prompt, '')
  assert.deepEqual(calls[2]!.referenceImages, ['/static/images/hero-ref-new.png', '/static/uploads/sword.png'])
  finished = true
  for (let i = 0; i < 60 && (await store.summary(id)).assets[0]!.imageStatus === 'generating'; i++) await delay(5)
}))

test('资产关联底图 baseAssetId：生图自动使用底图作为参考图、校验无图底图与批量混排', () => fixture(async (store, id) => {
  await store.mutateAssets(id, () => ({ assets: [
    { id: 'parent', kind: 'character', name: '楚逸', image: '/static/images/chuyi-parent.png', imagePrompt: '皇帝龙袍' },
    { id: 'child', kind: 'character', name: '楚逸-10', image: '', imagePrompt: '侍卫皂衣', baseAssetId: 'parent' },
    { id: 'empty-base', kind: 'scene', name: '空场景', image: '', imagePrompt: '雨夜客栈' },
    { id: 'waiting-child', kind: 'prop', name: '青铜灯', image: '', imagePrompt: '古灯', baseAssetId: 'empty-base' },
    { id: 'plain', kind: 'prop', name: '玉佩', image: '', imagePrompt: '白玉佩' },
  ], result: undefined }))

  // Reject self-reference on applyChanges
  await assert.rejects(
    () => store.applyChanges(id, { clientId: 'editor', sequence: 1, changes: [
      { target: 'asset', id: 'plain', fields: { baseAssetId: 'plain' } },
    ] }),
    /资产关联底图无效/,
  )

  // Allow linking any non-audio asset via applyChanges
  await store.applyChanges(id, { clientId: 'editor', sequence: 2, changes: [
    { target: 'asset', id: 'plain', fields: { baseAssetId: 'parent' } },
  ] })
  assert.equal((await store.summary(id)).assets.find(a => a.id === 'plain')?.baseAssetId, 'parent')

  // Unset baseAssetId back to plain text generation
  await store.applyChanges(id, { clientId: 'editor', sequence: 3, changes: [
    { target: 'asset', id: 'plain', unset: ['baseAssetId'] },
  ] })
  assert.equal((await store.summary(id)).assets.find(a => a.id === 'plain')?.baseAssetId, undefined)

  const calls: Parameters<typeof generateImage>[0][] = []
  let finished = false
  let counter = 300
  const textModel = { configId: 1, model: 'text-only' }
  const refModel = { configId: 5, model: 'gemini-image' }
  const { routes } = createScriptVideoAssetImages(store, {
    selectTextImageModel: () => textModel,
    selectReferenceImageModel: (_selection, count) => count === 1 ? refModel : undefined,
    validateReferenceModel: async () => ({ isBlend: false }),
    async generateImage(params) {
      calls.push(params)
      return ++counter
    },
    readImageTask: (_owner, taskId) => ({
      id: taskId || 301,
      status: finished ? 'completed' : 'processing',
      localPath: finished ? 'static/images/generated-from-base.png' : null,
      error: null,
    }),
    pollIntervalMs: 5,
    workers: 3,
  })

  // 1) Single asset whose linked base asset has no image -> 400
  const missingRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetIds: ['waiting-child'] }),
  })
  assert.equal(missingRes.status, 400)

  // 2) Mixed batch: plain (text) + child (baseAssetId -> parent image) + waiting-child (skippedMissingBase)
  const batchRes = await routes.request(`/projects/${id}/assets/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assetIds: ['plain', 'child', 'waiting-child'] }),
  })
  assert.equal(batchRes.status, 200)
  const batchBody = (await batchRes.json()) as { data: { started: string[]; skippedMissingBase?: string[] } }
  assert.deepEqual(batchBody.data.started.sort(), ['child', 'plain'])
  assert.deepEqual(batchBody.data.skippedMissingBase, ['waiting-child'])

  for (let i = 0; i < 40 && calls.length < 2; i++) await delay(5)
  assert.equal(calls.length, 2)
  const childCall = calls.find(call => call.scriptVideoAsset?.assetId === 'child')!
  const plainCall = calls.find(call => call.scriptVideoAsset?.assetId === 'plain')!
  assert.equal(childCall.model, 'gemini-image')
  assert.deepEqual(childCall.referenceImages, ['/static/images/chuyi-parent.png'])
  assert.equal(childCall.prompt, '侍卫皂衣')
  assert.equal(plainCall.model, 'text-only')
  assert.equal(plainCall.referenceImages, undefined)

  finished = true
  for (let i = 0; i < 60; i++) {
    const current = (await store.summary(id)).assets
    if (current.every(asset => asset.imageStatus !== 'generating')) break
    await delay(5)
  }
}))
