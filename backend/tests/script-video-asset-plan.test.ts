import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildScriptVideoAssetPackage } from '../src/services/script-video-asset-package.js'
import { planScriptVideoEpisodeAssets } from '../src/services/script-video-asset-plan.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import type { ScriptVideoAsset, ScriptVideoCard, ScriptVideoShot } from '../src/services/script-video-types.js'

const assets: ScriptVideoAsset[] = [
  { id: 'living', name: '白画扇', kind: 'character', assetIdentity: '白画扇｜儒衫', image: '/living.png' },
  { id: 'corpse', name: '白画扇（尸身）', kind: 'character', assetIdentity: '白画扇｜尸身', image: '/corpse.png' },
  { id: 'fang', name: '方闲', kind: 'character', image: '/fang.png' },
  { id: 'guest', name: '陈远', kind: 'character', image: '/guest.png' },
  { id: 'road', name: '林间小路', kind: 'scene', image: '/road.png' },
  { id: 'court', name: '县衙正堂', kind: 'scene', image: '/court.png' },
  { id: 'fan', name: '骨折扇', kind: 'prop', image: '/fan.png' },
  { id: 'voice', name: '硬朗嗓音', kind: 'audio', sourceEpisodes: [5], voiceAudio: { url: '/voice.mp3', name: '硬朗嗓音' } },
]
const shot = (id: string, action: string, dialogue = '', camera = '中景'): ScriptVideoShot =>
  ({ id, action, dialogue, camera, duration: 3 })
const card = (id: string, shots: ScriptVideoShot[], extra: Partial<ScriptVideoCard> = {}): ScriptVideoCard => ({
  id, title: '测试片段', summary: '测试片段', duration: 3 * Math.max(1, shots.length),
  assetIds: [], shots, prompt: '', status: 'draft', combat: false, version: 1, ...extra,
})

test('项目资产包以主体归组，重复版本 ID 去重，独立同名道具保持区分', () => {
  const prop = { name: '长剑', kind: 'prop', originalName: '长剑' }
  const catalog = buildScriptVideoAssetPackage([
    ...assets, assets[0], { ...prop, id: 'fang-sword' }, { ...prop, id: 'guest-sword' },
    { id: 'custom-a', name: '新兵日常', kind: 'character', subjectId: 'soldier', versionLabel: '便装' },
    { id: 'custom-b', name: '新兵铠甲', kind: 'character', subjectId: 'soldier', versionLabel: '甲胄' },
  ])
  const role = catalog.subjects.find(subject => subject.name === '白画扇')!
  assert.deepEqual(role.versions.map(version => version.assetId), ['living', 'corpse'])
  assert.deepEqual(catalog.subjects.find(subject => subject.id === 'soldier')?.versions.map(version => version.label), ['便装', '甲胄'])
  assert.equal(catalog.subjects.filter(subject => subject.name === '长剑').length, 2)
})

test('夜景优先匹配资产包里的对应版本，缺失时提示且不采用现有日景', () => {
  const versions = [
    { id: 'day-road', name: '河边小路_日景', kind: 'scene', image: '/day.png' },
    { id: 'night-road', name: '河边小路_夜景', kind: 'scene', image: '/night.png' },
  ]
  assert.deepEqual(buildScriptVideoAssetPackage(versions).subjects.map(subject => subject.versions.map(version => version.assetId)),
    [['day-road', 'night-road']])
  const script = '4-01\n场景：河边小路，夜，外\n方闲沿河走。'
  const cards = [card('river', [shot('river-1', '@方闲沿河走。')], {
    scene: '河边小路｜场次 4-01', sourceSceneIds: ['4-01'], opening: '@河边小路_日景 中有人沿河走。',
  })]
  const day = planScriptVideoEpisodeAssets({ script, episodeNumber: 4, assets: [assets[2], versions[0]], cards })
  assert.ok(day.cards[0].issues.some(issue => issue.name === '河边小路（夜间）'))
  assert.deepEqual(day.cards[0].imageAssetIds, ['fang'])
  const night = planScriptVideoEpisodeAssets({ script, episodeNumber: 4, assets: [assets[2], ...versions], cards })
  assert.deepEqual(night.cards[0].issues, [])
  assert.deepEqual(night.cards[0].imageAssetIds, ['night-road', 'fang'])
  assert.ok(!night.assetIds.includes('day-road'))
})

