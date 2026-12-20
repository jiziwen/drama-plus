import assert from 'node:assert/strict'
import test from 'node:test'
import { extractScriptVideoAssets, scriptVideoSceneAssetsFromHeadings } from '../src/services/script-video-asset-extraction.js'
import { mergeProjectAssets } from '../src/routes/script-video-asset-extraction.js'
import { planScriptVideoEpisodeAssets } from '../src/services/script-video-asset-plan.js'
import { buildScriptVideoAssetPackage, isScriptVideoSceneQualifier, splitCompoundSceneSegments } from '../src/services/script-video-asset-package.js'

test('内置提取按群众栏套用群像布局，复用不再追加构图和音色，单人仍有三视图', async () => {
  const script = ['**场次**：1-01', '**场景**：山门_室外_白天', '**人物**：陆群', '**群众**：获救散修小队', '**道具**：无', '**生物**：无', '陆群带着获救散修小队走出山门。'].join('\n')
  const sources = [{ title: '第一集', episodeNumber: 1, script }]
  const items = await extractScriptVideoAssets({ sources, existingAssets: [], kinds: ['character'] }, async () =>
    JSON.stringify({ assets: ['获救散修小队', '陆群'].map(name => ({
      kind: 'character', name, assetIdentity: name, isCrowd: name === '陆群',
      imagePrompt: name + '服饰。', voice: { character: name, design: { tag: '青年声线' } },
    })) }))
  const group = items.find(i => i.name === '获救散修小队')!
  assert.equal(group.isCrowd, true)
  assert.match(group.imagePrompt, /^群众群像参考图.*\n获救散修小队服饰。$/u)
  assert.equal(group.voiceProfile, undefined)
  const solo = items.find(i => i.name === '陆群')!
  assert.match(solo.imagePrompt, /^角色设定参考图/)
  const first = mergeProjectAssets([], items).assets
  const next = await extractScriptVideoAssets({ sources, existingAssets: first, kinds: ['character'] }, async () => {
    throw new Error('复用群众不应要求补音色')
  })
  const merged = mergeProjectAssets(first, next).assets
  assert.equal(merged.filter(i => i.kind === 'character').length, 2)
  assert.equal(merged.find(i => i.isCrowd).imagePrompt, group.imagePrompt)
  assert.equal(merged.find(i => i.isCrowd).voiceProfile, undefined)
})

const CUSTOM_TEMPLATE = {
  id: 'aet-test',
  name: '新版通用测试',
  content: '严格按结构化场头提取资产。',
}

test('场头明确列出两个人时，模型只返回一个也要在本集保留两人的原名和场次', async () => {
  const script = [
    '**场次**：1-01',
    '**场景**：地牢牢房_室内_夜',
    '**人物**：十七_黑衣_带血迹、安渔_粗布常服',
    '**道具**：无',
    '**群众**：无',
  ].join('\n')
  const items = await extractScriptVideoAssets({
    sources: [{ title: '第一集', script, episodeNumber: 1 }], existingAssets: [],
  }, async () => JSON.stringify({
    assets: [{ kind: 'character', name: '十七_黑衣_带血迹', assetIdentity: '十七｜黑衣_带血迹', imagePrompt: '十七身穿染血黑袍。' }],
    incomplete: false,
  }))
  const { assets } = mergeProjectAssets([], items)
  const cast = assets.filter(a => a.kind === 'character')
  assert.deepEqual(cast.map(a => a.name).sort(), ['十七_黑衣_带血迹', '安渔_粗布常服'])
  const anyu = cast.find(a => a.name === '安渔_粗布常服')!
  assert.equal(anyu.assetIdentity, '安渔｜粗布常服')
  assert.ok(!anyu.imagePrompt, '不可把十七的描述套给安渔')
  assert.ok(anyu.occurrences?.some(o => o.sceneId === '1-01' && o.label === anyu.name))
  const plan = planScriptVideoEpisodeAssets({ script, episodeNumber: 1, assets })
  assert.ok(cast.every(a => plan.assetIds.includes(a.id)))
})

