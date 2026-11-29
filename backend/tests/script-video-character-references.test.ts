import assert from 'node:assert/strict'
import test from 'node:test'
import { buildScriptVideoDelivery, getScriptVideoMaterialUse, sortScriptVideoReferenceAssets, type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard } from '../src/services/script-video-delivery'

const assets: ScriptVideoDeliveryAsset[] = [
  { id: 'lead', name: '顾凌天_青布长衫', kind: 'character', image: '/lead.png', voiceMode: 'model' },
  { id: 'guard', name: '赵峰_微服便装', kind: 'character', image: '/guard.png' },
  { id: 'spoken', name: '王禄', kind: 'character', image: '/spoken.png' },
]
const card: ScriptVideoDeliveryCard = {
  duration: 5,
  assetIds: ['lead', 'guard'],
  openingAssetIds: [],
  shots: [{ duration: 5, visualAssetIds: ['lead'], speakerAssetIds: ['lead'], dialogue: '顾凌天：“王禄，过来。”' }],
  prompt: [
    '前镜回顾：赵峰站在门外。',
    '人物：顾凌天_青布长衫在门内，赵峰守在门外。',
    '独立生成：顾凌天听赵峰回报。',
    '镜头 01（0–5秒）',
    '画面与动作：顾凌天抬眼。',
    '对白／音效：顾凌天：“王禄，过来。”',
  ].join('\n'),
}

test('回顾和说明里的每处人物引用都使用实际附件编号，台词不插引用也不额外配音', () => {
  for (const options of [
    { provider: 'jimeng', model: 'jimeng-seedance-2.5' },
    { provider: 'volcengine', model: 'doubao-seedance-2-5-260628' },
    { provider: 'volcengine', model: 'doubao-seedance-2-0-fast' },
    { provider: 'minimax', model: 'wf-minimax-h3' },
  ]) {
    const result = buildScriptVideoDelivery(card, assets, options)
    assert.deepEqual(new Set(result.images.map(asset => asset.id)), new Set(['lead', 'guard']))
    const index = result.imageBindings.find(binding => binding.assetId === 'guard')!.index
    const tag = options.provider === 'minimax' ? `<Picture ${index}>` : `@图片${index}`
    assert.ok(result.prompt.includes('前镜回顾：' + tag + '赵峰站在门外。'))
    assert.ok(result.prompt.includes('在门内，' + tag + '赵峰守在门外。'))
    assert.ok(result.prompt.includes('听' + tag + '赵峰回报。'))
    assert.ok(result.prompt.includes('王禄，过来。'))
    assert.doesNotMatch(result.prompt, /(?:@图片\d+|<Picture \d+>)王禄/u)
    assert.deepEqual(result.missingVoices, [])
    assert.deepEqual(result.voices, [])
    assert.deepEqual(new Set(getScriptVideoMaterialUse(card, assets, options).imageIds), new Set(['lead', 'guard']))
  }
})

test('旧自由提示词也提交回顾人物参考，且不把这些人物当成发声者', () => {
  const legacy = { ...card, shots: [], assetIds: ['guard'], prompt: '前镜回顾：赵峰已在门外。' }
  const result = buildScriptVideoDelivery(legacy, assets, { provider: 'volcengine', model: 'doubao-seedance-2-0-fast' })
  assert.deepEqual(result.images.map(asset => asset.id), ['guard'])
  assert.match(result.prompt, /前镜回顾：@图片1赵峰已在门外。/u)
  assert.deepEqual(result.missingVoices, [])
})

test('按素材类型和逐镜首次出现编号，旧稿与逐镜制作包都遵循相同顺序', () => {
  const catalog: ScriptVideoDeliveryAsset[] = [
    { id: 'key', name: '钥匙', kind: 'prop', image: '/key.png' },
    { id: 'lead', name: '顾凌天', kind: 'character', image: '/lead.png' },
    { id: 'court', name: '院落', kind: 'scene', image: '/court.png' },
    { id: 'bird', name: '鹦鹉', kind: 'creature', image: '/bird.png' },
    { id: 'guard', name: '赵峰', kind: 'character', image: '/guard.png' },
    { id: 'hall', name: '大堂', kind: 'scene', image: '/hall.png' },
    { id: 'cup', name: '铜杯', kind: 'prop', image: '/cup.png' },
    { id: 'dog', name: '黑狗', kind: 'creature', image: '/dog.png' },
    { id: 'merchant', name: '游商', kind: 'character', image: '/merchant.png' },
  ]
  const assetIds = catalog.map(asset => asset.id)
  const shots = [
    { duration: 5, action: '@赵峰把@铜杯递给@顾凌天，@黑狗趴在他们身后。',
      visualAssetIds: ['lead', 'guard', 'cup', 'dog'] },
    { duration: 5, action: '@黑狗冲进@院落，@鹦鹉跳上栏杆，@赵峰拾起@钥匙。',
      visualAssetIds: ['court', 'bird', 'dog', 'guard', 'key'] },
  ]
  const prompt = [
    '前镜回顾：@游商在摊位前驻足。',
    '人物：@顾凌天、@赵峰。',
    '场景一：@院落 | 镜头2',
    '场景二：3-01｜@大堂 | 镜头1',
    '镜头01（0–5秒）',
    '画面与动作：' + shots[0].action,
    '镜头02（5–10秒）',
    '画面与动作：' + shots[1].action,
  ].join('\n')
  const current = { assetIds, duration: 10, prompt, shots }
  const planned = { ...current, assetPlan: {
    cardId: 'c', assetIds, imageAssetIds: assetIds, speakerAssetIds: [], audioAssetIds: [], openingAssetIds: [], issues: [],
    shots: [
      { shotId: 'one', visualAssetIds: ['hall', 'guard', 'cup', 'lead', 'dog'], speakerAssetIds: [], audioAssetIds: [], bindings: [] },
      { shotId: 'two', visualAssetIds: ['dog', 'court', 'bird', 'guard', 'key'], speakerAssetIds: [], audioAssetIds: [], bindings: [] },
    ],
  } }
  const expected = ['hall', 'court', 'guard', 'lead', 'merchant', 'dog', 'bird', 'cup', 'key']
  for (const source of [current, planned]) {
    for (const options of [
      { provider: 'jimeng', model: 'jimeng-seedance-2.5', promptMode: 'reference-guide' as const },
      { provider: 'minimax', model: 'wf-minimax-h3', promptMode: 'reference-guide' as const },
    ]) {
      const use = getScriptVideoMaterialUse(source, catalog, options)
      const delivery = buildScriptVideoDelivery(source, catalog, options)
      assert.deepEqual(sortScriptVideoReferenceAssets(use.imageIds, catalog, use.appearanceOrder), expected)
      assert.deepEqual(delivery.images.map(asset => asset.id), expected)
      assert.deepEqual(delivery.imageBindings, expected.map((assetId, i) => ({ assetId, index: i + 1 })))
      const reference = options.provider === 'jimeng' ? '@图片' : '<Picture '
      const close = options.provider === 'jimeng' ? '' : '>'
      for (const [index, asset] of delivery.images.entries()) {
        assert.ok(delivery.prompt.includes(`${reference}${index + 1}${close} 是 ${asset.name} 的`))
      }
    }
  }
})

