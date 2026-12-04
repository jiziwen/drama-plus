import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractScriptVideoAssets,
  isScriptVideoAssetExtractionResultUnknown,
  isTransientScriptVideoAssetExtractionError,
  scriptVideoSceneAssetsFromHeadings,
  type ScriptVideoAssetExtractionCheckpoint,
  type ScriptVideoAssetExtractionRunner,
} from '../src/services/script-video-asset-extraction.js'
import { buildScriptVideoAssetPackage } from '../src/services/script-video-asset-package.js'
import { ScriptVideoInterruptedStreamError } from '../src/services/script-video-model-stream.js'
import { scanScriptVideoSourceEvidence } from '../src/services/script-video-source-evidence.js'
import { mergeScriptVideoVoiceDrafts, scriptVideoVoiceProfileDraftSchema } from '../src/services/script-video-voice-profile.js'

const asset = (
  kind: 'character' | 'scene' | 'prop' | 'creature',
  name: string,
  fields: { identity?: string; aliases?: string[]; reuseId?: string; prompt?: string; voice?: unknown; occurrences?: unknown } = {},
) => ({
  kind, name, assetIdentity: fields.identity || name, aliases: fields.aliases || [],
  imagePrompt: fields.prompt || `为${name}制作完整的中文参考图，统一项目画风。`,
  reuseId: fields.reuseId,
  voice: fields.voice,
  occurrences: fields.occurrences,
})
const scenePrompt = [
  '[0.画风与光影] 写实风格，冷白灯照亮老街铺子。',
  '[1.空间档案] 狭长的老街检修铺。',
  '[2.建筑骨架] 门口朝内通向柜台，水泥地面。',
  '[3.五方十字坐标陈设] 前方为门，后方为柜台，左侧为货架，右侧为工作台，中间是过道。',
  '[4.光影与色彩] 顶部冷白灯，灰色墙面和深色木制柜台。纯空镜。',
].join('\n')

test('资产分段提取记住前段，用人工确认别名和项目已存在资产去重，保留明确的不同造型', async () => {
  const existing = { id: 'store', name: '老街铺子', kind: 'scene', aliases: ['小店'] }
  const progress: number[][] = []
  let calls = 0
  const extracted = await extractScriptVideoAssets({
    sources: [
      { title: '首集', episodeNumber: 1, script: '第1场 内 小店\n陆宁提着木盒进门检修。\n'.repeat(20) },
      { title: '次集', episodeNumber: 2, script: '深夜，陆宁带着同一只木盒回到小店，换上夜行衣。附近的黑猫跟了进来。' },
    ],
    existingAssets: [existing],
    onProgress: (done, total) => progress.push([done, total]),
  }, async ({ instructions, message }) => {
    assert.match(instructions, /原始分镜条例/u)
    assert.match(instructions, /空场景参考母版/u)
    assert.match(instructions, /左侧约占 38%.+正面头部与上半身/u)
    assert.match(instructions, /中央约占 50%/u)
    assert.match(instructions, /严格正面、90 度侧面、180 度背面/u)
    assert.match(instructions, /从颈根展示至鞋底，省略头部/u)
    assert.match(instructions, /背面从头顶到鞋底完整入镜/u)
    assert.match(instructions, /鞋底基线对齐/u)
    assert.match(instructions, /双臂自然垂落，双手放松/u)
    assert.match(instructions, /最右侧约占 12%.+三个矩形细节特写/u)
    assert.doesNotMatch(instructions, /隐形模特|空袖口/u)
    assert.match(instructions, /模型只需返回人物要素和画风，不要重复输出版式或构图要求/u)
    for (const section of ['0.画风与光影', '1.空间档案', '2.建筑骨架', '3.五方十字坐标陈设', '4.光影与色彩']) {
      assert.ok(instructions.includes(`[${section}]`))
    }
    const { episode, known } = JSON.parse(message)
    calls++
    if (calls === 1) return '{"assets":[{"kind":"character","name":"陆'
    if (episode === 1) return JSON.stringify({
      assets: [
        asset('character', '陆宁', { aliases: ['小陆'] }),
        asset('scene', '小店', { prompt: scenePrompt }),
        asset('prop', '木盒'),
      ],
    })
    const normal = known.find((item: { name: string }) => item.name === '陆宁')
    assert.equal(normal.aliases, undefined)
    assert.equal(normal.hasImagePrompt, true)
    const storeKnown = known.find((item: { id: string }) => item.id === 'existing-store')
    assert.ok(storeKnown)
    assert.deepEqual(storeKnown.aliases, ['小店'])
    return JSON.stringify({
      assets: [
        asset('character', '陆宁', { reuseId: normal.id, prompt: '陆宁，平常穿深蓝检修工作服。' }),
        asset('character', '陆宁（夜行衣）', { identity: '陆宁｜夜行衣', prompt: '陆宁，换穿黑色夜行衣与软底鞋。' }),
        asset('scene', '老街铺子', { reuseId: 'existing-store', prompt: scenePrompt }),
        asset('prop', '木盒'),
        asset('creature', '黑猫'),
      ],
    })
  })
  assert.equal(calls, 3)
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]])
  assert.equal(extracted.length, 5)
  const regular = extracted.find(item => item.name === '陆宁')
  assert.deepEqual(regular?.sourceEpisodes, [1, 2])
  assert.deepEqual(regular?.sourceTitles, ['首集', '次集'])
  const night = extracted.find(item => item.name === '陆宁（夜行衣）')
  for (const character of [regular, night]) {
    assert.ok(character)
    assert.match(character.imagePrompt, /角色设定参考图（正脸特写＋服装三视图＋细节特写）/u)
    assert.match(character.imagePrompt, /16:9/u)
    assert.match(character.imagePrompt, /严格正面、严格 90 度侧面、严格 180 度背面/u)
    assert.match(character.imagePrompt, /从颈根展示至鞋底/u)
    assert.match(character.imagePrompt, /背面从头顶到鞋底完整入镜/u)
    assert.match(character.imagePrompt, /鞋底基线对齐/u)
    assert.match(character.imagePrompt, /双臂自然垂落，双手放松/u)
    assert.doesNotMatch(character.imagePrompt, /隐形模特|空袖口/u)
    assert.match(character.imagePrompt, /最右侧/u)
    assert.match(character.imagePrompt, /三个矩形细节特写/u)
    assert.doesNotMatch(character.imagePrompt, /\[5\.四宫格多机位排版\]/u)
  }
  assert.ok(regular.imagePrompt.endsWith('陆宁，平常穿深蓝检修工作服。'))
  assert.ok(night.imagePrompt.endsWith('陆宁，换穿黑色夜行衣与软底鞋。'))
  assert.deepEqual(night.sourceEpisodes, [2])
  const scene = extracted.find(item => item.kind === 'scene')
  const prop = extracted.find(item => item.name === '木盒')
  assert.equal(scene?.existingAssetId, 'store')
  assert.ok(scene)
  assert.ok(scene.imagePrompt.includes(scenePrompt))
  assert.match(scene.imagePrompt, /\[5\.四宫格多机位排版\]/u)
  for (const position of ['左上', '右上', '左下', '右下']) assert.ok(scene.imagePrompt.includes(position))
  assert.match(scene.imagePrompt, /左上【老街铺子-正视（朝内）】/u)
  assert.match(scene.imagePrompt, /右上【90°侧视】/u)
  assert.match(scene.imagePrompt, /左下【180°反打（朝入口）】/u)
  assert.match(scene.imagePrompt, /右下【45°全局俯视】/u)
  assert.match(prop?.imagePrompt ?? '', /^道具单体参考图。纯白无缝背景.*完整展示「木盒」/u)
  assert.ok(prop?.imagePrompt.endsWith('为木盒制作完整的中文参考图，统一项目画风。'))
  assert.deepEqual(prop?.sourceEpisodes, [1, 2])
})

test('场头中的夜、次日清晨和白天为同一地点的夜间和日间子资产，保留各自证据', async () => {
  const place = '红尘客栈·夏叶客房'
  const night = `场景：${place}，夜，内`
  const morning = `场景：${place}（次日清晨，内）`
  const day = `场景：${place}，日，内`
  const sources = [{
    title: '第3集', episodeNumber: 3,
    script: ['场次：3-02', night, '方闲打开门。', '场次：3-03', morning, '夏叶起身。', '场次：3-04', day, '夏叶望向窗外。'].join('\n'),
  }]
  const oldNight = { id: 'night-existing', name: '红尘客栈夏叶客房-夜景', kind: 'scene', aliases: [place] }
  const oldDay = { id: 'day-existing', name: `${place}-日景`, kind: 'scene' }
  const results = await extractScriptVideoAssets({ sources, existingAssets: [oldNight, oldDay] }, async ({ message }) => {
    assert.deepEqual(JSON.parse(message).sceneHeadings.map((heading: { sourceTime: string }) => heading.sourceTime), ['夜', '次日清晨', '日'])
    return JSON.stringify({ assets: [asset('scene', `${place}-夜`, {
      identity: `${place}｜夜`, reuseId: 'existing-day-existing',
      occurrences: [{ label: place, quote: day }],
      prompt: '深色横梁、帘外月光，纯空镜。',
    })] })
  })
  assert.deepEqual(results.map(item => item.existingAssetId), [oldNight.id, oldDay.id])
  assert.deepEqual(results.map(item => item.assetIdentity), [`${place}｜夜间`, `${place}｜日间`])
  assert.deepEqual(results.map(item => item.occurrences?.map(occurrence => occurrence.sceneId)), [['3-02'], ['3-03', '3-04']])
  assert.match(results[0].imagePrompt, /帘外月光/u)
  assert.match(results[1].imagePrompt, /次日清晨/u)
  assert.doesNotMatch(results[1].imagePrompt, /月光/u)
  const offline = scriptVideoSceneAssetsFromHeadings(sources)
  assert.deepEqual(offline.map(item => [item.name, item.occurrences?.map(occurrence => occurrence.quote)]), [
    [`${place}-夜`, [night]], [`${place}-日`, [morning, day]],
  ])

  const packages = buildScriptVideoAssetPackage([
    oldNight, oldDay,
    { id: 'role-normal', name: '方闲', kind: 'character' },
    { id: 'role-variant', name: '方闲（渡劫后人形）', assetIdentity: '方闲（渡劫后人形）', kind: 'character' },
    { id: 'prop', name: '金腰牌', kind: 'prop' },
  ]).subjects
  assert.deepEqual(packages.map(subject => [subject.kind, subject.versions.map(item => item.assetId)]), [
    ['scene', [oldNight.id, oldDay.id]], ['character', ['role-normal', 'role-variant']], ['prop', ['prop']],
  ])
})

