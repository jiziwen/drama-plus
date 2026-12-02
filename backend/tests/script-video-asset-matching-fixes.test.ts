import assert from 'node:assert/strict'
import test from 'node:test'
import { scriptVideoCharacterBase } from '../src/services/script-video-asset-identity.js'
import { isScriptVideoSceneQualifier } from '../src/services/script-video-asset-package.js'
import { annotateScriptVideoAssets, scriptVideoAudioReferences } from '../src/services/script-video-mentions.js'
import { planScriptVideoCardBindings, scriptVideoAssetBindingIssues } from '../src/services/script-video-asset-bindings.js'
import { planScriptVideoEpisodeAssets } from '../src/services/script-video-asset-plan.js'
import { buildScriptVideoDelivery, type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard } from '../src/services/script-video-delivery.js'

test('场景后缀修饰词（夜晚/雷劫夜/黄昏/室内等）不注册为场景别名，但保留真实地名段', () => {
  assert.equal(isScriptVideoSceneQualifier('夜晚'), true)
  assert.equal(isScriptVideoSceneQualifier('雷劫夜'), true)
  assert.equal(isScriptVideoSceneQualifier('雨夜'), true)
  assert.equal(isScriptVideoSceneQualifier('室内'), true)
  assert.equal(isScriptVideoSceneQualifier('御书房'), false)

  const assets = [
    { id: 'inn-night', name: '红尘客栈_夜晚', kind: 'scene' },
    { id: 'wild-thunder', name: '郊外·雷劫荒地-雷劫夜', kind: 'scene' },
    { id: 'palace-study', name: '皇宫-御书房', kind: 'scene' },
    { id: 'fang', name: '方闲', kind: 'character' },
  ]
  const scan = annotateScriptVideoAssets(
    '镜头 01（0-5秒）\n画面与动作：夜晚，雷劫夜风声大作，方闲在御书房推门。',
    assets,
    ['fang'],
    { autoBind: true },
  )
  assert.equal(scan.assetIds.includes('inn-night'), false)
  assert.equal(scan.assetIds.includes('wild-thunder'), false)
  assert.equal(scan.assetIds.includes('palace-study'), true)
  assert.equal(scan.assetIds.includes('fang'), true)
})

test('中文词边界与全角分隔符：防止王五误中王五郎、小李吞掉李白、单字母裸中、@前缀误回退', () => {
  const assets = [
    { id: 'wangwu', name: '王五', kind: 'character' },
    { id: 'xiaoli', name: '小李', kind: 'character' },
    { id: 'libai', name: '李白', kind: 'character' },
    { id: 'fang', name: '方闲', kind: 'character' },
    { id: 'prop-a', name: '令牌', kind: 'prop', aliases: ['A'] },
  ]
  const scan1 = annotateScriptVideoAssets(
    '镜头 01（0-5秒）\n画面与动作：王五郎与小李白并肩走来，门上写着A字。',
    assets,
    [],
    { autoBind: true },
  )
  assert.equal(scan1.assetIds.includes('wangwu'), false)
  assert.equal(scan1.assetIds.includes('xiaoli'), false)
  assert.equal(scan1.assetIds.includes('libai'), true)
  assert.equal(scan1.assetIds.includes('prop-a'), false)

  const scan2 = annotateScriptVideoAssets(
    '镜头 01（0-5秒）\n画面与动作：@方闲－白袍，@方闲·黑袍 转身。',
    assets,
    ['fang'],
    { autoBind: true },
  )
  assert.equal(scan2.mentions.some(m => m.id === 'fang'), false)
  assert.deepEqual(scan2.unknown, ['@方闲－白袍', '@方闲·黑袍'])
})

