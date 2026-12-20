import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildScriptVideoDelivery,
  getScriptVideoMaterialUse,
  getScriptVideoVoiceInputs,
  recoverManualAssetReferences,
  repeatedScriptVideoImageMentions,
  type ScriptVideoDeliveryAsset,
  type ScriptVideoDeliveryCard,
} from '../src/services/script-video-delivery.js'

const assets: ScriptVideoDeliveryAsset[] = [
  { id: 'scene-night', name: '郊外·雷劫荒地-夜', kind: 'scene', image: '/static/uploads/night.jpg' },
  {
    id: 'fang',
    name: '方闲_白袍造型',
    kind: 'character',
    image: '/static/uploads/fang.jpg',
    voiceAudio: { url: '/static/uploads/fang.mp3', name: '方闲.mp3' },
  },
  {
    id: 'xia-grass',
    name: '夏叶_草形本体',
    kind: 'character',
    image: '/static/uploads/xia-grass.jpg',
    voiceAudio: { url: '/static/uploads/xia.mp3', name: '夏叶.mp3' },
  },
  {
    id: 'xia-human',
    name: '夏叶-化形后轻伤',
    kind: 'character',
    image: '/static/uploads/xia-human.jpg',
    voiceAudio: { url: '/static/uploads/xia.mp3', name: '夏叶.mp3' },
  },
  { id: 'stone', name: '巨石', kind: 'prop', image: '/static/uploads/stone.jpg' },
  { id: 'hilt', name: '半截剑柄', kind: 'prop', image: '/static/uploads/hilt.jpg' },
  { id: 'white-sword', name: '长剑-雪白裂纹重组', kind: 'prop', image: '/static/uploads/white-sword.jpg' },
  { id: 'unrelated-sword', name: '长剑', kind: 'prop', image: '/static/uploads/other-sword.jpg' },
]

const options = { provider: 'jimeng', model: 'jimeng-seedance-2.5' }