test('长文件先发送完整原文，接口报输入空间不足后才切分', async () => {
  const script = '在老街的小店里，陆宁反复检查柜台上的木盒。\n'.repeat(390)
  const requested: string[] = []
  let initialCheckpoint: ScriptVideoAssetExtractionCheckpoint | undefined
  let limited = 0
  let processed = 0
  const input = { sources: [{ title: '长剧本', script }], existingAssets: [] }
  const result = await extractScriptVideoAssets({
    ...input, onCheckpoint: checkpoint => { initialCheckpoint ??= checkpoint },
  }, async ({ message }) => {
    const { script: part, known } = JSON.parse(message)
    requested.push(part)
    if (part.length > 2600) {
      limited++
      throw Object.assign(new Error('上下文超过模型上限'), { code: 'context_length_exceeded' })
    }
    processed++
    if (processed > 1) assert.ok(known.some((item: { name: string }) => item.name === '陆宁'))
    return JSON.stringify({ assets: [asset('character', '陆宁')] })
  })
  assert.equal(requested[0], script.trim())
  assert.ok(limited >= 1)
  assert.ok(processed >= 4)
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].sourceTitles, ['长剧本'])
  assert.ok(initialCheckpoint)
  assert.equal(initialCheckpoint.pending.length, 1)
  const resumed = await extractScriptVideoAssets({ ...input, checkpoint: initialCheckpoint }, async ({ message }) => {
    assert.equal(JSON.parse(message).script, script.trim())
    return JSON.stringify({ assets: [asset('character', '陆宁')] })
  })
  assert.equal(resumed[0].name, '陆宁')
})

test('返回半截 JSON 或主动标注不完整时，在原段补试而不拆段', async () => {
  const script = '小禾走进房间，拾起木盒。'.repeat(27)
  for (const response of ['{"assets":[', JSON.stringify({ assets: [], incomplete: true })]) {
    const requested: string[] = []
    const progress: number[][] = []
    const extracted = await extractScriptVideoAssets({
      sources: [{ title: '试读', script }], existingAssets: [],
      onProgress: (done, total) => progress.push([done, total]),
    }, async ({ message }) => {
      requested.push(JSON.parse(message).script)
      return requested.length === 1 ? response : JSON.stringify({ assets: [asset('prop', '木盒')] })
    })
    assert.deepEqual(requested, [script, script])
    assert.deepEqual(progress, [[0, 1], [1, 1]])
    assert.deepEqual(extracted.map(item => item.name), ['木盒'])
  }
})

test('沿用原有提取调用合并同一人物的换装声线，年龄明确不同的造型分别保留', async () => {
  const adult = '陆宁今年三十一岁，说起话来向来语速从容偏慢。'
  const overnight = '小陆换上夜行衣，逐字报出门牌和方位。'
  const memory = '十岁的陆宁第一次站在台上咬字清楚地念完诗。'
  const unclear = '陆宁换上新做的礼服。'
  const sources = [adult, overnight, memory, unclear].map((script, index) => ({ script, title: `第${index + 1}集`, episodeNumber: index + 1 }))
  const variants = [
    asset('character', '陆宁', {
      aliases: ['小陆'],
      voice: {
        character: '陆宁', age: { stage: 'adult', quote: '陆宁今年三十一岁' },
        clues: [{ facet: 'pace', value: '语速从容偏慢', source: 'explicit', quote: adult }],
      },
    }),
    asset('character', '小陆（夜行衣）', {
      identity: '陆宁｜夜行衣',
      voice: {
        character: '小陆',
        clues: [{ facet: 'articulation', value: '咬字清楚', source: 'habit', quote: overnight }],
      },
    }),
    asset('character', '陆宁（童年）', {
      identity: '陆宁｜童年',
      voice: { character: '陆宁', age: { stage: 'child', quote: '十岁的陆宁' } },
    }),
    asset('character', '陆宁（礼服）', { identity: '陆宁｜礼服' }),
  ]
  let calls = 0
  const run = async ({ instructions, message }: { instructions: string; message: string }) => {
    calls++
    assert.match(instructions, /表演情绪、单场哭喊/u)
    const request = JSON.parse(message)
    if (request.episode === 2) assert.equal(request.known[0].voice.character, '陆宁')
    return JSON.stringify({ assets: [variants[request.episode - 1]] })
  }

  const first = await extractScriptVideoAssets({ sources: sources.slice(0, 2), existingAssets: [] }, run)
  assert.equal(calls, 2)
  assert.deepEqual(first.map(item => item.voiceProfile?.key), ['陆宁:adult', '陆宁:adult'])
  assert.deepEqual(first.map(item => item.observedVoiceAge), ['adult', undefined])
  assert.deepEqual(first[0].voiceProfile, first[1].voiceProfile)
  const stored = first.map((item, index) => ({ ...item, id: `asset-${index}` }))
  const second = await extractScriptVideoAssets({ sources: sources.slice(2), existingAssets: stored }, run)
  assert.equal(calls, 4)
  assert.deepEqual(second.map(item => item.voiceProfile?.key), ['陆宁:child', '陆宁:unknown'])
  assert.deepEqual(second.map(item => item.observedVoiceAge), ['child', undefined])
  assert.deepEqual(second[1].voiceProfile?.ageConflict, ['child', 'adult'])
  assert.deepEqual(second[0].voiceProfile?.clues, [])
  assert.deepEqual(second[1].voiceProfile?.clues, [])
  for (const item of [...first, ...second]) assert.ok(scriptVideoVoiceProfileDraftSchema.safeParse(item.voiceProfile).success)
})

test('只累计有原文依据的稳定声音线索，优先明确设定并标出同等级冲突', async () => {
  const lines = [
    '陆宁一字一顿地报出姓名。他在情急之下怒吼。',
    '陆宁在柜台前一字一顿地交代约定。',
    '人物设定：陆宁讲话利落，语速偏快。',
    '人物设定：陆宁平时说得很慢，语速偏慢。',
  ]
  const clues = [
    [
      { facet: 'pace', value: '有明显停顿', source: 'habit', quote: lines[0].split('。')[0] },
      { facet: 'timbre', value: '暴躁尖锐', source: 'explicit', quote: '他在情急之下怒吼' },
      { facet: 'register', value: '高音', source: 'explicit', quote: '这句并未出现在剧本里' },
    ],
    [{ facet: 'pace', value: '有明显停顿。', source: 'habit', quote: lines[1] }],
    [{ facet: 'pace', value: '语速偏快', source: 'explicit', quote: lines[2] }],
    [{ facet: 'pace', value: '语速偏慢', source: 'explicit', quote: lines[3] }],
  ]
  const draft = async (index: number) => {
    const assets = await extractScriptVideoAssets({
      sources: [{ title: `第${index + 1}集`, episodeNumber: index + 1, script: lines[index] }], existingAssets: [],
    }, async () => JSON.stringify({ assets: [asset('character', '陆宁', { voice: { character: '陆宁', clues: clues[index] } })] }))
    const result = assets[0].voiceProfile
    assert.ok(result)
    return result
  }
  const [first, second, third, fourth] = await Promise.all(lines.map((_, index) => draft(index)))
  assert.deepEqual(first.clues, [])
  assert.deepEqual(first.observations?.map(clue => clue.value), ['有明显停顿'])
  assert.deepEqual(mergeScriptVideoVoiceDrafts([first, first]).clues, [])
  const recalled = mergeScriptVideoVoiceDrafts([first, second])
  assert.deepEqual(recalled.clues[0].evidence.map(item => item.episodeNumber), [1, 2])
  const explicit = mergeScriptVideoVoiceDrafts([recalled, third])
  assert.deepEqual(explicit.clues.map(({ value, source }) => [value, source]), [['语速偏快', 'explicit']])
  const conflict = mergeScriptVideoVoiceDrafts([explicit, fourth])
  assert.deepEqual(conflict.clues, [])
  assert.deepEqual(conflict.conflicts.map(clue => clue.value), ['语速偏快', '语速偏慢'])
  assert.deepEqual(conflict, mergeScriptVideoVoiceDrafts([fourth, third, second, first]))
})

