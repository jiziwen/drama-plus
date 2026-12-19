import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildScriptVideoDelivery, getScriptVideoMaterialUse, getScriptVideoPromptVoices, getScriptVideoVoiceInputs,
  type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard } from '../src/services/script-video-delivery.js'
import { getScriptVideoStylePreset, scriptVideoPromptStylePrefix } from '../src/services/script-video-style.js'
import { sceneGradedStyle } from '../src/services/script-video-lighting-delivery.js'

const assets: ScriptVideoDeliveryAsset[] = [
  { id: 'yard', name: '北城门', kind: 'scene', image: '/static/uploads/yard.jpg' },
  { id: 'gu', name: '顾凌天_黑色锦袍', kind: 'character', image: '/static/uploads/gu.jpg',
    voiceAudio: { url: '/static/uploads/gu.mp3', name: '皇帝.mp3' } },
  { id: 'xiao', name: '萧天策_将军盔甲', kind: 'character', image: '/static/uploads/xiao.jpg',
    voiceAudio: { url: '/static/uploads/xiao.mp3', name: '将军.mp3' } },
  { id: 'sword', name: '绣春刀', kind: 'prop', image: '/static/uploads/sword.jpg' },
]
const card: ScriptVideoDeliveryCard = {
  duration: 6, assetIds: assets.map(asset => asset.id),
  shots: [{ duration: 3, dialogue: '顾凌天：“萧将军，退下。”', speakerAssetIds: ['gu'] },
    { duration: 3, dialogue: '萧天策(OS)：“先等等。”', speakerAssetIds: ['xiao'] }],
  prompt: ['场景：@北城门（唯一空间）', '人物：@顾凌天_黑色锦袍与@萧天策_将军盔甲。',
    '镜头 01（0–3秒）', '画面与动作：@顾凌天_黑色锦袍按住@绣春刀，望向@萧天策_将军盔甲。',
    '对白／音效：@顾凌天_黑色锦袍：“萧将军，退下。”',
    '镜头 02（3–6秒）', '画面与动作：@萧天策_将军盔甲抬眼。',
    '对白／音效：@萧天策_将军盔甲(OS)：“先等等。”', '→衔接：两人留在原地。'].join('\n'),
}
const options = { provider: 'jimeng', model: 'jimeng-seedance-2.5', promptMode: 'reference-guide' as const }
const stylePreset = { id: 'custom' as const, name: '暖色调', prefix: '暖色调\n\n暖色电影光线，禁止字幕。' }
const bodyOf = (prompt: string) => prompt.slice(prompt.search(/^镜头\s*01/mu))

test('素材说明模式仅在开头编号，正文保留原资产名和对白', () => {
  const built = buildScriptVideoDelivery(card, assets, { ...options, stylePreset })
  assert.ok(built.prompt.startsWith('参考素材：\n@图片1 是 北城门 的场景布局参考图。'))
  assert.match(built.prompt, /@图片2 是 顾凌天_黑色锦袍 的人物造型参考图。/u)
  assert.match(built.prompt, /@图片3 是 萧天策_将军盔甲 的人物造型参考图。/u)
  assert.match(built.prompt, /@图片4 是 绣春刀 的道具形态参考图。/u)
  assert.match(built.prompt, /@音频1 是 顾凌天_黑色锦袍 的配音音色参考/u)
  assert.match(built.prompt, /@音频2 是 萧天策_将军盔甲 的配音音色参考/u)
  assert.match(built.prompt, /本段全程在北城门，机位和景别随分镜变化/u)
  assert.ok(built.prompt.indexOf('参考素材：') < built.prompt.indexOf('暖色电影光线'))
  assert.ok(built.prompt.indexOf('配音音色参考') < built.prompt.indexOf('暖色电影光线'))
  assert.match(built.prompt, /各角色沿用各自参考图的脸、发型和服装/u)
  const body = built.prompt.slice(built.prompt.indexOf('暖色电影光线'))
  assert.doesNotMatch(body, /@(?:图片\d+|音频\d+|北城门|顾凌天_黑色锦袍|绣春刀|萧天策_将军盔甲)/u)
  assert.match(body, /场景：北城门/u)
  assert.match(body, /人物：顾凌天_黑色锦袍与萧天策_将军盔甲。/u)
  assert.match(body, /画面与动作：顾凌天_黑色锦袍按住绣春刀，望向萧天策_将军盔甲。/u)
  assert.match(body, /对白／音效：顾凌天_黑色锦袍：“萧将军，退下。”/u)
  assert.match(body, /对白／音效：萧天策_将军盔甲\(OS\) ：“先等等。”/u)
  assert.match(body, /→衔接：两人留在原地。/u)
})

test('手改最终提示词的资产别名在置前模式转换，同时保留表头和对白原话', () => {
  const actor: ScriptVideoDeliveryAsset = { id: 'f', name: '方闲', aliases: ['方闲_白袍造型'], kind: 'character', image: '/static/uploads/f.png' }
  const make = (text: string): ScriptVideoDeliveryCard => ({ duration: 4, assetIds: ['f'],
    shots: [{ duration: 4, dialogue: '方闲：「@方闲快走。」', visualAssetIds: ['f'] }],
    prompt: '镜头 01（0–4秒）\n画面与动作：@方闲_白袍造型走进大堂。', finalPromptEdit: { text, references: [] } })
  const body = '镜头 01（0–4秒）\n画面与动作：@方闲_白袍造型走进大堂。\n对白／音效：方闲：「@方闲快走。」'
  const result = buildScriptVideoDelivery(make(body), [actor], options)
  assert.match(result.prompt, /^参考素材：\n@图片1 是 方闲 的人物造型参考图。/u)
  assert.match(result.prompt, /画面与动作：方闲_白袍造型走进大堂。/u)
  assert.match(result.prompt, /「@方闲快走。」/u)
  const withGuide = '参考素材：\n@图片1 是 @方闲 的手写参考图。\n\n' + body
  const preserved = buildScriptVideoDelivery(make(withGuide), [actor], options)
  assert.ok(preserved.prompt.startsWith('参考素材：\n@图片1 是 @方闲 的手写参考图。'))
  assert.equal(preserved.prompt.match(/参考素材：/gu)?.length, 1)
  assert.match(preserved.prompt, /画面与动作：方闲_白袍造型走进大堂。/u)
  const inline = buildScriptVideoDelivery(make(body), [actor], { ...options, promptMode: 'inline' })
  assert.match(inline.prompt, /@图片1方闲_白袍造型走进大堂。/u)
})

test('手改最终提示词引用缺图素材时保留名称并提示', () => {
  const actor = { id: 'f', name: '方闲', kind: 'character', image: '' }
  const clip: ScriptVideoDeliveryCard = { duration: 4, assetIds: ['f'], shots: [{ duration: 4, visualAssetIds: ['f'] }],
    prompt: '镜头 01（0–4秒）\n画面与动作：@方闲走来。',
    finalPromptEdit: { text: '镜头 01（0–4秒）\n画面与动作：@方闲走来。', references: [] } }
  const delivery = buildScriptVideoDelivery(clip, [actor], { ...options, preview: true })
  assert.match(delivery.prompt, /画面与动作：方闲走来。/u)
  assert.ok(delivery.warnings?.some(message => message.includes('方闲')))
})

test('允许模型配音时清除手改稿失效的音色说明，同编号的其他录音用正确角色名重建', () => {
  const actor = { ...assets[1], name: '方闲', voiceMode: 'model' as const, voiceAudio: undefined }
  const actorRow = '@音频1 是 方闲_白袍。造型 的配音音色参考，只参考音色，不照搬音频中的内容。'
  const imageRow = '@图片1 是 方闲 的人物造型参考图。'
  const body = '画面与动作：方闲走进大堂。\n对白：方闲：「@音频1 是台词原文。」'
  const edit = { text: `参考素材：\n${imageRow}\n${actorRow}\n\n${body}`,
    references: [{ tag: '@图片1', key: `image:${actor.id}`, name: actor.name }] }
  const clip: ScriptVideoDeliveryCard = { duration: 4, assetIds: [actor.id], prompt: '镜头 01（0–4秒）\n画面与动作：@方闲走进大堂。',
    shots: [{ duration: 4, dialogue: '方闲：「你好。」', visualAssetIds: [actor.id], speakerAssetIds: [actor.id] }],
    finalPromptEdit: edit }
  const guideDelivery = buildScriptVideoDelivery(clip, [actor], { ...options, promptMode: 'reference-guide' })
  assert.equal(guideDelivery.prompt, `参考素材：\n${imageRow}\n\n${body}`)
  assert.deepEqual(guideDelivery.voices, [])
  assert.deepEqual(guideDelivery.missingVoices, [])
  const inlineDelivery = buildScriptVideoDelivery(clip, [actor], { ...options, promptMode: 'inline' })
  assert.doesNotMatch(inlineDelivery.prompt, /^参考素材：/u)
  assert.match(inlineDelivery.prompt, /画面与动作：@图片1方闲走进大堂。/u)
  assert.match(inlineDelivery.prompt, /「@音频1 是台词原文。」/u)
  assert.deepEqual(inlineDelivery.voices, [])
  assert.deepEqual(inlineDelivery.missingVoices, [])
  const other = assets[2]
  const staleCapture = { tag: '@音频3', key: `audio:${actor.id}`, name: actor.name }
  const both = buildScriptVideoDelivery({ ...clip, assetIds: [actor.id, other.id], shots: [{ ...clip.shots[0],
    dialogue: `方闲：「你好。」${other.name}：「好。」`, speakerAssetIds: [actor.id, other.id] }],
    finalPromptEdit: { text: edit.text.replace(actorRow, actorRow + '\n' + actorRow.replace('@音频1', staleCapture.tag)),
      references: [...edit.references, staleCapture] } }, [actor, other], options)
  assert.deepEqual(both.voices.map(voice => voice.asset.id), [other.id])
  assert.doesNotMatch(both.prompt, /方闲_白袍。造型 的配音音色参考|@音频3/u)
  assert.match(both.prompt, /@音频1 是 萧天策_将军盔甲 的配音音色参考/u)
  assert.ok(both.prompt.endsWith(body))
})