test('手写分镜未在前端标注时，清单、正文和两种生成方式使用同一组项目资产', () => {
  const catalog: ScriptVideoDeliveryAsset[] = [
    { id: 'camp', name: '窝棚区·外景·日', kind: 'scene', image: '/camp.jpg' },
    { id: 'clothes', name: '阿青_旧衣', kind: 'character', image: '/clothes.jpg' },
    { id: 'coat', name: '阿青_棉袍', kind: 'character', image: '/coat.jpg' },
    { id: 'group', name: '饥民（群众）', kind: 'character', isCrowd: true, image: '/group.jpg' },
    { id: 'stake', name: '断裂尖木桩', kind: 'prop', image: '/stake.jpg' },
    { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/cake.jpg' },
    { id: 'puppy', name: '黄犬', kind: 'creature', image: '/puppy.jpg' },
    { id: 'sound', name: '寒风实录', kind: 'audio', image: '', voiceAudio: { url: '/wind.mp3', name: '风声' } },
  ]
  const prompt = [
    '场景：窝棚区·外景·日（地上散落半截@断裂尖木桩）',
    '人物：阿青_旧衣、饥民',
    '道具：断裂尖木桩、半块黑糠饼、远处云州高大城门',
    '生物：黄犬',
    '音频：寒风实录',
    '【复合运镜】：飞快摸出那半块黑糠饼。',
    '【锚定特效与碰撞】：半块黑糠饼砸落积雪。',
    '【台词】：「半块黑糠饼。」',
  ].join('\r\n')
  const source = { manuallyAdded: true as const, assetIds: ['coat'], duration: 5, shots: [], prompt }
  const expected = ['camp', 'clothes', 'group', 'stake', 'cake', 'puppy'].sort()
  for (const card of [source, { ...source, prompt: '', finalPromptEdit: { bodyOnly: true as const, text: prompt,
    references: [{ key: 'image:stake', name: '断裂尖木桩', tag: '@断裂尖木桩', named: true as const }] } }]) {
    for (const promptMode of ['inline', 'reference-guide'] as const) {
      const opts = { promptMode, episodeAssetIds: ['coat'] }
      const result = buildScriptVideoDelivery(card, catalog, opts)
      assert.deepEqual(result.images.map(item => item.id).sort(), expected)
      assert.deepEqual(result.voices.map(item => item.asset.id), ['sound'])
      assert.deepEqual(getScriptVideoMaterialUse(card, catalog, opts).imageIds.sort(), expected)
      assert.equal(result.editableBody.match(/@半块黑糠饼/gu)?.length, 3)
      assert.ok(result.editableBody.includes('「半块黑糠饼。」'))
      assert.equal((card.finalPromptEdit?.text ?? card.prompt), prompt)
    }
  }
  const restored = recoverManualAssetReferences(source, catalog)!
  assert.equal(recoverManualAssetReferences({ ...source, prompt: restored }, catalog), undefined)
  assert.equal(repeatedScriptVideoImageMentions(prompt, source, catalog, {}, true).filter(m => m.id === 'cake').length, 3)
})

test('手贴分镜明确框出的完整转场场景和紧跟其后的造型都参与匹配，不把普通承下说明当成清单', () => {
  const catalog: ScriptVideoDeliveryAsset[] = [
    { id: 'gate', name: '城门募兵处·外景·日', kind: 'scene', image: '/gate.jpg' },
    { id: 'base', name: '校尉', kind: 'character', image: '/base.jpg' },
    { id: 'official', name: '校尉_铁甲', kind: 'character', image: '/official.jpg' },
    { id: 'city', name: '高大城门', kind: 'prop', image: '/city.jpg' },
  ]
  const card = { manuallyAdded: true as const, assetIds: [], duration: 5, shots: [],
    prompt: '→承下：镜头推向高大城门，直接切入【城门募兵处·外景·日】校尉_铁甲跨出城门。' }
  assert.equal(recoverManualAssetReferences(card, catalog), '→承下：镜头推向高大城门，直接切入【@城门募兵处·外景·日】@校尉_铁甲跨出城门。')
  assert.deepEqual(buildScriptVideoDelivery(card, catalog).images.map(a => a.id).sort(), ['gate', 'official'])
  assert.equal(recoverManualAssetReferences({ ...card, prompt: '【台词】：「切入【城门募兵处·外景·日】校尉_铁甲。」' }, catalog), undefined)
})

test('手写分镜未列清单的画面也识别唯一全名，保留排除、对白和已绑定的长名称', () => {
  const catalog: ScriptVideoDeliveryAsset[] = [
    { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/cake.jpg' },
    { id: 'box', name: '半块黑糠饼包装', kind: 'prop', image: '/box.jpg' },
    { id: 'flute', name: '旧竹笛', kind: 'prop', image: '/flute.jpg' },
    { id: 'dog', name: '黄犬', kind: 'creature', image: '/dog.jpg' },
    { id: 'crowd', name: '山民（群众）', kind: 'character', isCrowd: true, image: '/crowd.jpg' },
    { id: 'sword', name: '木剑', kind: 'prop', image: '/sword.jpg' },
    { id: 'sword2', name: '木剑', kind: 'prop', image: '/sword2.jpg' },
  ]
  const prompt = '【画面】：山民（群众）带着黄犬。\n【动作】：他放下半块黑糠饼，拿起@半块黑糠饼包装。\n道具：木剑\n【台词】：「看旧竹笛。」'
  const card = { prompt, duration: 5, manuallyAdded: true as const, shots: [], assetIds: [], excludedAssetIds: ['dog'] }
  assert.equal(recoverManualAssetReferences(card, catalog), prompt.replace('山民', '@山民').replace('放下半块', '放下@半块'))
  assert.deepEqual(buildScriptVideoDelivery(card, catalog, { promptMode: 'inline' }).images.map(a => a.id).sort(), ['box', 'cake', 'crowd'])
  assert.equal(recoverManualAssetReferences({ ...card, preservePromptFormat: true }, catalog), undefined)
})
const stylePreset = { id: 'custom' as const, name: '暗调', prefix: '暗调\n\n蓝灰电影质感，禁止字幕。' }

test('两种模式统一只认显式 @，裸名绝不瞎匹配，音频只在【配音指令】里匹配', () => {
  const card: ScriptVideoDeliveryCard = {
    duration: 10,
    assetIds: ['scene-night', 'fang', 'stone', 'unrelated-sword'],
    shots: [],
    prompt: [
      '←承上：@方闲_白袍造型落在@郊外·雷劫荒地-夜边缘。',
      '（0-2秒）',
      '运镜：中全景，跟拍。',
      '动作：巨石滚落，他拔出长剑，@方闲_白袍造型迎上前去。',
      '【配音指令】：无台词',
      '（2-5秒）',
      '运镜：近景。',
      '动作：@夏叶_草形本体微微颤动。',
      '【配音指令】：@夏叶_草形本体｜女｜少女年龄感｜清亮少女声｜虚弱｜轻声｜慢｜OS（1/1）｜四川话｜「又嚯我，@巨石 快走……」',
    ].join('\n'),
  }

  const guide = buildScriptVideoDelivery(card, assets, { ...options, stylePreset, promptMode: 'reference-guide' })
  const inline = buildScriptVideoDelivery(card, assets, { ...options, stylePreset, promptMode: 'inline' })

  // 1. 两种模式的编辑区正文完全一致，且都带 @
  assert.equal(guide.editableBody, inline.editableBody)
  assert.match(guide.editableBody, /@方闲_白袍造型/u)
  assert.match(guide.editableBody, /@郊外·雷劫荒地-夜/u)
  assert.match(guide.editableBody, /@夏叶_草形本体/u)
  assert.doesNotMatch(guide.editableBody, /@图片\d+|@音频\d+|参考素材：|蓝灰电影质感/u)

  // 2. 只有带 @ 的才匹配：裸名「巨石」「长剑」和引号内「@巨石」都不会匹配
  assert.deepEqual(guide.images.map(a => a.id), ['scene-night', 'fang', 'xia-grass'])
  assert.deepEqual(inline.images.map(a => a.id), ['scene-night', 'fang', 'xia-grass'])

  // 3. 音频只在【配音指令】中匹配：方闲只在动作里出现、未发声，不带音频；夏叶在【配音指令】里带 @，带音频
  assert.deepEqual(guide.voices.map(v => v.asset.id), ['xia-grass'])
  assert.deepEqual(inline.voices.map(v => v.asset.id), ['xia-grass'])
  assert.deepEqual([...getScriptVideoVoiceInputs(card, assets, { ...options, promptMode: 'reference-guide' }).keys()], ['xia-grass'])

  // 4. 最终提示词：置前模式顶部有编号清单且正文去掉 @（只保留素材名，不把 @人名 发给模型）；逐处模式正文全替换成 @图片N + 音色参考@音频N
  assert.match(guide.prompt, /^参考素材：\n@图片1 是 郊外·雷劫荒地-夜/u)
  assert.match(guide.prompt, /@音频1 是 夏叶_草形本体 的配音音色参考/u)
  assert.match(guide.prompt.slice(guide.bodyStart), /动作：巨石滚落，他拔出长剑，方闲_白袍造型迎上前去。/u)
  assert.doesNotMatch(guide.prompt.slice(guide.bodyStart), /@(?:方闲_白袍造型|郊外·雷劫荒地-夜|夏叶_草形本体)/u)
  assert.match(guide.prompt.slice(guide.bodyStart), /「又嚯我，@巨石 快走……」/u)

  assert.doesNotMatch(inline.prompt, /^参考素材：/u)
  assert.doesNotMatch(inline.prompt, /对白音色参考|角色音色参考|只参考音色，不照搬音频中的内容/u)
  assert.match(inline.prompt, /动作：巨石滚落，他拔出长剑，@图片2方闲_白袍造型迎上前去。/u)
  assert.match(inline.prompt, /【配音指令】：@图片3夏叶_草形本体｜女｜少女年龄感｜清亮少女声，音色参考@音频1｜/u)
  assert.match(inline.prompt, /「又嚯我，@巨石 快走……」/u)

  // 5. 方案 1：本段已在动作行显式 @夏叶_草形本体 时，同段【配音指令】漏掉 @ 的精确全名自动补齐图和音；
  //    但若本段完全没有显式 @夏叶_草形本体，裸名仍绝不匹配
  const partialNoAtSpeaker: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: guide.editableBody.replace('【配音指令】：@夏叶_草形本体', '【配音指令】：夏叶_草形本体'),
      references: [],
      bodyOnly: true,
    },
  }
  const backfilledDelivery = buildScriptVideoDelivery(partialNoAtSpeaker, assets, { ...options, promptMode: 'inline' })
  assert.deepEqual(backfilledDelivery.voices.map(v => v.asset.id), ['xia-grass'])
  assert.deepEqual(getScriptVideoMaterialUse(partialNoAtSpeaker, assets, options).speakerIds, ['xia-grass'])
  assert.match(backfilledDelivery.prompt, /【配音指令】：@图片3夏叶_草形本体｜女｜少女年龄感｜清亮少女声，音色参考@音频1｜/u)
  assert.doesNotMatch(backfilledDelivery.prompt, /对白音色参考|角色音色参考/u)

  const fullyNoAt: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: guide.editableBody.replaceAll('@夏叶_草形本体', '夏叶_草形本体'),
      references: [],
      bodyOnly: true,
    },
  }
  const silentDelivery = buildScriptVideoDelivery(fullyNoAt, assets, { ...options, promptMode: 'inline' })
  assert.deepEqual(silentDelivery.voices, [])
  assert.deepEqual(getScriptVideoMaterialUse(fullyNoAt, assets, options).speakerIds, [])
})