test('同一视觉资产的明确年龄冲突保留资产 ID 并等待选择，坏声音字段不影响视觉提取', async () => {
  const sources = [
    { title: '回忆', episodeNumber: 1, script: '八岁的陆宁走进剧场。' },
    { title: '现在', episodeNumber: 2, script: '三十岁的陆宁走进剧场。' },
  ]
  const extracted = await extractScriptVideoAssets({
    sources, existingAssets: [{ id: 'existing-visual', name: '陆宁', kind: 'character', assetIdentity: '陆宁' }],
  }, async ({ message }) => {
    const request = JSON.parse(message)
    return JSON.stringify({ assets: [
      asset('character', '陆宁', {
        voice: {
          age: { stage: request.episode === 1 ? 'child' : 'adult', quote: request.script },
          clues: [{ facet: 'accent', value: 4, source: 'explicit', quote: request.script }],
        },
      }),
      asset('character', '台下观众', { voice: 'invalid' }),
      asset('scene', '剧场', { voice: { character: '陆宁' } }),
    ] })
  })
  assert.equal(extracted.length, 3)
  const character = extracted.find(asset => asset.name === '陆宁')
  assert.equal(character?.existingAssetId, 'existing-visual')
  assert.deepEqual(character?.sourceEpisodes, [1, 2])
  assert.equal(character?.voiceProfile?.ageStage, 'unknown')
  assert.equal(character?.observedVoiceAge, undefined)
  assert.deepEqual(character?.voiceProfile?.ageConflict, ['child', 'adult'])
  assert.deepEqual(character?.voiceProfile?.ageEvidence?.map(({ title, quote }) => [title, quote]), sources.map(({ title, script }) => [title, script]))
  assert.deepEqual(character?.voiceProfile?.clues, [])
  assert.equal(extracted.find(asset => asset.kind === 'scene')?.voiceProfile, undefined)
})

test('保留已有音色的未分类角色为一般换装默认项，避免跟随新增童年造型', async () => {
  const extracted = await extractScriptVideoAssets({
    sources: [{ title: '交替出场', script: '十岁的陆宁接受考核。陆宁换上黑色夜行衣。' }],
    existingAssets: [{
      id: 'existing-visual', name: '陆宁', kind: 'character', assetIdentity: '陆宁', voiceLocked: true,
      voiceProfile: { key: '陆宁:unknown', character: '陆宁', ageStage: 'unknown', clues: [], conflicts: [] },
    }],
  }, async () => JSON.stringify({ assets: [
    asset('character', '陆宁（童年）', {
      identity: '陆宁｜童年', voice: { age: { stage: 'child', quote: '十岁的陆宁' } },
    }),
    asset('character', '陆宁（夜行衣）', { identity: '陆宁｜夜行衣' }),
  ] }))
  assert.deepEqual(extracted.map(item => item.voiceProfile?.key), ['陆宁:child', '陆宁:unknown'])
  assert.equal(extracted[1].voiceProfile?.ageConflict, undefined)
})

test('从同一轮提取保存逐字出现证据，按原文章节边界定位且忽略坏字段', async () => {
  const first = '小师姐扣好衣襟。'
  const second = '小师姐停在桥头。'
  const duplicate = '小师姐往里走。'
  const script = [
    '阿宁在片头起身。', '**场次**：4-01', '**场景**：药房', first, duplicate, duplicate,
    '店员端药。', '**场次**：4-02', '**场景**：桥头', second,
  ].join('\n')
  const sources = [{ title: '第4集', script, episodeNumber: 4 }, { title: '番外', script: '林宁开门。' }]
  let calls = 0
  const extracted = await extractScriptVideoAssets({
    sources,
    existingAssets: [{ id: 'lin-night', kind: 'character', name: '林宁（夜行衣）', assetIdentity: '林宁｜夜行衣', aliases: ['小师姐', '阿宁'] }],
  }, async ({ message, instructions }) => {
    calls++
    assert.match(instructions, /occurrences.*逐字/u)
    const { episode } = JSON.parse(message)
    return JSON.stringify({ assets: [
      asset('character', '林宁（夜行衣）', { identity: '林宁｜夜行衣', occurrences: episode === 4 ? [
        { label: '阿宁', quote: '阿宁在片头起身。', sceneId: '9-99' },
        { label: '小师姐', quote: first, sceneId: '9-99', sceneTitle: '捏造地点' },
        { label: '小师姐', quote: first },
        { label: '小师姐', quote: second },
        { label: '小师姐', quote: duplicate },
        { label: '小师姐', quote: '小师姐在宫里休息。' },
        { label: '店员', quote: '店员端药。' },
        { label: '老师姐', quote: '小师姐停在桥头。' },
        { label: '小师姐', quote: script.slice(script.indexOf('店员端药。')) },
        { label: 3, quote: '小师姐停在桥头。' },
      ] : [{ label: '林宁', quote: '林宁开门。' }] }),
      asset('scene', '桥头', { occurrences: episode === 4 ? '旧版格式' : undefined }),
    ] })
  })
  assert.equal(calls, 2)
  assert.deepEqual(extracted[0].occurrences, [
    { label: '阿宁', quote: '阿宁在片头起身。', offset: 0, sourceTitle: '第4集', episodeNumber: 4 },
    { label: '小师姐', quote: first, offset: script.indexOf(first), sourceTitle: '第4集', episodeNumber: 4, sceneId: '4-01', sceneTitle: '药房' },
    { label: '小师姐', quote: second, offset: script.indexOf(second), sourceTitle: '第4集', episodeNumber: 4, sceneId: '4-02', sceneTitle: '桥头' },
    { label: '林宁', quote: '林宁开门。', offset: 0, sourceTitle: '番外' },
  ])
  assert.deepEqual(extracted[1].sourceEpisodes, [4])
  assert.equal(extracted[1].occurrences, undefined)
})

test('原稿证据区分静默出场、人物表、台词点名和无引号的画外音', () => {
  const script = [
    '**人物**：王禄、韩远、顾和、沈迟',
    '剧情概要：赵峰稍后到门房。',
    '△ 韩远站在门边，紧握门闩。',
    '王禄：顾和留在家中。',
    '赵峰（VO／画外）：把门关上。',
    '杜明（画外）：门外有人。',
  ].join('\r\n')
  const assets = [
    { id: 'guard', kind: 'character', name: '韩远' },
    { id: 'mentioned', kind: 'character', name: '顾和' },
    { id: 'speaker', kind: 'character', name: '王禄' },
    { id: 'casual', kind: 'character', name: '赵峰_便装' },
    { id: 'uniform', kind: 'character', name: '赵峰_官服' },
  ]
  const result = scanScriptVideoSourceEvidence(script, assets)
  assert.deepEqual(result.declaredRoles, ['王禄', '韩远', '顾和', '沈迟'])
  assert.deepEqual(result.speakers, ['王禄', '赵峰', '杜明'])
  assert.deepEqual(result.mentions.filter(mention => mention.usage !== 'context').map(({ id, name, usage, start, end }) =>
    [id, name, usage, script.slice(start, end)]), [
    ['guard', '韩远', 'visual', '韩远'], ['speaker', '王禄', 'speaker', '王禄'],
  ])
  assert.deepEqual(result.problems.map(({ start, end, usage, candidateIds }) => [start, script.slice(start, end), usage, candidateIds]),
    [[script.lastIndexOf('赵峰'), '赵峰', 'speaker', ['casual', 'uniform']]])
})

test('提取不把台词点名和错指的泛称写入资产，保留静默入画和纯画外发声', async () => {
  const action = '韩远走向门口，无骨老人留在院内。'
  const dialogue = '王禄：顾和留在家中。'
  const voice = '杜明（画外）：留在这里。'
  const falseRole = '蚀骨殿老人放下杯子。'
  const script = ['场次：20-01', '场景：门房', '人物：韩远', action, dialogue, voice, falseRole].join('\n')
  const existingAssets = [{ id: 'lu', kind: 'character', name: '陆学真' }]
  const [guard, actor, offscreen, elder, legacy] = await extractScriptVideoAssets({
    sources: [{ title: '第二十集', episodeNumber: 20, script }], existingAssets,
  }, async () => JSON.stringify({ assets: [
    asset('character', '陆学真', { aliases: ['老人'], occurrences: [{ label: '老人', quote: falseRole }] }),
    asset('character', '顾和', { occurrences: [{ label: '顾和', quote: dialogue }] }),
    asset('character', '韩远', { occurrences: [{ label: '韩远', quote: action }] }),
    asset('character', '王禄', { occurrences: [{ label: '王禄', quote: dialogue }] }),
    asset('character', '杜明', { occurrences: [{ label: '杜明', quote: voice }] }),
    asset('character', '无骨老人', { aliases: ['老人'], occurrences: [{ label: '无骨老人', quote: action }, { label: '老人', quote: falseRole }] }),
    asset('character', '旧版模型返回'),
  ] }))
  assert.deepEqual([guard, actor, offscreen, elder, legacy].map(item => item.name), ['韩远', '王禄', '杜明', '无骨老人', '旧版模型返回'])
  assert.deepEqual([guard, actor, offscreen, elder].map(item => item.occurrences?.map(({ quote, offset, sceneId }) => [quote, offset, sceneId])),
    [action, dialogue, voice, action].map(quote => [[quote, script.indexOf(quote), '20-01']]))
  assert.deepEqual(elder.aliases, [])
  assert.equal(legacy.occurrences, undefined)
})