test('逐处引用模式保留原来的图片和声音插入方式，切换不改变附件顺序', () => {
  const guide = buildScriptVideoDelivery(card, assets, { ...options, stylePreset })
  const inline = buildScriptVideoDelivery(card, assets, { ...options, stylePreset, promptMode: 'inline' })
  assert.ok(inline.prompt.startsWith('暖色电影光线，禁止字幕。'))
  assert.doesNotMatch(inline.prompt, /参考素材：/u)
  assert.match(inline.prompt, /本段全程在@图片1北城门/u)
  assert.match(inline.prompt, /@图片2顾凌天_黑色锦袍的对白音色参考@音频1/u)
  assert.match(bodyOf(inline.prompt), /@图片2顾凌天_黑色锦袍 @音频1：“萧将军，退下。”/u)
  assert.match(bodyOf(inline.prompt), /@图片3萧天策_将军盔甲 @音频2\(OS\) ：“先等等。”/u)
  assert.deepEqual(guide.images, inline.images)
  assert.deepEqual(guide.voices, inline.voices)
  assert.deepEqual(guide.imageBindings, inline.imageBindings)
  assert.deepEqual(guide.missingVoices, inline.missingVoices)
})

test('提示词编辑器上传的图片与音频只按正文显式引用交付，保留正式素材和既有手选图', () => {
  const uploaded = { id: 'uploaded', kind: 'prop', name: '构图稿', image: '/static/uploads/uploaded.png', requiresPromptMention: true as const }
  const audio = { id: 'uploaded-audio', kind: 'audio', name: '空间底音', image: '', requiresPromptMention: true as const,
    voiceAudio: { url: '/static/uploads/uploaded.wav', name: '空间底音.wav' } }
  const picked = { id: 'picked', kind: 'prop', name: '手选图片', image: '/static/uploads/picked.png' }
  const catalog = [...assets, uploaded, picked, audio]
  const materialIds = catalog.map(asset => asset.id)
  const shotPlans = card.shots.map((shot, index) => ({ shotId: 'shot-' + index,
    visualAssetIds: ['yard', 'gu', 'xiao', 'sword'], speakerAssetIds: shot.speakerAssetIds ?? [], audioAssetIds: [], bindings: [] }))
  const plan = { cardId: 'fixture', assetIds: materialIds, imageAssetIds: materialIds.filter(id => id !== audio.id),
    openingAssetIds: ['yard'], speakerAssetIds: ['gu', 'xiao'], audioAssetIds: [audio.id], shots: shotPlans, issues: [] }
  const stalePlanIds = materialIds.filter(id => id !== uploaded.id && id !== audio.id)
  const stalePlan = { ...plan, assetIds: stalePlanIds, imageAssetIds: stalePlanIds, audioAssetIds: [] }
  for (const assetPlan of [undefined, plan, stalePlan]) {
    const selected = { ...card, assetPlan, assetIds: materialIds, manualAssetIds: [uploaded.id, audio.id, picked.id] }
    for (const promptMode of ['inline', 'reference-guide'] as const) {
      const settings = { ...options, promptMode }
      const bare = { ...selected, prompt: selected.prompt.replace('按住', '参考构图稿与空间底音，按住') }
      const untouched = buildScriptVideoDelivery(bare, catalog, settings)
      assert.ok(untouched.images.some(asset => asset.id === picked.id))
      assert.ok(untouched.images.some(asset => asset.id === 'yard'))
      assert.ok(!untouched.images.some(asset => asset.id === uploaded.id))
      assert.deepEqual(untouched.voices.map(voice => voice.asset.id), ['gu', 'xiao'])
      const quoted = { ...selected, prompt: selected.prompt.replace('退下。', '别在台词中使用@构图稿或@空间底音。') }
      const quotedDelivery = buildScriptVideoDelivery(quoted, catalog, settings)
      assert.ok(!quotedDelivery.images.some(asset => asset.id === uploaded.id))
      assert.ok(!quotedDelivery.voices.some(voice => voice.asset.id === audio.id))

      const camera = { ...selected, prompt: selected.prompt.replace('镜头 01（0–3秒）',
        '镜头 01（0–3秒）\n景别／机位／运动：低机位，按@构图稿，参考@空间底音，加长焦观察@绣春刀。') }
      const delivery = buildScriptVideoDelivery(camera, catalog, settings)
      const preview = buildScriptVideoDelivery(camera, catalog, { ...settings, preview: true })
      assert.deepEqual(preview, delivery)
      assert.doesNotMatch(delivery.prompt, /用于镜头/u)
      const index = delivery.imageBindings.find(binding => binding.assetId === uploaded.id)?.index
      assert.ok(index)
      assert.deepEqual(delivery.voices.map(voice => voice.asset.id), ['gu', 'xiao', audio.id])
      assert.ok(!delivery.prompt.includes('@绣春刀。'), '普通素材仍按机位说明处理')
      if (promptMode === 'inline') {
        assert.match(delivery.prompt, new RegExp('按@图片' + index + '构图稿', 'u'))
        assert.match(delivery.prompt, /参考@音频3/u)
      }
      else {
        assert.match(delivery.prompt, new RegExp('@图片' + index + ' 是 构图稿', 'u'))
        assert.match(delivery.prompt, /@音频3 是 空间底音/u)
        assert.doesNotMatch(bodyOf(delivery.prompt), /@构图稿|@图片\d+构图稿|@空间底音|@音频3/u)
      }
    }
  }
})

test('显式上传音频独立用作音效或选定该句音色，原角色声音仍服务其他台词', () => {
  const sound = { id: 'uploaded-bell', name: '门铃声', kind: 'audio', image: '', requiresPromptMention: true as const,
    voiceAudio: { url: '/static/uploads/bell.wav', name: '门铃声.wav' } }
  const take = { id: 'uploaded-take', name: '新录音', kind: 'audio', image: '', requiresPromptMention: true as const,
    voiceAudio: { url: '/static/uploads/take.wav', name: '新录音.wav' } }
  const ids = [...card.assetIds, sound.id, take.id]
  const spoken = ['@顾凌天_黑色锦袍 @新录音：“旧话一。”', '@顾凌天_黑色锦袍：“旧话二。”']
  const selected = { ...card, assetIds: ids, manualAssetIds: [sound.id, take.id],
    shots: spoken.map(dialogue => ({ duration: 3, dialogue, speakerAssetIds: ['gu'], visualAssetIds: ['gu'] })),
    prompt: ['镜头 01（0–3秒）', '画面与动作：@顾凌天_黑色锦袍抬手。', `对白／音效：${spoken[0]}；音效：@门铃声。`,
      '镜头 02（3–6秒）', '画面与动作：@顾凌天_黑色锦袍放下手。', `对白／音效：${spoken[1]}`].join('\n') }
  const stalePlan = { cardId: 'fixture', assetIds: ['gu'], imageAssetIds: ['gu'], speakerAssetIds: ['gu'], openingAssetIds: [], audioAssetIds: [], issues: [],
    shots: selected.shots.map((shot, index) => ({ shotId: 'shot-' + index, visualAssetIds: shot.visualAssetIds,
      speakerAssetIds: shot.speakerAssetIds, audioAssetIds: [], bindings: [] })) }
  for (const assetPlan of [undefined, stalePlan]) for (const promptMode of ['inline', 'reference-guide'] as const) {
    const built = buildScriptVideoDelivery({ ...selected, assetPlan }, [...assets, sound, take], { ...options, promptMode })
    assert.deepEqual(new Set(built.voices.map(group => group.asset.id)), new Set(['gu', sound.id, take.id]))
    assert.match(built.prompt, /旧话一。/u)
    assert.match(built.prompt, /旧话二。/u)
    if (promptMode === 'reference-guide') {
      assert.match(built.prompt, /是 门铃声 的声音参考/u)
      assert.match(built.prompt, /顾凌天_黑色锦袍 的配音音色参考（声音素材：新录音）/u)
      assert.match(bodyOf(built.prompt), /使用新录音音色.*旧话一。/u)
    } else {
      assert.match(bodyOf(built.prompt), /顾凌天_黑色锦袍 @音频\d+：“旧话一。”/u)
      assert.match(bodyOf(built.prompt), /音效：@音频\d+。/u)
    }
  }
})

