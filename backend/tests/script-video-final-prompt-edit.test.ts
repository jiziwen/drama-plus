import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { normalizeScriptVideoFinalPromptEdit, resolveScriptVideoFinalPromptEdit, splitScriptVideoDeliveryPrefix, syncScriptVideoFinalPromptEditDisplay } from '../src/services/script-video-final-prompt-edit'
import { ScriptVideoStore, scriptVideoReferencedAssetIds } from '../src/services/script-video-store'
import { diffScriptVideoChanges } from '../src/services/script-video-sync'

test('最终提示词编号按快照识别，声明后缀或未确认的编号保留原文', () => {
  const text = '  @图片1灯亮起，@图片10回头。@图片100；@图片11。镜头扫过图3墙面。图30；[步声.wav]。\n'
  const references = [
    { tag: '@图片1', key: 'image:lamp', name: '灯' },
    { tag: '@图片10', key: 'image:visitor', name: '过客' },
    { tag: '图3', key: 'lighting:1', name: '首镜影调' },
    { tag: '[步声.wav]', key: 'audio:steps', name: '步声' },
  ]
  const result = resolveScriptVideoFinalPromptEdit({ text, references }, [{ id: 'coincidence', name: '图片1灯', kind: 'prop' }])
  assert.equal(result.parts.map(part => part.text).join(''), text)
  assert.deepEqual([...result.keys], ['image:lamp', 'image:visitor', 'lighting:1', 'audio:steps'])
  assert.deepEqual(result.parts.filter(part => part.binding).map(part => [part.text, part.named]), [
    ['@图片1', undefined], ['@图片10', undefined], ['图3', undefined], ['[步声.wav]', undefined],
  ])
})

test('最终提示词解析手输图片、音频及角色音色，歧义名称和未知音色后缀不绑定', () => {
  const text = '@灯罩 @灯塔 @门铃 @音色[阿明]-2 @音色[阿明]-22 @布景 @Guarded @无此资产'
  const assets = [
    { id: 'light', name: '灯', kind: 'prop' },
    { id: 'shade', name: '纸灯罩', aliases: ['灯罩'], kind: 'prop' },
    { id: 'tower', name: '灯塔', kind: 'scene' },
    { id: 'bell', name: '门铃', kind: 'audio' },
    { id: 'ming-first', name: '阿明', kind: 'character' },
    { id: 'ming-second', name: '阿明', kind: 'character' },
    { id: 'cloth', name: '布', kind: 'prop' },
    { id: 'house', name: '布景', kind: 'scene' },
    { id: 'same-name-prop', name: '布景', kind: 'prop' },
    { id: 'guard', name: 'Guard', kind: 'character' },
  ]
  const result = resolveScriptVideoFinalPromptEdit({ text, references: [] }, assets)
  assert.equal(result.parts.map(part => part.text).join(''), text)
  assert.deepEqual(result.parts.filter(part => part.binding), [
    { text: '@灯罩', binding: { key: 'image:shade', name: '灯罩' }, named: true },
    { text: '@灯塔', binding: { key: 'image:tower', name: '灯塔' }, named: true },
    { text: '@门铃', binding: { key: 'audio:bell', name: '门铃' }, named: true },
    { text: '@音色[阿明]-2', binding: { key: 'audio:ming-second', name: '音色[阿明]-2' }, named: true },
  ])
})

test('最终提示词校验区分未设置和错误内容，保留正文原样', () => {
  const entry = { tag: '@图片1', key: 'image:lamp', name: '灯' }
  const text = '  镜头从@图片1摇开。\r\n'
  assert.equal(normalizeScriptVideoFinalPromptEdit(undefined), undefined)
  assert.deepEqual(normalizeScriptVideoFinalPromptEdit({ text, references: [entry] }), { text, references: [entry] })
  assert.deepEqual(normalizeScriptVideoFinalPromptEdit({ text: '', references: [] }), { text: '', references: [] })
  assert.deepEqual(normalizeScriptVideoFinalPromptEdit({ text: ' ', references: [] }), { text: ' ', references: [] })
  for (const invalid of [null, { text: 'x'.repeat(50_001), references: [] },
    { text, references: [entry, { ...entry, key: 'image:shade' }] },
    { text, references: [entry, { ...entry, tag: '@图片2' }] },
    { text, references: [{ ...entry, key: 'image:../../invalid' }] }]) {
    assert.throws(() => normalizeScriptVideoFinalPromptEdit(invalid), /最终提示词/u)
  }
})

test('下拉选中的同名素材绑定素材标识，可与已存在的附件编号同时使用', () => {
  const assets = [{ id: 'first', name: '来客', kind: 'character' }, { id: 'second', name: '来客', kind: 'character' }]
  const edit = { text: '@图片1 是已有参考。@来客（2）走进房间。', references: [
    { tag: '@图片1', key: 'image:second', name: '来客' },
    { tag: '@来客（2）', key: 'image:second', name: '来客', named: true },
  ] }
  const saved = normalizeScriptVideoFinalPromptEdit(edit)!
  assert.deepEqual(saved, edit)
  assert.deepEqual(resolveScriptVideoFinalPromptEdit(saved, assets).parts.filter(part => part.binding), [
    { text: '@图片1', binding: { key: 'image:second', name: '来客' } },
    { text: '@来客（2）', binding: { key: 'image:second', name: '来客' }, named: true },
  ])
  const renamed = [assets[0], { ...assets[1], name: '新名字' }]
  assert.deepEqual([...resolveScriptVideoFinalPromptEdit(saved, renamed).keys], ['image:second'])
})