test('模型没有引文时，只有台词点名或明确没出场的人物不记入本集', async () => {
  const source = [
    '人物：王禄、沈迟',
    '剧情概要：“陆衡日后会来。”',
    '王禄：顾和留在家中，赵峰和韩远已经知道了。',
    '林末本场未出场。门口没有拍到方明。王禄抬手。',
    '韩远留在门边，扶住门闩。',
    '陈流（画外）：先别开门。',
  ].join('\n')
  const extracted = await extractScriptVideoAssets({
    sources: [
      { title: '首集', episodeNumber: 1, script: '顾和走进偏殿。' },
      { title: '次集', episodeNumber: 2, script: source },
    ],
    existingAssets: [{ id: 'resident', name: '顾和', kind: 'character' }],
  }, async ({ message }) => JSON.stringify({ assets: JSON.parse(message).episode === 1 ? [asset('character', '顾和')] : [
    asset('character', '顾和', { aliases: ['没有依据的绰号'] }),
    asset('character', '赵峰_便装', { identity: '赵峰｜便装' }),
    asset('character', '赵峰_官服', { identity: '赵峰｜官服', occurrences: [] }),
    asset('character', '林末'), asset('character', '方明'),
    asset('character', '王禄'), asset('character', '韩远'),
    asset('character', '陈流_便装', { identity: '陈流｜便装' }),
    asset('character', '陈流_官服', { identity: '陈流｜官服' }),
    asset('character', '沈迟'), asset('character', '陆衡'), asset('character', '旧版候选'),
  ] }))
  assert.deepEqual(extracted.map(item => [item.name, item.sourceEpisodes]), [
    ['顾和', [1]], ['王禄', [2]], ['韩远', [2]], ['陈流_便装', [2]], ['陈流_官服', [2]],
    ['沈迟', [2]], ['陆衡', [2]], ['旧版候选', [2]],
  ])
  assert.equal(extracted[0].existingAssetId, 'resident')
  assert.deepEqual(extracted[0].aliases, [])
})

test('从持久化分段恢复，保留拆分顺序、资产记忆和此前声音依据', async () => {
  const opening = '三十岁的陆宁一字一顿地报出姓名。'
  const later = '小陆一字一顿地告诉同伴约定。'
  const setup = {
    sources: [
      { title: '开场', episodeNumber: 1, script: opening },
      { title: '续集', episodeNumber: 2, script: `${'众人在小店重新收好货品。'.repeat(22)}\n\n  ${later}${'店员放下货箱。'.repeat(25)}` },
    ],
    existingAssets: [
      { id: 'store', name: '老街铺子', kind: 'scene', aliases: ['小店'] },
      { id: 'lu', name: '陆宁', kind: 'character', aliases: ['小陆'] },
    ],
    style: '写实风格',
  }
  const snapshots: ScriptVideoAssetExtractionCheckpoint[] = []
  const progress: number[][] = []
  let failedRequest: string | undefined
  let acceptedParts = 0
  const respond = ({ message }: { message: string }) => {
    const { script, known, episode } = JSON.parse(message)
    if (episode === 1) return JSON.stringify({ assets: [
      asset('character', '陆宁', { reuseId: 'existing-lu', occurrences: [{ label: '陆宁', quote: opening }], voice: {
        character: '陆宁', age: { stage: 'adult', quote: '三十岁的陆宁' },
        clues: [{ facet: 'pace', value: '语速分明', source: 'habit', quote: opening }],
      } }),
      asset('scene', '小店', { reuseId: 'existing-store', prompt: scenePrompt }),
    ] })
    if (script.length > 360) throw Object.assign(new Error('上下文超过模型上限'), { code: 'context_length_exceeded' })
    if (!script.includes(later)) return JSON.stringify({ assets: [asset('prop', '货箱')] })
    const remembered = known.find((item: { name: string }) => item.name === '陆宁')
    assert.deepEqual(remembered.aliases, ['小陆'])
    assert.equal(remembered.voice.ageStage, 'adult')
    return JSON.stringify({
      reused: [{ reuseId: remembered.id, occurrences: [{ label: '小陆', quote: later }], voice: {
        character: '陆宁', clues: [{ facet: 'pace', value: '语速分明', source: 'habit', quote: later }],
      } }],
      assets: [],
    })
  }
  const disconnected = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
  await assert.rejects(extractScriptVideoAssets({
    ...setup, model: 'first-model', configId: 1,
    onCheckpoint: async checkpoint => {
      await Promise.resolve()
      snapshots.push(checkpoint)
    },
    onProgress: (done, total) => progress.push([done, total]),
  }, async request => {
    assert.ok(snapshots.length)
    const { episode, script } = JSON.parse(request.message)
    assert.equal(snapshots.at(-1)?.pending[0]?.sourceIndex, episode - 1)
    if (episode === 2 && script.length <= 360 && script.includes(later)) {
      failedRequest = request.message
      throw disconnected
    }
    const result = respond(request)
    if (episode === 1 || script.length <= 360) acceptedParts++
    return result
  }), error => error === disconnected)

  assert.equal(acceptedParts, 2)
  assert.deepEqual(progress, [[0, 2], [1, 2], [1, 2], [1, 2], [1, 3], [2, 3]])
  assert.equal(snapshots[0].pending.length, 2)
  const stopped = snapshots.at(-1)
  assert.ok(stopped && failedRequest)
  const serialized = JSON.stringify(stopped)
  assert.ok(!serialized.includes('众人在小店重新收好货品。'.repeat(22)))
  assert.ok(!serialized.includes('"existing":'))
  const checkpoint: ScriptVideoAssetExtractionCheckpoint = JSON.parse(serialized)
  let resumedCalls = 0
  let complete: ScriptVideoAssetExtractionCheckpoint | undefined
  const resumed = await extractScriptVideoAssets({
    ...setup, model: 'backup-model', configId: 2, checkpoint,
    onCheckpoint: state => { complete = JSON.parse(JSON.stringify(state)) },
  }, async request => {
    resumedCalls++
    assert.equal(request.message, failedRequest)
    return respond(request)
  })
  assert.equal(resumedCalls, 1)
  assert.ok(complete)
  assert.deepEqual(complete.pending, [])
  const expected = await extractScriptVideoAssets(setup, async request => respond(request))
  assert.deepEqual(JSON.parse(JSON.stringify(resumed)), JSON.parse(JSON.stringify(expected)))
  assert.deepEqual(resumed.map(item => item.kind), ['scene', 'character', 'prop'])
  assert.deepEqual(resumed[1].occurrences?.map(item => [item.label, item.episodeNumber]), [['陆宁', 1], ['小陆', 2]])
  assert.deepEqual(resumed[1].voiceProfile?.clues[0].evidence.map(item => item.episodeNumber), [1, 2])
  assert.deepEqual(await extractScriptVideoAssets({ ...setup, checkpoint: complete, model: 'missing-config', configId: -1 }), resumed)

  // The previous checkpoint format stores source episodes without occurrence evidence.
  const legacy = structuredClone(checkpoint)
  for (const saved of legacy.known) delete saved.extracted.occurrences
  const upgraded = await extractScriptVideoAssets({ ...setup, checkpoint: legacy }, async request => {
    assert.equal(request.message, failedRequest)
    return respond(request)
  })
  assert.deepEqual(upgraded[1].sourceEpisodes, [1, 2])
  assert.deepEqual(upgraded[1].occurrences?.map(item => [item.label, item.episodeNumber]), [['小陆', 2]])

  await assert.rejects(extractScriptVideoAssets({ ...setup, style: '其他风格', checkpoint }, async () => assert.fail('invalid checkpoint sent a request')), /进度与原任务不一致/u)
})

test('分段仅对明确未发送或临时限流补试一次，并与无效 JSON 共享两次请求上限', async () => {
  const input = { sources: [{ title: '试读', script: '陆宁走进店里。' }], existingAssets: [] }
  const beforeTls = new Error('transport', { cause: Object.assign(new Error('Client network socket disconnected before secure TLS connection was established'), { code: 'ECONNRESET' }) })
  const rateLimit = Object.assign(new Error('Too Many Requests'), { statusCode: 429, data: { error: { code: 'rate_limit_exceeded' } } })
  await Promise.all([beforeTls, rateLimit].map(async error => {
    let attempts = 0
    const results = await extractScriptVideoAssets(input, async ({ instructions }) => {
      assert.doesNotMatch(instructions, /上一次回复无法读取/u)
      if (++attempts === 1) throw error
      return JSON.stringify({ assets: [asset('character', '陆宁')] })
    })
    assert.equal(isScriptVideoAssetExtractionResultUnknown(error), false)
    assert.equal(attempts, 2)
    assert.equal(results.length, 1)
  }))

  const scenarios: { first?: string; error: unknown; expected: number }[] = [
    { error: Object.assign(new Error('quota rejected'), { statusCode: 429, data: { error: { code: 'insufficient_quota' } } }), expected: 1 },
    { error: Object.assign(new Error('Too Many Requests'), { statusCode: 429, responseHeaders: { 'Retry-After': '30' } }), expected: 1 },
    { error: Object.assign(new Error('unauthorized'), { statusCode: 401 }), expected: 1 },
    { error: new Error('could not connect', { cause: Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }), expected: 2 },
    { first: 'not JSON', error: beforeTls, expected: 2 },
    { first: 'not JSON', error: rateLimit, expected: 2 },
  ]
  await Promise.all(scenarios.map(async ({ first, error, expected }) => {
    let attempts = 0
    const run: ScriptVideoAssetExtractionRunner = async ({ instructions }) => {
      attempts++
      if (attempts === 1 && first) return first
      if (first) assert.match(instructions, /上一次回复无法读取/u)
      throw error
    }
    await assert.rejects(extractScriptVideoAssets(input, run), caught => caught === error)
    assert.equal(attempts, expected)
  }))
})