test('NFKC 括号等价匹配与未拆分 assetIdentity 的角色底名提取', () => {
  assert.equal(scriptVideoCharacterBase({ name: '方闲（白袍）', assetIdentity: '方闲（白袍）' }), '方闲')
  assert.equal(scriptVideoCharacterBase({ name: '方闲－白袍' }), '方闲')

  const assets = [
    { id: 'fang', name: '方闲(白袍)', kind: 'character', assetIdentity: '方闲(白袍)' },
  ]
  const scan = annotateScriptVideoAssets(
    '镜头 01（0-5秒）\n画面与动作：@方闲（白袍）推门而入。',
    assets,
    ['fang'],
    { autoBind: true },
  )
  assert.deepEqual(scan.unknown, [])
  assert.deepEqual(scan.assetIds, ['fang'])
  assert.match(scan.text, /@方闲\(白袍\)/u)
})

test('底图与造型并存时，提示词出现完整造型名不再因底图子串被判歧义', () => {
  const assets = [
    { id: 'base', name: '方闲', kind: 'character', image: '/static/uploads/base.png', assetIdentity: '方闲' },
    { id: 'robe', name: '方闲_白袍造型', kind: 'character', image: '/static/uploads/robe.png', assetIdentity: '方闲｜白袍造型' },
  ]
  const card = {
    id: 'card-1',
    title: '客栈进门',
    duration: 5,
    assetIds: ['robe'],
    prompt: '镜头 01（0-5秒）\n画面与动作：方闲_白袍造型走进客栈。',
    shots: [{ id: 's1', duration: 5, camera: '中景', action: '方闲_白袍造型走进客栈。', dialogue: '无台词。' }],
    assetBindingRequirements: [{
      key: 'char:fang',
      kind: 'character' as const,
      label: '方闲',
      candidateIds: ['base', 'robe'],
    }],
  }
  const issues = scriptVideoAssetBindingIssues(card, assets)
  assert.deepEqual(issues, [])

  const planned = planScriptVideoCardBindings(
    { ...card, assetBindingRequirements: undefined },
    {
      script: '1-1 客栈\n方闲_白袍造型走进客栈。',
      episodeNumber: 1,
      assets,
    } as any,
  )
  const req = planned.assetBindingRequirements?.find(item => item.kind === 'character')
  if (req) assert.equal(req.assetId, 'robe')
})

test('delivery 支持 episodeAssetIds 范围隔离、assetPlan 的 manualReferenceAssetIds 以及同名音频防覆盖', () => {
  const assets: ScriptVideoDeliveryAsset[] = [
    { id: 'fang-ep1', name: '方闲_白袍造型', kind: 'character', image: '/static/uploads/ep1.png', assetIdentity: '方闲｜白袍造型' },
    { id: 'fang-ep5', name: '方闲_黑袍造型', kind: 'character', image: '/static/uploads/ep5.png', assetIdentity: '方闲｜黑袍造型' },
    { id: 'sword', name: '长剑', kind: 'prop', image: '/static/uploads/sword.png' },
    { id: 'bgm1', name: '风声', kind: 'audio', image: '', voiceAudio: { url: '/static/uploads/w1.mp3', name: 'w1.mp3' } },
    { id: 'bgm2', name: '风声', kind: 'audio', image: '', voiceAudio: { url: '/static/uploads/w2.mp3', name: 'w2.mp3' } },
  ]
  const audioRefs = scriptVideoAudioReferences(assets)
  assert.equal(audioRefs.get('风声')?.id, 'bgm1')
  assert.equal(audioRefs.get('风声-2')?.id, 'bgm2')

  const card: ScriptVideoDeliveryCard = {
    prompt: '镜头 01（0-5秒）\n画面与动作：方闲抬手。',
    duration: 5,
    assetIds: [],
    shots: [{ duration: 5, camera: '近景', action: '方闲抬手。', dialogue: '' }],
  }
  // 全项目资产下裸写「方闲」歧义会抛错，限定 episodeAssetIds 后与编辑器一致，唯一命中本集造型
  assert.throws(() => buildScriptVideoDelivery(card, assets))
  const delivered = buildScriptVideoDelivery(card, assets, { episodeAssetIds: ['fang-ep1'] })
  assert.deepEqual(delivered.images.map(a => a.id), ['fang-ep1'])

  // assetPlan 卡片里新增的 manualReferenceAssetIds 也能正确纳入最终参考图
  const planCard: ScriptVideoDeliveryCard = {
    prompt: '镜头 01（0-5秒）\n画面与动作：@方闲_白袍造型手持@长剑。',
    duration: 5,
    assetIds: ['fang-ep1', 'sword'],
    manualReferenceAssetIds: ['sword'],
    shots: [{ duration: 5, camera: '近景', action: '方闲手持长剑。', dialogue: '' }],
    assetPlan: {
      cardId: 'c1',
      assetIds: ['fang-ep1'],
      imageAssetIds: ['fang-ep1'],
      openingAssetIds: [],
      speakerAssetIds: [],
      audioAssetIds: [],
      shots: [{ shotId: 's1', visualAssetIds: ['fang-ep1'], speakerAssetIds: [], audioAssetIds: [], bindings: [] }],
      issues: [],
    },
  }
  const planDelivered = buildScriptVideoDelivery(planCard, assets, { episodeAssetIds: ['fang-ep1', 'sword'], preview: true })
  assert.deepEqual(planDelivered.images.map(a => a.id), ['fang-ep1', 'sword'])
})