test('最终提示词和提交保留续接对白手改的内心 OS，沿用心声与音色归属', () => {
  const providerOptions = [options,
    { provider: 'libtv', model: 'star-video2.5' },
    { provider: 'aicost', model: 'seedance2.5-ae-480p' },
    { provider: 'volcengine', model: 'doubao-seedance-2-5-260628' },
    { provider: 'aicost', model: 'seedance2.0-720p' },
    { provider: 'minimax', model: 'wf-minimax-h3' },
  ]
  const acting = '（内心OS、续）【焦躁／紧凑】'
  const direct = '先等等。'
  for (const marker of ['(内心OS)', '(内心 OS)', '（内心 OS）', '内心 (OS)']) {
    const edited = { ...card, prompt: card.prompt.replace('(OS)：“先等等。”', `${acting} ${marker}：“${direct}”`) }
    for (const provider of providerOptions) for (const promptMode of ['reference-guide', 'inline'] as const) {
      const request = { ...provider, promptMode }
      const delivery = buildScriptVideoDelivery(edited, assets, request)
      const preview = buildScriptVideoDelivery(edited, assets, { ...request, preview: true })
      assert.equal(preview.prompt, delivery.prompt)
      const dialogue = delivery.prompt.split('\n').find(line => line.includes(direct)) || ''
      const authored = `${acting} ${marker}`
      assert.ok(dialogue.includes(authored), `${provider.provider}/${promptMode}: ${dialogue}`)
      if (promptMode === 'reference-guide') {
        assert.doesNotMatch(dialogue, /@萧天策_将军盔甲|@?音频2|<Audio 2>/u)
      } else {
        assert.match(dialogue, /萧天策_将军盔甲 (?:@?音频2|<Audio 2>)/u)
      }
      assert.match(dialogue.slice(dialogue.indexOf(authored) + authored.length), /^[ \t]*：“先等等。”$/u)
      assert.doesNotMatch(delivery.prompt, /萧天策_将军盔甲保持对应参考图的造型，是本镜画内发声者/u)
      assert.deepEqual(delivery.voices.map(group => group.asset.id), ['gu', 'xiao'])
      assert.deepEqual(getScriptVideoVoiceInputs(edited, assets, request), getScriptVideoVoiceInputs(card, assets, request))
    }
  }
})

test('续接和光线帧编号与专用语义集中在正文前，语音和素材附件顺序仍相同', () => {
  const frameOptions = {
    ...options, stylePreset,
    continuation: { previousCardId: 'prior', imageUrl: '/static/videos/tail.jpg', mode: 'reference' as const, manualSeconds: 2.25 },
    lightingRanges: [{ startShot: 1, endShot: 2, sceneName: '北城门', lighting: '延续午后侧前方日光。', imageUrl: '/static/videos/light.jpg' }],
  }
  const guide = buildScriptVideoDelivery(card, assets, frameOptions)
  const inline = buildScriptVideoDelivery(card, assets, { ...frameOptions, promptMode: 'inline' })
  assert.match(guide.prompt, /@图片5 是续接参考图。/u)
  assert.match(guide.prompt, /@图片6 是北城门的光线与影调参考图。/u)
  assert.match(guide.prompt, /以@图片5作为本段首帧.*手动选取的续接画面/u)
  assert.match(guide.prompt, /用@图片6参考同场人物的受光方向、阴影、曝光与色调/u)
  assert.ok(guide.prompt.indexOf('以@图片5') < guide.prompt.indexOf('暖色电影光线'))
  assert.ok(guide.prompt.indexOf('用@图片6') < guide.prompt.indexOf('暖色电影光线'))
  assert.doesNotMatch(bodyOf(guide.prompt), /@图片\d+/u)
  assert.deepEqual(guide.openingFrame, inline.openingFrame)
  assert.deepEqual(guide.lightingImages, inline.lightingImages)
  assert.deepEqual(guide.lightingRanges, inline.lightingRanges)
})

test('手改最终提示词会补上后来出图的绑定素材，并保留手改正文', () => {
  const actor: ScriptVideoDeliveryAsset = {
    id: 'actor', name: '方闲·常服', kind: 'character', image: '/static/uploads/actor.png',
  }
  const scene: ScriptVideoDeliveryAsset = {
    id: 'scene', name: '客栈大堂', kind: 'scene', image: '/static/uploads/scene.png',
  }
  const text = '画面保持暖色，方闲走进大堂。'
  const clip: ScriptVideoDeliveryCard = {
    duration: 5, assetIds: [actor.id, scene.id],
    prompt: '镜头 01（0–5秒）\n画面与动作：@方闲·常服走进@客栈大堂。',
    shots: [{ duration: 5, visualAssetIds: [actor.id, scene.id] }],
    finalPromptEdit: { text, references: [] },
  }
  const settings = { ...options, preview: true as const }
  const afterActorImage = buildScriptVideoDelivery(clip, [actor, { ...scene, image: '' }], settings)
  assert.deepEqual(afterActorImage.images.map(asset => asset.id), ['actor'])
  assert.match(afterActorImage.prompt, /^参考素材：\n@图片1 是 方闲·常服 的人物造型参考图。/u)
  assert.ok(afterActorImage.prompt.endsWith('\n\n' + text))

  const saved = {
    ...clip,
    finalPromptEdit: {
      text: afterActorImage.prompt.replace('的人物造型参考图', '的手改造型说明'),
      references: [{ tag: '@图片1', key: 'image:actor', name: actor.name }],
    },
  }
  const afterSceneImage = buildScriptVideoDelivery(saved, [actor, scene], settings)
  assert.deepEqual(afterSceneImage.images.map(asset => asset.id), ['scene', 'actor'])
  assert.equal(afterSceneImage.prompt, '参考素材：\n@图片1 是 客栈大堂 的场景布局参考图。\n@图片2 是 方闲·常服 的手改造型说明。\n\n' + text)

  const removedTag = { ...saved, finalPromptEdit: { ...saved.finalPromptEdit, text } }
  assert.equal(buildScriptVideoDelivery(removedTag, [actor, { ...scene, image: '' }], settings).prompt, text)
})