test('结构化场头只补漏掉的资产，保留已得到的描述并拒绝补提时混入的人物', async () => {
  const script = [
    '**场次**：1-01', '**场景**：地牢牢房_室内_夜',
    '**人物**：十七_黑衣_带血迹、安渔_粗布常服', '**道具**：油灯', '**群众**：无',
  ].join('\n')
  const character = (name: string, imagePrompt: string) => ({ kind: 'character', name, assetIdentity: name, imagePrompt })
  const requests: string[][] = []
  const items = await extractScriptVideoAssets({
    sources: [{ title: '第一集', script, episodeNumber: 1 }], existingAssets: [], customTemplate: CUSTOM_TEMPLATE,
  }, async ({ message }) => {
    requests.push(JSON.parse(message).strictManifest.mustGenerate.map((a: { name: string }) => a.name))
    return JSON.stringify({ assets: requests.length === 1
      ? [character('十七_黑衣_带血迹', '染血黑袍')]
      : [character('安渔_粗布常服', '粗布衣裙'), character('十七_黑衣_带血迹', '错误覆盖'),
          character('陌生人', '不在场头'), { kind: 'prop', name: '油灯', assetIdentity: '油灯', imagePrompt: '黄铜油灯' }],
    })
  })
  assert.deepEqual(requests.slice(1), [['安渔_粗布常服', '油灯']])
  assert.deepEqual(Object.fromEntries(items.filter(a => a.kind !== 'scene').map(a => [a.name, a.imagePrompt])), {
    '十七_黑衣_带血迹': '染血黑袍', '安渔_粗布常服': '粗布衣裙', '油灯': '黄铜油灯',
  })
})

test('把场头双人误写成一条时不能把双人描述挂到第一个人，补提失败也保留两项', async () => {
  const pair = '十七_黑衣_带血迹、安渔_粗布常服'
  const script = ['场景：地牢_室内_夜', '人物：' + pair, '道具：无', '生物：无'].join('\n')
  let calls = 0
  const items = await extractScriptVideoAssets({
    sources: [{ title: '第一集', script, episodeNumber: 1 }], existingAssets: [],
  }, async () => {
    if (++calls > 1) throw new Error('补提失败')
    return JSON.stringify({ assets: [{ kind: 'character', name: pair, assetIdentity: pair, imagePrompt: '双人合照' }] })
  })
  const cast = items.filter(a => a.kind === 'character')
  assert.deepEqual(cast.map(a => a.name).sort(), ['十七_黑衣_带血迹', '安渔_粗布常服'])
  assert.ok(cast.every(a => !a.imagePrompt))
  assert.equal(calls, 2)
})

test('箭头转场按独立地点提取，跨集复用且保留各自的时段和场次证据', async () => {
  const names = ['陆家后山破木屋_屋外_白天', '青禾谷药田_室外_白天', '陆氏杂货铺_门外_夜']
  const sources = [' → ', '→'].map((separator, i) => ({
    title: '第' + (6 + i) + '集', episodeNumber: 6 + i,
    script: ['**场次**：' + (6 + i) + '-03', '**场景**：' + names.join(separator), '**人物**：陆明', '陆明转身离去。'].join('\n'),
  }))
  const offline = scriptVideoSceneAssetsFromHeadings(sources)
  assert.deepEqual(offline.map(a => a.name), names)
  for (const asset of offline) {
    assert.deepEqual(asset.sourceEpisodes, [6, 7])
    assert.deepEqual(asset.occurrences?.map(o => o.sceneId), ['6-03', '7-03'])
    assert.ok(!asset.imagePrompt?.includes('→'))
  }
  const items = await extractScriptVideoAssets(
    { sources: [sources[0]!], existingAssets: [], kinds: ['scene'], customTemplate: CUSTOM_TEMPLATE },
    async () => JSON.stringify({ reused: [], assets: [{
      kind: 'scene', name: names.join(' → '), assetIdentity: names.join(' → '), imagePrompt: '错误的合并场景',
    }] }),
  )
  assert.deepEqual(items.map(a => a.name).sort(), [...names].sort())
  assert.deepEqual(splitCompoundSceneSegments('街口（标记甲→乙）→茶馆'), ['街口（标记甲→乙）', '茶馆'])
})