test('正式人物参考未绑定或缺图时不会静默漏传', () => {
  const explicit = { ...card, assetIds: ['lead'], prompt: card.prompt.replace('前镜回顾：赵峰', '前镜回顾：@赵峰_微服便装') }
  assert.throws(() => buildScriptVideoDelivery(explicit, assets), /赵峰_微服便装.*尚未绑定/u)
  assert.throws(() => buildScriptVideoDelivery(card, assets.map(asset => asset.id === 'guard' ? { ...asset, image: '' } : asset)), /赵峰_微服便装/u)
})

test('画外发声者也携带人物图，但仍保持画外声音语义', () => {
  const offscreen = {
    ...card,
    prompt: '镜头 01（0–5秒）\n画面与动作：顾凌天侧耳。\n对白／音效：赵峰（画外）：“门外有人。”',
    shots: [{ duration: 5, visualAssetIds: ['lead'], speakerAssetIds: ['guard'], dialogue: '赵峰（画外）：“门外有人。”' }],
  }
  const result = buildScriptVideoDelivery(offscreen, assets.map(asset => ({ ...asset, voiceMode: 'model' })),
    { provider: 'jimeng', model: 'jimeng-seedance-2.5' })
  assert.deepEqual(result.images.map(asset => asset.id), ['lead', 'guard'])
  assert.match(result.prompt, /赵峰_微服便装（画外声音来源，不安排出镜）/u)
  assert.match(result.prompt, /@图片2赵峰（画外）/u)
  assert.doesNotMatch(result.prompt, /赵峰[^\n]*保持对应参考图的造型/u)
  const inner = buildScriptVideoDelivery({ ...offscreen, prompt: offscreen.prompt.replace('（画外）', '（内心 OS）') },
    assets.map(asset => ({ ...asset, voiceMode: 'model' })), { provider: 'volcengine', model: 'doubao-seedance-2-5-260628' })
  assert.match(inner.prompt, /对白／音效：@图片2赵峰\(OS\) ：“门外有人。”/u)
  assert.doesNotMatch(inner.prompt, /声音：|角色闭口|嘴唇不动|不对口型/u)
})

test('回顾中的同名人物多造型需要明确选择，不能无提示漏传参考', () => {
  const catalog = [...assets, { ...assets[1], id: 'uniform', name: '赵峰_官服', image: '/uniform.png' }]
  const ambiguous = { ...card, assetIds: [...card.assetIds, 'uniform'] }
  assert.throws(() => buildScriptVideoDelivery(ambiguous, catalog), /赵峰.*多个匹配/u)
  const spokenOnly = { ...ambiguous,
    prompt: '镜头 01（0–5秒）\n画面与动作：顾凌天抬眼。\n对白／音效：顾凌天：“赵峰，过来。”' }
  assert.doesNotThrow(() => buildScriptVideoDelivery(spokenOnly, catalog))
})

test('逐镜正文否定旧素材时，交付不再安排角色出镜或附上道具和场景', () => {
  const catalog = [...assets,
    { id: 'sword', name: '佩剑', kind: 'prop', image: '/sword.png' },
    { id: 'garden', name: '内院', kind: 'scene', image: '/garden.png' },
  ]
  const selected = ['lead', 'guard', 'sword', 'garden']
  const action = '顾凌天_青布长衫抬眼，没有拍到赵峰_微服便装，寻找佩剑未果，尚未到达内院。'
  const stale = { ...card, assetIds: selected, prompt: '镜头 01（0–5秒）\n画面与动作：' + action,
    shots: [{ duration: 5, action, visualAssetIds: selected, speakerAssetIds: [] }] }
  for (const options of [{}, { promptMode: 'reference-guide' as const }]) {
    const result = buildScriptVideoDelivery(stale, catalog, options)
    assert.deepEqual(new Set(result.images.map(asset => asset.id)), new Set(['lead', 'guard']))
    assert.match(result.prompt, /赵峰_微服便装[^\n]*是否出镜以当前分镜为准/u)
  }
  const manual = buildScriptVideoDelivery({ ...stale, manualAssetIds: ['sword'] }, catalog)
  assert.ok(manual.images.some(asset => asset.id === 'sword'))
})