test('旧版全量「素材说明置前」编辑稿切到逐处引用时，只恢复旧稿清单内素材的 @，动作行和配音指令全部匹配上且不误匹配无关长剑', () => {
  const legacyGuideText = [
    '参考素材：',
    '@图片1 是 郊外·雷劫荒地-夜 的场景布局参考图。',
    '@图片2 是 方闲_白袍造型 的人物造型参考图。',
    '@图片3 是 夏叶_草形本体 的人物造型参考图。',
    '@图片4 是 夏叶-化形后轻伤 的人物造型参考图。',
    '@图片5 是 巨石 的道具形态参考图。',
    '@图片6 是 半截剑柄 的道具形态参考图。',
    '@图片7 是 长剑-雪白裂纹重组 的道具形态参考图。',
    '',
    '请同时参考以上素材，保持人物形象、人物音色、场景、道具和画面的连续性。',
    '',
    '蓝灰电影质感，禁止字幕。',
    '',
    '←承上：方闲_白袍造型落向郊外·雷劫荒地-夜外缘。',
    '人物：方闲_白袍造型面对夏叶-化形后轻伤，夏叶_草形本体伏在焦土上。',
    '独立生成：右手接住半截剑柄，汇成长剑-雪白裂纹重组，不涉及别的普通长剑。',
    '',
    '（0-2秒）',
    '运镜：中全景。',
    '动作：方闲_白袍造型落在郊外·雷劫荒地-夜左侧边缘。',
    '【配音指令】：无台词',
    '',
    '（2-4秒）',
    '运镜：侧面中景。',
    '动作：巨石从右前方横入，方闲_白袍造型迎面击碎巨石。',
    '【配音指令】：无台词',
    '',
    '（4-7秒）',
    '运镜：贴地近景。',
    '动作：焦土上的夏叶_草形本体进入清晰焦面。',
    '【配音指令】：夏叶_草形本体｜女｜少女年龄感｜清亮少女声，中高音区｜虚弱委屈｜轻声音量｜缓慢语速｜OS（1/1）｜四川话｜「又嚯我……」',
  ].join('\n')

  const legacyCard: ScriptVideoDeliveryCard = {
    duration: 30,
    assetIds: ['scene-night', 'fang', 'xia-grass', 'xia-human', 'stone', 'hilt', 'white-sword'],
    shots: [],
    prompt: '',
    finalPromptEdit: {
      text: legacyGuideText,
      references: [
        { tag: '@图片1', key: 'image:scene-night', name: '郊外·雷劫荒地-夜' },
        { tag: '@图片2', key: 'image:fang', name: '方闲_白袍造型' },
        { tag: '@图片3', key: 'image:xia-grass', name: '夏叶_草形本体' },
        { tag: '@图片4', key: 'image:xia-human', name: '夏叶-化形后轻伤' },
        { tag: '@图片5', key: 'image:stone', name: '巨石' },
        { tag: '@图片6', key: 'image:hilt', name: '半截剑柄' },
        { tag: '@图片7', key: 'image:white-sword', name: '长剑-雪白裂纹重组' },
      ],
    },
  }

  const guide = buildScriptVideoDelivery(legacyCard, assets, { ...options, stylePreset, promptMode: 'reference-guide', preview: true })
  const inline = buildScriptVideoDelivery(legacyCard, assets, { ...options, stylePreset, promptMode: 'inline', preview: true })

  // 编辑区在两种模式下完全一致，且 7 个素材全恢复了 @，不包含无关的「长剑」
  assert.equal(guide.editableBody, inline.editableBody)
  assert.equal(inline.images.length, 7)
  assert.ok(!inline.images.some(a => a.id === 'unrelated-sword'))
  assert.match(guide.editableBody, /动作：@巨石从右前方横入，@方闲_白袍造型迎面击碎@巨石。/u)
  assert.match(guide.editableBody, /【配音指令】：@夏叶_草形本体｜/u)
  assert.match(guide.editableBody, /汇成@长剑-雪白裂纹重组，不涉及别的普通长剑。/u)

  // 逐处模式下，动作行和人物行全部插上 @图片N，配音指令注入音色参考@音频1
  assert.match(inline.prompt, /动作：@图片2方闲_白袍造型落在@图片1郊外·雷劫荒地-夜左侧边缘。/u)
  assert.match(inline.prompt, /动作：@图片\d+巨石从右前方横入，@图片2方闲_白袍造型迎面击碎@图片\d+巨石。/u)
  assert.match(inline.prompt, /人物：@图片2方闲_白袍造型面对@图片\d+夏叶-化形后轻伤，@图片\d+夏叶_草形本体伏在焦土上。/u)
  assert.match(inline.prompt, /【配音指令】：@图片\d+夏叶_草形本体｜女｜少女年龄感｜清亮少女声，中高音区，音色参考@音频1｜/u)
  assert.deepEqual(inline.voices.map(v => v.asset.id), ['xia-grass'])
})