test('同包日夜版本使用具体素材，次日清晨和白天共用日版', () => {
  const room = '红尘客栈·夏叶客房'
  const script = '3-2\n场景：红尘客栈夏叶客房，夜，内\n门外有敲门声。\n3-3\n场景：红尘客栈夏叶客房，次日清晨，内\n门内亮起来。\n3-6\n场景：红尘客栈夏叶客房，日，内\n门口有人经过。'
  const rooms: ScriptVideoAsset[] = [
    { id: 'room', name: room, kind: 'scene', image: '/old.png' },
    { id: 'night', name: room + '-夜', kind: 'scene', assetIdentity: room + '｜夜间' },
    { id: 'day', name: room + '-日', kind: 'scene', assetIdentity: room + '｜日间' },
  ]
  const result = planScriptVideoEpisodeAssets({ script, assets: rooms, cards: [card('room', [
    shot('a', `@${room}-日 的门外有敲门声。`), shot('b', '门内亮起来。'), shot('c', '门口有人经过。'),
  ], { scene: `场景一：${room}｜3-2｜镜头1\n场景二：${room}｜3-3｜镜头2\n场景三：${room}｜3-6｜镜头3` })] })
  assert.deepEqual(result.scenes.map(scene => scene.assetIds), [['night'], ['day'], ['day']])
  assert.deepEqual(result.cards[0].shots.map(item => item.visualAssetIds), [['night'], ['day'], ['day']])
  assert.deepEqual(result.cards[0].issues.map(issue => [issue.name, issue.candidateIds]), [
    [room + '-夜', ['night']], [room + '-日', ['day']], [room + '-日', ['day']],
  ])
})

test('逐镜按造型变化绑定，跨场沿用尸身，跳过机位与对白中被提及者', () => {
  const script = '\n  场次：4-01\n场景：林间小路\n人物：白画扇、方闲\n白画扇身穿白色儒衫，挥动骨折扇。\n白画扇：“陈远没有来。”\n白画扇（尸身）倒在泥水中。\n场次：4-02\n场景：县衙正堂\n方闲把白画扇放到地上。'
  const cards = [
    card('part-a', [
      shot('s1', '白色儒衫的@白画扇 挥动@骨折扇。', '@白画扇 @硬朗嗓音：“陈远没有来。”', '推向@陈远'),
      shot('s2', '@白画扇（尸身） 倒在泥水中。'),
    ], { sourceSceneIds: ['4-01'], scene: '林间小路｜场次 4-01' }),
    card('part-b', [shot('s3', '@方闲 把@白画扇 放到地上。')], {
      sourceSceneIds: ['4-02'], scene: '县衙正堂｜场次 4-02',
    }),
    card('empty', []),
  ]
  const plan = planScriptVideoEpisodeAssets({ script, episodeNumber: 4, assets, cards })
  assert.deepEqual(plan.issues.map(issue => [issue.name, issue.code]), [['硬朗嗓音', 'ASSET_PLAN_OUTSIDE_EPISODE']])
  assert.deepEqual(plan.cards.map(result => result.cardId), ['part-a', 'part-b', 'empty'])
  assert.deepEqual(plan.cards[0].shots.map(result => result.visualAssetIds), [['road', 'living', 'fan'], ['road', 'corpse']])
  assert.deepEqual(plan.cards[0].speakerAssetIds, ['living'])
  assert.deepEqual(plan.cards[0].audioAssetIds, [])
  assert.deepEqual(plan.cards[1].shots[0].visualAssetIds, ['court', 'fang', 'corpse'])
  assert.equal(plan.cards[1].shots[0].sceneId, '4-02')
  assert.deepEqual(plan.cards[2].shots, [])
  assert.ok(!plan.assetIds.includes('guest'))
  const evidence = plan.cards[0].shots[0].bindings.find(result => result.assetId === 'fan')!.evidence.find(hit => hit.source === 'script')!
  assert.equal(script.slice(evidence.start, evidence.end), evidence.text)
})

