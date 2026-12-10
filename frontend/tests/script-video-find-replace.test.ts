import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectFindReplaceMatches,
  extractMentionTokenAtOffset,
  findMatchesInText,
  replaceCardPromptText,
  scanSuspiciousMentions,
  type FindReplaceEpisodeInput,
} from '../app/utils/scriptVideoFindReplace'
import type { PreviewAsset, PreviewCard } from '../app/utils/scriptVideoPreview'

function asset(id: string, name: string, kind: PreviewAsset['kind'] = 'character'): PreviewAsset {
  return { id, name, kind, image: `${id}.png` }
}

function makeCard(id: string, title: string, prompt: string, overrides: Partial<PreviewCard> = {}): PreviewCard {
  const base: PreviewCard = {
    id,
    title,
    summary: '',
    combat: false,
    duration: 10,
    shots: [
      { id: `${id}-s1`, duration: 10, camera: '中景', action: prompt, dialogue: '' },
    ],
    assetIds: [],
    prompt,
    status: 'draft',
    version: 1,
  }
  return Object.assign(base, overrides)
}

const sampleAssets: PreviewAsset[] = [
  asset('a-chuyi', '楚逸_龙袍', 'character'),
  asset('a-wanyan', '完颜拓跋_狼皮战甲', 'character'),
  asset('a-scene', '金銮殿_大殿内_白天', 'scene'),
  asset('a-blade', '草原弯刀', 'prop'),
  asset('a-wrong', '旧侍卫甲', 'character'),
]

test('findMatchesInText 按字面量精确匹配，不误解析正则元字符', () => {
  const text = '[镜头1] @楚逸_龙袍_带血迹 逼近，[镜头1] 再看 @楚逸_龙袍_带血迹。'
  const hits = findMatchesInText(text, '[镜头1]')
  assert.deepEqual(hits, [
    { start: 0, end: 5 },
    { start: 20, end: 25 },
  ])
  const tokenHits = findMatchesInText(text, '@楚逸_龙袍_带血迹')
  assert.equal(tokenHits.length, 2)
  assert.equal(text.slice(tokenHits[0]!.start, tokenHits[0]!.end), '@楚逸_龙袍_带血迹')
})

test('collectFindReplaceMatches 支持仅本段 / 本集全部 / 全项目范围并跳过未加载分集', () => {
  const ep1: FindReplaceEpisodeInput = {
    id: 'ep-1',
    number: 1,
    loaded: true,
    cards: [
      makeCard('c1', '大殿对峙', '人物：@楚逸_龙袍_带血迹 走来，@楚逸_龙袍_带血迹 停步。'),
      makeCard('c2', '殿内争锋', '镜头给到 @楚逸_龙袍_带血迹。'),
    ],
  }
  const ep2: FindReplaceEpisodeInput = {
    id: 'ep-2',
    number: 2,
    loaded: true,
    cards: [
      makeCard('c3', '第二集开场', '@楚逸_龙袍_带血迹 拔剑。'),
    ],
  }
  const ep3Unloaded: FindReplaceEpisodeInput = {
    id: 'ep-3',
    number: 3,
    loaded: false,
    cards: [
      makeCard('c4', '未加载', '@楚逸_龙袍_带血迹'),
    ],
  }

  const cardOnly = collectFindReplaceMatches({
    episodes: [ep1, ep2, ep3Unloaded],
    scope: 'card',
    activeEpisodeId: 'ep-1',
    activeCardId: 'c1',
    query: '@楚逸_龙袍_带血迹',
  })
  assert.equal(cardOnly.matches.length, 2)
  assert.equal(cardOnly.cardSummaries.length, 1)

  const epOnly = collectFindReplaceMatches({
    episodes: [ep1, ep2, ep3Unloaded],
    scope: 'episode',
    activeEpisodeId: 'ep-1',
    activeCardId: 'c1',
    query: '@楚逸_龙袍_带血迹',
  })
  assert.equal(epOnly.matches.length, 3)
  assert.equal(epOnly.cardSummaries.length, 2)

  const projectAll = collectFindReplaceMatches({
    episodes: [ep1, ep2, ep3Unloaded],
    scope: 'project',
    activeEpisodeId: 'ep-1',
    activeCardId: 'c1',
    query: '@楚逸_龙袍_带血迹',
  })
  assert.equal(projectAll.matches.length, 4)
  assert.equal(projectAll.cardSummaries.length, 3)
  assert.equal(projectAll.matches.at(-1)?.episodeId, 'ep-2')
})