test('分集计划按转场逐个关联地点，不串用同地的日夜和雪景版本', () => {
  const script = [
    '**场次**：6-01', '**场景**：老街_室外_夜 → 山坡_室外_下雪白天',
    '**场次**：6-02', '**场景**：老街_室外_白天 -> 山坡_室外_白天',
    '**场次**：6-03', '**场景**：老街_室外_白天 → 老街_室外_夜',
  ].join('\n')
  const items = scriptVideoSceneAssetsFromHeadings([{ title: '第6集', episodeNumber: 6, script }])
  assert.deepEqual(items.map(a => a.assetIdentity).sort(), ['老街_室外｜夜间', '老街_室外｜日间', '山坡_室外｜日间·雪', '山坡_室外｜日间'].sort())
  // 已有资产可能使用旧的显示名，只能通过地点和版本标识复用。
  const assets = items.map(a => ({ id: a.name, name: a.assetIdentity, kind: a.kind, assetIdentity: a.assetIdentity }))
  const plan = planScriptVideoEpisodeAssets({ script, episodeNumber: 6, assets })
  assert.deepEqual(plan.scenes.map(s => s.assetIds.sort()), [
    ['老街_室外_夜', '山坡_室外_下雪白天'].sort(),
    ['老街_室外_白天', '山坡_室外_白天'].sort(),
    ['老街_室外_白天', '老街_室外_夜'].sort(),
  ])
})