test('候选多时报告歧义，本集外和缺素材分别报告，手动覆盖有效', () => {
  const script = '人物：白画扇、方闲\n白画扇走进来，方闲迎上去。'
  const entry = card('part', [shot('first', '@白画扇 抬眼。'), shot('second', '@方闲 把@未知匣子 放下。')])
  const scoped = { script, assets, cards: [entry], allowedAssetIds: ['living', 'corpse'] }
  const ambiguous = planScriptVideoEpisodeAssets(scoped).cards[0]
  assert.deepEqual(ambiguous.issues.map(issue => [issue.name, issue.code]), [
    ['白画扇', 'ASSET_PLAN_AMBIGUOUS'], ['方闲', 'ASSET_PLAN_OUTSIDE_EPISODE'], ['未知匣子', 'ASSET_PLAN_MISSING'],
  ])
  assert.deepEqual(ambiguous.imageAssetIds, [])

  const chosen = planScriptVideoEpisodeAssets({ ...scoped, cards: [{ ...entry, manualAssetIds: ['living'] }] }).cards[0]
  assert.deepEqual(chosen.shots[0].visualAssetIds, ['living'])
  assert.equal(chosen.shots[0].bindings[0].evidence.some(hit => hit.source === 'manual'), true)
})

test('当前提示词的正式镜号覆盖旧动作，只有发声的人不会进入配图', () => {
  const script = '人物：方闲、陈远、白画扇\n方闲进来，陈远在门外。\n陈远（画外音）：“白画扇呢？”'
  const entry = card('part', [shot('first', '陈远站在屋里。')], {
    prompt: '镜头01（0–3秒）\n景别／机位／运动：从@白画扇身侧拍摄。\n画面与动作：@方闲 走进来。\n对白：@陈远（画外音）：“白画扇呢？”',
  })
  const result = planScriptVideoEpisodeAssets({ script, assets, cards: [entry] }).cards[0]
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.imageAssetIds, ['fang'])
  assert.deepEqual(result.speakerAssetIds, ['guest'])
  assert.deepEqual(result.shots[0].visualAssetIds, ['fang'])
})

test('逐镜忽略情绪提示和片段收尾中的素材名', () => {
  const script = '人物：方闲、陈远、白画扇\n方闲走进来。'
  const entry = card('part', [shot('first', '方闲走进来。')], {
    prompt: '镜头01（0–3秒）\n画面与动作：@方闲 走进来。\n情绪提示：想起 @陈远。\n末镜停在：@白画扇 来到门旁。',
  })
  const result = planScriptVideoEpisodeAssets({ script, assets, cards: [entry] })
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.cards[0].shots[0].visualAssetIds, ['fang'])
})

test('场景说明里的次景镜头编号不覆盖末尾明示的镜头范围', () => {
  const script = '3-08\n场景：书生住处，傍晚至夜，内／外\n院门随后关上。'
  const library: ScriptVideoAsset[] = [
    { id: 'yard', name: '书生住处·院门前-日', kind: 'scene', image: '/yard.png' },
    { id: 'room', name: '书生住处·内室-夜', kind: 'scene', image: '/room.png' },
  ]
  const entry = card('part', [shot('first', '门边亮。'), shot('second', '门边暗。'), shot('third', '床边有人。')], {
    sourceSceneIds: ['3-08'],
    scene: '场景一：书生住处·院门前-日｜3-08｜镜头2次景取小屋。｜镜头1-2\n场景二：书生住处·内室-夜｜3-08｜夜。｜镜头3',
  })
  const result = planScriptVideoEpisodeAssets({ script, assets: library, allowedAssetIds: ['yard', 'room'], cards: [entry] })
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.cards[0].shots.map(item => item.visualAssetIds), [['yard'], ['yard'], ['room']])
})

