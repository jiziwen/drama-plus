import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require(resolve('frontend/node_modules/@vue/compiler-sfc'))

const dialogPath = resolve('frontend/app/components/ScriptVideoAssetPrimaryReferenceDialog.vue')
const composablePath = resolve('frontend/app/composables/useAssetReferenceUpload.ts')
const helperPath = resolve('frontend/app/utils/scriptVideoPrimaryReferenceGenerate.ts')
const pagePath = resolve('frontend/app/pages/preview/script-to-video.vue')

test('ScriptVideoAssetPrimaryReferenceDialog.vue compiles cleanly, stays under 500 lines, and supports primary-image reference generation', () => {
  const source = readFileSync(dialogPath, 'utf8')
  const lineCount = source.split('\n').length
  assert.ok(lineCount <= 500, `Expected <= 500 lines, got ${lineCount}`)

  const { descriptor, errors } = parse(source, { filename: dialogPath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'primary-ref-dialog-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: dialogPath,
    id: 'primary-ref-dialog-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /主图垫图生成/)
  assert.match(source, /不新建子资产/)
  assert.match(source, /加入当前主图/)
  assert.match(source, /从项目资产选图/)
  assert.match(source, /@drop\.prevent="onDrop"/)
  assert.match(source, /@paste="onPaste"/)
  assert.match(source, /:teleport-to="menuHost \|\| dialog \|\| 'body'"/)
  assert.match(source, /assetId: targetAsset\.value\.id/)
  assert.match(source, /savePrompt: savePrompt\.value/)
  assert.match(source, /const isBlendModel = computed\(\(\) => selectedModelOption\.value\?\.model === 'mj_blend'\)/)
})

test('useAssetReferenceUpload.ts and scriptVideoPrimaryReferenceGenerate.ts enforce upload limits and prompt rollback', async () => {
  const composableSource = readFileSync(composablePath, 'utf8')
  assert.match(composableSource, /export const MAX_ASSET_REFERENCES = 4/)
  assert.match(composableSource, /uploadAPI\.image\(await prepareImageUpload\(file\)\)/)

  const helperSource = readFileSync(helperPath, 'utf8')
  assert.match(helperSource, /assetIds: \[asset\.id\]/)
  assert.match(helperSource, /asset\.imagePrompt = previousPrompt/)
  assert.match(helperSource, /if \(persistedPrompt\)/)
})

test('runPrimaryAssetReferenceGenerate syncs prompt on success and rolls back on failure', async () => {
  const { runPrimaryAssetReferenceGenerate } = await import('../app/utils/scriptVideoPrimaryReferenceGenerate.ts')

  const asset = { id: 'asset-main', name: '十七_黑衣_带血迹', kind: 'character', imagePrompt: '旧提示词' }
  const saves = []
  const requests = []
  const ok = await runPrimaryAssetReferenceGenerate({
    projectId: 'proj-1',
    asset,
    payload: {
      assetId: 'asset-main',
      referenceImages: ['/static/uploads/armor.png'],
      prompt: '玄黑轻甲暗卫劲装',
      savePrompt: true,
      configId: 3,
      model: 'gpt-image-1',
    },
    saveProjectNow: async (id) => { saves.push({ id, prompt: asset.imagePrompt }) },
    requestGenerate: async (body) => {
      requests.push(body)
      return { started: ['asset-main'] }
    },
  })
  assert.equal(ok.startedCount, 1)
  assert.equal(asset.imagePrompt, '玄黑轻甲暗卫劲装')
  assert.deepEqual(saves, [{ id: 'proj-1', prompt: '玄黑轻甲暗卫劲装' }])
  assert.deepEqual(requests, [{
    assetIds: ['asset-main'],
    referenceImages: ['/static/uploads/armor.png'],
    prompt: '玄黑轻甲暗卫劲装',
    configId: 3,
    model: 'gpt-image-1',
  }])

  // Rollback when generate request fails after persisting prompt
  const rollbackSaves = []
  await assert.rejects(
    () => runPrimaryAssetReferenceGenerate({
      projectId: 'proj-1',
      asset,
      payload: {
        assetId: 'asset-main',
        referenceImages: ['/static/uploads/armor.png'],
        prompt: '失败的新提示词',
        savePrompt: true,
      },
      saveProjectNow: async (id) => { rollbackSaves.push({ id, prompt: asset.imagePrompt }) },
      requestGenerate: async () => { throw new Error('模型繁忙') },
    }),
    /模型繁忙/,
  )
  assert.equal(asset.imagePrompt, '玄黑轻甲暗卫劲装')
  assert.deepEqual(rollbackSaves, [
    { id: 'proj-1', prompt: '失败的新提示词' },
    { id: 'proj-1', prompt: '玄黑轻甲暗卫劲装' },
  ])
})

test('script-to-video.vue exposes 主图垫图 action and mounts ScriptVideoAssetPrimaryReferenceDialog', () => {
  const source = readFileSync(pagePath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: pagePath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'script-to-video-primary-ref-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: pagePath,
    id: 'script-to-video-primary-ref-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /<ScriptVideoAssetPrimaryReferenceDialog[\s\S]*?@submit="submitAssetPrimaryReferenceImageGeneration"/)
  assert.match(source, /@click="openAssetPrimaryReferenceDialog\(asset, \$event\)"[\s\S]*?主图垫图/)
  assert.match(source, /runPrimaryAssetReferenceGenerate\(/)
})