test('旧的手改提示词去掉参考图镜头编号和模型音色说明，保留正文', () => {
  const body = '\r\n\r\n音效：钟声用于镜头 2。\r\n画面与动作：保留自定义构图。\r\n配音指导：由模型生成音色时压低嗓音。'
  const references = [
    { tag: '@图片1', key: 'image:yard', name: '北城门' },
    { tag: '@图片2', key: 'image:gu', name: '顾凌天_黑色锦袍' },
  ]
  const examples = [
    ['reference-guide', '参考素材：\r\n@图片1 是 北城门 的场景布局参考图，用于镜头 1、2。\r\n@图片2 是 顾凌天_黑色锦袍 的人物造型参考图，用于镜头 2',
      '参考素材：\r\n@图片1 是 北城门 的场景布局参考图。\r\n@图片2 是 顾凌天_黑色锦袍 的人物造型参考图'],
    ['inline', '@图片1 北城门（场景布局，用于镜头 1、2），@图片2 顾凌天_黑色锦袍（人物造型，用于镜头 2）',
      '@图片1 北城门（场景布局），@图片2 顾凌天_黑色锦袍（人物造型）'],
  ] as const
  const assetIds = ['yard', 'gu']
  const selected = { ...card, assetIds, shots: [{ duration: 6, visualAssetIds: assetIds }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍站在@北城门。' }
  for (const [promptMode, original, expected] of examples) {
    const request = { ...options, promptMode }
    const prefix = promptMode === 'inline' ? '@图片2' : ''
    const obsoleteVoiceNote = prefix + '顾凌天_黑色锦袍由模型生成音色，遵循本段的角色和表演设定，各镜保持同一音色。'
    const edited = { ...selected, finalPromptEdit: { text: original + '\r\n' + obsoleteVoiceNote + body, references } }
    const delivery = buildScriptVideoDelivery(edited, assets, request)
    assert.equal(delivery.prompt, expected + body)
    assert.equal(buildScriptVideoDelivery(edited, assets, { ...request, preview: true }).prompt, delivery.prompt)
    assert.deepEqual(delivery.imageBindings, [{ assetId: 'yard', index: 1 }, { assetId: 'gu', index: 2 }])
  }
})

test('已切换项目风格的旧手改提示词更新前置风格段并保留手改文字', () => {
  const previous = getScriptVideoStylePreset('warm')!
  const next = getScriptVideoStylePreset('cool')!
  const lightingRanges = [{ startShot: 1, endShot: 1, sceneName: '客栈大堂', lighting: '清晨，窗向冷灰天光掠过木桌' }]
  const styleBlock = (preset: typeof previous) => sceneGradedStyle(scriptVideoPromptStylePrefix(preset), lightingRanges).replaceAll('\r\n', '\n')
  const lead = '分镜光线与影调（各条仅用于标明的镜头）：\n镜头1「客栈大堂」：清晨，窗向冷灰天光掠过木桌。\n\n'
  const body = '\n\n←承上：客栈大堂。\n镜头01（0–5秒）\n画面与动作：手改的窗边构图。'
  const clip: ScriptVideoDeliveryCard = {
    duration: 5, assetIds: [], prompt: '镜头 01（0–5秒）\n画面与动作：窗边。', shots: [{ duration: 5 }],
    finalPromptEdit: { text: lead + styleBlock(previous) + body, references: [] },
  }
  const delivery = buildScriptVideoDelivery(clip, [], { ...options, stylePreset: next, lightingRanges })
  assert.equal(delivery.prompt, lead + styleBlock(next) + body)
})

test('上传角色音色后把新音频补入手改稿的素材说明', () => {
  const actor: ScriptVideoDeliveryAsset = {
    id: 'actor', name: '方闲·常服', kind: 'character', image: '/static/uploads/actor.png',
    voiceAudio: { url: '/static/uploads/actor.wav', name: '方闲.wav' },
  }
  const dialogue = '方闲·常服：“两间客房。”'
  const guide = '@图片1 是 方闲·常服 的手改造型说明。'
  const text = '画面保持暖色，方闲走进大堂。'
  const clip: ScriptVideoDeliveryCard = {
    duration: 5, assetIds: [actor.id],
    prompt: '镜头 01（0–5秒）\n画面与动作：@方闲·常服走进大堂。\n对白：' + dialogue,
    shots: [{ duration: 5, visualAssetIds: [actor.id], speakerAssetIds: [actor.id], dialogue }],
    finalPromptEdit: {
      text: `参考素材：\n${guide}\n\n${text}`,
      references: [{ tag: '@图片1', key: 'image:actor', name: actor.name }],
    },
  }
  const delivered = buildScriptVideoDelivery(clip, [actor], options)
  assert.deepEqual(delivered.voices.map(({asset}) => asset.id), ['actor'])
  assert.equal(delivered.prompt, `参考素材：\n${guide}\n@音频1 是 方闲·常服 的配音音色参考，只参考音色，不照搬音频中的内容。\n\n${text}`)

  const references = [...clip.finalPromptEdit!.references, { tag: '@音频2', key: 'audio:actor', name: actor.name }]
  const kept = { ...clip, finalPromptEdit: { text: clip.finalPromptEdit!.text, references } }
  assert.equal(buildScriptVideoDelivery(kept, [actor], options).prompt, kept.finalPromptEdit.text)
})

test('手改最终提示词按素材身份重新编号，并去掉手改稿未引用的上传件', () => {
  const upload = { id: 'upload', name: '旧构图稿', kind: 'prop', image: '/static/uploads/old.png', requiresPromptMention: true as const }
  const sound = { id: 'sound', name: '旧环境音', kind: 'audio', image: '', requiresPromptMention: true as const,
    voiceAudio: { url: '/static/uploads/old.wav', name: '旧环境音.wav' } }
  const detail = { id: 'detail', name: '绣春刀局部', kind: 'prop', image: assets[3].image }
  const excluded = { id: 'exclude', name: '无用道具', kind: 'prop', image: '/static/uploads/excluded.png' }
  const catalog = [...assets, upload, sound, detail, excluded]
  const edited = {
    ...card, assetIds: [...card.assetIds, upload.id, sound.id], manualAssetIds: [upload.id, sound.id], excludedAssetIds: [excluded.id],
    prompt: card.prompt.replace('按住', '参考@旧构图稿与@旧环境音，按住'),
    finalPromptEdit: {
      text: '从@图片8接戏，光线跟随@图片9。看@绣春刀局部，演员声音参考@音频10。保留@图片7旧纸伞和@无用道具的文字说明。',
      references: [
        ...assets.map((asset, i) => ({ tag: `@图片${i + 1}`, key: `image:${asset.id}`, name: asset.name })),
        { tag: '@图片8', key: 'continuation', name: '上一段成片尾帧' },
        { tag: '@图片9', key: 'lighting:1', name: '北城门光线参考图' },
        { tag: '@音频10', key: 'audio:gu', name: '顾凌天_黑色锦袍' },
        { tag: '@音频11', key: 'audio:xiao', name: '萧天策_将军盔甲' },
        { tag: '@图片7', key: 'image:removed', name: '旧纸伞' },
      ],
    },
  }
  const frames = {
    stylePreset, continuation: { previousCardId: 'prior', imageUrl: '/static/videos/tail.jpg', mode: 'reference' as const },
    lightingRanges: [{ startShot: 1, endShot: 2, sceneName: '北城门', imageUrl: '/static/videos/light.jpg' }],
  }
  for (const promptMode of ['inline', 'reference-guide'] as const) {
    const delivery = buildScriptVideoDelivery(edited, catalog, { ...options, ...frames, promptMode })
    assert.deepEqual(delivery.images.map(asset => asset.id), ['sword'])
    assert.deepEqual(delivery.voices.map(voice => voice.asset.id), ['gu', 'xiao'])
    const detailIndex = delivery.imageBindings.find(binding => binding.assetId === detail.id)?.index
    assert.equal(detailIndex, 1)
    assert.equal(detailIndex, delivery.imageBindings.find(binding => binding.assetId === 'sword')?.index)
    if (promptMode === 'inline') {
      assert.equal(delivery.prompt, `暖色电影光线，禁止字幕。\n\n从@图片2接戏，光线跟随@图片3。看@图片${detailIndex}绣春刀局部，演员声音参考@音频1。保留旧纸伞和无用道具的文字说明。`)
      assert.equal(delivery.prompt.slice(delivery.bodyStart ?? 0), `从@图片2接戏，光线跟随@图片3。看@图片${detailIndex}绣春刀局部，演员声音参考@音频1。保留旧纸伞和无用道具的文字说明。`)
    } else {
      assert.match(delivery.prompt, new RegExp(`^参考素材：\\n@图片${detailIndex} 是 绣春刀`))
      assert.ok(delivery.prompt.endsWith('从@图片2接戏，光线跟随@图片3。看绣春刀局部，演员声音参考@音频1。保留旧纸伞和无用道具的文字说明。'))
    }
    assert.deepEqual(delivery.warnings, ['最终提示词中的参考素材「旧纸伞」当前不可用。', '最终提示词中的参考素材「无用道具」当前不可用。'])
  }
})

test('独立手选声音在前置区明确对应说话角色，正文去掉音色标记', () => {
  const picked: ScriptVideoDeliveryAsset = { id: 'picked', name: '沉稳男声', kind: 'audio', image: '',
    voiceAudio: { url: '/static/uploads/picked.wav', name: '沉稳.wav' } }
  const manual = { ...card, assetIds: [...card.assetIds, picked.id],
    prompt: card.prompt.replace('@顾凌天_黑色锦袍：“', '@顾凌天_黑色锦袍 @沉稳男声：“') }
  const built = buildScriptVideoDelivery(manual, [...assets, picked], options)
  assert.deepEqual(built.voices.map(group => group.asset.id), ['xiao', 'picked'])
  assert.match(built.prompt, /@音频2 是 顾凌天_黑色锦袍 的配音音色参考（声音素材：沉稳男声）/u)
  assert.match(bodyOf(built.prompt), /顾凌天_黑色锦袍：“萧将军，退下。”/u)
  assert.match(bodyOf(built.prompt), /萧天策_将军盔甲\(OS\) ：“先等等。”/u)
  assert.doesNotMatch(bodyOf(built.prompt), /@音频\d+|沉稳男声/u)
})

test('同角色手选两种声音时用纯音色名区分对白，编号仍只在开头', () => {
  const tracks: ScriptVideoDeliveryAsset[] = ['平静男声', '急促男声'].map((name, i) => ({
    id: 'voice-' + i, name, kind: 'audio', image: '',
    voiceAudio: { url: `/static/uploads/take-${i}.wav`, name: name + '.wav' },
  }))
  const lines = ['@顾凌天_黑色锦袍 @平静男声：“请坐。”', '@顾凌天_黑色锦袍 @急促男声：“快走！”']
  const selected: ScriptVideoDeliveryCard = {
    ...card, assetIds: ['gu', ...tracks.map(track => track.id)],
    shots: lines.map(dialogue => ({ duration: 3, dialogue, speakerAssetIds: ['gu'] })),
    prompt: [
      '镜头 01（0–3秒）', '画面与动作：@顾凌天_黑色锦袍抬手。', `对白／音效：${lines[0]}`,
      '镜头 02（3–6秒）', '画面与动作：@顾凌天_黑色锦袍大步往外走。', `对白／音效：${lines[1]}`,
    ].join('\n'),
  }
  const built = buildScriptVideoDelivery(selected, [...assets, ...tracks], options)
  assert.deepEqual(built.voices.map(group => group.asset.id), ['voice-0', 'voice-1'])
  assert.match(built.prompt, /@音频1 是 顾凌天_黑色锦袍 的配音音色参考（声音素材：平静男声）/u)
  assert.match(built.prompt, /@音频2 是 顾凌天_黑色锦袍 的配音音色参考（声音素材：急促男声）/u)
  const body = bodyOf(built.prompt)
  assert.match(body, /对白／音效：顾凌天_黑色锦袍（使用平静男声音色）：“请坐。”/u)
  assert.match(body, /对白／音效：顾凌天_黑色锦袍（使用急促男声音色）：“快走！”/u)
  assert.doesNotMatch(body, /@/u)
})

test('画外对白、旁白、原话及音效不因素材说明模式丢失', () => {
  const offscreen = { ...card, prompt: card.prompt.replace('@顾凌天_黑色锦袍：“萧将军，退下。”',
    '@顾凌天_黑色锦袍（画外）：“图1是题目，音频1是答案。”；旁白：“城门未开。”；音效：衣甲摩擦。') }
  const built = buildScriptVideoDelivery(offscreen, assets, options)
  assert.match(bodyOf(built.prompt), /顾凌天_黑色锦袍（画外）：“图1是题目，音频1是答案。”/u)
  assert.match(bodyOf(built.prompt), /旁白：“城门未开。”/u)
  assert.match(bodyOf(built.prompt), /音效：衣甲摩擦。/u)
  assert.doesNotMatch(bodyOf(built.prompt), /@(?:图片|音频)\d+/u)
})

test('没有角色归属的独立音效仍说明为声音参考，不改成角色配音', () => {
  const sound = { id: 'drum', name: '鼓点', kind: 'audio', image: '',
    voiceAudio: { url: '/static/uploads/drum.wav', name: '鼓点.wav' } }
  const built = buildScriptVideoDelivery({ duration: 6, assetIds: ['drum'], shots: [],
    manuallyAdded: true, prompt: '音效：@鼓点。' }, [sound], options)
  assert.match(built.prompt, /@音频1 是 鼓点 的声音参考，按本段标注使用。/u)
  assert.match(built.prompt, /音效：鼓点。/u)
  assert.doesNotMatch(built.prompt, /配音音色参考/u)
})

test('同一声音文件只提交一次，说明仍列全角色，不把普通名字或台词变成资源引用', () => {
  const sameAudio = assets.map(asset => asset.id === 'xiao' ? { ...asset, voiceAudio: assets[1].voiceAudio } : asset)
  const built = buildScriptVideoDelivery(card, sameAudio, options)
  assert.equal(built.voices.length, 1)
  assert.match(built.prompt, /@音频1 是 顾凌天_黑色锦袍、萧天策_将军盔甲 的配音音色参考/u)
  assert.match(bodyOf(built.prompt), /萧天策_将军盔甲\(OS\) ：“先等等。”/u)
  assert.doesNotMatch(bodyOf(built.prompt), /@音频\d+/u)
})

test('各服务显式选择素材说明时沿用原生标签，未指定模式的纯构建继续沿用逐处引用', () => {
  for (const [providerOptions, picture, audio] of [
    [{ provider: 'jimeng', model: 'jimeng-seedance-2.5' }, '@图片', '@音频'],
    [{ provider: 'volcengine', model: 'doubao-seedance-2-5-260628' }, '@图片', '@音频'],
    [{ provider: 'aicost', model: 'seedance2.5-ae-480p' }, '@图片', '@音频'],
    [{ provider: 'aicost', model: 'minimax-h3' }, '<Picture ', '<Audio '],
    [{ provider: 'aicost', model: 'wan3.0-720p-3' }, '图', '音频'],
    [{ provider: 'minimax', model: 'wf-minimax-h3' }, '<Picture ', '<Audio '],
    [{ provider: 'aliyun', model: 'wan3.0-video' }, '图', '音频'],
    [{ provider: 'libtv', model: 'star-video2.5' }, '@图片', '@音频'],
    [{}, '@图片', '@音频'],
  ] as const) {
    const original = buildScriptVideoDelivery(card, assets, providerOptions)
    assert.deepEqual(buildScriptVideoDelivery(card, assets, { ...providerOptions, promptMode: 'inline' }), original)
    const guide = buildScriptVideoDelivery(card, assets, { ...providerOptions, promptMode: 'reference-guide' })
    assert.ok(guide.prompt.startsWith('参考素材：\n' + picture + '1'))
    assert.ok(guide.prompt.includes(audio + '1' + (audio.startsWith('<') ? '>' : '') + ' 是 顾凌天_黑色锦袍 的配音音色参考'))
    const body = bodyOf(guide.prompt)
    assert.doesNotMatch(body, /(?:@?图(?:片)?|@?音频)\d+|<(?:Picture|Audio) \d+>|@顾凌天_黑色锦袍/u)
    assert.ok(body.includes('顾凌天_黑色锦袍：'))
    assert.ok(body.includes('萧将军，退下。'))
    assert.ok(body.includes('先等等。'))
    assert.doesNotMatch(body, /�/u)
  }
})

test('Seedance素材说明保留实际人声表演主体与随后现场台词，笑声镜头不添加闭口命令', () => {
  const dialogue = '顾凌天短促发笑。萧天策：“住手。”'
  const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu', 'xiao'],
    shots: [{ duration: 6, dialogue }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍望向@萧天策_将军盔甲。\n对白／音效：' + dialogue }
  const built = buildScriptVideoDelivery(selected, assets, { provider: 'libtv', model: 'star-video2.5', promptMode: 'reference-guide' })
  assert.deepEqual(built.voices.map(group => group.asset.id), ['gu', 'xiao'])
  assert.match(built.prompt, /顾凌天短促发笑。萧天策：\{住手。\}/u)
  assert.match(built.prompt, /萧天策保持对应参考图的造型，说出本镜标注的台词。/u)
  assert.doesNotMatch(built.prompt, /嘴唇闭合|是本镜画内发声者/u)
})

test('素材说明上传本段已绑定但正文未提到的图片，不扩展未绑定图库或明确排除项', () => {
  const additions: ScriptVideoDeliveryAsset[] = [
    { id: 'horse', name: '白马', kind: 'creature', image: '/static/uploads/horse.jpg' },
    { id: 'excluded', name: '已排除玉佩', kind: 'prop', image: '/static/uploads/excluded.jpg' },
    { id: 'library-only', name: '库中长枪', kind: 'prop', image: '/static/uploads/library-only.jpg' },
  ]
  const selected: ScriptVideoDeliveryCard = { duration: 6,
    assetIds: ['gu', 'sword', 'xiao', 'horse', 'excluded'], excludedAssetIds: ['excluded'],
    shots: [{ duration: 6, dialogue: '顾凌天：“退下。”', speakerAssetIds: ['gu'] }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍抬眼。\n对白／音效：@顾凌天_黑色锦袍：“退下。”' }
  const built = buildScriptVideoDelivery(selected, [...assets, ...additions], options)
  assert.deepEqual(built.images.map(asset => asset.id), ['gu', 'xiao', 'horse', 'sword'])
  assert.match(built.prompt, /@图片3 是 白马 的生物外形参考图（是否出镜以当前分镜为准）。/u)
  assert.match(built.prompt, /@图片4 是 绣春刀 的道具形态参考图（是否出镜以当前分镜为准）。/u)
  assert.doesNotMatch(built.prompt, /已排除玉佩|库中长枪/u)
  assert.deepEqual(built.voices.map(group => group.asset.id), ['gu'], '补全沉默角色图片不能附带其声音')
  assert.deepEqual(getScriptVideoMaterialUse(selected, [...assets, ...additions], options).imageIds, ['gu', 'sword', 'xiao', 'horse'])
  const inline = buildScriptVideoDelivery(selected, [...assets, ...additions], { ...options, promptMode: 'inline' })
  assert.deepEqual(inline.images.map(asset => asset.id), ['gu'], '逐处引用模式仍按正文选图')
})

test('旧稿只用来交代机位的看客群不进参考图，真正出镜和发声的资产仍保留', () => {
  const crowd: ScriptVideoDeliveryAsset = { id: 'crowd', name: '茶铺喝茶看客群', kind: 'character', image: '/static/uploads/crowd.jpg' }
  const camera = '中近景，机位摆在@茶铺喝茶看客群背后，缓慢推近。'
  const action = '@顾凌天_黑色锦袍按住@绣春刀。'
  const dialogue = '@顾凌天_黑色锦袍：“慢慢来。”'
  const cameraLine = `景别／机位／运动：${camera}`
  const shotHeader = '镜头 01（0–6秒）'
  const actionLine = `画面与动作：${action}`
  const dialogueLine = `对白／音效：${dialogue}`
  const prompt = [shotHeader, cameraLine, actionLine, dialogueLine].join('\n')
  const dirtyShotIds = ['crowd', 'gu', 'sword']
  const cases = [
    { name: '旧卡片绑定', body: prompt, shotCamera: camera, visualAssetIds: ['gu', 'sword'] },
    { name: '旧镜头绑定', body: prompt, shotCamera: camera, visualAssetIds: dirtyShotIds },
    { name: '仅结构化动作', body: [shotHeader, dialogueLine].join('\n'), shotCamera: camera },
    { name: '仅结构化机位且未加标记', body: [shotHeader, actionLine, dialogueLine].join('\n'),
      shotCamera: camera.replace('@', ''), visualAssetIds: dirtyShotIds },
    { name: '机位跨行续写', body: [shotHeader, '景别／机位／运动：中近景。', '由@茶铺喝茶看客群背后缓推。', actionLine, dialogueLine].join('\n'),
      visualAssetIds: dirtyShotIds },
  ]
  for (const { name, body, shotCamera, visualAssetIds } of cases) {
    const legacy: ScriptVideoDeliveryCard = {
      duration: 6, assetIds: dirtyShotIds,
      shots: [{ duration: 6, camera: shotCamera, action, dialogue, visualAssetIds, speakerAssetIds: ['gu'] }],
      prompt: body,
    }
    for (const promptMode of ['reference-guide', 'inline'] as const) {
      const delivery = buildScriptVideoDelivery(legacy, [...assets, crowd], { ...options, promptMode })
      assert.deepEqual(delivery.images.map(asset => asset.id), ['gu', 'sword'], `${name} ${promptMode}`)
      assert.deepEqual(delivery.voices.map(group => group.asset.id), ['gu'])
      if (body.includes(cameraLine)) assert.match(delivery.prompt, /机位摆在茶铺喝茶看客群背后，缓慢推近。/u)
      if (name === '机位跨行续写') assert.match(delivery.prompt, /由茶铺喝茶看客群背后缓推。/u)
      assert.match(delivery.prompt, /“慢慢来。”/u)
    }
  }
})

test('镜头参照同一资产时，实际出镜、发声或人工选用仍然有效', () => {
  const crowd: ScriptVideoDeliveryAsset = { id: 'crowd', name: '茶铺喝茶看客群', kind: 'character', image: '/static/uploads/crowd.jpg',
    voiceAudio: { url: '/static/uploads/crowd.wav', name: '看客群.wav' } }
  const camera = '镜头由@茶铺喝茶看客群后方推近。'
  const look = '画面与动作：@顾凌天_黑色锦袍回头。'
  const response = '@茶铺喝茶看客群：“好！”'
  const legacy: ScriptVideoDeliveryCard = {
    duration: 6, assetIds: ['crowd', 'gu'],
    shots: [{ duration: 6, camera, action: look, dialogue: '无台词。', visualAssetIds: ['crowd', 'gu'] }],
    prompt: `镜头 01（0–6秒）\n景别／机位／运动：${camera}\n${look}`,
  }
  const catalog = [...assets, crowd]
  const onScreen = { ...legacy, prompt: legacy.prompt + '\n画面与动作：@茶铺喝茶看客群抬手。' }
  assert.ok(buildScriptVideoDelivery(onScreen, catalog, options).images.some(asset => asset.id === crowd.id))

  const speaking = { ...legacy, shots: [{ ...legacy.shots[0], dialogue: response, speakerAssetIds: ['crowd'] }],
    prompt: legacy.prompt + `\n对白／音效：${response}` }
  const delivery = buildScriptVideoDelivery(speaking, catalog, options)
  assert.ok(delivery.images.some(asset => asset.id === crowd.id))
  assert.deepEqual(delivery.voices.map(group => group.asset.id), ['crowd'])

  const confirmed: ScriptVideoDeliveryCard = {
    ...legacy,
    assetBindingRequirements: [{ key: 'crowd', label: crowd.name, kind: 'character', candidateIds: [crowd.id], assetId: crowd.id, confirmed: true }],
  }
  assert.ok(buildScriptVideoDelivery(confirmed, catalog, options).images.some(asset => asset.id === crowd.id))

  const manualBinding = { ...legacy, manualAssetIds: [crowd.id] }
  for (const promptMode of ['reference-guide', 'inline'] as const) {
    const delivery = buildScriptVideoDelivery(manualBinding, catalog, { ...options, promptMode })
    assert.ok(delivery.images.some(asset => asset.id === crowd.id), promptMode)
  }

  const manual = { ...legacy, assetIds: ['crowd'], shots: [], manuallyAdded: true as const, prompt: `机位：${camera}` }
  assert.deepEqual(buildScriptVideoDelivery(manual, [crowd], options).images.map(asset => asset.id), ['crowd'])
})

test('画面与动作写出已绑定背景人物的完整名称时，补齐旧镜头漏掉的参考图', () => {
  const crowd: ScriptVideoDeliveryAsset = { id: 'crowd', name: '茶铺喝茶看客群', kind: 'character', image: '/static/uploads/crowd.jpg' }
  const otherCrowd: ScriptVideoDeliveryAsset = { ...crowd, id: 'other-crowd', name: '街口看客群', image: '/static/uploads/other-crowd.jpg' }
  const action = '@顾凌天_黑色锦袍抬手，茶铺喝茶看客群在背景中起身让路。'
  for (const visualAssetIds of [[], ['gu']]) {
    const selected: ScriptVideoDeliveryCard = {
      duration: 6, assetIds: ['gu', crowd.id],
      shots: [{ duration: 6, action, visualAssetIds }],
      prompt: `镜头 01（0–6秒）\n画面与动作：${action}`,
    }
    for (const promptMode of ['reference-guide', 'inline'] as const) {
      const delivery = buildScriptVideoDelivery(selected, [...assets, crowd, otherCrowd], { ...options, promptMode })
      assert.deepEqual(delivery.images.map(asset => asset.id), ['gu', crowd.id], `${promptMode} ${JSON.stringify(visualAssetIds)}`)
      assert.deepEqual(delivery.imageBindings, [{ assetId: 'gu', index: 1 }, { assetId: crowd.id, index: 2 }])
      if (promptMode === 'inline') assert.match(bodyOf(delivery.prompt), /@图片2茶铺喝茶看客群在背景中起身让路。/u)
      else assert.match(bodyOf(delivery.prompt), /，茶铺喝茶看客群在背景中起身让路。/u)
    }
  }
})

test('补全图片按相同文件去重，素材别名共用编号且后续音频次序不受影响', () => {
  const sameImage: ScriptVideoDeliveryAsset = { ...assets[3], id: 'sword-alias', name: '另一把绣春刀' }
  const selected = { ...card, assetIds: ['gu', 'sword', 'sword-alias'], shots: [{ duration: 6, dialogue: '顾凌天：“退下。”' }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍抬眼。\n对白／音效：@顾凌天_黑色锦袍：“退下。”' }
  const built = buildScriptVideoDelivery(selected, [...assets, sameImage], options)
  assert.deepEqual(built.images.map(asset => asset.id), ['gu', 'sword'])
  assert.deepEqual(built.imageBindings, [{ assetId: 'gu', index: 1 }, { assetId: 'sword', index: 2 }, { assetId: 'sword-alias', index: 2 }])
  assert.match(built.prompt, /@图片2 是 绣春刀 的道具形态参考图（是否出镜以当前分镜为准）。/u)
  assert.match(built.prompt, /@图片2 是 另一把绣春刀 的道具形态参考图（是否出镜以当前分镜为准）。/u)
  assert.deepEqual(built.voices.map(group => group.asset.id), ['gu'])

  const cameraOnlyAlias = { ...selected, prompt: selected.prompt.replace('画面与动作：@顾凌天_黑色锦袍抬眼。',
    '机位：贴着@另一把绣春刀向前。\n画面与动作：@顾凌天_黑色锦袍按住@绣春刀。') }
  const filtered = buildScriptVideoDelivery(cameraOnlyAlias, [...assets, sameImage], options)
  assert.deepEqual(filtered.images.map(asset => asset.id), ['gu', 'sword'])
  assert.deepEqual(filtered.imageBindings, [{ assetId: 'gu', index: 1 }, { assetId: 'sword', index: 2 }])
})

test('自由提示词补全已选角色图时，不为未讲话角色发送音色文件，音频视图和摘要也一致', () => {
  const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu', 'xiao', 'sword'], shots: [],
    prompt: '画面与动作：@顾凌天_黑色锦袍抬眼。' }
  const built = buildScriptVideoDelivery(selected, assets, options)
  assert.deepEqual(built.images.map(asset => asset.id), ['gu', 'xiao', 'sword'])
  assert.deepEqual(built.voices, [])
  assert.deepEqual(getScriptVideoPromptVoices(selected, assets, options), [])
  assert.equal(getScriptVideoVoiceInputs(selected, assets, options).size, 0)
  assert.doesNotMatch(built.prompt, /@音频\d+/u)
  const inline = buildScriptVideoDelivery(selected, assets, { ...options, promptMode: 'inline' })
  assert.deepEqual(inline.images.map(asset => asset.id), ['gu', 'xiao', 'sword'])
  assert.deepEqual(inline.voices.map(group => group.asset.id), ['gu', 'xiao'], '旧逐处模式继续保留旧自由提示词的声音兜底')
})

test('已绑定但未在正文引用的独立音频进入素材区，不生成额外说话人或台词', () => {
  const sounds: ScriptVideoDeliveryAsset[] = ['drum', 'excluded-sound', 'library-sound'].map(id => ({
    id, name: id, kind: 'audio', image: '', voiceAudio: { url: '/static/uploads/' + id + '.wav', name: id },
  }))
  const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu', 'xiao', 'drum', 'excluded-sound'],
    excludedAssetIds: ['excluded-sound'], shots: [{ duration: 6, dialogue: '顾凌天：“退下。”', speakerAssetIds: ['gu'] }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍抬眼。\n对白／音效：@顾凌天_黑色锦袍：“退下。”' }
  const built = buildScriptVideoDelivery(selected, [...assets, ...sounds], options)
  assert.deepEqual(built.voices.map(group => group.asset.id), ['gu', 'drum'])
  assert.match(built.prompt, /@音频2 是 drum 的声音参考，按本段标注使用。/u)
  assert.doesNotMatch(bodyOf(built.prompt), /@音频2|drum|excluded-sound|library-sound/u)
  assert.doesNotMatch(built.prompt, /excluded-sound|library-sound|萧天策_将军盔甲 的配音/u)
  assert.deepEqual(getScriptVideoPromptVoices(selected, [...assets, ...sounds], options).map(group => group.asset.id), ['gu', 'drum'])
  assert.deepEqual([...getScriptVideoVoiceInputs(selected, [...assets, ...sounds], options).keys()], ['gu', 'drum'])
  const inline = buildScriptVideoDelivery(selected, [...assets, ...sounds], { ...options, promptMode: 'inline' })
  assert.deepEqual(inline.voices.map(group => group.asset.id), ['gu'])
})

test('素材说明不会把正文隐式提及的未绑定人物自动加入上传，预览保留警告', () => {
  const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu'], shots: [{ duration: 6, dialogue: '无对白。' }],
    prompt: '镜头 01（0–6秒）\n画面与动作：顾凌天看着萧天策。\n对白／音效：无对白。' }
  assert.throws(() => buildScriptVideoDelivery(selected, assets, options), /萧天策.*尚未绑定/u)
  const preview = buildScriptVideoDelivery(selected, assets, { ...options, preview: true })
  assert.deepEqual(preview.images.map(asset => asset.id), ['gu'])
  assert.ok(preview.warnings?.some(message => message.includes('萧天策')))
})

for (const providerOptions of [
  { provider: 'libtv', model: 'star-video2.5' },
  { provider: 'aicost', model: 'seedance2.5-ae-480p' },
  { provider: 'volcengine', model: 'doubao-seedance-2-5-260628' },
]) {
  test(providerOptions.provider + '素材说明仍识别实际说话角色，保留口型保护、前镜动作主体及原台词', () => {
    const spoken = '我说；萧天策：退下。'
    const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu', 'xiao'],
      shots: [{ duration: 3, dialogue: '无对白。' },
        { duration: 3, dialogue: '顾凌天：“' + spoken + '”', speakerAssetIds: ['gu'] }],
      prompt: ['镜头 01（0–3秒）', '画面与动作：@顾凌天_黑色锦袍走向@萧天策_将军盔甲。',
        '对白／音效：音效：脚步。', '镜头 02（3–6秒）',
        '画面与动作：@顾凌天_黑色锦袍停在@萧天策_将军盔甲面前。',
        '对白／音效：音效：衣料轻响；', '', '@顾凌天_黑色锦袍【平静】：“' + spoken + '”'].join('\n') }
    const built = buildScriptVideoDelivery(selected, assets, { ...providerOptions, promptMode: 'reference-guide' })
    assert.match(built.prompt, /顾凌天_黑色锦袍是该动作的主体.*由同一人接续下一镜。/u)
    assert.match(built.prompt, /顾凌天_黑色锦袍保持对应参考图的造型，是本镜画内发声者。其他在画人物按本镜安排动作，嘴唇闭合。/u)
    assert.ok(built.prompt.includes('顾凌天_黑色锦袍【平静】：{' + spoken + '}'))
    assert.deepEqual(built.voices.map(group => group.asset.id), ['gu'])
    assert.doesNotMatch(bodyOf(built.prompt), /@(?:图片\d+|音频\d+|顾凌天_黑色锦袍)/u)
    const offscreen = buildScriptVideoDelivery({ ...selected,
      prompt: selected.prompt.replace('【平静】', '（画外）'),
    }, assets, { ...providerOptions, promptMode: 'reference-guide' })
    assert.doesNotMatch(offscreen.prompt, /是本镜画内发声者|是该动作的主体/u)
    assert.ok(offscreen.prompt.includes('顾凌天_黑色锦袍（画外）：{' + spoken + '}'))
  })
}

test('缺图的已绑定图片在预览中给出警告，提交时拒绝静默漏图', () => {
  const selected: ScriptVideoDeliveryCard = { duration: 6, assetIds: ['gu', 'sword'], shots: [{ duration: 6, dialogue: '无对白。' }],
    prompt: '镜头 01（0–6秒）\n画面与动作：@顾凌天_黑色锦袍抬眼。\n对白／音效：无对白。' }
  const catalog = assets.map(asset => asset.id === 'sword' ? { ...asset, image: '' } : asset)
  assert.throws(() => buildScriptVideoDelivery(selected, catalog, options), /找不到.*绣春刀/u)
  const preview = buildScriptVideoDelivery(selected, catalog, { ...options, preview: true })
  assert.ok(preview.warnings?.some(message => message.includes('绣春刀')))
  assert.deepEqual(preview.images.map(asset => asset.id), ['gu'])
})

test('已有手改最终提示词时，在素材说明置前与逐处引用间切换按目标模式重建并保留正文修改', () => {
  const guideInitial = buildScriptVideoDelivery(card, assets, { ...options, stylePreset })
  assert.ok(typeof guideInitial.bodyStart === 'number' && guideInitial.bodyStart > 0)
  const guideBody = guideInitial.prompt.slice(guideInitial.bodyStart)
  assert.doesNotMatch(guideBody, /参考素材：|暖色电影光线|@/u)
  assert.match(guideBody, /望向萧天策_将军盔甲。/u)
  const editedGuideText = guideInitial.prompt.replace('望向萧天策_将军盔甲。', '冷冷望向萧天策_将军盔甲。')
  const cardWithGuideEdit: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: editedGuideText,
      promptMode: 'reference-guide',
      references: guideInitial.imageBindings.map(item => ({
        tag: `@图片${item.index}`, key: `image:${item.assetId}`, name: assets.find(a => a.id === item.assetId)!.name,
      })),
    },
  }
  const switchedToInline = buildScriptVideoDelivery(cardWithGuideEdit, assets, { ...options, stylePreset, promptMode: 'inline' })
  assert.doesNotMatch(switchedToInline.prompt, /^参考素材：/u)
  assert.match(switchedToInline.prompt, /冷冷望向@图片3萧天策_将军盔甲。/u)
  assert.ok(typeof switchedToInline.bodyStart === 'number' && switchedToInline.bodyStart > 0)

  const editedInlineText = switchedToInline.prompt.replace('抬眼。', '缓缓抬眼。')
  const cardWithInlineEdit: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: editedInlineText,
      promptMode: 'inline',
      references: switchedToInline.imageBindings.map(item => ({
        tag: `@图片${item.index}`, key: `image:${item.assetId}`, name: assets.find(a => a.id === item.assetId)!.name,
      })),
    },
  }
  const switchedToGuide = buildScriptVideoDelivery(cardWithInlineEdit, assets, { ...options, stylePreset, promptMode: 'reference-guide' })
  assert.match(switchedToGuide.prompt, /^参考素材：\n@图片1 是 北城门/u)
  assert.match(switchedToGuide.prompt, /缓缓抬眼。/u)
  assert.doesNotMatch(switchedToGuide.prompt.slice(switchedToGuide.bodyStart ?? 0), /@图片\d+|@萧天策_将军盔甲|参考素材：/u)
  assert.match(switchedToGuide.editableBody, /@萧天策_将军盔甲/u)
})

test('全删后重新手写短句自动补回项目风格前缀，引用角色音色不输出重复的音色[...]包裹', () => {
  const rewritten: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: '33 是的弟弟',
      promptMode: 'reference-guide',
      references: [],
    },
  }
  const withStyle = buildScriptVideoDelivery(rewritten, assets, { ...options, stylePreset })
  assert.match(withStyle.prompt, /暖色电影光线，禁止字幕。/u)
  assert.equal(withStyle.prompt.slice(withStyle.bodyStart ?? 0), '33 是的弟弟')

  const inlineRewritten = buildScriptVideoDelivery(rewritten, assets, { ...options, stylePreset, promptMode: 'inline' })
  assert.ok(inlineRewritten.prompt.startsWith('暖色电影光线，禁止字幕。'))
  assert.equal(inlineRewritten.prompt.slice(inlineRewritten.bodyStart ?? 0), '33 是的弟弟')

  const withRoleVoice: ScriptVideoDeliveryCard = {
    ...card,
    finalPromptEdit: {
      text: '@音色[顾凌天_黑色锦袍]',
      promptMode: 'reference-guide',
      references: [{ tag: '@音色[顾凌天_黑色锦袍]', key: 'audio:gu', name: '音色[顾凌天_黑色锦袍]', named: true }],
    },
  }
  const voiceDelivered = buildScriptVideoDelivery(withRoleVoice, assets, { ...options, stylePreset })
  assert.match(voiceDelivered.prompt, /暖色电影光线，禁止字幕。/u)
  assert.match(voiceDelivered.prompt, /@音频1 是 顾凌天_黑色锦袍 的配音音色参考/u)
  assert.doesNotMatch(voiceDelivered.prompt, /音色\[顾凌天_黑色锦袍\]/u)
  assert.equal(voiceDelivered.prompt.slice(voiceDelivered.bodyStart ?? 0), '顾凌天_黑色锦袍的音色')

  // 原有 4 张绑定图全删后只重写 @萧天策_将军盔甲，仅保留 1 张图且编号从 @图片1 起算，占位视频排在最后
  const singleMention: ScriptVideoDeliveryCard = {
    ...card,
    duration: 12,
    finalPromptEdit: {
      text: '@萧天策_将军盔甲',
      promptMode: 'reference-guide',
      references: [
        ...assets.map((asset, i) => ({ tag: `@图片${i + 1}`, key: `image:${asset.id}`, name: asset.name })),
        { tag: '@萧天策_将军盔甲', key: 'image:xiao', name: '萧天策_将军盔甲', named: true },
      ],
    },
  }
  const singleDelivered = buildScriptVideoDelivery(singleMention, assets, {
    ...options, stylePreset, duration: 12, blackVideoReference: true,
  })
  assert.deepEqual(singleDelivered.images.map(asset => asset.id), ['xiao'])
  assert.match(singleDelivered.prompt, /^参考素材：\n@图片1 是 萧天策_将军盔甲 的人物造型参考图。/u)
  assert.doesNotMatch(singleDelivered.prompt, /@图片[234]/u)
  assert.ok(singleDelivered.prompt.indexOf('@音频1') < singleDelivered.prompt.indexOf('@视频1'))
})