test('原文角色可按主体名、唯一登记别名和生物匹配，发声角色仍要求人物', () => {
  const library: ScriptVideoAsset[] = [
    { id: 'fang-default', name: '方闲·常服', subjectId: 'fang', assetIdentity: '方闲', kind: 'character' },
    { id: 'fang-disguise', name: '方闲·易容', subjectId: 'fang', assetIdentity: '方闲', kind: 'character' },
    { id: 'vendor', name: '糕点摊主', subjectId: 'vendor', aliases: ['摊主'], kind: 'character' },
    { id: 'ghost', name: '无头鬼', kind: 'creature' },
  ]
  const script = '3-01\n人物：方闲、摊主、无头鬼\n方闲抬手。\n摊主：“请慢走。”'
  const result = planScriptVideoEpisodeAssets({ script, assets: library })
  assert.deepEqual(result.issues, [])
  assert.deepEqual([...result.assetIds].sort(), ['fang-default', 'fang-disguise', 'ghost', 'vendor'])
  const speakingCreature = planScriptVideoEpisodeAssets({ script: script + '\n无头鬼：“等等。”', assets: library })
  assert.deepEqual(speakingCreature.issues.map(issue => [issue.code, issue.name]), [['ASSET_PLAN_MISSING', '无头鬼']])
  const ambiguous = planScriptVideoEpisodeAssets({ script, assets: [...library,
    { id: 'tea-vendor', name: '茶摊主人', subjectId: 'tea-vendor', aliases: ['摊主'], kind: 'character' },
  ] })
  assert.deepEqual(ambiguous.issues.map(issue => [issue.code, issue.name]), [['ASSET_PLAN_MISSING', '摊主']])
})

test('同镜明确变身可使用两张版本图，没有变化证据时提示冲突', () => {
  const script = '白色儒衫的白画扇落进水里，变成白画扇（尸身）。'
  const build = (action: string) => planScriptVideoEpisodeAssets({
    script, assets, cards: [card('part', [shot('first', action)])],
  }).cards[0]
  const transition = build('白色儒衫的@白画扇 落进水里，变成@白画扇（尸身）。')
  assert.deepEqual(transition.issues, [])
  assert.deepEqual(transition.imageAssetIds, ['living', 'corpse'])

  const concurrent = build('白色儒衫的@白画扇 站在门口。@白画扇（尸身） 却躺在桌边。')
  assert.equal(concurrent.issues[0]?.code, 'ASSET_PLAN_AMBIGUOUS')
  assert.deepEqual(concurrent.imageAssetIds, [])

  const grassAssets = [
    { id: 'grass', name: '夏叶_草形本体', kind: 'character' as const, assetIdentity: '夏叶｜草形本体·雷劫焦伤', image: '/static/grass.png' },
    { id: 'human', name: '夏叶-化形后轻伤', kind: 'character' as const, assetIdentity: '夏叶｜化形后轻伤', image: '/static/human.png' },
  ]
  const morph = planScriptVideoEpisodeAssets({
    script: '2-1\n人物：夏叶_草形本体、夏叶\n夏叶_草形本体被白光笼住，粒子凝聚成形，夏叶化形。',
    assets: grassAssets,
    cards: [card('morph', [
      shot('shot-9', '夏叶_草形本体仍贴在右侧原处，白光先沿叶片围拢，再向上包住逐渐成形的轮廓。细粒从草叶所在高度升起并凝聚，白光退去时，@夏叶-化形后轻伤 已经蜷在同一处。'),
    ])],
  }).cards[0]
  assert.deepEqual(morph.issues, [])
  assert.deepEqual(morph.imageAssetIds, ['grass', 'human'])
  assert.deepEqual(morph.shots[0]?.visualAssetIds, ['grass', 'human'])
})

test('已确定的版本缺图仍保留绑定，后续镜头延续同一版本', () => {
  const library = assets.map(asset => asset.id === 'corpse' ? { ...asset, image: undefined } : asset)
  const result = planScriptVideoEpisodeAssets({
    script: '白画扇（尸身）倒在地上，方闲随后搬起白画扇。', assets: library,
    cards: [card('part', [
      shot('first', '@白画扇（尸身） 倒在地上。'),
      shot('second', '@方闲 搬起@白画扇。'),
    ])],
  }).cards[0]
  assert.deepEqual(result.shots.map(item => item.visualAssetIds), [['corpse'], ['fang', 'corpse']])
  assert.deepEqual(result.imageAssetIds, ['corpse', 'fang'])
  assert.deepEqual(result.issues.map(issue => [issue.shotId, issue.code, issue.candidateIds]), [
    ['first', 'ASSET_PLAN_MISSING', ['corpse']], ['second', 'ASSET_PLAN_MISSING', ['corpse']],
  ])
})