test('可能已经送达的请求不自动重发，保留未完成分段和原检查点', async () => {
  const input = { sources: [{ title: '试读', script: '陆宁走进店里。' }], existingAssets: [] }
  for (const error of [
    new Error('Cannot connect to API: other side closed'),
    new Error('transport', { cause: Object.assign(new Error('socket cut'), { code: 'ECONNRESET' }) }),
    new Error('transport', { cause: Object.assign(new Error('socket cut'), { code: 'UND_ERR_SOCKET', socket: { bytesWritten: 2400, bytesRead: 0 } }) }),
    Object.assign(new Error('headers expired'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
    Object.assign(new Error('body expired'), { code: 'UND_ERR_BODY_TIMEOUT' }),
    new TypeError('terminated'),
    new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    ...[408, 502, 503, 504, 524].map(statusCode => Object.assign(new Error('gateway response'), { statusCode })),
    Object.assign(new Error('gateway response'), { statusCode: 524, responseBody: 'maximum context length exceeded' }),
    new Error('Error code 524: A timeout occurred'),
  ]) {
    let attempts = 0
    const checkpoints: ScriptVideoAssetExtractionCheckpoint[] = []
    assert.equal(isScriptVideoAssetExtractionResultUnknown(error), true, error.message)
    await assert.rejects(extractScriptVideoAssets({ ...input, onCheckpoint(state) { checkpoints.push(state) } }, async () => {
      attempts++
      throw error
    }), caught => caught === error)
    assert.equal(attempts, 1, error.message)
    assert.deepEqual(checkpoints.map(state => [state.done, state.pending.length]), [[0, 1]])
  }
})

test('分段进度写入失败时不发送下一次模型请求', async () => {
  let attempts = 0
  const writeError = new Error('write failed')
  await assert.rejects(extractScriptVideoAssets({
    sources: [{ title: '1', script: '陆宁出现。' }, { title: '2', script: '陆宁离开。' }],
    existingAssets: [],
    onCheckpoint: async state => {
      if (state.done === 1) throw writeError
    },
  }, async () => {
    attempts++
    return JSON.stringify({ assets: [asset('character', '陆宁')] })
  }), error => error === writeError)
  assert.equal(attempts, 1)
})

test('一键提取使用所选模型的流式文本响应，整段完成后才写入资产', async t => {
  const previousDb = process.env.SQLITE_PATH
  const previousImport = process.env.MYSQL_AUTO_IMPORT
  process.env.SQLITE_PATH = ':memory:'
  process.env.MYSQL_AUTO_IMPORT = 'false'
  t.after(() => {
    if (previousDb === undefined) delete process.env.SQLITE_PATH
    else process.env.SQLITE_PATH = previousDb
    if (previousImport === undefined) delete process.env.MYSQL_AUTO_IMPORT
    else process.env.MYSQL_AUTO_IMPORT = previousImport
  })
  const { db, schema } = await import('../src/db/index.js')
  const baseUrl = 'https://asset-extraction.invalid'
  const aicostBaseUrl = 'https://www.aicost.me'
  const aicostBareUrl = 'https://aicost.me'
  const geminiBaseUrl = 'https://gemini-extraction.invalid'
  const wolfBaseUrl = 'https://wolfai.top'
  const provider302BaseUrls = ['https://api.302ai.com', 'https://api.302.ai']
  const claude302 = 'claude-haiku-5-5'
  const claudeAicost = 'claude-opus-5-5'
  const olderClaude = 'claude-3-haiku-20240307'
  const now = new Date().toISOString()
  const { id: configId } = db.insert(schema.aiServiceConfigs).values({
    name: '资产流式测试', serviceType: 'text', provider: 'openai', apiKey: 'fixture',
    baseUrl, model: '["large-asset-model","small-asset-model"]', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  const input = { configId, model: 'large-asset-model', sources: [{ title: '试读', script: '小禾拾起木盒。' }], existingAssets: [] }
  const candidate = JSON.stringify({ assets: [asset('prop', '木盒')] })
  type AssetResponseSchema = {
    type: string
    properties: Record<string, AssetResponseSchema>
    items?: AssetResponseSchema
    required?: string[]
    additionalProperties?: false
    maxLength?: number
  }
  const requests: Array<{ model: string; stream: boolean; temperature?: number; messages: { role: string; content: string }[];
    response_format: { type: string; json_schema: { name: string; schema: AssetResponseSchema } } }> = []
  const geminiRequests: Array<{ generationConfig?: { responseMimeType?: string; responseSchema?: AssetResponseSchema } }> = []
  const nativeRequests: Array<{ origin: string; model: string; stream: boolean; max_tokens: number; system: string | { text: string }[];
    output_config: { format: { type: string; schema: AssetResponseSchema } };
    messages: { role: string; content: string | { type: string; text: string }[] }[] }> = []
  const replies: Response[] = []
  const nativeReplies: Response[] = []
  const sseHeaders = { 'content-type': 'text/event-stream' }
  const delta = (content: string, finish: 'stop' | 'length' | null = null) => 'data: ' + JSON.stringify({
    id: 'extraction', created: 1, model: input.model,
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  }) + '\n\n'
  const done = 'data: [DONE]\n\n'
  function claudeNativeReply(content: string, stopReason: 'end_turn' | 'max_tokens', model = claude302) {
    const parts = [content.slice(0, 27), content.slice(27)]
    const events = [
      { type: 'message_start', message: { id: 'msg-fixture', type: 'message', role: 'assistant', model,
        content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 18, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ...parts.map(text => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 100 } },
      { type: 'message_stop' },
    ]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: sseHeaders })
  }
  t.mock.method(globalThis, 'fetch', async (raw: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(raw instanceof Request ? raw.url : String(raw))
    assert.ok([baseUrl, aicostBaseUrl, aicostBareUrl, geminiBaseUrl, wolfBaseUrl, ...provider302BaseUrls].includes(url.origin))
    if (init?.method === 'GET') {
      const model = url.pathname.split('/').at(-1)!
      const maxOutputTokens = model === claude302 && url.origin === provider302BaseUrls[0] ? 128_000
        : model === claude302 || model === input.model ? 64_000 : 4_096
      return Response.json({ id: model, max_output_tokens: maxOutputTokens, max_input_tokens: 99_000 })
    }
    if (url.origin === geminiBaseUrl) {
      assert.equal(url.pathname, '/v1beta/models/gemini-extraction-model:streamGenerateContent')
      geminiRequests.push(JSON.parse(String(init?.body)))
      const chunk = { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: candidate }] }, finishReason: 'STOP' }] }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\n', { headers: sseHeaders })
    }
    const request = JSON.parse(String(init?.body))
    if ([claude302, claudeAicost, olderClaude].includes(request.model)) {
      assert.equal(url.pathname, '/v1/messages')
      assert.equal(init?.method, 'POST')
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('authorization'), 'Bearer fixture')
      assert.equal(headers.get('anthropic-version'), '2023-06-01')
      for (const key of ['temperature', 'top_p', 'top_k', 'response_format', 'tools']) assert.ok(!(key in request), key)
      nativeRequests.push({ ...request, origin: url.origin })
      const reply = nativeReplies.shift()
      assert.ok(reply, 'unexpected Anthropic Messages request')
      return reply
    }
    assert.equal(url.pathname, '/v1/chat/completions')
    requests.push(request)
    const reply = replies.shift()
    assert.ok(reply, 'unexpected generation request')
    return reply
  })

  await t.test('单个流式请求拼接文本，出站请求省略输出上限', async () => {
    const body = new TransformStream<Uint8Array, Uint8Array>()
    const writer = body.writable.getWriter()
    replies.push(new Response(body.readable, { headers: sseHeaders }))
    const snapshots: ScriptVideoAssetExtractionCheckpoint[] = []
    const completed = extractScriptVideoAssets({ ...input, onCheckpoint(state) { snapshots.push(state) } })
    const encoder = new TextEncoder()
    await writer.write(encoder.encode(delta('```json\n' + candidate.slice(0, 27))))
    await writer.write(encoder.encode(delta(candidate.slice(27) + '\n```')))
    assert.deepEqual(snapshots.map(s => [s.done, s.known.length]), [[0, 0]])
    await writer.write(encoder.encode(delta('', 'stop') + done))
    await writer.close()
    const result = await completed
    assert.deepEqual(result.map(item => item.name), ['木盒'])
    assert.deepEqual(snapshots.map(s => [s.done, s.known.length]), [[0, 0], [1, 1]])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].stream, true)
    assert.equal('max_tokens' in requests[0], false)
    assert.equal('max_completion_tokens' in requests[0], false)
    assert.equal(requests[0].model, input.model)
    assert.equal(requests[0].temperature, 0)
    assert.deepEqual(requests[0].messages.map(m => m.role), ['system', 'user'])
    const format = requests[0].response_format
    assert.equal(format?.type, 'json_schema')
    assert.equal(format.json_schema.name, 'asset_extraction')
    const output = format.json_schema.schema
    assert.deepEqual(output.required, ['assets'])
    const assetSchema = output.properties.assets.items!
    assert.deepEqual(assetSchema.required, ['kind', 'name', 'assetIdentity', 'imagePrompt'])
    assert.equal(assetSchema.properties.voice.properties.design.properties.tag.type, 'string')
    assert.deepEqual(assetSchema.properties.occurrences.items?.required, ['label', 'quote'])
  })

  await t.test('可解析的清单遇到提前结束自动退避重试最多两次，耗尽后仍保留原检查点并等待显式续跑', async () => {
    const text = delta(candidate)
    const makeBrokenSocket = () => new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(text)) },
      pull(controller) { controller.error(Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })) },
    })
    const rateLimit = { error: { message: 'HTTP 429 too many requests', type: 'rate_limit_error', code: 'rate_limit_error' } }
    const lateRateLimit = delta('{"assets":[') + 'data: ' + JSON.stringify(rateLimit) + '\n\n' + done
    for (const makeBody of [() => text, makeBrokenSocket, () => lateRateLimit]) {
      const start = requests.length
      replies.push(
        new Response(makeBody(), { headers: sseHeaders }),
        new Response(makeBody(), { headers: sseHeaders }),
        new Response(makeBody(), { headers: sseHeaders }),
      )
      const snapshots: ScriptVideoAssetExtractionCheckpoint[] = []
      await assert.rejects(extractScriptVideoAssets({
        ...input, streamRetryDelaysMs: [0, 0], onCheckpoint(state) { snapshots.push(state) },
      }), isScriptVideoAssetExtractionResultUnknown)
      assert.deepEqual(snapshots.map(s => [s.done, s.known.length, s.pending.length]), [[0, 0, 1]])
      assert.equal(requests.length, start + 3)
    }
  })

  await t.test('首个流事件返回供应商错误时显示错误信息并保留原始原因', async () => {
    const start = requests.length
    const failure = { message: '账户可用额度不足', type: 'insufficient_quota', code: 'insufficient_quota', param: null }
    replies.push(new Response('data: ' + JSON.stringify({ error: failure }) + '\n\n' + done, { headers: sseHeaders }))
    await assert.rejects(extractScriptVideoAssets(input), error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, failure.message)
      assert.deepEqual(error.cause ?? ('data' in error ? error.data : undefined), failure)
      assert.equal(isScriptVideoAssetExtractionResultUnknown(error), false)
      return true
    })
    assert.equal(requests.length, start + 1)
  })

  await t.test('元数据中的模型上限不进入请求，接口明确返回长度截断后才拆段', async () => {
    const start = requests.length
    const script = '小禾走进房间，拾起木盒。'.repeat(27)
    const discarded = JSON.stringify({ assets: [asset('prop', '废稿')] })
    replies.push(...[delta(discarded, 'length'), delta(candidate, 'stop'), delta(candidate, 'stop')]
      .map(s => new Response(s + done, { headers: sseHeaders })))
    const result = await extractScriptVideoAssets({ ...input, model: 'small-asset-model', sources: [{ title: '长段', script }] })
    assert.deepEqual(result.map(item => item.name), ['木盒'])
    const sent = requests.slice(start)
    assert.equal(sent.length, 3)
    assert.ok(sent.every(r => r.stream && r.model === 'small-asset-model' && !('max_tokens' in r) && !('max_completion_tokens' in r)))
    const parts = sent.map(r => JSON.parse(r.messages.find(m => m.role === 'user')!.content).script)
    assert.equal(parts[0], script)
    assert.ok(parts[1].length > 0 && parts[2].length > 0)
    assert.equal(parts[1] + parts[2], script)
  })

  await t.test('Gemini 原生提取请求也省略输出上限', async () => {
    const model = 'gemini-extraction-model'
    const { id } = db.insert(schema.aiServiceConfigs).values({
      name: 'Gemini 提取测试', serviceType: 'text', provider: 'gemini', apiKey: 'fixture',
      baseUrl: geminiBaseUrl, model: JSON.stringify([model]), isActive: true, createdAt: now, updatedAt: now,
    }).returning().get()
    const result = await extractScriptVideoAssets({ ...input, configId: id, model })
    assert.deepEqual(result.map(item => item.name), ['木盒'])
    assert.equal(geminiRequests.length, 1)
    assert.equal('maxOutputTokens' in (geminiRequests[0].generationConfig ?? {}), false)
    assert.equal(geminiRequests[0].generationConfig?.responseMimeType, 'application/json')
    assert.deepEqual(geminiRequests[0].generationConfig?.responseSchema?.required, ['assets'])
  })

  await t.test('Wolf Claude 资产提取使用非流式 Messages 并处理空正文', async t => {
    const { id } = db.insert(schema.aiServiceConfigs).values({
      name: 'Wolf 资产提取测试', serviceType: 'text', provider: 'openai', apiKey: 'fixture',
      baseUrl: wolfBaseUrl + '/v1', model: JSON.stringify([claude302]), isActive: true, createdAt: now, updatedAt: now,
    }).returning().get()
    const options = { ...input, configId: id, model: claude302 }
    const reply = (content: { type: string; text: string }[]) => Response.json({
      id: 'msg-wolf-fixture', type: 'message', role: 'assistant', model: claude302,
      content, stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 18, output_tokens: content.length ? 100 : 0 },
    })

    await t.test('有效资产清单只发送一次非流式请求', async () => {
      const start = nativeRequests.length
      nativeReplies.push(reply([{ type: 'text', text: candidate }]))
      const result = await extractScriptVideoAssets(options)
      assert.deepEqual(result.map(item => item.name), ['木盒'])
      assert.equal(nativeRequests.length, start + 1)
      assert.equal(nativeRequests[start].origin, wolfBaseUrl)
      assert.notEqual(nativeRequests[start].stream, true)
      assert.equal(nativeRequests[start].output_config.format.type, 'json_schema')
    })

    await t.test('空正文保留断点并明确报错，不自动再次请求', async () => {
      const start = nativeRequests.length
      nativeReplies.push(reply([]), reply([]))
      const snapshots: ScriptVideoAssetExtractionCheckpoint[] = []
      await assert.rejects(extractScriptVideoAssets({ ...options, onCheckpoint(state) { snapshots.push(state) } }), /未返回.*资产清单/u)
      assert.equal(nativeRequests.length, start + 1)
      assert.notEqual(nativeRequests[start].stream, true)
      assert.deepEqual(snapshots.map(state => [state.done, state.known.length, state.pending.length]), [[0, 0, 1]])
      nativeReplies.length = 0
    })
  })

  await t.test('302 和 AICost 的 Claude 提取使用共用原生 Messages', async t => {
    const otherModel = 'gemini-4-carbon'
    const cases = [
      { baseUrl: provider302BaseUrls[0] + '/v1', provider: '302ai', model: claude302, maxTokens: 125_000, settings: '{}' },
      { baseUrl: provider302BaseUrls[1], provider: '302ai', model: claude302, maxTokens: 64_000, settings: '{"temperature":0.7}' },
      { baseUrl: aicostBaseUrl, provider: 'aicost', model: claudeAicost, maxTokens: 4_096, settings: '{"temperature":0.7}' },
      { baseUrl: aicostBareUrl + '/v1', provider: 'aicost', model: olderClaude, maxTokens: 4_096, settings: '{}' },
    ]
    const configs = cases.map(spec => {
      const { id } = db.insert(schema.aiServiceConfigs).values({
        name: 'Claude 资产提取测试', serviceType: 'text', provider: spec.provider, apiKey: 'fixture',
        baseUrl: spec.baseUrl, model: JSON.stringify([spec.model, otherModel]), settings: spec.settings,
        isActive: true, createdAt: now, updatedAt: now,
      }).returning().get()
      return { id, ...spec }
    })
    const options = { ...input, configId: configs[0].id, model: claude302 }
    function sentScript(request: (typeof nativeRequests)[number]) {
      const user = request.messages.find(m => m.role === 'user')?.content
      const text = typeof user === 'string' ? user : user?.filter(block => block.type === 'text').map(block => block.text).join('')
      return JSON.parse(text ?? '').script
    }

    await t.test('Bearer 原生流式请求拼接完整结果', async () => {
      for (const { id, baseUrl, model, maxTokens } of configs) {
        const start = nativeRequests.length
        nativeReplies.push(claudeNativeReply(candidate, 'end_turn', model))
        const result = await extractScriptVideoAssets({ ...options, configId: id, model })
        assert.deepEqual(result.map(item => item.name), ['木盒'])
        assert.equal(nativeRequests.length, start + 1)
        const request = nativeRequests[start]
        assert.equal(request.origin, new URL(baseUrl!).origin)
        assert.equal(request.model, model)
        assert.equal(request.stream, true)
        assert.equal(request.max_tokens, maxTokens)
        assert.ok(request.system?.length)
        assert.deepEqual(request.messages.map(message => message.role), ['user'])
        assert.equal(sentScript(request), options.sources[0].script)
        const format = request.output_config?.format
        assert.equal(format?.type, 'json_schema')
        assert.equal(format.schema.additionalProperties, false)
        assert.deepEqual(format.schema.required, ['assets'])
        const asset = format.schema.properties.assets.items!
        assert.deepEqual(asset.required, ['kind', 'name', 'assetIdentity', 'imagePrompt'])
        assert.equal(asset.additionalProperties, false)
        assert.equal(asset.properties.imagePrompt.maxLength, undefined)
        const voice = asset.properties.voice
        assert.equal(voice.additionalProperties, false)
        assert.equal(voice.properties.design.additionalProperties, false)
        assert.equal(voice.properties.clues.items?.additionalProperties, false)
        assert.deepEqual(asset.properties.occurrences.items?.required, ['label', 'quote'])
      }
    })

    await t.test('原生 max_tokens 结束仍按原规则拆段', async () => {
      const start = nativeRequests.length
      const script = '小禾走进房间，拾起木盒。'.repeat(27)
      nativeReplies.push(claudeNativeReply(candidate, 'max_tokens'),
        claudeNativeReply(candidate, 'end_turn'), claudeNativeReply(candidate, 'end_turn'))
      const result = await extractScriptVideoAssets({ ...options, sources: [{ title: '长段', script }] })
      assert.deepEqual(result.map(item => item.name), ['木盒'])
      const sent = nativeRequests.slice(start)
      assert.equal(sent.length, 3)
      assert.ok(sent.every(request => request.stream && request.max_tokens === 125_000))
      const [whole, first, second] = sent.map(sentScript)
      assert.equal(whole, script)
      assert.ok(first.length && second.length)
      assert.equal(first + second, script)
    })

    await t.test('302 和 AICost 非 Claude 保留兼容接口且省略输出上限', async () => {
      for (const config of [configs[0], configs[2]]) {
        const start = requests.length
        replies.push(new Response(delta(candidate, 'stop') + done, { headers: sseHeaders }))
        const result = await extractScriptVideoAssets({ ...options, configId: config.id, model: otherModel })
        assert.deepEqual(result.map(item => item.name), ['木盒'])
        assert.equal(requests.length, start + 1)
        assert.equal(requests[start].model, otherModel)
        assert.ok(!('max_tokens' in requests[start]) && !('max_completion_tokens' in requests[start]))
        assert.equal(requests[start].response_format?.type, 'json_schema')
      }
    })
  })
})