test('方案 B（bodyOnly）：一旦改动即严格以编辑正文为准，清空归零、单人无对白不带音频、有对白或配音指令才带音色', () => {
  const emptyEdit: ScriptVideoDeliveryCard = {
    ...card,
    duration: 12,
    finalPromptEdit: { text: '', promptMode: 'reference-guide', bodyOnly: true, references: [] },
  }
  const emptyDelivered = buildScriptVideoDelivery(emptyEdit, assets, { ...options, stylePreset, duration: 12, blackVideoReference: true })
  assert.equal(emptyDelivered.prompt, '')
  assert.deepEqual(emptyDelivered.images, [])
  assert.deepEqual(emptyDelivered.voices, [])
  assert.deepEqual(getScriptVideoMaterialUse(emptyEdit, assets, options).imageIds, [])
  assert.deepEqual(getScriptVideoMaterialUse(emptyEdit, assets, options).speakerIds, [])

  // 只写 @萧天策_将军盔甲（无对白）：只有 1 张图 @图片1、无音频、@视频1 在最后、带项目风格
  const silentSingle: ScriptVideoDeliveryCard = {
    ...card,
    duration: 12,
    finalPromptEdit: {
      text: '@萧天策_将军盔甲',
      promptMode: 'reference-guide',
      bodyOnly: true,
      references: [{ tag: '@萧天策_将军盔甲', key: 'image:xiao', name: '萧天策_将军盔甲', named: true }],
    },
  }
  const silentDelivered = buildScriptVideoDelivery(silentSingle, assets, { ...options, stylePreset, duration: 12, blackVideoReference: true })
  assert.deepEqual(silentDelivered.images.map(asset => asset.id), ['xiao'])
  assert.deepEqual(silentDelivered.voices, [])
  assert.match(silentDelivered.prompt, /^参考素材：\n@图片1 是 萧天策_将军盔甲 的人物造型参考图。\n@视频1 为纯黑占位视频/u)
  assert.match(silentDelivered.prompt, /暖色电影光线，禁止字幕。/u)
  assert.equal(silentDelivered.prompt.slice(silentDelivered.bodyStart), '萧天策_将军盔甲')
  assert.equal(silentDelivered.editableBody, '@萧天策_将军盔甲')

  // 加上对白或仙侠【配音指令】后，仅该说话人自动带音频且 @视频1 排在最后
  const spokenSingle: ScriptVideoDeliveryCard = {
    ...card,
    duration: 12,
    finalPromptEdit: {
      text: '【配音指令】：@萧天策_将军盔甲｜男｜沉稳｜「原地待命。」',
      promptMode: 'reference-guide',
      bodyOnly: true,
      references: [{ tag: '@萧天策_将军盔甲', key: 'image:xiao', name: '萧天策_将军盔甲', named: true }],
    },
  }
  const spokenDelivered = buildScriptVideoDelivery(spokenSingle, assets, { ...options, stylePreset, duration: 12, blackVideoReference: true })
  assert.deepEqual(spokenDelivered.images.map(asset => asset.id), ['xiao'])
  assert.deepEqual(spokenDelivered.voices.map(group => group.asset.id), ['xiao'])
  assert.ok(spokenDelivered.prompt.indexOf('@图片1') < spokenDelivered.prompt.indexOf('@音频1'))
  assert.ok(spokenDelivered.prompt.indexOf('@音频1') < spokenDelivered.prompt.indexOf('@视频1'))
})