test('单镜手动覆盖保持局部，延续覆盖持续到显式换装', () => {
  const library = [...assets, {
    id: 'night', name: '白画扇（夜行）', kind: 'character', assetIdentity: '白画扇｜夜行', image: '/night.png',
  }]
  const entry = {
    ...card('part', [
      shot('before', '儒衫的@白画扇 偏过头。'),
      shot('single', '@白画扇 抬手。'),
      shot('after-single', '@白画扇 放下扇子。'),
      shot('carried', '@白画扇 拿起扇子。'),
      shot('later', '@白画扇 走到门外。'),
      shot('change', '@白画扇（尸身） 倒在地上。'),
      shot('after-change', '@白画扇 被搬进来。'),
    ]),
    assetOverrides: [
      { shotId: 'single', assetId: 'night', scope: 'shot' as const },
      { shotId: 'carried', assetId: 'night', scope: 'until-change' as const },
    ],
  }
  const plan = planScriptVideoEpisodeAssets({ script: '白画扇穿儒衫出场，后变成白画扇（尸身）。', assets: library, cards: [entry] })
  assert.deepEqual(plan.issues, [])
  assert.deepEqual(plan.cards[0].shots.map(item => item.visualAssetIds), [
    ['living'], ['night'], ['living'], ['night'], ['night'], ['corpse'], ['corpse'],
  ])
  assert.equal(plan.cards[0].shots[1].bindings[0].evidence.some(hit => hit.source === 'manual'), true)
})

test('道具覆盖遇交接停用，后续转场也不携带前一场的覆盖', () => {
  const library = [...assets,
    { id: 'folded', name: '竹扇（收拢）', kind: 'prop', assetIdentity: '竹扇｜收拢', image: '/folded.png' },
    { id: 'spread', name: '竹扇（展开）', kind: 'prop', assetIdentity: '竹扇｜展开', image: '/spread.png' },
  ]
  const beginning = {
    ...card('outside', [
      shot('first', '@方闲 提起@竹扇（收拢）。'),
      shot('carry', '@方闲 持@竹扇（收拢） 走到路边。'),
      shot('handoff', '@方闲 把@竹扇（收拢） 递给对方。'),
      shot('recapture', '@方闲 再拿起@竹扇（收拢）。'),
    ], { sourceSceneIds: ['4-01'], scene: '林间小路｜场次 4-01' }),
    assetOverrides: [
      { shotId: 'first', assetId: 'spread', scope: 'until-change' as const },
      { shotId: 'recapture', assetId: 'spread', scope: 'until-change' as const },
    ],
  }
  const second = card('inside', [shot('landing', '@方闲 握着@竹扇（收拢） 走进来。')], {
    sourceSceneIds: ['4-02'], scene: '县衙正堂｜场次 4-02',
  })
  const script = '场次：4-01\n场景：林间小路\n方闲拿着竹扇（收拢）。\n场次：4-02\n场景：县衙正堂\n方闲拿着竹扇（收拢）走进来。'
  const plan = planScriptVideoEpisodeAssets({ script, assets: library, cards: [beginning, second] })
  assert.deepEqual(plan.issues, [])
  assert.deepEqual(plan.cards.flatMap(item => item.shots).map(item => item.visualAssetIds.at(-1)), [
    'spread', 'spread', 'folded', 'spread', 'folded',
  ])
})

test('同段画外音与随后画内台词分别保留逐镜出镜事实', () => {
  const script = '陈远从门外问：“谁在？”随后陈远推门进来：“是我。”'
  const entry = card('part', [
    shot('voice', '门扇紧闭。', '@陈远（画外音）：“谁在？”'),
    shot('visible', '@陈远 推门进来。', '@陈远：“是我。”'),
  ])
  const result = planScriptVideoEpisodeAssets({ script, assets, cards: [entry] }).cards[0]
  assert.deepEqual(result.shots.map(item => [item.visualAssetIds, item.speakerAssetIds]), [
    [[], ['guest']], [['guest'], ['guest']],
  ])
  assert.deepEqual(result.imageAssetIds, ['guest'])
})

