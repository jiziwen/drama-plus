import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assetModelOptions, assetModelKey, assetModelPatch, resolveAssetModel, assetReferences } from '../app/composables/useAssetGeneration.ts'

const configs = [
  { id: 1, is_active: true, provider: 'comfyui', model: ['wf-image', 'wf-z-image', 'wf-qwen-image'] },
  { id: 2, is_active: true, provider: 'openai', model: ['gpt-image-2', 'dall-e-3'] },
  { id: 3, is_active: true, provider: 'openai', model: ['gpt-image-2'] },
  { id: 4, is_active: false, provider: 'openai', model: ['disabled'] },
  { id: 5, is_active: true, provider: 'volcengine', model: ['seedream'] },
]
test('mode filters unsupported workflows and providers before submission', () => {
  assert.deepEqual(assetModelOptions(configs, 'reference').map(o => o.key), ['1/wf-image', '1/wf-qwen-image', '2/gpt-image-2', '3/gpt-image-2'])
  assert.equal(assetModelOptions(configs, 'text').some(o => o.model === 'wf-qwen-image'), false)
  assert.deepEqual(assetModelOptions(configs, 'text', true).map(o => o.key), ['1/wf-image', '2/gpt-image-2', '3/gpt-image-2'])
})
test('画布图片模型按账号区分，保留平台名称，只在有参考图时提供编辑模型', () => {
  const canvas = [
    { id: 7, is_active: true, provider: 'jimeng-image', model: ['v1'], image_model_labels: { v1: '即梦 ImageMax' } },
    { id: 8, is_active: true, provider: 'libtv-image', model: ['v1', 'qwen-edit'] },
  ]
  assert.deepEqual(assetModelOptions(canvas).map(o => o.key), ['7/v1', '8/v1'])
  assert.equal(assetModelOptions(canvas)[0].label, '即梦 ImageMax')
  assert.deepEqual(assetModelOptions(canvas, 'reference').map(o => o.key), ['7/v1', '8/v1', '8/qwen-edit'])
})
test('eligible image menus put the exact global model before another config or a service’s first model', () => {
  const mixed = configs.map(config => config.id === 2 ? { ...config, global_default_model: 'dall-e-3' } : config)
  assert.equal(assetModelOptions(mixed)[0].key, '2/dall-e-3')
  assert.equal(assetModelOptions(mixed, 'reference')[0].key, '1/wf-image')
})
test('Midjourney fusion appears only in reference mode for both new and existing services', () => {
  const models = ['mj_imagine', 'mj_blend']
  const midjourney = [
    { id: 8, is_active: true, provider: 'midjourney', model: models },
    { id: 9, is_active: true, provider: 'openai', base_url: 'https://api.hllapi.vip/v1', model: models },
  ]
  assert.deepEqual(assetModelOptions(midjourney, 'text', true).map(option => option.key), ['8/mj_imagine', '9/mj_imagine'])
  assert.deepEqual(assetModelOptions(midjourney, 'reference').filter(option => option.blend).map(option => option.key), ['8/mj_blend', '9/mj_blend'])
})
test('302.AI GPT Image is available for reference image generation', () => {
  const config = { id: 10, is_active: true, provider: '302ai', model: ['gpt-image-2'] }
  assert.deepEqual(assetModelOptions([config], 'reference').map(option => option.key), ['10/gpt-image-2'])
})
test('custom workflows must have an enabled reference input', () => {
  const custom = { id: 7, is_active: true, provider: 'comfyui', model: ['custom'], comfyui: { workflow: {}, referenceNode: '1', referencePrefix: 'image', maxReferences: 0 } }
  assert.equal(assetModelOptions([custom], 'reference').length, 0)
  custom.comfyui.maxReferences = 4
  assert.equal(assetModelOptions([custom], 'reference').length, 1)
})
test('same model from separate service configs retains exact owner', () => {
  const options = assetModelOptions(configs)
  assert.deepEqual(assetModelPatch('3/gpt-image-2', 'text', options), { image_model: 'gpt-image-2', image_config_id: 3 })
  assert.deepEqual(resolveAssetModel({ imageModel: 'gpt-image-2', imageConfigId: 3 }, 'text', options, '1/wf-image'), { model: 'gpt-image-2', configId: 3 })
  assert.throws(() => resolveAssetModel({}, 'text', options, 'openai/gpt-image-2'), /重新选择/)
})
test('text and reference overrides are independent and clearing restores inheritance', () => {
  const item = { image_model: 'wf-z-image', image_config_id: 1, reference_model: 'gpt-image-2', reference_config_id: 2 }
  const refOptions = assetModelOptions(configs, 'reference')
  assert.equal(assetModelKey(item, 'reference'), '2/gpt-image-2')
  Object.assign(item, assetModelPatch('', 'reference', refOptions))
  assert.equal(assetModelKey(item, 'reference'), '')
  assert.equal(assetModelKey(item, 'text'), '1/wf-z-image')
  assert.deepEqual(resolveAssetModel(item, 'reference', refOptions, 'comfyui:1/wf-image'), { model: 'wf-image', configId: 1 })
})
test('invalid stored override never silently falls back to another provider', () => {
  assert.throws(() => resolveAssetModel({ referenceModel: 'wf-z-image', referenceConfigId: 1 }, 'reference', assetModelOptions(configs, 'reference'), '2/gpt-image-2'), /重新选择/)
  assert.equal(assetModelKey({ imageModel: 'removed', imageConfigId: 99 }, 'text'), '99/removed')
})
test('explicit clearing supersedes a prior camelCase API value', () => {
  const item = { imageModel: 'gpt-image-2', imageConfigId: 2, image_model: null, image_config_id: null }
  assert.equal(assetModelKey(item, 'text'), '')
  assert.deepEqual(resolveAssetModel(item, 'text', assetModelOptions(configs), '1/wf-image'), { model: 'wf-image', configId: 1 })
})
test('reference parsing preserves main-first order for API and JSON database forms', () => {
  assert.deepEqual(assetReferences({ reference_images: '["static/main.png","static/secondary.png"]' }), ['static/main.png', 'static/secondary.png'])
  assert.deepEqual(assetReferences({ referenceImages: ['static/other.png', 'static/main.png'] }), ['static/other.png', 'static/main.png'])
  assert.deepEqual(assetReferences({ referenceImages: 'invalid' }), [])
})