test('长集多场剧本按场次边界自动拆片，不切碎单场且跨片复用已有记忆', async () => {
  const scene1 = '第二集\n2-1\n场景：郊外·雷劫荒地，夜，外\n' + '方闲站在荒地中央观察乌云与落雷。\n'.repeat(80)
  const scene2 = '2-2\n场景：大雪山·听雪楼执剑堂，夜，内\n' + '钟不慎在执剑堂内查看听雪楼令牌。\n'.repeat(80)
  const script = `${scene1}\n${scene2}`
  const sent: { script: string; previous: string; knownNames: string[] }[] = []
  const progress: [number, number][] = []
  const result = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script }],
    existingAssets: [],
    onProgress: (done, total) => progress.push([done, total]),
  }, async ({ message }) => {
    const payload = JSON.parse(message)
    sent.push({
      script: payload.script,
      previous: payload.previous,
      knownNames: (payload.known ?? []).map((item: { name: string }) => item.name),
    })
    if (payload.script.includes('雷劫荒地')) {
      return JSON.stringify({ assets: [asset('character', '方闲')] })
    }
    return JSON.stringify({ assets: [asset('character', '钟不慎')] })
  })
  assert.equal(sent.length, 2)
  assert.ok(sent[0].script.startsWith('第二集\n2-1'))
  assert.ok(!sent[0].script.includes('2-2'))
  assert.ok(sent[1].script.startsWith('2-2'))
  assert.ok(sent[1].previous.length > 0 && sent[1].previous.length <= 240)
  assert.ok(sent[1].knownNames.includes('方闲'))
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]])
  assert.deepEqual(result.map(item => item.name), ['方闲', '郊外·雷劫荒地-夜', '钟不慎', '大雪山·听雪楼执剑堂-夜'])
})