test('单段设置 excludeBlackVideoReference 后，本段不附带黑屏占位视频且提示词不出现 @视频1', () => {
  const card: ScriptVideoDeliveryCard = {
    duration: 15,
    assetIds: ['fang'],
    shots: [],
    prompt: '动作：@方闲_白袍造型落地。',
  }
  const withBlack = buildScriptVideoDelivery(card, assets, { ...options, promptMode: 'reference-guide', blackVideoReference: true })
  assert.equal(withBlack.videos.length, 1)
  assert.match(withBlack.prompt, /@视频1/u)

  const withoutBlack = buildScriptVideoDelivery(
    { ...card, excludeBlackVideoReference: true },
    assets,
    { ...options, promptMode: 'reference-guide', blackVideoReference: true },
  )
  assert.deepEqual(withoutBlack.videos, [])
  assert.doesNotMatch(withoutBlack.prompt, /@视频1|黑屏占位视频/u)
})

test('生成时长与分镜总时长不同时，等比缩放镜头时码最多保留一位小数', () => {
  const card: ScriptVideoDeliveryCard = {
    duration: 30,
    assetIds: ['fang'],
    shots: [
      { duration: 21.5 },
      { duration: 4.5 },
      { duration: 4 },
    ],
    prompt: [
      '总时长：30秒',
      '镜头 01（0-21.5秒）',
      '画面与动作：@方闲_白袍造型落地。',
      '镜头 02（21.5-26秒）',
      '画面与动作：@方闲_白袍造型抬眼。',
      '镜头 03（26-30秒）',
      '画面与动作：@方闲_白袍造型收剑。',
    ].join('\n'),
  }
  const retimed = buildScriptVideoDelivery(card, assets, { ...options, duration: 4, promptMode: 'reference-guide' })
  assert.match(retimed.editableBody, /总时长：4秒/u)
  assert.match(retimed.editableBody, /镜头 01（0-2\.9秒）/u)
  assert.match(retimed.editableBody, /镜头 02（2\.9-3\.5秒）/u)
  assert.match(retimed.editableBody, /镜头 03（3\.5-4秒）/u)
  assert.doesNotMatch(retimed.editableBody, /\d+\.\d{2,}/u)
  assert.doesNotMatch(retimed.prompt, /\d+\.\d{2,}/u)
})