test('scanSuspiciousMentions 自动识别粘连后缀错配与未知 @ 引用，跳过合法引用与内置编号', () => {
  const ep: FindReplaceEpisodeInput = {
    id: 'ep-1',
    number: 1,
    loaded: true,
    cards: [
      makeCard(
        'c1',
        '大殿',
        '场景：@金銮殿_大殿内_白天。人物：@楚逸_龙袍_带血迹 面对 @完颜拓跋_狼皮战甲，手持 @草原弯刀。参考 @图片1 @音频2 @音色[楚逸_龙袍]。还有 @神秘刺客。',
      ),
      makeCard(
        'c2',
        '追击',
        '@楚逸_龙袍_带血迹 挥手，@楚逸_战损版 出现，@神秘刺客 逃离。',
      ),
    ],
  }

  const chips = scanSuspiciousMentions({
    episodes: [ep],
    scope: 'episode',
    activeEpisodeId: 'ep-1',
    activeCardId: 'c1',
    assets: sampleAssets,
  })

  assert.equal(chips.length, 3)
  // 粘连后缀优先排在第一位并自动推荐基础资产 @楚逸_龙袍
  assert.equal(chips[0]!.token, '@楚逸_龙袍_带血迹')
  assert.equal(chips[0]!.reason, 'dangling-suffix')
  assert.equal(chips[0]!.count, 2)
  assert.equal(chips[0]!.cardCount, 2)
  assert.equal(chips[0]!.suggestedAsset?.id, 'a-chuyi')

  // @楚逸_战损版 同主名唯一匹配推荐 楚逸_龙袍
  const variantChip = chips.find((item) => item.token === '@楚逸_战损版')
  assert.ok(variantChip)
  assert.equal(variantChip.suggestedAsset?.id, 'a-chuyi')

  // @神秘刺客 无推荐资产但仍会列出
  const unknownChip = chips.find((item) => item.token === '@神秘刺客')
  assert.ok(unknownChip)
  assert.equal(unknownChip.count, 2)
  assert.equal(unknownChip.suggestedAsset, undefined)
})

test('replaceCardPromptText 单处替换仅替换目标索引处，全部替换同步增删 assetIds 与 excludedAssetIds', () => {
  const card = makeCard(
    'c1',
    '大殿',
    '场景：@金銮殿_大殿内_白天。@旧侍卫甲 站在左侧，@旧侍卫甲 向 @楚逸_龙袍_带血迹 抱拳。',
    {
      assetIds: ['a-scene', 'a-wrong', 'a-blade'],
      manualAssetIds: ['a-blade'],
      excludedAssetIds: ['a-chuyi'],
    },
  )

  // 仅替换第 2 处 @旧侍卫甲 -> @完颜拓跋_狼皮战甲
  const singleRes = replaceCardPromptText({
    card,
    query: '@旧侍卫甲',
    replacement: '@完颜拓跋_狼皮战甲',
    assets: sampleAssets,
    context: {},
    mode: 'single',
    occurrenceIndex: 1,
  })
  assert.equal(singleRes.replacedCount, 1)
  assert.equal(
    singleRes.card.prompt,
    '场景：@金銮殿_大殿内_白天。@旧侍卫甲 站在左侧，@完颜拓跋_狼皮战甲 向 @楚逸_龙袍_带血迹 抱拳。',
  )
  // 第 1 处仍在，所以 a-wrong 仍保留，同时新增 a-wanyan
  assert.ok(singleRes.card.assetIds.includes('a-wrong'))
  assert.ok(singleRes.card.assetIds.includes('a-wanyan'))

  // 全部替换剩余 @旧侍卫甲 -> @完颜拓跋_狼皮战甲，a-wrong 应被清理，场景与手动资产保留
  const allRes = replaceCardPromptText({
    card: singleRes.card,
    query: '@旧侍卫甲',
    replacement: '@完颜拓跋_狼皮战甲',
    assets: sampleAssets,
    context: {},
    mode: 'all',
  })
  assert.equal(allRes.replacedCount, 1)
  assert.ok(!allRes.card.assetIds.includes('a-wrong'))
  assert.ok(allRes.card.assetIds.includes('a-wanyan'))
  assert.ok(allRes.card.assetIds.includes('a-scene'))
  assert.ok(allRes.card.assetIds.includes('a-blade'))

  // 将 @楚逸_龙袍_带血迹 全部替换为 @楚逸_龙袍，应绑定 a-chuyi 并移出 excludedAssetIds
  const fixSuffix = replaceCardPromptText({
    card: allRes.card,
    query: '@楚逸_龙袍_带血迹',
    replacement: '@楚逸_龙袍',
    assets: sampleAssets,
    context: {},
    mode: 'all',
  })
  assert.equal(fixSuffix.replacedCount, 1)
  assert.ok(fixSuffix.card.assetIds.includes('a-chuyi'))
  assert.equal(fixSuffix.card.excludedAssetIds, undefined)
})