test('编辑器上传的自定义参考图直接提取同行的说明到参考素材区并去掉多余尾句，正式道具与行内引用保持正常', () => {
  const layoutRef: ScriptVideoDeliveryAsset = {
    id: 'layout-ref',
    name: '截帧20-9',
    kind: 'prop',
    image: '/static/uploads/frame-20-9.png',
    sourcePath: '截帧20-9.png',
    requiresPromptMention: true,
  }
  const beachRef: ScriptVideoDeliveryAsset = {
    id: 'beach-ref',
    name: 'beach-4405371_1280',
    kind: 'prop',
    image: '/static/uploads/beach.png',
    sourcePath: 'beach-4405371_1280.png',
    requiresPromptMention: true,
  }

  // 1) 行首 "@上传图 说明" 与 "前缀：@上传图，说明" 均直接提取到参考素材，且正文不重复
  const directiveCard: ScriptVideoDeliveryCard = {
    ...card,
    assetIds: ['gu', 'sword', 'layout-ref', 'beach-ref'],
    manualAssetIds: ['layout-ref', 'beach-ref'],
    finalPromptEdit: {
      text: [
        '第1集·分镜1（总时长：29.5秒）',
        '',
        '@beach-4405371_1280 232323',
        '',
        '镜头 01',
        '画面与动作：@顾凌天_黑色锦袍手持@绣春刀。',
        '',
        '人物站位参考：@截帧20-9，但是不能将图片作为第一帧或者视频中的某一帧，只做站位参考',
      ].join('\n'),
      promptMode: 'reference-guide',
      bodyOnly: true,
      references: [
        { tag: '@beach-4405371_1280', key: 'image:beach-ref', name: 'beach-4405371_1280', named: true },
        { tag: '@顾凌天_黑色锦袍', key: 'image:gu', name: '顾凌天_黑色锦袍', named: true },
        { tag: '@绣春刀', key: 'image:sword', name: '绣春刀', named: true },
        { tag: '@截帧20-9', key: 'image:layout-ref', name: '截帧20-9', named: true },
      ],
    },
  }
  const guide = buildScriptVideoDelivery(directiveCard, [...assets, layoutRef, beachRef], options)
  assert.match(guide.prompt, /@图片1 是 顾凌天_黑色锦袍 的人物造型参考图。\n/u)
  assert.match(guide.prompt, /@图片2 232323\n/u)
  assert.match(guide.prompt, /@图片3 是 绣春刀 的道具形态参考图。\n/u)
  assert.match(guide.prompt, /@图片4 人物站位参考，但是不能将图片作为第一帧或者视频中的某一帧，只做站位参考/u)
  assert.doesNotMatch(guide.prompt, /自定义参考图|具体参考方式以正文说明为准|截帧20-9 的道具形态/u)
  // 正文不再重复独立参考说明行，而 editableBody 完整保留原文供编辑器展示
  assert.doesNotMatch(guide.prompt.slice(guide.bodyStart), /232323|截帧20-9|beach-4405371_1280/u)
  assert.match(guide.editableBody, /@beach-4405371_1280 232323/u)
  assert.match(guide.editableBody, /人物站位参考：@截帧20-9/u)

  // 2) 行内嵌在动作句中的自定义参考图不删正文，顶部用简短的「是 名称 参考图。」
  const inlineMentionCard: ScriptVideoDeliveryCard = {
    ...card,
    assetIds: ['gu', 'layout-ref'],
    manualAssetIds: ['layout-ref'],
    finalPromptEdit: {
      text: '镜头 01\n画面与动作：@顾凌天_黑色锦袍按@截帧20-9站位转身。',
      promptMode: 'reference-guide',
      bodyOnly: true,
      references: [
        { tag: '@顾凌天_黑色锦袍', key: 'image:gu', name: '顾凌天_黑色锦袍', named: true },
        { tag: '@截帧20-9', key: 'image:layout-ref', name: '截帧20-9', named: true },
      ],
    },
  }
  const inlineMentionGuide = buildScriptVideoDelivery(inlineMentionCard, [...assets, layoutRef], options)
  assert.match(inlineMentionGuide.prompt, /@图片2 是 截帧20-9 参考图。/u)
  assert.match(inlineMentionGuide.prompt.slice(inlineMentionGuide.bodyStart), /顾凌天_黑色锦袍按截帧20-9站位转身。/u)

  // 3) 逐处引用（Seedance 2.5）使用简短（参考图）
  const inlineMode = buildScriptVideoDelivery(
    { ...inlineMentionCard, finalPromptEdit: { ...inlineMentionCard.finalPromptEdit!, promptMode: 'inline' } },
    [...assets, layoutRef],
    { ...options, provider: 'aicost', model: 'seedance2.5-ae-480p', promptMode: 'inline' },
  )
  assert.match(inlineMode.prompt, /@图片2 截帧20-9（参考图）/u)
})