test('资产提取遇 MODEL_STREAM_INTERRUPTED 自动退避重试最多 2 次，慢流断流自动拆小后完成', async () => {
  // 1) 普通短流断流：最多自动重试 2 次（第 3 次成功）
  let attempts = 0
  const retried = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script: '方闲推门进入客栈。' }],
    existingAssets: [],
    streamRetryDelaysMs: [0, 0],
  }, async () => {
    attempts++
    if (attempts <= 2) throw new ScriptVideoInterruptedStreamError('文字模型连接在交付完成前中断。正文 120 字。')
    return JSON.stringify({ assets: [asset('character', '方闲')] })
  })
  assert.equal(attempts, 3)
  assert.deepEqual(retried.map(item => item.name), ['方闲'])

  // 2) 连续 3 次断流（初始 + 2 次重试）后停止并抛出原错误
  let failedAttempts = 0
  const persistent = new ScriptVideoInterruptedStreamError('文字模型连接在交付完成前中断。正文 80 字。')
  await assert.rejects(extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script: '方闲推门进入客栈。' }],
    existingAssets: [],
    streamRetryDelaysMs: [0, 0],
  }, async () => {
    failedAttempts++
    throw persistent
  }), error => error === persistent)
  assert.equal(failedAttempts, 3)

  // 3) 慢流已输出 >= 1500 字正文后断流：自动拆小分片后再退避重试并成功完成
  const longSingleScene = '2-1\n场景：客栈大堂，夜，内\n' + '方闲与夏叶在桌边商议驱邪细节。\n'.repeat(60)
  const requestedLengths: number[] = []
  let slowCalls = 0
  const splitResult = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script: longSingleScene }],
    existingAssets: [],
    streamRetryDelaysMs: [0, 0],
  }, async ({ message }) => {
    const payload = JSON.parse(message)
    requestedLengths.push(payload.script.length)
    slowCalls++
    if (slowCalls === 1) {
      throw new ScriptVideoInterruptedStreamError(
        '文字模型连接在交付完成前中断。正文 6333 字，工具参数 0 字，推理过程 51 字。',
        undefined,
        [{ type: 'text', text: 'x'.repeat(2000) }],
      )
    }
    return JSON.stringify({ assets: [asset('character', '方闲')] })
  })
  assert.equal(slowCalls, 3, '首请求断流后拆成 2 片并逐片成功')
  assert.ok(requestedLengths[1] < requestedLengths[0] && requestedLengths[2] < requestedLengths[0])
  assert.deepEqual(splitResult.map(item => item.name), ['方闲', '客栈大堂-夜'])
})

test('剧本带明确下划线版本名时，提取回正为剧本原名并保留证据，同时不破坏零误吞与防幻觉规则', async () => {
  const quoteGrass = '夏叶_草形本体（OS，声音微弱，四川话）：又嚯我……'
  const quoteChibi = '夏叶_二次元Q版（急忙摆双手，q版二次元形象，提高声音）：不是骂人！'
  const quoteAnime = '方闲_二次元形象（咬了咬牙）：好了好了，这下坏了，这不是亏大了吗！'
  const spokenOnly = '方闲_白袍造型：陆宁_夜行衣留在家中。'
  const script = [
    '2-1',
    '场景：郊外·雷劫荒地，夜，外',
    '人物：方闲_白袍造型、方闲_二次元形象、夏叶、夏叶_草形本体、夏叶_二次元Q版',
    '△ 方闲_白袍造型落在荒地边缘。',
    quoteGrass,
    '△ 少女化形，嘴角留着血丝。夏叶：我没死吗？',
    quoteChibi,
    quoteAnime,
    spokenOnly,
  ].join('\n')

  let seenInstructions = ''
  const extracted = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script }],
    existingAssets: [{ id: 'fang-white', kind: 'character', name: '方闲_白袍造型', assetIdentity: '方闲｜白袍', imagePrompt: '已有' }],
  }, async ({ instructions }) => {
    seenInstructions = instructions
    return JSON.stringify({
      reused: [{ reuseId: 'existing-fang-white', occurrences: [{ label: '方闲_白袍造型', quote: '△ 方闲_白袍造型落在荒地边缘。' }] }],
      assets: [
        asset('character', '方闲-二次元形象', {
          identity: '方闲｜二次元形象',
          occurrences: [{ label: '方闲_二次元形象', quote: quoteAnime }],
        }),
        asset('character', '夏叶-焦黑草形本体', {
          identity: '夏叶｜草形本体·雷劫焦伤',
          occurrences: [{ label: '夏叶_草形本体', quote: quoteGrass }],
        }),
        asset('character', '夏叶-二次元Q版', {
          identity: '夏叶｜二次元Q版',
          occurrences: [{ label: '夏叶_二次元Q版', quote: quoteChibi }],
        }),
        // 反向校验 1：版本完全不兼容（白裙 vs 草形本体）不能通过证据校验
        asset('character', '夏叶-白裙', {
          identity: '夏叶｜白裙',
          occurrences: [{ label: '夏叶_草形本体', quote: quoteGrass }],
        }),
        // 反向校验 2：仅在他人台词中点名的版本名依然被过滤掉
        asset('character', '陆宁-夜行衣', {
          identity: '陆宁｜夜行衣',
          occurrences: [{ label: '陆宁_夜行衣', quote: spokenOnly }],
        }),
      ],
    })
  })

  assert.match(seenInstructions, /name 必须直接沿用该剧本原称呼/u)
  const byIdentity = new Map(extracted.map(item => [item.assetIdentity, item]))
  const fangAnime = byIdentity.get('方闲｜二次元形象')
  const xiayeGrass = byIdentity.get('夏叶｜草形本体·雷劫焦伤')
  const xiayeChibi = byIdentity.get('夏叶｜二次元Q版')
  const xiayeWhite = byIdentity.get('夏叶｜白裙')
  assert.equal(fangAnime?.name, '方闲_二次元形象')
  assert.equal(xiayeGrass?.name, '夏叶_草形本体')
  assert.equal(xiayeChibi?.name, '夏叶_二次元Q版')
  assert.deepEqual(fangAnime?.occurrences?.map(item => [item.label, item.sceneId]), [['方闲_二次元形象', '2-01']])
  assert.deepEqual(xiayeGrass?.occurrences?.map(item => [item.label, item.sceneId]), [['夏叶_草形本体', '2-01']])
  assert.deepEqual(xiayeChibi?.occurrences?.map(item => [item.label, item.sceneId]), [['夏叶_二次元Q版', '2-01']])
  assert.deepEqual(fangAnime?.aliases, [])
  assert.deepEqual(xiayeGrass?.aliases, [])
  assert.deepEqual(xiayeChibi?.aliases, [])
  assert.equal(xiayeWhite?.occurrences, undefined, '不兼容版本不接受夏叶_草形本体证据')
  assert.equal(byIdentity.get('陆宁｜夜行衣'), undefined, '仅在台词中点名的版本资产仍被过滤')
})