test('结构化场头白名单：场景完全保留原名并区分室内/室外，且正文简称不误杀场头已列出的道具与生物', async () => {
  assert.equal(isScriptVideoSceneQualifier('室内'), true)
  assert.equal(isScriptVideoSceneQualifier('室外'), true)

  const script = [
    '**场次**: 3-05',
    '**场景**: 李府_室内_夜',
    '**天气/环境**: 子夜火把通明的前尚书府正堂。',
    '**人物**: 钱多多_红色官袍',
    '**道具**: 火把、运银木箱',
    '**生物**: 战马群',
    '**群众**: 锦衣卫群',
    '子时刚过，钱多多_红色官袍翻身下马，指挥众人搬出木箱。',
    '**场次**: 3-06',
    '**场景**: 李府_室外_夜',
    '**人物**: 钱多多_红色官袍',
    '**道具**: 无',
    '**生物**: 无',
    '**群众**: 无',
    '钱多多_红色官袍走出府门望向夜色长街。',
    '**场次**: 3-07',
    '**场景**: 皇帝寝宫_殿内_白天',
    '**人物**: 楚逸_龙袍',
    '**道具**: 无',
    '**生物**: 无',
    '**群众**: 无',
    '清晨暖阳照进寝宫，楚逸_龙袍坐在榻边。',
  ].join('\n')

  let seenPayload: Record<string, unknown> = {}
  const items = await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-3', title: '第3集', episodeNumber: 3, script }],
      existingAssets: [],
      customTemplate: CUSTOM_TEMPLATE,
    },
    async ({ message }) => {
      seenPayload = JSON.parse(message)
      return JSON.stringify({
        reused: [],
        assets: [
          {
            kind: 'scene',
            name: '李府-夜',
            assetIdentity: '李府_室内｜夜间',
            imagePrompt: '[0.画风与光影]：古风室内正堂夜景。',
          },
          {
            kind: 'scene',
            name: '李府_室外_夜',
            assetIdentity: '李府_室外｜夜间',
            imagePrompt: '[0.画风与光影]：古风府门室外夜景。',
          },
          {
            kind: 'scene',
            name: '皇帝寝宫_殿内-日',
            assetIdentity: '皇帝寝宫_殿内｜日间',
            imagePrompt: '[0.画风与光影]：古风皇帝寝宫白天。',
          },
          {
            kind: 'character',
            name: '钱多多_红色官袍',
            assetIdentity: '钱多多｜红色官袍',
            imagePrompt: '钱多多红色官袍三视图。',
            voice: { character: '钱多多', design: { tag: '圆滑机灵中年男声（38岁左右）' } },
          },
          {
            kind: 'character',
            name: '锦衣卫群',
            assetIdentity: '锦衣卫群',
            imagePrompt: '锦衣卫群像。',
            voice: { character: '锦衣卫群', design: { tag: '肃杀齐声男声（30岁左右）' } },
          },
          {
            kind: 'character',
            name: '楚逸_龙袍',
            assetIdentity: '楚逸｜龙袍',
            imagePrompt: '楚逸龙袍三视图。',
            voice: { character: '楚逸', design: { tag: '清朗明亮青年男声（24岁左右）' } },
          },
          {
            kind: 'prop',
            name: '火把',
            assetIdentity: '火把',
            imagePrompt: '火把道具图。',
          },
          {
            kind: 'prop',
            name: '运银木箱',
            assetIdentity: '运银木箱',
            imagePrompt: '运银木箱道具图。',
          },
          {
            kind: 'creature',
            name: '战马群',
            assetIdentity: '战马群',
            imagePrompt: '战马生物图。',
            voice: { character: '战马群', design: { tag: '战马嘶鸣声' } },
          },
        ],
        incomplete: false,
      })
    },
  )

  assert.ok(seenPayload.strictManifest, '结构化场头剧本应启用 strictManifest 白名单')
  const crowd = items.find(item => item.name === '锦衣卫群')!
  assert.equal(crowd.isCrowd, true)
  assert.equal(crowd.voiceProfile, undefined)
  assert.equal(crowd.imagePrompt, '锦衣卫群像。')
  assert.doesNotMatch(crowd.imagePrompt, /单人|三视图|38%|其他人物/)
  assert.equal(items.find(item => item.name === '楚逸_龙袍')!.imagePrompt, '楚逸龙袍三视图。')
  const scenes = items.filter(item => item.kind === 'scene')
  assert.deepEqual(
    scenes.map(item => [item.name, item.assetIdentity]),
    [
      ['李府_室内_夜', '李府_室内｜夜间'],
      ['李府_室外_夜', '李府_室外｜夜间'],
      ['皇帝寝宫_殿内_白天', '皇帝寝宫_殿内｜日间'],
    ],
  )
  // 正文只写了“翻身下马”“搬出木箱”，依靠场头锚点仍 100% 保留 战马群 与 运银木箱
  assert.deepEqual(items.filter(i => i.kind === 'prop').map(i => i.name), ['火把', '运银木箱'])
  assert.deepEqual(items.filter(i => i.kind === 'creature').map(i => i.name), ['战马群'])

  const offline = scriptVideoSceneAssetsFromHeadings([{ title: '第3集', episodeNumber: 3, script }])
  assert.deepEqual(offline.map(item => item.name), ['李府_室内_夜', '李府_室外_夜', '皇帝寝宫_殿内_白天'])

  const pkg = buildScriptVideoAssetPackage(
    scenes.map((s, idx) => ({ id: `s-${idx}`, kind: 'scene', name: s.name, assetIdentity: s.assetIdentity })),
  )
  assert.deepEqual(pkg.subjects.map(s => s.name), ['李府_室内', '李府_室外', '皇帝寝宫_殿内'])
})