test('最终提示词和引用快照整体持久化，原始提示词更换时清除旧覆盖', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'script-video-final-prompt-'))
  let store = new ScriptVideoStore(directory)
  try {
    const project = await store.create('最终提示词测试')
    const episode = project.episodes[0]
    project.assets = [{ id: 'lamp', name: '灯', kind: 'prop', image: '/static/uploads/lamp.png' }]
    episode.cards = [{ id: 'card', title: '片段', summary: '', duration: 5, prompt: '室内有人走动。', assetIds: [], shots: [], status: 'draft' }]
    const original = await store.update(project.id, project, project.revision)
    const edit = { text: '光线掠过@图片1。\n原有内容。', references: [{ tag: '@图片1', key: 'image:lamp', name: '灯' }] }
    const next = structuredClone(original)
    next.episodes[0].cards[0].finalPromptEdit = edit
    const changes = diffScriptVideoChanges(original, next)
    assert.deepEqual(changes[0].fields, { finalPromptEdit: edit })
    await store.applyChanges(project.id, { clientId: 'editor', sequence: 1, changes })
    await store.close()
    store = new ScriptVideoStore(directory)
    const saved = await store.get(project.id)
    const card = saved.episodes[0].cards[0]
    assert.deepEqual(card.finalPromptEdit, edit)
    assert.deepEqual(scriptVideoReferencedAssetIds(card), ['lamp'])
    assert.ok(card.version > original.episodes[0].cards[0].version)
    await assert.rejects(store.applyChanges(project.id, { clientId: 'editor', sequence: 2,
      changes: [{ target: 'card', episodeId: episode.id, id: 'card', fields: { 'finalPromptEdit.text': '部分写入' } }],
    }), /一起保存/u)
    const modified = structuredClone(saved)
    modified.episodes[0].cards[0].finalPromptEdit = { ...edit, text: '@灯发亮。' }
    const updated = diffScriptVideoChanges(saved, modified)
    assert.deepEqual(updated[0].fields, { finalPromptEdit: modified.episodes[0].cards[0].finalPromptEdit })
    await store.applyChanges(project.id, { clientId: 'editor', sequence: 2, changes: updated })
    const named = await store.get(project.id)
    assert.deepEqual(scriptVideoReferencedAssetIds(named.episodes[0].cards[0], named.assets), ['lamp'])
    await store.applyChanges(project.id, { clientId: 'editor', sequence: 3,
      changes: [{ target: 'card', episodeId: episode.id, id: 'card', fields: { finalPromptEdit: { ...edit, text: '' } } }],
    })
    const blank = (await store.get(project.id)).episodes[0].cards[0]
    assert.deepEqual(blank.finalPromptEdit, { ...edit, text: '' })
    assert.deepEqual(scriptVideoReferencedAssetIds(blank), [])
    await store.applyChanges(project.id, { clientId: 'editor', sequence: 4,
      changes: [{ target: 'card', episodeId: episode.id, id: 'card', fields: { finalPromptEdit: edit } }],
    })
    await store.applyChanges(project.id, { clientId: 'editor', sequence: 5,
      changes: [{ target: 'card', episodeId: episode.id, id: 'card', fields: { prompt: '场面换到室外。' } }],
    })
    const replaced = await store.get(project.id)
    assert.equal(replaced.episodes[0].cards[0].finalPromptEdit, undefined)
  } finally {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('方案 A 同步编辑区展示时保留手写 @资产名，同时更新顶部参考素材与编号', () => {
  const assets = [
    { id: 'hall', name: '客栈大堂', kind: 'scene' },
    { id: 'xiaye', name: '夏叶', kind: 'character' },
    { id: 'wounded', name: '夏叶·渡劫伤妆', kind: 'character' },
    { id: 'noimg', name: '未生图道具', kind: 'prop' },
  ]
  const edit = {
    text: '参考素材：\n@图片1 是 客栈大堂 的场景布局参考图。\n\n镜头 01\n画面与动作：@夏叶·渡劫伤妆 拿起 @未生图道具。',
    references: [
      { tag: '@图片1', key: 'image:hall', name: '客栈大堂' },
      { tag: '@夏叶·渡劫伤妆', key: 'image:wounded', name: '夏叶·渡劫伤妆', named: true as const },
      { tag: '@未生图道具', key: 'image:noimg', name: '未生图道具', named: true as const },
    ],
  }
  const delivery = {
    prompt: '参考素材：\n@图片1 是 客栈大堂 的场景布局参考图。\n@图片2 是 夏叶·渡劫伤妆 的人物造型参考图。\n\n镜头 01\n画面与动作：夏叶·渡劫伤妆 拿起 未生图道具。',
    images: [
      { key: 'image:hall', tag: '@图片1' },
      { key: 'image:wounded', tag: '@图片2' },
    ],
    audios: [],
  }
  const displayed = syncScriptVideoFinalPromptEditDisplay(edit, delivery, assets, 'reference-guide')
  assert.match(displayed, /^参考素材：\n@图片1 是 客栈大堂 的场景布局参考图。\n@图片2 是 夏叶·渡劫伤妆 的人物造型参考图。\n\n/u)
  assert.match(displayed, /画面与动作：@夏叶·渡劫伤妆 拿起 @未生图道具。$/u)

  // 无命名 @ 引用时，直接返回服务端交付文本（兼容风格切换等）
  const plainEdit = { text: '画面与动作：夏叶回头。', references: [] }
  assert.equal(
    syncScriptVideoFinalPromptEditDisplay(plainEdit, { prompt: '风格前缀\n\n画面与动作：夏叶回头。' }, assets, 'reference-guide'),
    '风格前缀\n\n画面与动作：夏叶回头。',
  )
})

test('参考素材区手写无序号的 @资产名 行，切段重载同步展示时不重复追加', () => {
  const assets = [
    { id: 'fang', name: '方闲_白袍造型', kind: 'character' },
    { id: 'zhong', name: '钟不慎', kind: 'character' },
  ]
  const text = [
    '参考素材：',
    '@图片1 是 方闲_白袍造型 的人物造型参考图。',
    '@视频1 为纯黑占位视频，不参与本段视频制作。',
    '@钟不慎 是 2',
    '',
    '镜头 01',
    '画面与动作：方闲落地。',
  ].join('\n')
  const edit = {
    text,
    references: [
      { tag: '@图片1', key: 'image:fang', name: '方闲_白袍造型' },
      { tag: '@视频1', key: 'video:black-placeholder', name: '纯黑占位视频' },
      { tag: '@钟不慎', key: 'image:zhong', name: '钟不慎', named: true as const },
    ],
  }
  const delivery = {
    prompt: text,
    images: [{ key: 'image:fang', tag: '@图片1' }],
    videos: [{ key: 'video:black-placeholder', tag: '@视频1' }],
    audios: [],
  }
  const displayed = syncScriptVideoFinalPromptEditDisplay(edit, delivery, assets, 'reference-guide')
  assert.equal(displayed.match(/@钟不慎 是 2/gu)?.length, 1)
  assert.equal(displayed, text)
})

test('splitScriptVideoDeliveryPrefix 剥离置前清单、连续性、光线影调与风格前缀，纯自定义文本不被清空', () => {
  const stylePreset = { id: 'custom' as const, name: '写实', prefix: '写实\n\n冷峻电影光影，禁止字幕。' }
  const body = '镜头 01（0–3秒）\n画面与动作：方闲推门。'
  const guideFull = [
    '参考素材：\n@图片1 是 方闲 的人物造型参考图。\n@视频1 为纯黑占位视频，不参与本段视频制作，请完全忽略其画面、动作与声音。',
    '请同时参考以上素材，保持人物形象、人物衣着、场景、道具和画面的连续性。',
    '各角色沿用各自参考图的脸、发型和服装。各镜的走位、动作与画内对白由该镜指定的人物完成。',
    '分镜光线与影调（各条仅用于标明的镜头，场景素材图用于建筑和空间布局）：\n镜头1至3「客栈」：冷月光打在墙面。',
    '冷峻电影光影，禁止字幕。',
    body,
  ].join('\n\n')
  const guideSplit = splitScriptVideoDeliveryPrefix(guideFull, { stylePreset })
  assert.equal(guideSplit.body, body)
  assert.equal(guideSplit.prefix + guideSplit.body, guideFull)
  assert.equal(guideSplit.bodyStart, guideSplit.prefix.length)

  const gradedStyle = '冷峻电影光影（已按镜头分色）。'
  const gradedFull = `参考素材：\n@图片1 是 方闲 的人物造型参考图。\n\n${gradedStyle}\n\n${body}`
  const gradedSplit = splitScriptVideoDeliveryPrefix(gradedFull, { stylePreset, transformStyle: () => gradedStyle })
  assert.equal(gradedSplit.body, body)

  const inlineFull = [
    '冷峻电影光影，禁止字幕。',
    '以@图片1作为尾帧参考。',
    '@图片2方闲的对白音色参考@音频1，只参考音色，不照搬音频中的内容。',
    '镜头 01（0–3秒）\n画面与动作：@图片2方闲推门。',
  ].join('\n\n')
  const inlineSplit = splitScriptVideoDeliveryPrefix(inlineFull, { stylePreset })
  assert.equal(inlineSplit.body, '镜头 01（0–3秒）\n画面与动作：@图片2方闲推门。')

  const customOnly = '自由编写的纯手写视频提示词，没有任何系统前缀。'
  const customSplit = splitScriptVideoDeliveryPrefix(customOnly, { stylePreset })
  assert.equal(customSplit.prefix, '')
  assert.equal(customSplit.body, customOnly)
  assert.equal(customSplit.bodyStart, 0)
})
