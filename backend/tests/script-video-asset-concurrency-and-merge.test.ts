import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { Hono } from 'hono'
import {
  DEFAULT_ASSET_EXTRACTION_CONCURRENCY,
  mergeProjectAssets,
  registerScriptVideoAssetExtractionRoutes,
} from '../src/routes/script-video-asset-extraction.js'
import {
  extractScriptVideoAssets,
  scriptVideoSceneAssetsFromHeadings,
} from '../src/services/script-video-asset-extraction.js'
import {
  buildScriptVideoAssetPackage,
  isSameScriptVideoSceneAssetVersion,
  scriptVideoSceneAssetVersionKey,
} from '../src/services/script-video-asset-package.js'
import { ScriptVideoStore, ScriptVideoStoreError } from '../src/services/script-video-store.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import { mergeScriptVideoProjectAsset } from '../src/services/script-video-asset-merge.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { resolveScriptVideoMentions } from '../src/services/script-video-types.js'

const isolatedDbDir = mkdtempSync(join(tmpdir(), 'sv-concurrent-db-'))
process.env.SQLITE_PATH = join(isolatedDbDir, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = isolatedDbDir
process.env.MYSQL_AUTO_IMPORT = 'false'
const { createScriptVideoRoutes, scriptVideoStore } = await import('../src/routes/script-video.js')
after(async () => {
  const { db } = await import('../src/db/index.js')
  await scriptVideoStore.close()
  db.$client.close()
  rmSync(isolatedDbDir, { recursive: true, force: true })
})

const errHandler = (c: any, error: unknown) =>
  c.json({ message: String(error), errorCode: error instanceof ScriptVideoStoreError ? error.code : 'ERROR' },
    error instanceof ScriptVideoStoreError ? error.status : 500)

for (const limit of [5, 10]) test(`批量提取峰值 ${limit} 路，排队分集读取最新资产并合并关联`, async t => {
  const previous = process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY
  t.after(() => {
    if (previous === undefined) delete process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY
    else process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY = previous
  })
  if (limit === 5) delete process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY
  else process.env.SCRIPT_VIDEO_ASSET_EXTRACTION_CONCURRENCY = String(limit)
  const count = limit + 2
  const dir = await mkdtemp(join(tmpdir(), 'sv-concurrent-batch-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('分集并发测试')
    const baseEp = project.episodes[0]
    baseEp.script = '第1集剧本：方闲在客栈现身。'
    for (let num = 2; num <= count; num++) {
      project.episodes.push({
        ...structuredClone(baseEp),
        id: `ep-${num}`,
        number: num,
        title: `第 ${num} 集`,
        script: `第${num}集剧本：方闲与第${num}集新角色出场。`,
      })
    }
    await store.update(project.id, project, project.revision)

    let active = 0
    let peak = 0
    const seenExistingByEp = new Map<number, string[]>()
    const app = new Hono()
    registerScriptVideoAssetExtractionRoutes(app, store, errHandler, async input => {
      active++
      peak = Math.max(peak, active)
      const epNum = input.sources[0].episodeNumber!
      seenExistingByEp.set(epNum, input.existingAssets.map(a => a.name))
      await pause(epNum <= limit ? 60 : 20)
      active--
      return [
        {
          kind: 'character',
          name: '方闲',
          assetIdentity: '方闲',
          aliases: [`第${epNum}集称呼`],
          imagePrompt: '白袍青年剑修',
          sourceTitles: [input.sources[0].title],
          sourceEpisodes: [epNum],
        },
        {
          kind: 'character',
          name: `角色${epNum}`,
          assetIdentity: `角色${epNum}`,
          aliases: [],
          imagePrompt: `角色${epNum}造型`,
          sourceTitles: [input.sources[0].title],
          sourceEpisodes: [epNum],
        },
      ]
    })

    const rejected = await app.request(`/projects/${project.id}/assets/extract/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ concurrency: Math.max(8, limit) + 1 }),
    })
    assert.equal(rejected.status, 400)
    const res = await app.request(`/projects/${project.id}/assets/extract/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(res.status, 201)
    const body = (await res.json()).data
    assert.equal(body.started, count)
    assert.equal(body.concurrency, limit)
    assert.equal(DEFAULT_ASSET_EXTRACTION_CONCURRENCY, 5)

    for (let i = 0; i < 120; i++) {
      const jobsRes = await app.request(`/projects/${project.id}/assets/extract/jobs`)
      const { jobs, concurrency } = (await jobsRes.json()).data
      assert.equal(concurrency, limit)
      if (jobs.every((j: any) => j.status !== 'running')) break
      await pause(15)
    }

    assert.equal(peak, limit)
    for (let num = limit + 1; num <= count; num++) {
      assert.ok(seenExistingByEp.get(num)?.includes('方闲'))
    }
    const saved = await store.get(project.id)
    assert.deepEqual(saved.episodes.map(e => e.assetExtractionReady), Array(count).fill(true))
    const fangXian = saved.assets.filter(a => a.name === '方闲')
    assert.equal(fangXian.length, 1)
    assert.deepEqual(fangXian[0].sourceEpisodes, Array.from({ length: count }, (_, i) => i + 1))
    assert.equal(saved.assets.length, count + 1)
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('并发提取零误吞匹配：主名命中人工确认别名自动复用，不写入 AI 别名且禁止「别名撞别名」误合并', () => {
  const existing = [
    {
      id: 'fx',
      kind: 'character',
      name: '方闲',
      assetIdentity: '方闲',
      aliases: ['掌柜锅锅'],
      image: '/static/fx.png',
      imagePrompt: '白袍剑修',
      sourceEpisodes: [1],
      sourceTitles: ['第1集'],
    },
  ]
  const incoming = [
    // Primary name hits existing user-confirmed alias '掌柜锅锅' -> should reuse 'fx', without polluting aliases with AI '白袍少年'
    {
      kind: 'character' as const,
      name: '掌柜锅锅',
      assetIdentity: '掌柜锅锅',
      aliases: ['白袍少年'],
      imagePrompt: '白袍少年',
      sourceTitles: ['第2集'],
      sourceEpisodes: [2],
    },
    // Different primary name '红尘客栈老板' trying to carry AI alias '方闲' -> MUST NOT merge into 'fx'!
    {
      kind: 'character' as const,
      name: '红尘客栈老板',
      assetIdentity: '红尘客栈老板',
      aliases: ['方闲', '掌柜的'],
      imagePrompt: '中年客栈老板',
      sourceTitles: ['第2集'],
      sourceEpisodes: [2],
    },
    // Even if an extraction mistakenly sets existingAssetId='fx' on a distinct character '客栈掌柜', zero-swallow guard rejects it!
    {
      kind: 'character' as const,
      name: '客栈掌柜',
      assetIdentity: '客栈掌柜',
      existingAssetId: 'fx',
      aliases: [],
      imagePrompt: '栗紫常服客栈掌柜',
      sourceTitles: ['第2集'],
      sourceEpisodes: [2],
    },
  ]
  const { assets, result } = mergeProjectAssets(existing, incoming)
  assert.deepEqual(result, { added: 2, reused: 1 })
  assert.equal(assets.length, 3)
  assert.equal(assets[0].id, 'fx')
  assert.deepEqual(assets[0].aliases, ['掌柜锅锅'])
  assert.equal(assets[1].name, '红尘客栈老板')
  assert.equal(assets[1].aliases, undefined)
  assert.equal(assets[2].name, '客栈掌柜')
  assert.equal(assets[2].aliases, undefined)
})

test('零误吞 + 纯增量提取：AI 不自动写别名、错指 reuseId 不吞并新角色、已有未变资产走 reused 省 Token 复用', async () => {
  const ep1Script = '场次：1-01\n场景：红尘客栈·夏叶客房，夜，内\n方闲推门而入，夏叶喊道：“掌柜的，快看！”'
  const ep2Script = [
    '场次：2-01',
    '场景：红尘客栈·夏叶客房，夜，内',
    '方闲走进客房，又换上夜行衣。',
    '客栈掌柜（拱手）：顾和留在家中，仙师请看。',
  ].join('\n')

  // Step 1: Ep 1 extraction — even if model tries to return AI aliases ['掌柜的'], they are completely ignored!
  const ep1Extracted = await extractScriptVideoAssets({
    sources: [{ title: '第1集', episodeNumber: 1, script: ep1Script }],
    existingAssets: [],
  }, async ({ instructions }) => {
    assert.match(instructions, /零误吞防串台铁律/u)
    assert.match(instructions, /纯增量省 Token 铁律/u)
    return JSON.stringify({
      assets: [
        {
          kind: 'character', name: '方闲', assetIdentity: '方闲', aliases: ['掌柜的', '客栈掌柜'],
          imagePrompt: '白袍青年剑修，眉目清朗。',
          occurrences: [{ label: '方闲', quote: '方闲推门而入，夏叶喊道：“掌柜的，快看！”' }],
        },
        {
          kind: 'scene', name: '红尘客栈·夏叶客房-夜', assetIdentity: '红尘客栈·夏叶客房｜夜间',
          imagePrompt: '[0.画风与光影] 写实古风。\n[1.空间档案] 客栈客房。\n[2.建筑骨架] 雕花木窗。\n[3.五方十字坐标陈设] 靠墙木床。\n[4.光影与色彩] 烛光微暖。',
        },
      ],
    })
  })
  const mergedEp1 = mergeProjectAssets([
    { id: 'guhe', kind: 'character', name: '顾和', assetIdentity: '顾和', image: '/static/guhe.png', imagePrompt: '青衣书生', sourceEpisodes: [1] },
  ], ep1Extracted)
  const fxSaved = mergedEp1.assets.find(a => a.name === '方闲')!
  const roomSaved = mergedEp1.assets.find(a => a.kind === 'scene')!
  assert.equal(fxSaved.aliases, undefined)
  fxSaved.image = '/static/fx-white-robe.png'
  fxSaved.subjectId = 'sub-fx'
  roomSaved.image = '/static/room-night.png'

  // Step 2: Ep 2 pure-incremental extraction — unchanged assets go into `reused`,
  // while `客栈掌柜` (even with hallucinated reuseId pointing to 方闲!) stays an independent character!
  let sentKnown: any[] = []
  const ep2Extracted = await extractScriptVideoAssets({
    sources: [{ title: '第2集', episodeNumber: 2, script: ep2Script }],
    existingAssets: mergedEp1.assets,
  }, async ({ message }) => {
    sentKnown = JSON.parse(message).known
    return JSON.stringify({
      reused: [
        { reuseId: `existing-${fxSaved.id}`, occurrences: [{ label: '方闲', quote: '方闲走进客房，又换上夜行衣。' }] },
        { reuseId: `existing-${roomSaved.id}` },
        // Dialogue-only mention in reused must still be filtered out by source evidence!
        { reuseId: 'existing-guhe', occurrences: [{ label: '顾和', quote: '客栈掌柜（拱手）：顾和留在家中，仙师请看。' }] },
      ],
      assets: [
        // Hallucinated reuseId pointing to 方闲 on a completely different character name -> MUST NOT swallow!
        {
          kind: 'character', name: '客栈掌柜', assetIdentity: '客栈掌柜', reuseId: `existing-${fxSaved.id}`,
          imagePrompt: '中年客栈老板，栗紫绸缎常服。',
          occurrences: [{ label: '客栈掌柜', quote: '客栈掌柜（拱手）：顾和留在家中，仙师请看。' }],
        },
        // New variant of 方闲 -> created independently and linked to 方闲's subjectId
        {
          kind: 'character', name: '方闲（夜行衣）', assetIdentity: '方闲｜夜行衣',
          imagePrompt: '方闲改穿贴身黑色夜行衣，保留清朗面容。',
        },
      ],
    })
  })

  // Verify `known` sent to LLM advertises hasImagePrompt and carries zero AI aliases
  const knownFx = sentKnown.find(item => item.id === `existing-${fxSaved.id}`)
  assert.equal(knownFx.hasImagePrompt, true)
  assert.equal(knownFx.aliases, undefined)

  // Dialogue-only reused 顾和 was filtered out
  assert.equal(ep2Extracted.some(item => item.existingAssetId === 'guhe'), false)

  const mergedEp2 = mergeProjectAssets(mergedEp1.assets, ep2Extracted)
  assert.deepEqual(mergedEp2.result, { added: 2, reused: 2 })
  const fxAfter = mergedEp2.assets.find(a => a.id === fxSaved.id)!
  const roomAfter = mergedEp2.assets.find(a => a.id === roomSaved.id)!
  const innkeeper = mergedEp2.assets.find(a => a.name === '客栈掌柜')!
  const fxNight = mergedEp2.assets.find(a => a.name === '方闲（夜行衣）')!

  // Existing images & prompts preserved 100%, sourceEpisodes & occurrences incremented cleanly
  assert.equal(fxAfter.image, '/static/fx-white-robe.png')
  assert.equal(fxAfter.imagePrompt, fxSaved.imagePrompt)
  assert.deepEqual(fxAfter.sourceEpisodes, [1, 2])
  assert.equal(fxAfter.aliases, undefined)
  assert.ok(fxAfter.occurrences?.some((o: any) => o.episodeNumber === 2 && o.sceneId === '2-01'))
  assert.equal(roomAfter.image, '/static/room-night.png')
  assert.equal(roomAfter.imagePrompt, roomSaved.imagePrompt)
  assert.deepEqual(roomAfter.sourceEpisodes, [1, 2])
  assert.ok(roomAfter.occurrences?.some((o: any) => o.episodeNumber === 2 && o.sceneId === '2-01'))

  // 客栈掌柜 cleanly separated & 方闲（夜行衣） linked to 方闲's subjectId
  assert.ok(innkeeper)
  assert.notEqual(innkeeper.id, fxSaved.id)
  assert.equal(innkeeper.aliases, undefined)
  assert.equal(fxNight.subjectId, 'sub-fx')
})

test('场景多形态：同地点支持日/夜/雪夜/暴雨日并存，且地名含「雪」（如听雪楼）不误判为雪景', () => {
  const sources = [{
    title: '第1集',
    episodeNumber: 1,
    script: [
      '场次：1-01',
      '场景：青云山，夜，外',
      '星月朗照。',
      '场次：1-02',
      '场景：青云山，雪夜，外',
      '大雪纷飞。',
      '场次：1-03',
      '场景：青云山，日，外',
      '天气：暴雨',
      '倾盆大雨落下。',
      '场次：1-04',
      '场景：听雪楼执剑堂，夜，内',
      '灯火通明。',
    ].join('\n'),
  }]
  const extracted = scriptVideoSceneAssetsFromHeadings(sources)
  assert.deepEqual(extracted.map(item => item.assetIdentity), [
    '青云山｜夜间',
    '青云山｜夜间·雪',
    '青云山｜日间·雨',
    '听雪楼执剑堂｜夜间',
  ])
  assert.equal(isSameScriptVideoSceneAssetVersion(extracted[0], extracted[1]), false)
  assert.equal(scriptVideoSceneAssetVersionKey(extracted[0]), '青云山|夜间')
  assert.equal(scriptVideoSceneAssetVersionKey(extracted[1]), '青云山|夜间|雪')
  assert.equal(scriptVideoSceneAssetVersionKey(extracted[2]), '青云山|日间|雨')
  assert.equal(scriptVideoSceneAssetVersionKey(extracted[3]), '听雪楼执剑堂|夜间')

  const { assets, result } = mergeProjectAssets([], extracted)
  assert.deepEqual(result, { added: 4, reused: 0 })
  const pkg = buildScriptVideoAssetPackage(assets)
  const qingyun = pkg.subjects.find(s => s.name === '青云山')!
  assert.equal(qingyun.versions.length, 3)
  assert.deepEqual(qingyun.versions.map(v => v.label), ['夜间', '夜间·雪', '日间·雨'])
})

test('神秘人 -> 真人无损合并接口：支持「归入子形态（留双图）」和「合并为同一资产（改绑全项目分镜）」', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-merge-into-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('神秘人合并测试')
    const ep1 = project.episodes[0]
    ep1.script = '第1集：神秘人与白衣少女在街口相遇。'
    ep1.confirmedScript = ep1.script
    ep1.confirmed = true
    ep1.cards = [{
      id: 'card-1',
      title: '街口初遇',
      duration: 15,
      summary: '神秘人与白衣少女相遇',
      assetIds: ['mystery', 'girl'],
      manualAssetIds: ['girl'],
      assetOverrides: [{ shotId: 'shot-1', assetId: 'girl', usage: 'visual', scope: 'shot' }],
      assetBindingRequirements: [{ key: 'scene:1-01:白衣少女', label: '白衣少女', kind: 'character', candidateIds: ['girl'], assetId: 'girl', confirmed: true }],
      shots: [{ id: 'shot-1', duration: 15, camera: '中景', action: '@神秘人与@白衣少女对视。', dialogue: '白衣少女：“站住。”', visualAssetIds: ['mystery', 'girl'], speakerAssetIds: ['girl'] }],
      prompt: '镜头 01（0–15秒）\n画面与动作：@神秘人与@白衣少女对视。\n对白／音效：@白衣少女：“站住。”',
      finalPromptEdit: {
        text: '测试 @白衣少女',
        references: [{ tag: '@白衣少女', key: 'image:girl', name: '白衣少女', named: true }],
      },
      combat: false,
      status: 'draft',
      version: 1,
    }]
    project.assets = [
      { id: 'mystery', kind: 'character', name: '神秘人', image: '/static/mystery.png', imagePrompt: '黑袍蒙面男子', sourceEpisodes: [1] },
      { id: 'shen', kind: 'character', name: '沈青云', image: '/static/shen.png', imagePrompt: '青衫青年剑客', sourceEpisodes: [2] },
      { id: 'girl', kind: 'character', name: '白衣少女', image: '/static/girl.png', imagePrompt: '白衣持笛少女', sourceEpisodes: [1] },
      { id: 'su', kind: 'character', name: '苏清雪', image: '', imagePrompt: '白衣持笛少女苏清雪', sourceEpisodes: [2] },
    ]
    await store.update(project.id, project, project.revision)

    const app = new Hono()
    registerScriptVideoAssetExtractionRoutes(app, store, errHandler)

    // 1) attach-variant: 神秘人 -> 沈青云（保留两张图，共享主体）
    const attachRes = await app.request(`/projects/${project.id}/assets/mystery/merge-into`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetAssetId: 'shen', mode: 'attach-variant', versionLabel: '蒙面神秘人' }),
    })
    assert.equal(attachRes.status, 200)
    const attachData = (await attachRes.json()).data
    assert.equal(attachData.mode, 'attach-variant')
    assert.equal(attachData.versionLabel, '蒙面神秘人')

    let updated = await store.get(project.id)
    const mysteryAfter = updated.assets.find(a => a.id === 'mystery')!
    const shenAfter = updated.assets.find(a => a.id === 'shen')!
    assert.equal(mysteryAfter.image, '/static/mystery.png')
    assert.equal(shenAfter.image, '/static/shen.png')
    assert.equal(mysteryAfter.subjectId, shenAfter.subjectId)
    assert.equal(mysteryAfter.assetIdentity, '沈青云｜蒙面神秘人')

    // 2) consolidate: 白衣少女 -> 苏清雪（外观相同，继承图片、记入别名、改绑全项目分镜）
    const consolidateRes = await app.request(`/projects/${project.id}/assets/girl/merge-into`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetAssetId: 'su', mode: 'consolidate', keepSourceNameAsAlias: true }),
    })
    assert.equal(consolidateRes.status, 200)
    const consolidateData = (await consolidateRes.json()).data
    assert.equal(consolidateData.removedAssetId, 'girl')
    assert.equal(consolidateData.reboundCards, 1)

    updated = await store.get(project.id)
    assert.equal(updated.assets.find(a => a.id === 'girl'), undefined)
    const suAfter = updated.assets.find(a => a.id === 'su')!
    assert.equal(suAfter.image, '/static/girl.png')
    assert.ok(suAfter.aliases.includes('白衣少女'))
    assert.deepEqual(suAfter.sourceEpisodes, [1, 2])
    const cardAfter = updated.episodes[0].cards[0]
    assert.deepEqual(cardAfter.assetIds, ['mystery', 'su'])
    assert.deepEqual(cardAfter.manualAssetIds, ['su'])
    assert.equal(cardAfter.assetOverrides[0].assetId, 'su')
    assert.equal(cardAfter.assetBindingRequirements[0].assetId, 'su')
    assert.equal(cardAfter.finalPromptEdit.references[0].key, 'image:su')
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('第 1 集生成分镜期间，第 2 集并发提取资产不触发第 1 集误报 STALE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-no-cross-stale-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('并发分镜与提取隔离')
    const ep1 = project.episodes[0]
    ep1.script = '第1集：方闲推门而入。'
    ep1.confirmedScript = ep1.script
    ep1.confirmed = true
    ep1.assetSourceDigest = episodeAssetSourceDigest(ep1.script)
    const ep2 = {
      ...structuredClone(ep1),
      id: 'ep-2',
      number: 2,
      title: '第 2 集',
      script: '第2集：店小二招呼方闲。',
      confirmedScript: '',
      confirmed: false,
      assetSourceDigest: undefined,
    }
    project.episodes.push(ep2)
    project.assets = [
      { id: 'fx', kind: 'character', name: '方闲', assetIdentity: '方闲', image: '/static/fx.png', sourceEpisodes: [1] },
    ]
    await store.update(project.id, project, project.revision)

    const storyboardGate = Promise.withResolvers<void>()
    const app = createScriptVideoRoutes(store, {
      extractScriptVideoAssets: async input => [
        {
          kind: 'character',
          name: '方闲',
          assetIdentity: '方闲',
          aliases: [],
          imagePrompt: '白袍青年',
          sourceTitles: ['第 2 集'],
          sourceEpisodes: [2],
          occurrences: [{ label: '方闲', quote: '店小二招呼方闲。', sourceTitle: '第 2 集', episodeNumber: 2, offset: 4 }],
        },
        {
          kind: 'character',
          name: '店小二',
          assetIdentity: '店小二',
          aliases: [],
          imagePrompt: '跑堂伙计',
          sourceTitles: ['第 2 集'],
          sourceEpisodes: [2],
        },
      ],
      generateScriptVideoCards: async () => {
        await storyboardGate.promise
        return {
          cards: [{
            id: 'c1',
            title: '推门',
            duration: 15,
            summary: '方闲推门',
            assetIds: ['fx'],
            combat: false,
            opening: '门口',
            scene: '客栈',
            characters: '方闲',
            independentGeneration: '独立生成',
            ending: '停在门内',
            shots: [{ id: 's1', duration: 15, camera: '中景', action: '@方闲推门而入。', dialogue: '无' }],
            prompt: '镜头 01（0–15秒）\n画面与动作：@方闲推门而入。\n对白／音效：无',
          }],
          production: {
            coreRhythm: '稳', visualSpecs: '16:9', shotRhythm: '15s', dialogueRules: '保留',
            interfaceRules: '无', costumeRules: '白袍', sceneAndCamera: '客栈', soundAndEditing: '自然',
            continuityReview: '连贯', characters: [{ name: '方闲', appearance: '白袍', voice: '青年男声' }],
          },
          skillReads: [],
          attempts: 1,
        }
      },
      assertScriptVideoFormal: () => {},
    })

    // Start Ep 1 storyboard
    const sbRes = await app.request(`/projects/${project.id}/episodes/${ep1.id}/storyboard`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ storyboardMode: 'cultivation' }),
    })
    assert.equal(sbRes.status, 201)
    const sbJobId = (await sbRes.json()).data.id

    // While Ep 1 storyboard is mid-flight, extract Ep 2 assets concurrently
    const exRes = await app.request(`/projects/${project.id}/assets/extract`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sources: [{ episodeId: ep2.id, title: '第 2 集', script: ep2.script, episodeNumber: 2 }] }),
    })
    assert.equal(exRes.status, 201)
    for (let i = 0; i < 60; i++) {
      const { jobs } = (await (await app.request(`/projects/${project.id}/assets/extract/jobs`)).json()).data
      if (jobs.every((j: any) => j.status !== 'running')) break
      await pause(10)
    }

    // Release Ep 1 storyboard -> must succeed without STALE!
    storyboardGate.resolve()
    let job = await store.getJob(project.id, sbJobId)
    for (let i = 0; i < 60 && !['completed', 'failed'].includes(job.status); i++) {
      await pause(10)
      job = await store.getJob(project.id, sbJobId)
    }
    assert.equal(job.status, 'completed', job.error)
    assert.equal(job.code, undefined)
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('删除分集联动清理：清掉按集提取任务、清洗已删集号出处、自动删除未出图独占孤儿资产并保留已出图资产', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-delete-ep-cleanup-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('删分集清理测试')
    const ep1 = project.episodes[0]
    ep1.number = 1
    ep1.title = '第 1 集'
    ep1.script = '方闲在客栈。'
    const ep3 = {
      ...structuredClone(ep1),
      id: 'ep-3',
      number: 3,
      title: '第 3 集',
      script: '第3集：方闲拿起黄焖牛肉与未出图令牌。',
    }
    project.episodes.push(ep3)
    await store.update(project.id, project, project.revision)
    await store.mutateAssets(project.id, () => ({
      assets: [
        // Shared asset across Ep 1 & Ep 3
        {
          id: 'shared-fx', kind: 'character', name: '方闲', image: '/static/uploads/fx.png',
          sourceEpisodes: [1, 3], sourceTitles: ['第 1 集', '第 3 集'],
          occurrences: [
            { label: '方闲', quote: '方闲在客栈。', offset: 0, sourceTitle: '第 1 集', episodeNumber: 1 },
            { label: '方闲', quote: '方闲拿起黄焖牛肉。', offset: 0, sourceTitle: '第 3 集', episodeNumber: 3 },
          ],
        },
        // Exclusive to Ep 3, NO image -> MUST be removed automatically
        {
          id: 'ep3-unimaged', kind: 'prop', name: '未出图令牌', image: '', imagePrompt: '玄铁令牌', imageStatus: 'pending',
          sourceEpisodes: [3], sourceTitles: ['第 3 集'],
          occurrences: [{ label: '未出图令牌', quote: '未出图令牌', offset: 0, sourceTitle: '第 3 集', episodeNumber: 3 }],
        },
        // Exclusive to Ep 3, HAS generated image -> MUST be kept (don't waste generated image), but Ep 3 provenance cleaned!
        {
          id: 'ep3-imaged', kind: 'prop', name: '黄焖牛肉', image: '/static/uploads/beef.png', imageStatus: 'completed',
          sourceEpisodes: [3], sourceTitles: ['第 3 集'],
          occurrences: [{ label: '黄焖牛肉', quote: '黄焖牛肉', offset: 0, sourceTitle: '第 3 集', episodeNumber: 3 }],
        },
        // Manual global asset without sourceEpisodes -> MUST be kept untouched
        { id: 'manual-global', kind: 'prop', name: '手工全局道具', image: '', imagePrompt: '手工道具描述' },
      ],
      result: undefined,
    }))

    // Seed per-episode asset extraction jobs for Ep 1 and Ep 3 (Ep 3 failed with resumable payload)
    const jobs = await store.assetExtractionJobsFor(project.id)
    const ep1Start = jobs.start(project.id, {
      sources: [{ episodeId: ep1.id, title: ep1.title, script: ep1.script, episodeNumber: 1 }],
      existingAssets: [],
    }, undefined, { scopeKey: `episode:${ep1.id}` })
    jobs.complete(ep1Start.run!, { added: 1, reused: 0 })
    const ep3Start = jobs.start(project.id, {
      sources: [{ episodeId: ep3.id, title: ep3.title, script: ep3.script, episodeNumber: 3 }],
      existingAssets: [],
    }, undefined, { scopeKey: `episode:${ep3.id}` })
    jobs.fail(ep3Start.run!, '测试失败留存 payload')
    assert.equal(jobs.list(project.id).length, 2)

    // Delete Ep 3 via applyChanges (same path used by frontend confirmEpisodeDeletion)
    const saved = await store.applyChanges(project.id, {
      clientId: 'client-del-ep3',
      sequence: 1,
      changes: [{ target: 'episode', id: ep3.id, remove: true }],
    })
    assert.equal(saved.project.episodes.length, 1)

    // 1) Ep 3 extraction job & payload deleted; Ep 1 job intact
    const remainingJobs = jobs.list(project.id)
    assert.equal(remainingJobs.length, 1)
    assert.deepEqual(remainingJobs[0].episodeIds, [ep1.id])
    assert.equal(jobs.get(project.id, `episode:${ep3.id}`), undefined)

    // 2) Un-imaged exclusive Ep 3 orphan removed; imaged exclusive & shared & manual preserved with cleaned provenance
    const after = await store.get(project.id)
    const byId = new Map(after.assets.map(a => [a.id, a]))
    assert.equal(byId.has('ep3-unimaged'), false)
    assert.equal(byId.has('manual-global'), true)

    const fxAfter = byId.get('shared-fx')!
    assert.deepEqual(fxAfter.sourceEpisodes, [1])
    assert.deepEqual(fxAfter.sourceTitles, ['第 1 集'])
    assert.deepEqual(fxAfter.occurrences?.map((o: any) => o.episodeNumber), [1])

    const beefAfter = byId.get('ep3-imaged')!
    assert.equal(beefAfter.image, '/static/uploads/beef.png')
    assert.equal(beefAfter.sourceEpisodes, undefined)
    assert.equal(beefAfter.sourceTitles, undefined)
    assert.equal(beefAfter.occurrences, undefined)
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('合并为同一资产（consolidate）后，不同旧名写入确认别名并在分镜解析、preservePromptFormat 计划与最终交付中持续匹配', () => {
  const project: any = {
    id: 'proj-merge-alias',
    title: '合并别名分镜匹配测试',
    assets: [
      { id: 'scene-morning', kind: 'scene', name: '安渔卧室_室内_晨', versionLabel: '晨', image: '/static/uploads/morning.png' },
      { id: 'scene-dawn', kind: 'scene', name: '安渔卧室_室内_凌晨', versionLabel: '凌晨', image: '/static/uploads/dawn.png' },
    ],
    episodes: [
      {
        id: 'ep-1',
        number: 1,
        title: '第 1 集',
        script: '场次：1-01\n场景：安渔卧室_室内_凌晨',
        cards: [
          {
            id: 'card-1',
            title: '片段 1',
            duration: 12,
            preservePromptFormat: true,
            prompt: '场景：@安渔卧室_室内_凌晨\n镜头1：0-12s，安渔卧室_室内_凌晨窗外泛白。',
            assetIds: ['scene-dawn'],
            shots: [{ id: 's1', duration: 12, visualAssetIds: ['scene-dawn'] }],
          },
          {
            id: 'card-2',
            title: '后续新片段（仅靠别名匹配）',
            duration: 10,
            preservePromptFormat: true,
            prompt: '场景：@安渔卧室_室内_凌晨\n镜头1：0-10s，镜头推进床边。',
            assetIds: [],
            shots: [],
          },
        ],
      },
    ],
  }

  const merged = mergeScriptVideoProjectAsset(project, 'scene-dawn', {
    targetAssetId: 'scene-morning',
    mode: 'consolidate',
    keepSourceNameAsAlias: true,
  })
  assert.equal(merged.reboundCards, 1)
  assert.ok(merged.aliases.includes('安渔卧室_室内_凌晨'))
  assert.equal(project.assets.length, 1)

  // 1) resolveScriptVideoMentions 识别别名（供 preservePromptFormat 计划与新导入分镜使用）
  const resolved = resolveScriptVideoMentions(project.episodes[0].cards[1].prompt, project.assets)
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.mentions.map(hit => hit.id), ['scene-morning'])

  // 2) refreshScriptVideoAssetPlan 已为既有片段和仅写旧名的新片段绑定目标资产
  assert.ok(project.episodes[0].cards[0].assetPlan.imageAssetIds.includes('scene-morning'))
  assert.ok(project.episodes[0].cards[1].assetPlan.imageAssetIds.includes('scene-morning'))

  // 3) 最终视频交付将 @旧名 与同段内裸写旧名一并映射到目标主图的 @图片1
  const delivery = buildScriptVideoDelivery(project.episodes[0].cards[0], project.assets, { preview: true })
  assert.equal(delivery.images.length, 1)
  assert.equal(delivery.images[0].id, 'scene-morning')
  assert.match(delivery.prompt, /场景：@图片1/u)
  assert.match(delivery.prompt, /@图片1窗外泛白/u)
  assert.doesNotMatch(delivery.prompt, /安渔卧室_室内_凌晨/u)
})