test('非纯数字后缀的连字符与下划线在提及匹配和资产规划中互认，纯数字序号后缀不混用', () => {
  const assets = [
    { id: 'fang-white', name: '方闲_白袍造型', kind: 'character' as const, image: '/static/uploads/w.png', assetIdentity: '方闲｜白袍', sourceEpisodes: [1] },
    { id: 'fang-anime', name: '方闲-二次元形象', kind: 'character' as const, image: '/static/uploads/a.png', assetIdentity: '方闲｜二次元形象', sourceEpisodes: [1] },
    { id: 'guard-2', name: '侍卫-2', kind: 'character' as const, image: '/static/uploads/g2.png', sourceEpisodes: [1] },
  ]
  const scan = annotateScriptVideoAssets(
    '镜头 01（0-5秒）\n画面与动作：方闲_二次元形象来回踱步，侍卫_2站在门边。\n对白：方闲_二次元形象：「这下亏大了！」',
    assets,
    [],
    { autoBind: true, detectUnboundSpeakers: true },
  )
  assert.deepEqual(scan.mentions.filter(hit => hit.usage === 'visual').map(hit => hit.id), ['fang-anime'])
  assert.deepEqual(scan.mentions.filter(hit => hit.usage === 'speaker').map(hit => hit.id), ['fang-anime'])
  assert.deepEqual(scan.unboundSpeakers, [])
  assert.equal(scan.mentions.some(hit => hit.id === 'guard-2'), false, '纯数字后缀 侍卫-2 不与 侍卫_2 混用')

  const plan = planScriptVideoEpisodeAssets({
    script: '2-1\n人物：方闲_白袍造型、方闲_二次元形象\n方闲_白袍造型落地。\n方闲_二次元形象：亏大了！',
    episodeNumber: 1,
    assets,
    cards: [{
      id: 'card-1',
      title: '测试',
      duration: 5,
      scene: '2-01',
      assetIds: [],
      prompt: '镜头 01（0-5秒）\n画面与动作：方闲_二次元形象来回踱步。\n对白：方闲_二次元形象：「亏大了！」',
      shots: [{ id: 'shot-1', duration: 5, camera: '中景', action: '方闲_二次元形象来回踱步。', dialogue: '方闲_二次元形象：「亏大了！」' }],
    } as any],
  })
  assert.deepEqual(plan.issues, [])
  assert.deepEqual(plan.cards[0].shots[0].visualAssetIds, ['fang-anime'])
  assert.deepEqual(plan.cards[0].shots[0].speakerAssetIds, ['fang-anime'])
})