test('单镜手动覆盖能使用本集范围之外的资产，且不会扩大整集自动范围', () => {
  const entry = {
    ...card('part', [shot('first', '@方闲 推开门。')]),
    assetOverrides: [{ shotId: 'first', assetId: 'corpse', scope: 'shot' as const }],
  }
  const input = { script: '方闲推开门。', assets, cards: [entry] }
  const automatic = planScriptVideoEpisodeAssets(input)
  assert.deepEqual(automatic.assetIds, ['fang'])
  assert.deepEqual(automatic.cards[0].imageAssetIds, ['fang', 'corpse'])

  const scoped = planScriptVideoEpisodeAssets({ ...input, allowedAssetIds: ['fang'] })
  assert.deepEqual(scoped.assetIds, ['fang'])
  assert.deepEqual(scoped.cards[0].imageAssetIds, ['fang', 'corpse'])
  assert.deepEqual(scoped.cards[0].issues, [])
})

test('没有新造型版本时提示补齐，后续镜头不会继续绑定旧造型', () => {
  const result = planScriptVideoEpisodeAssets({
    script: '白画扇穿儒衫入场，白画扇变成尸身。方闲搬起白画扇。',
    assets: assets.filter(asset => asset.id !== 'corpse'),
    cards: [card('part', [
      shot('living', '儒衫的@白画扇 走来。'),
      shot('change', '@白画扇 变成尸身。'),
      shot('still-missing', '@方闲 搬起@白画扇。'),
      shot('resolved', '@白画扇 恢复成儒衫造型。'),
    ])],
  }).cards[0]
  assert.deepEqual(result.shots.map(item => item.visualAssetIds), [['living'], [], ['fang'], ['living']])
  assert.deepEqual(result.issues.map(issue => [issue.shotId, issue.name]), [
    ['change', '白画扇的新版本'], ['still-missing', '白画扇的新版本'],
  ])
})

test('同人物其他集造型和道具默认不自动绑定，手动引用只作用于当前分镜', () => {
  const assets: ScriptVideoAsset[] = [
    { id: 'current-fang', kind: 'character', name: '方闲（便装）', assetIdentity: '方闲｜便装', sourceEpisodes: [4], image: '/fang.png' },
    { id: 'next-fang', kind: 'character', name: '方闲（金甲）', assetIdentity: '方闲｜金甲', sourceEpisodes: [5], image: '/gold.png' },
    { id: 'other-seal', kind: 'prop', name: '青铜令牌', image: '/seal.png',
      occurrences: [{ label: '青铜令牌', quote: '青铜令牌落在案边。', sourceTitle: '第5集', episodeNumber: 5, offset: 0 }] },
  ]
  const input = {
    script: '场次：4-01\n方闲穿着便装来到案前，拿起青铜令牌。\n场次：4-02\n方闲在门口回头，案上仍放着青铜令牌。',
    episodeNumber: 4, assets,
  }
  const first = card('first', [shot('a', '@方闲 拿起@青铜令牌。')], { sourceSceneIds: ['4-01'] })
  const second = card('second', [shot('b', '@方闲 在门口望向@青铜令牌。')], { sourceSceneIds: ['4-02'] })
  const automatic = planScriptVideoEpisodeAssets({ ...input, cards: [first, second] })
  assert.deepEqual(automatic.assetIds, ['current-fang'])
  assert.deepEqual(automatic.cards.map(entry => entry.shots[0].visualAssetIds), [['current-fang'], ['current-fang']])

  for (const selection of [{ manualAssetIds: ['other-seal'] }, { manualReferenceAssetIds: ['other-seal'] }]) {
    const manuallyScoped = planScriptVideoEpisodeAssets({ ...input, cards: [{ ...first, ...selection }, second] })
    assert.deepEqual(manuallyScoped.assetIds, ['current-fang'])
    assert.deepEqual(manuallyScoped.cards.map(entry => [...entry.shots[0].visualAssetIds].sort()), [
      ['current-fang', 'other-seal'], ['current-fang'],
    ])
    assert.deepEqual(manuallyScoped.cards.map(entry => [...entry.imageAssetIds].sort()), [
      ['current-fang', 'other-seal'], ['current-fang'],
    ])
  }
})