test('26集第5段回归：本段已显式 @ 角色时，同段动作与【配音指令】漏 @ 的精确全名自动补齐图片与音频，且逐处引用顶部不再出现音频描述', () => {
  const redDressAssets: ScriptVideoDeliveryAsset[] = [
    { id: 'palace', name: '梦境·宫殿-夜', kind: 'scene', image: '/static/uploads/palace.jpg' },
    {
      id: 'fang-red',
      name: '方闲_梦境凤冠红袍',
      kind: 'character',
      image: '/static/uploads/fang-red.jpg',
      voiceAudio: { url: '/static/uploads/fang.mp3', name: '方闲.mp3' },
    },
    {
      id: 'ming',
      name: '梦魇_明正卿幻象',
      kind: 'character',
      image: '/static/uploads/ming.jpg',
      voiceAudio: { url: '/static/uploads/ming.mp3', name: '明正卿.mp3' },
    },
    {
      id: 'fang-other',
      name: '方闲_白袍造型',
      kind: 'character',
      image: '/static/uploads/fang-white.jpg',
      voiceAudio: { url: '/static/uploads/fang-white.mp3', name: '白袍.mp3' },
    },
    {
      id: 'fang-base',
      name: '方闲',
      kind: 'character',
      image: '/static/uploads/fang-base.jpg',
      voiceAudio: { url: '/static/uploads/fang-base.mp3', name: '方闲本体.mp3' },
    },
  ]

  // 1. 人物与运镜带 @方闲_梦境凤冠红袍，动作/配音指令/情绪提示漏了 @（未手写 @音色）
  const partialCard: ScriptVideoDeliveryCard = {
    duration: 27.8,
    assetIds: ['palace', 'fang-red', 'ming'],
    shots: [],
    preservePromptFormat: true,
    prompt: [
      '人物：@方闲_梦境凤冠红袍、@梦魇_明正卿幻象。',
      '场景：@梦境·宫殿-夜。',
      '（0s—4.2s）',
      '运镜：@方闲_梦境凤冠红袍 端坐在高处。',
      '动作：方闲_梦境凤冠红袍 低头翻过一截衣袖，不涉及方闲_白袍造型。',
      '【配音指令】：方闲_梦境凤冠红袍｜（由惊讶转为由衷向往）：“这要是真的该多好。”',
      '情绪提示：方闲_梦境凤冠红袍 颇为满意。',
      '（4.2s—7.6s）',
      '【配音指令】：@梦魇_明正卿幻象｜（俯身低唤）：“陛下……”',
    ].join('\n'),
  }

  const inline = buildScriptVideoDelivery(partialCard, redDressAssets, { ...options, stylePreset, promptMode: 'inline' })
  // 逐处引用顶部不能出现「对白音色参考@音频N」描述
  assert.doesNotMatch(inline.prompt, /对白音色参考|角色音色参考|只参考音色，不照搬音频中的内容/u)
  // 动作、配音指令、情绪提示全部自动补上 @图片 与 @音频
  assert.match(inline.prompt, /动作：@图片2方闲_梦境凤冠红袍 低头翻过一截衣袖，不涉及方闲_白袍造型。/u)
  assert.match(inline.prompt, /【配音指令】：@图片2方闲_梦境凤冠红袍 @音频1｜（由惊讶转为由衷向往）：“这要是真的该多好。”/u)
  assert.match(inline.prompt, /【配音指令】：@图片3梦魇_明正卿幻象 @音频2｜（俯身低唤）：“陛下……”/u)
  assert.match(inline.prompt, /情绪提示：@图片2方闲_梦境凤冠红袍 颇为满意。/u)
  assert.deepEqual(inline.voices.map(v => v.asset.id), ['fang-red', 'ming'])
  assert.deepEqual(inline.images.map(a => a.id), ['palace', 'fang-red', 'ming'])
  assert.ok(getScriptVideoMaterialUse(partialCard, redDressAssets, options).speakerIds.includes('fang-red'))

  // 素材说明置前模式仍在顶部参考素材列出音频，且包含方闲_梦境凤冠红袍
  const guide = buildScriptVideoDelivery(partialCard, redDressAssets, { ...options, stylePreset, promptMode: 'reference-guide' })
  assert.match(guide.prompt, /@音频1 是 方闲_梦境凤冠红袍 的配音音色参考，只参考音色，不照搬音频中的内容。/u)
  assert.match(guide.prompt, /@音频2 是 梦魇_明正卿幻象 的配音音色参考，只参考音色，不照搬音频中的内容。/u)

  // 2. 当新换角色本身没有绑定 voiceAudio，但在上方手写了「@角色 的音色参考@音色[另一造型]」时，
  //    下方所有该角色的对话行自动同步引用该音频
  const noOwnVoiceAssets = redDressAssets.map(asset => asset.id === 'fang-red' ? { ...asset, voiceAudio: undefined } : asset)
  const declaredVoiceCard: ScriptVideoDeliveryCard = {
    ...partialCard,
    finalPromptEdit: {
      bodyOnly: true,
      references: [
        { key: 'image:fang-red', tag: '@方闲_梦境凤冠红袍', name: '方闲_梦境凤冠红袍', named: true },
        { key: 'audio:fang-other', tag: '@音色[方闲_白袍造型]', name: '音色[方闲_白袍造型]', named: true },
      ],
      text: [
        '人物：@方闲_梦境凤冠红袍、@梦魇_明正卿幻象。',
        '@方闲_梦境凤冠红袍 的音色参考@音色[方闲_白袍造型] ',
        '场景：@梦境·宫殿-夜。',
        '（0s—4.2s）',
        '【配音指令】：方闲_梦境凤冠红袍｜（由惊讶转为由衷向往）：“这要是真的该多好。”',
        '（4.2s—7.6s）',
        '【配音指令】：方闲_梦境凤冠红袍｜（笑问）：“这就不装了？”',
      ].join('\n'),
    },
  }
  const declaredInline = buildScriptVideoDelivery(declaredVoiceCard, noOwnVoiceAssets, { ...options, promptMode: 'inline' })
  assert.doesNotMatch(declaredInline.prompt, /对白音色参考|角色音色参考/u)
  assert.equal(declaredInline.voices.length, 1)
  assert.equal(declaredInline.voices[0]!.asset.id, 'fang-other')
  assert.match(declaredInline.prompt, /【配音指令】：@图片2方闲_梦境凤冠红袍 @音频1｜（由惊讶转为由衷向往）/u)
  assert.match(declaredInline.prompt, /【配音指令】：@图片2方闲_梦境凤冠红袍 @音频1｜（笑问）/u)

  // 3. 多行带尾部空格的 finalPromptEdit（MentionTextarea 插入 @ 时会附带尾空格）不会导致 namedSpans 偏移错位
  const spacedEditCard: ScriptVideoDeliveryCard = {
    duration: 10,
    assetIds: ['fang-red'],
    shots: [],
    preservePromptFormat: true,
    prompt: '',
    finalPromptEdit: {
      bodyOnly: true,
      references: [{ key: 'image:fang-red', tag: '@方闲_梦境凤冠红袍', name: '方闲_梦境凤冠红袍', named: true }],
      text: [
        '台词 @方闲_梦境凤冠红袍 ：“第一句。”',
        '台词 @方闲_梦境凤冠红袍 ：“第二句。”',
      ].join('\n'),
    },
  }
  const spacedInline = buildScriptVideoDelivery(spacedEditCard, redDressAssets, { ...options, promptMode: 'inline' })
  assert.match(spacedInline.prompt, /台词 @图片1方闲_梦境凤冠红袍 @音频1：“第一句。”/u)
  assert.match(spacedInline.prompt, /台词 @图片1方闲_梦境凤冠红袍 @音频1：“第二句。”/u)

  // 4. 短名显式 @方闲 时，绝不截断后文未绑定的复合名「方闲_白袍造型」或「方闲_夜行服」
  const prefixGuardCard: ScriptVideoDeliveryCard = {
    duration: 8,
    assetIds: ['fang-base'],
    shots: [],
    preservePromptFormat: true,
    prompt: [
      '人物：@方闲。',
      '动作：方闲 抬头，未提及方闲_白袍造型或方闲_夜行服。',
    ].join('\n'),
  }
  const guarded = buildScriptVideoDelivery(prefixGuardCard, redDressAssets, { ...options, promptMode: 'inline' })
  assert.match(guarded.prompt, /动作：@图片1方闲 抬头，未提及方闲_白袍造型或方闲_夜行服。/u)
  assert.deepEqual(guarded.images.map(a => a.id), ['fang-base'])

  // 5. 仅通过 @音色[某角色] 引用声音时，即使正文其他位置出现该角色的裸名，也绝不把其人物图塞进最终提示词 images
  const audioOnlyRoleCard: ScriptVideoDeliveryCard = {
    duration: 8,
    assetIds: ['fang-red', 'fang-other'],
    shots: [],
    preservePromptFormat: true,
    prompt: [
      '人物：@方闲_梦境凤冠红袍。',
      '【环境反馈】：殿外似乎传来 方闲_白袍造型 留下的回声。',
      '【台词】：@方闲_梦境凤冠红袍 @音色[方闲_白袍造型] | 「皇帝来了，坐吧。」',
    ].join('\n'),
  }
  const audioOnlyDelivered = buildScriptVideoDelivery(audioOnlyRoleCard, noOwnVoiceAssets, { ...options, promptMode: 'inline' })
  assert.deepEqual(audioOnlyDelivered.images.map(a => a.id), ['fang-red'])
  assert.deepEqual(audioOnlyDelivered.voices.map(v => v.asset.id), ['fang-other'])
  const audioOnlyMaterial = getScriptVideoMaterialUse(audioOnlyRoleCard, noOwnVoiceAssets, options)
  assert.deepEqual(audioOnlyMaterial.imageIds, ['fang-red'])
  assert.deepEqual(audioOnlyMaterial.audioIds, ['fang-other'])
})