test('replaceCardPromptText 支持 finalPromptEdit 模式并同步更新 references 与底层 prompt', () => {
  const card = makeCard(
    'c-final',
    '终稿段',
    '人物：@楚逸_龙袍_带血迹 站在 @金銮殿_大殿内_白天。',
    {
      assetIds: ['a-scene'],
      finalPromptEdit: {
        text: '人物：@楚逸_龙袍_带血迹 站在 @金銮殿_大殿内_白天。',
        references: [
          { tag: '@金銮殿_大殿内_白天', key: 'image:a-scene', name: '金銮殿_大殿内_白天', named: true },
        ],
        bodyOnly: true,
      },
    },
  )

  const res = replaceCardPromptText({
    card,
    query: '@楚逸_龙袍_带血迹',
    replacement: '@楚逸_龙袍',
    assets: sampleAssets,
    context: {},
    mode: 'all',
  })

  assert.equal(res.replacedCount, 1)
  assert.equal(res.card.finalPromptEdit?.text, '人物：@楚逸_龙袍 站在 @金銮殿_大殿内_白天。')
  assert.equal(res.card.prompt, '人物：@楚逸_龙袍 站在 @金銮殿_大殿内_白天。')
  assert.ok(
    res.card.finalPromptEdit?.references.some(
      (ref) => ref.tag === '@楚逸_龙袍' && ref.key === 'image:a-chuyi' && ref.named === true,
    ),
  )
  assert.ok(res.card.assetIds.includes('a-chuyi'))
  assert.ok(res.card.assetIds.includes('a-scene'))
})

test('replaceCardPromptText 支持留空删除匹配项', () => {
  const card = makeCard('c-del', '删除测试', '镜头推向 @楚逸_龙袍_带血迹，随后转场。')
  const res = replaceCardPromptText({
    card,
    query: '_带血迹',
    replacement: '',
    assets: sampleAssets,
    context: {},
    mode: 'all',
  })
  assert.equal(res.replacedCount, 1)
  assert.equal(res.card.prompt, '镜头推向 @楚逸_龙袍，随后转场。')
  assert.ok(res.card.assetIds.includes('a-chuyi'))
})

test('extractMentionTokenAtOffset 精准提取正文点击处的 @资产（含粘连后缀、带空格资产与 @音色）', () => {
  const text = '人物：@楚逸_龙袍_带血迹 看向 @Frank Lee (young)，配音 @音色[楚逸_龙袍]。普通正文'
  const knownRanges = [
    { start: 3, end: 9 }, // 仅匹配到 @楚逸_龙袍
    { start: 17, end: 35 }, // @Frank Lee (young)
  ]

  // 点在粘连后缀错配词上，取更长的完整错配词 @楚逸_龙袍_带血迹
  const suffixHit = extractMentionTokenAtOffset(text, 6, knownRanges)
  assert.equal(suffixHit?.token, '@楚逸_龙袍_带血迹')

  // 点在带空格的已知资产名上，取完整 knownRange
  const spacedHit = extractMentionTokenAtOffset(text, 25, knownRanges)
  assert.equal(spacedHit?.token, '@Frank Lee (young)')

  // 点在 @音色[...] 上，取完整音色标签
  const voiceStart = text.indexOf('@音色[楚逸_龙袍]')
  const voiceHit = extractMentionTokenAtOffset(text, voiceStart + 3, knownRanges)
  assert.equal(voiceHit?.token, '@音色[楚逸_龙袍]')

  // 点在普通正文上，返回 null
  const plainHit = extractMentionTokenAtOffset(text, text.indexOf('普通正文') + 1, knownRanges)
  assert.equal(plainHit, null)
})