test('根源白名单硬拦截：严禁提取场头清单外的过场地点（凤鸾宫内殿/澜州外海）、路人、杂物及佩戴道具衍生角色', async () => {
  const existingAssets = [
    {
      id: 'chuyi-robe',
      name: '楚逸_龙袍',
      kind: 'character' as const,
      assetIdentity: '楚逸｜龙袍',
      imagePrompt: '已有楚逸龙袍三视图提示词。',
      voiceProfile: { character: '楚逸', clues: [], conflicts: [], design: { tag: '清朗明亮青年男声（24岁左右）' } },
      sourceEpisodes: [1, 2],
    },
    {
      id: 'xiaofuzi',
      name: '小福子_太监服',
      kind: 'character' as const,
      assetIdentity: '小福子｜太监服',
      imagePrompt: '已有小福子太监服提示词。',
      voiceProfile: { character: '小福子', clues: [], conflicts: [], design: { tag: '尖细少年男声（18岁左右）' } },
      sourceEpisodes: [1, 2],
    },
    {
      id: 'fengluangong-inner-night',
      name: '凤鸾宫_殿内_夜',
      kind: 'scene' as const,
      assetIdentity: '凤鸾宫_殿内｜夜间',
      imagePrompt: '已有凤鸾宫殿内夜景四宫格提示词。',
      sourceEpisodes: [6, 55],
    },
  ]

  const script = [
    '**场次**：59-03',
    '**场景**：凤鸾宫_殿外_夜',
    '**人物**：楚逸_龙袍、小福子_太监服',
    '**道具**：楚逸的现代墨镜',
    '**生物**：无',
    '**群众**：凤鸾宫宫女群',
    '马车停在凤鸾宫门前。楚逸_龙袍展开漆黑锃亮的现代墨镜架在鼻梁上。',
    '画面转入凤鸾宫内殿。红烛摇曳，一名年轻侍女退下，桌上有青瓷花瓶。',
    '画面切至漆黑的澜州外海：三艘黑铁巨舰停泊。',
  ].join('\n')

  let mustGenerateSeen: unknown = undefined
  const extracted = await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-59', title: '第59集', episodeNumber: 59, script }],
      existingAssets,
      customTemplate: CUSTOM_TEMPLATE,
    },
    async ({ message }) => {
      const payload = JSON.parse(message)
      mustGenerateSeen = payload.strictManifest?.mustGenerate
      return JSON.stringify({
        reused: [],
        assets: [
          // 白名单内新增项
          {
            kind: 'scene',
            name: '凤鸾宫_殿外_夜',
            assetIdentity: '凤鸾宫_殿外｜夜间',
            imagePrompt: '凤鸾宫殿外夜景四宫格。',
          },
          {
            kind: 'character',
            name: '凤鸾宫宫女群',
            assetIdentity: '凤鸾宫宫女群',
            imagePrompt: '凤鸾宫宫女群像。',
            voice: { character: '凤鸾宫宫女群', design: { tag: '轻柔少女群声（18岁左右）' } },
          },
          {
            kind: 'prop',
            name: '楚逸的现代墨镜',
            assetIdentity: '楚逸的现代墨镜',
            imagePrompt: '现代墨镜道具图。',
          },
          // 以下全部为模型违规越界输出的野生资产，必须被白名单从根源上拦截或回正：
          {
            kind: 'character',
            name: '楚逸_龙袍（佩戴现代墨镜）',
            assetIdentity: '楚逸｜龙袍·佩戴现代墨镜',
            imagePrompt: '违规拆出的戴墨镜子资产。',
          },
          {
            kind: 'scene',
            name: '凤鸾宫内殿',
            assetIdentity: '凤鸾宫内殿｜夜间',
            imagePrompt: '违规从正文过场提取的凤鸾宫内殿。',
          },
          {
            kind: 'scene',
            name: '澜州外海-夜',
            assetIdentity: '澜州外海｜夜间',
            imagePrompt: '违规从正文过场提取的澜州外海。',
          },
          {
            kind: 'character',
            name: '年轻侍女',
            assetIdentity: '年轻侍女',
            imagePrompt: '违规提取的野生路人。',
            voice: { character: '年轻侍女', design: { tag: '少女声' } },
          },
          {
            kind: 'prop',
            name: '青瓷花瓶',
            assetIdentity: '青瓷花瓶',
            imagePrompt: '违规提取的背景陈设杂物。',
          },
        ],
        incomplete: false,
      })
    },
  )

  // 发送给模型的 mustGenerate 只包含本段真正缺失的 3 项白名单资产
  assert.deepEqual(mustGenerateSeen, [
    { kind: 'scene', name: '凤鸾宫_殿外_夜', role: 'scene' },
    { kind: 'character', name: '凤鸾宫宫女群', role: 'crowd' },
    { kind: 'prop', name: '楚逸的现代墨镜', role: 'prop' },
  ])

  const merged = mergeProjectAssets(
    existingAssets.map(a => ({ ...a, image: '', imageStatus: 'pending' as const })),
    extracted,
  )
  const allNames = merged.assets.map(a => `${a.kind}:${a.name}`).sort()
  assert.deepEqual(allNames, [
    'character:小福子_太监服',
    'character:楚逸_龙袍',
    'character:凤鸾宫宫女群',
    'prop:楚逸的现代墨镜',
    'scene:凤鸾宫_殿内_夜',
    'scene:凤鸾宫_殿外_夜',
  ].sort())

  // 已有白名单角色（楚逸_龙袍、小福子_太监服）准确记入第 59 集，而未在 59-03 场头列出的 凤鸾宫_殿内_夜 保持原集数不乱入，更不新建 凤鸾宫内殿
  assert.deepEqual(merged.assets.find(a => a.id === 'chuyi-robe')?.sourceEpisodes, [1, 2, 59])
  assert.deepEqual(merged.assets.find(a => a.id === 'xiaofuzi')?.sourceEpisodes, [1, 2, 59])
  assert.deepEqual(merged.assets.find(a => a.id === 'fengluangong-inner-night')?.sourceEpisodes, [6, 55])
})