test('预解析人物标签并自动将缩略泛称（如女子→红袍女子/红衣女子）回正为剧本带修饰原名', async () => {
  const quoteRedRobe = '△ 龙虚影与凤虚影先掠过云层，红袍女子虚影在洞门上空盘旋回眸，片刻后消散。'
  const quoteCastShort = '△ 岳庆抬头，女子挥袖而去，侍卫端着毒酒上前。'
  const quoteSpokenOnly = '岳庆：“听说白衣女子早已离开山谷。”'
  const scriptEp1 = [
    '21-02',
    '场景：商水附近-山林洞府，夜，内',
    '人物：岳庆、红袍女子、持绳赐酒侍卫',
    quoteRedRobe,
    quoteCastShort,
    quoteSpokenOnly,
  ].join('\n')

  let seenMessage: { castHeadings?: string[] } = {}
  let seenInstructions = ''
  const extracted = await extractScriptVideoAssets({
    sources: [{ title: '第21集', episodeNumber: 21, script: scriptEp1 }],
    existingAssets: [],
  }, async ({ instructions, message }) => {
    seenInstructions = instructions
    seenMessage = JSON.parse(message)
    return JSON.stringify({
      assets: [
        // 模型偷懒把「红袍女子」缩成「女子」
        {
          ...asset('character', '女子', {
            identity: '女子',
            occurrences: [{ label: '女子', quote: quoteRedRobe }],
          }),
          voice: { character: '女子', design: { tag: '清冷空灵女声（24岁左右青年女声）' } },
        },
        // 人物表写全名「持绳赐酒侍卫」，正文简称「侍卫」，模型偷懒输出「侍卫」
        {
          ...asset('character', '侍卫', {
            identity: '侍卫',
            occurrences: [{ label: '侍卫', quote: quoteCastShort }],
          }),
          voice: { character: '侍卫', design: { tag: '尖细油滑男声（25岁左右青年男声）' } },
        },
        // 仅在对白中提及的「白衣女子」即使被缩成或保留仍必须过滤
        asset('character', '白衣女子', {
          identity: '白衣女子',
          occurrences: [{ label: '白衣女子', quote: quoteSpokenOnly }],
        }),
      ],
    })
  })

  assert.deepEqual(seenMessage.castHeadings, ['岳庆', '红袍女子', '持绳赐酒侍卫'])
  assert.match(seenInstructions, /严格逐字原名铁律/u)
  assert.doesNotMatch(seenInstructions, /六项试音描述/u)

  const redRobe = extracted.find(item => item.name === '红袍女子')
  const guard = extracted.find(item => item.name === '持绳赐酒侍卫')
  assert.ok(redRobe, '应将「女子」自动回正为「红袍女子」')
  assert.equal(redRobe.assetIdentity, '红袍女子')
  assert.deepEqual(redRobe.aliases, [], '回正后不自动写入泛称别名，保持零误吞')
  assert.deepEqual(redRobe.occurrences?.map(item => item.label), ['红袍女子'])
  assert.equal(redRobe.voiceProfile?.character, '红袍女子')
  assert.equal(redRobe.voiceProfile?.design?.tag, '清冷空灵女声（24岁左右青年女声）')

  assert.ok(guard, '人物表全称+正文简称应回正并保留「持绳赐酒侍卫」')
  assert.equal(guard.assetIdentity, '持绳赐酒侍卫')
  assert.deepEqual(guard.aliases, [])
  assert.equal(guard.occurrences?.length, 1)
  assert.equal(guard.voiceProfile?.character, '持绳赐酒侍卫')

  assert.equal(extracted.find(item => item.name === '女子'), undefined)
  assert.equal(extracted.find(item => item.name === '白衣女子'), undefined, '仅对白提及的人物仍被过滤')

  // 跨集复用：已有「红衣女子」时，下集模型误输出「女子」应自动复用已有资产而非新建冗余泛称
  const quoteReuse = '△ 红衣女子推开院门走了进来。'
  const reusedResult = await extractScriptVideoAssets({
    sources: [{ title: '第22集', episodeNumber: 22, script: `22-01\n场景：小院，日，外\n${quoteReuse}` }],
    existingAssets: [{ id: 'red-lady', kind: 'character', name: '红衣女子', assetIdentity: '红衣女子', imagePrompt: '已有红衣女子描述。' }],
  }, async () => JSON.stringify({
    assets: [
      asset('character', '女子', {
        identity: '女子',
        occurrences: [{ label: '女子', quote: quoteReuse }],
      }),
    ],
  }))
  const reusedRed = reusedResult.find(item => item.kind === 'character')
  assert.equal(reusedRed?.name, '红衣女子')
  assert.equal(reusedRed?.existingAssetId, 'red-lady')
})

test('复合场景标签（/、与、及）自动拆分为独立物理地点，并保护非复合地名不被误拆', async () => {
  const script = [
    '1-1',
    '场景：病房/走廊，夜，内',
    '△ 林晚从病房走出走廊。',
    '1-2',
    '场景：宴会厅与露台，日，外',
    '△ 众人穿过宴会厅来到露台。',
    '1-3',
    '场景：海与天咖啡厅，日，内',
    '△ 林晚坐在海与天咖啡厅窗边。',
    '1-4',
    '场景：商水县-金丝酒楼外-日',
    '△ 方闲站在商水县-金丝酒楼外。',
  ].join('\n')

  let seenHeadings: Array<{ name: string; time: string }> = []
  const extracted = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script }],
    existingAssets: [],
  }, async ({ message }) => {
    const payload = JSON.parse(message)
    seenHeadings = payload.sceneHeadings.map((item: { name: string; time: string }) => ({ name: item.name, time: item.time }))
    return JSON.stringify({
      assets: [
        // 即使模型错误合并输出「病房/走廊-夜」，也应被拆分为独立地点且不留合并重复项
        asset('scene', '病房/走廊-夜', { identity: '病房/走廊｜夜间', prompt: scenePrompt }),
        asset('scene', '宴会厅-日', { identity: '宴会厅｜日间', prompt: scenePrompt }),
        asset('scene', '露台-日', { identity: '露台｜日间', prompt: scenePrompt }),
        asset('scene', '海与天咖啡厅-日', { identity: '海与天咖啡厅｜日间', prompt: scenePrompt }),
        asset('scene', '商水县-金丝酒楼外-日', { identity: '商水县-金丝酒楼外｜日间', prompt: scenePrompt }),
      ],
    })
  })

  assert.deepEqual(seenHeadings, [
    { name: '病房', time: '夜间' },
    { name: '走廊', time: '夜间' },
    { name: '宴会厅', time: '日间' },
    { name: '露台', time: '日间' },
    { name: '海与天咖啡厅', time: '日间' },
    { name: '商水县-金丝酒楼外', time: '日间' },
  ])
  const sceneNames = extracted.filter(item => item.kind === 'scene').map(item => item.name)
  assert.deepEqual(sceneNames, [
    '病房-夜',
    '走廊-夜',
    '宴会厅-日',
    '露台-日',
    '海与天咖啡厅-日',
    '商水县-金丝酒楼外-日',
  ])
})

test('资产提取遇明确不计费的 502 empty_response 自动退避重试且不拆片', async () => {
  const aicost502 = Object.assign(new Error('Gemini 上游返回错误，本次不计费'), {
    statusCode: 502,
    responseBody: JSON.stringify({
      error: {
        message: 'Gemini 上游返回错误，本次不计费',
        type: 'empty_response',
        param: '',
        code: 'empty_response',
      },
    }),
  })
  assert.equal(isScriptVideoAssetExtractionResultUnknown(aicost502), false)
  assert.equal(isTransientScriptVideoAssetExtractionError(aicost502), true)

  const longSingleScene = '2-1\n场景：客栈大堂，夜，内\n' + '方闲与夏叶在桌边商议驱邪细节。\n'.repeat(40)
  const lengths: number[] = []
  let attempts = 0
  const result = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script: longSingleScene }],
    existingAssets: [],
    streamRetryDelaysMs: [0, 0],
  }, async ({ message }) => {
    lengths.push(JSON.parse(message).script.length)
    attempts++
    if (attempts <= 2) throw aicost502
    return JSON.stringify({ assets: [asset('character', '方闲')] })
  })
  assert.equal(attempts, 3)
  assert.deepEqual(lengths, [lengths[0], lengths[0], lengths[0]], '502 empty_response 不应拆小原分片')
  assert.deepEqual(result.map(item => item.name), ['方闲', '客栈大堂-夜'])
})