test('手动新增的全局子造型与道具在正文 @ 或 finalPromptEdit 引用时自动匹配进入计划与交付', () => {
  const customVariant: ScriptVideoAsset = {
    id: 'fang-wounded', name: '方闲·战损', kind: 'character', assetIdentity: '方闲｜战损', image: '/static/uploads/fang-wounded.png',
  }
  const customProp: ScriptVideoAsset = {
    id: 'torch', name: '手建火把', kind: 'prop', image: '/static/uploads/torch.png',
  }
  const library = [...assets, customVariant, customProp]
  const entry = card('manual-case', [shot('s1', '@方闲·战损 举起 @手建火把。')], {
    finalPromptEdit: {
      text: '镜头 01\n画面与动作：@方闲·战损 举起 @手建火把。',
      references: [
        { tag: '@方闲·战损', key: 'image:fang-wounded', name: '方闲·战损', named: true },
        { tag: '@手建火把', key: 'image:torch', name: '手建火把', named: true },
      ],
    },
  })
  const plan = planScriptVideoEpisodeAssets({
    script: '人物：方闲\n方闲在夜路前行。', episodeNumber: 4, assets: library, cards: [entry],
  })
  assert.deepEqual(plan.cards[0].issues, [])
  assert.deepEqual([...plan.cards[0].imageAssetIds].sort(), ['fang-wounded', 'torch'])

  // 即使 card.assetPlan 仍是旧计划，手动加入 card.manualAssetIds 的新资产也立即可进入交付图片列表
  const stalePlan = { ...plan.cards[0], assetIds: ['fang'], imageAssetIds: ['fang'] }
  const delivered = buildScriptVideoDelivery(
    { ...card('manual-delivery', [shot('s2', '@方闲 行走。')], { assetIds: ['fang', 'torch'], manualAssetIds: ['torch'] }), assetPlan: stalePlan },
    library,
    { promptMode: 'reference-guide' },
  )
  assert.deepEqual(delivered.images.map(asset => asset.id), ['fang', 'torch'])
})

test('assetOverrides resolves multi-scene 镜头场景 ambiguity for both shot and until-change scopes', () => {
  const script = [
    '场次 25-01 秘藏（日间）',
    '方闲站在石室中。',
    '场次 25-02 官道（日间）',
    '方闲策马前行。',
  ].join('\n')
  const multiSceneAssets: ScriptVideoAsset[] = [
    { id: 'hero', name: '方闲', kind: 'character', image: '/static/uploads/hero.png', sourceEpisodes: [25] },
    { id: 'scene-crypt', name: '秘藏-日', kind: 'scene', image: '/static/uploads/crypt.png', sourceEpisodes: [25] },
    { id: 'scene-road', name: '官道-日', kind: 'scene', image: '/static/uploads/road.png', sourceEpisodes: [25] },
  ]
  const baseCard = card('multi-scene-card', [shot('s1', '方闲抬头。'), shot('s2', '方闲挥手。')], {
    scene: '',
    sourceSceneIds: ['25-01', '25-02'],
  })
  const before = planScriptVideoEpisodeAssets({ script, episodeNumber: 25, assets: multiSceneAssets, cards: [baseCard] })
  assert.equal(before.cards[0].issues.filter(i => i.name === '镜头场景').length, 2)

  // Selecting scene-road on s1 with until-change resolves both s1 and s2
  const resolved = planScriptVideoEpisodeAssets({
    script,
    episodeNumber: 25,
    assets: multiSceneAssets,
    cards: [{
      ...baseCard,
      assetOverrides: [{ shotId: 's1', assetId: 'scene-road', usage: 'visual', scope: 'until-change' }],
    }],
  })
  assert.deepEqual(resolved.cards[0].issues.filter(i => i.name === '镜头场景'), [])
  assert.ok(resolved.cards[0].shots[0].visualAssetIds.includes('scene-road'))
  assert.ok(resolved.cards[0].shots[1].visualAssetIds.includes('scene-road'))
})