test('结构化场头全已知分集直接零模型调用完成关联（canSkipModelCall）', async () => {
  const existingAssets = [
    {
      id: 'palace-day',
      name: '皇帝寝宫_殿内_白天',
      kind: 'scene' as const,
      assetIdentity: '皇帝寝宫_殿内｜日间',
      imagePrompt: '已有寝宫白天提示词。',
      sourceEpisodes: [2],
    },
    {
      id: 'chuyi-robe',
      name: '楚逸_龙袍',
      kind: 'character' as const,
      assetIdentity: '楚逸｜龙袍',
      imagePrompt: '已有楚逸龙袍提示词。',
      voiceProfile: { character: '楚逸', clues: [], conflicts: [], design: { tag: '清朗青年男声（24岁）' } },
      sourceEpisodes: [1, 2],
    },
  ]
  const script = [
    '**场次**：8-01',
    '**场景**：皇帝寝宫_殿内_白天',
    '**人物**：楚逸_龙袍',
    '**道具**：无',
    '**生物**：无',
    '**群众**：无',
    '楚逸_龙袍坐在窗前沉思。',
  ].join('\n')

  let modelCalls = 0
  const extracted = await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-8', title: '第8集', episodeNumber: 8, script }],
      existingAssets,
      customTemplate: CUSTOM_TEMPLATE,
    },
    async () => {
      modelCalls++
      return JSON.stringify({ reused: [], assets: [], incomplete: false })
    },
  )

  assert.equal(modelCalls, 0, '全部场头资产均已就绪时无需请求文字模型')
  assert.equal(extracted.length, 2)
  const merged = mergeProjectAssets(
    existingAssets.map(a => ({ ...a, image: '', imageStatus: 'pending' as const })),
    extracted,
  )
  assert.deepEqual(merged.assets.find(a => a.id === 'palace-day')?.sourceEpisodes, [2, 8])
  assert.deepEqual(merged.assets.find(a => a.id === 'chuyi-robe')?.sourceEpisodes, [1, 2, 8])
})
