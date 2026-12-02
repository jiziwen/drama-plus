import assert from 'node:assert/strict'
import test from 'node:test'
import {
  generateScriptVideoCards,
  ScriptVideoAIError,
  type ScriptVideoStoryboardCheckpoint,
} from '../src/services/script-video-ai.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import type { ScriptVideoCard } from '../src/services/script-video-types.js'

const outline: ScriptVideoCard[] = ['到门前', '看向院中', '推门'].map((title, index) => ({
  id: 'courtyard-' + (index + 1),
  title,
  summary: title,
  duration: 3,
  assetIds: [],
  combat: false,
  prompt: '',
  shots: [],
  version: 1,
  status: 'draft',
}))
const production = {
  coreRhythm: '到门前站定，再推门。',
  visualSpecs: '晨光',
  shotRhythm: '固定机位',
  dialogueRules: '本场无对白。',
  interfaceRules: '无界面',
  costumeRules: '原稿服装',
  sceneAndCamera: '院内朝门',
  soundAndEditing: '门轴细响',
  continuityReview: '沿用推门方向',
  characters: [],
}
const input = { script: '阿明走到院门前站定，看向院中，再推门。', assets: [], outline }
const drafts = outline.map((card, index) => ({
  ...card,
  opening: '院门前',
  ending: card.summary,
  scene: '清晨庭院',
  characters: '阿明站在院门前',
  independentGeneration: card.summary,
  shots: [
    {
      duration: index === 0 ? 2 : 3,
      camera: '固定全景',
      action: '阿明' + card.summary,
      dialogue: '静默。',
    },
  ],
}))
const correction = { patches: [{ id: outline[0].id, shots: [{ index: 1, duration: 3 }] }] }

test('cultivation restores missing per-segment characters from explicit visual bindings without a repair call', async () => {
  const assets = [
    { id: 'a', kind: 'character', name: '阿明', image: '' },
    { id: 'b', kind: 'character', name: '阿兰', image: '' },
  ]
  const plan = [...outline, { ...outline[2], id: 'courtyard-4', title: '回到院中' }]
  const generated = plan.map((segment, index) => ({
    ...drafts[2],
    ...segment,
    characters: undefined,
    assetIds: [assets[index % 2].id],
    shots: [{
      duration: segment.duration,
      camera: '全景，固定机位。',
      action: `${assets[index % 2].name}在院门前${segment.title}。\n情绪提示：神情平静。`,
      dialogue: '无台词\n音效：脚步轻响。',
      visualAssetIds: [assets[index % 2].id],
    }],
  }))
  const result = await generateScriptVideoCards(
    { ...input, script: '阿明和阿兰在院门前往来。', assets, outline: plan, storyboardMode: 'cultivation' },
    async request => {
      assert.equal(request.mode, 'episode', '已有入画角色绑定，无需请求定点修复')
      return { production, cards: generated }
    },
  )
  assert.equal(result.attempts, 1)
  assert.deepEqual(result.cards.map(card => card.characters?.split('。')[0]), ['阿明', '阿兰', '阿明', '阿兰'])
  assert.deepEqual(result.cards.map(card => card.assetIds), [['a'], ['b'], ['a'], ['b']])
  assert.deepEqual(result.cards.map(card => card.shots[0].dialogue), generated.map(card => card.shots[0].dialogue))
})

test('cultivation repairs just the missing characters field when visual bindings cannot supply it', async () => {
  const draft = {
    ...drafts[2], characters: undefined,
    shots: [{ ...drafts[2].shots[0], action: '阿明推门。\n情绪提示：神情平静。', dialogue: '无台词\n音效：门轴细响。' }],
  }
  const result = await generateScriptVideoCards(
    { ...input, outline: [outline[2]], storyboardMode: 'cultivation' },
    async request => {
      if (request.mode === 'episode') return { production, cards: [draft] }
      assert.equal(request.mode, 'repair')
      assert.deepEqual(JSON.parse(request.message).targetCardIds, [draft.id])
      assert.match(request.instructions, /fields\.characters/u)
      assert.match(request.issues[0]?.message ?? '', /第1段 characters/u)
      return { patches: [{ id: draft.id, fields: { characters: '阿明站在院门前。' } }] }
    },
  )
  assert.equal(result.attempts, 2)
  assert.equal(result.cards[0].characters, '阿明站在院门前。')
  assert.equal(result.cards[0].shots[0].action, draft.shots[0].action)
  assert.equal(result.cards[0].shots[0].dialogue, draft.shots[0].dialogue)
})

test('cultivation saves incomplete voice, sound and emotion text without requesting a repair', async () => {
  const generated = drafts.map(draft => ({
    ...draft,
    shots: [{ ...draft.shots[0], duration: draft.duration }],
  }))
  const calls: string[] = []
  const result = await generateScriptVideoCards({ ...input, storyboardMode: 'cultivation' }, async request => {
    assert.equal(request.mode, 'episode')
    const [id] = JSON.parse(request.message).targetCardIds as string[]
    const card = generated.find(draft => draft.id === id)
    assert.ok(card)
    calls.push(id)
    return { ...(calls.length === 1 && { production }), cards: [card] }
  }, { batchSize: 1 })
  assert.deepEqual(calls, outline.map(card => card.id))
  assert.deepEqual(result.cards.map(card => card.shots[0].dialogue), generated.map(card => card.shots[0].dialogue))
  assert.ok(result.cards.every(card => card.prompt.includes('静默。')))
})

test('cultivation still renders delivery-style voice and sound lines as the established prompt format', async () => {
  const spoken = '【配音指令】：阿明｜男｜青年感｜清朗｜平静｜轻声｜正常｜对白（1/1）｜普通话｜「到了。」'
  const silent = '【配音指令】：无台词'
  const segment = outline[2]
  const first = { duration: 1, camera: '近景固定', action: '阿明推开木门。', dialogue: '' }
  const second = { duration: 2, camera: '中景固定', action: '阿明望向院内。', dialogue: '' }
  const draft = {
    ...drafts[2],
    shots: [
      { ...first, action: first.action + '\n情绪提示：略感疲惫。', dialogue: spoken + '\n音效：门轴作响。' },
      { ...second, action: second.action + '\n情绪提示：神情平静。', dialogue: silent + '\n声效：微弱风声。' },
    ],
  }
  const result = await generateScriptVideoCards({ ...input, script: '阿明推开木门。\n阿明：“到了。”',
    outline: [segment], storyboardMode: 'cultivation' }, async request => {
    assert.equal(request.mode, 'episode')
    return { production, cards: [draft] }
  })
  assert.equal(result.attempts, 1)
  const [card] = result.cards
  assert.match(card.shots[0].dialogue, /^阿明【男｜青年感｜清朗.+】：「到了。」\n音效：门轴作响。$/u)
  assert.equal(card.shots[1].dialogue, '无台词\n音效：微弱风声。')
  const delivery = buildScriptVideoDelivery(card, input.assets)
  assert.ok(delivery.prompt.includes([spoken, '声效：门轴作响。', '情绪提示：略感疲惫。'].join('\n')))
  assert.ok(delivery.prompt.includes([silent, '声效：微弱风声。', '情绪提示：神情平静。'].join('\n')))
})

test('resume keeps received segments after a TS failure and writes only the missing suffix', async () => {
  let saved: ScriptVideoStoryboardCheckpoint | undefined
  const persist = (_progress: unknown, cp: ScriptVideoStoryboardCheckpoint) => {
    saved = structuredClone(cp)
  }
  await assert.rejects(
    generateScriptVideoCards(
      input,
      async (req) => {
        await req.onProduction!(production)
        await req.onCard!(drafts[0], 0)
        await req.onCard!(drafts[1], 1)
        throw Object.assign(Error('interrupted'), { statusCode: 524 })
      },
      { onProgress: persist },
    ),
    (e) => e instanceof ScriptVideoAIError && e.code === 'MODEL_TIMEOUT',
  )
  assert.equal(saved!.cards.length, 0)
  assert.equal(saved!.partialRaw!.cards.length, 2)

  const modes: string[] = []
  const result = await generateScriptVideoCards(
    input,
    async (req) => {
      modes.push(req.mode!)
      const data = JSON.parse(req.message)
      if (req.mode === 'episode') {
        assert.deepEqual(data.targetCardIds, [outline[2].id])
        assert.equal(data.previousCard.lastShot.action, drafts[1].shots[0].action)
        return { cards: [drafts[2]] }
      }
      assert.deepEqual(data.targetCardIds, [outline[0].id])
      return correction
    },
    { checkpoint: saved },
  )
  assert.deepEqual(modes, ['episode', 'repair'])
  assert.deepEqual(
    result.cards.map((card) => card.shots[0].action),
    drafts.map((card) => card.shots[0].action),
  )
})

test('an interrupted single-card batch preserves its received candidate and validates it on resume', async () => {
  const generated = outline.map((segment, index) => ({
    ...drafts[index], shots: [{ ...drafts[index].shots[0], duration: segment.duration }],
  }))
  let saved: ScriptVideoStoryboardCheckpoint | undefined
  await assert.rejects(generateScriptVideoCards(input, async request => {
    await request.onProduction?.(production)
    await request.onCard?.(generated[0], 0)
    throw new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '模拟正文交付后缺少结束事件。')
  }, { batchSize: 1, onProgress: (_, checkpoint) => { saved = structuredClone(checkpoint) } }), {
    code: 'MODEL_STREAM_INTERRUPTED',
  })
  assert.deepEqual(saved?.candidate?.cards, [generated[0]])
  assert.deepEqual(saved?.candidate?.production, production)
  const requested: string[] = []
  const result = await generateScriptVideoCards(input, async request => {
    assert.equal(request.mode, 'episode')
    const [id] = JSON.parse(request.message).targetCardIds
    requested.push(id)
    return { cards: [generated.find(card => card.id === id)] }
  }, { checkpoint: saved, batchSize: 1 })
  assert.deepEqual(requested, outline.slice(1).map(card => card.id))
  assert.deepEqual(result.cards.map(card => card.id), outline.map(card => card.id))
})

test('a timeout in the third paid repair reports the original TS issue and exhausts the budget on resume', async () => {
  let calls = 0
  let saved: ScriptVideoStoryboardCheckpoint | undefined
  const isExhausted = (err: unknown) =>
    err instanceof ScriptVideoAIError &&
    err.code === 'STORYBOARD_REPAIRS_EXHAUSTED' &&
    ['DUR009', 'MODEL_TIMEOUT'].every((code) => err.issues.some((issue) => issue.code === code))
  await assert.rejects(
    generateScriptVideoCards(
      input,
      async (req) => {
        calls++
        if (req.mode === 'episode') return { production, cards: drafts }
        if (calls === 4) throw Object.assign(Error('private upstream error'), { statusCode: 504 })
        return { patches: [] }
      },
      {
        onProgress: (_, cp) => {
          saved = structuredClone(cp)
        },
      },
    ),
    isExhausted,
  )
  assert.equal(calls, 4)
  assert.equal(saved!.repairAttempts, 3)
  await assert.rejects(
    generateScriptVideoCards(
      input,
      async () => {
        calls++
        return {}
      },
      { checkpoint: saved },
    ),
    isExhausted,
  )
  assert.equal(calls, 4)
})

test('a patch targeting an unrelated segment is rejected atomically', async () => {
  const result = await generateScriptVideoCards(input, async (req) => {
    if (req.mode === 'episode') return { production, cards: drafts }
    if (req.attempted === 1)
      return {
        patches: [
          ...correction.patches,
          { id: outline[2].id, shots: [{ index: 1, action: '意外修改' }] },
        ],
      }
    assert.equal(JSON.parse(req.message).previousPatchIssues[0].code, 'REPAIR_SCOPE')
    return correction
  })
  assert.equal(result.attempts, 3)
  assert.equal(result.cards[2].shots[0].action, drafts[2].shots[0].action)
})

test('mid-stream interruptions retry up to twice per segment with backoff and stop on the third failure', async () => {
  const generated = outline.map((segment, index) => ({
    ...drafts[index], shots: [{ ...drafts[index].shots[0], duration: segment.duration }],
  }))
  const callsByCard = new Map<string, number>()
  const result = await generateScriptVideoCards(input, async request => {
    assert.equal(request.mode, 'episode')
    const [id] = JSON.parse(request.message).targetCardIds
    const count = (callsByCard.get(id) ?? 0) + 1
    callsByCard.set(id, count)
    if (count <= 2) throw new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '上游流中途断开。')
    return { ...(id === outline[0].id ? { production } : {}), cards: [generated.find(card => card.id === id)] }
  }, { batchSize: 1, streamRetryDelaysMs: [1, 2] })
  assert.deepEqual(result.cards.map(card => card.id), outline.map(card => card.id))
  for (const segment of outline) assert.equal(callsByCard.get(segment.id), 3)

  let failingCalls = 0
  await assert.rejects(
    generateScriptVideoCards(input, async () => {
      failingCalls++
      throw new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '连续三次断流。')
    }, { batchSize: 1, streamRetryDelaysMs: [1, 2] }),
    { code: 'MODEL_STREAM_INTERRUPTED' },
  )
  assert.equal(failingCalls, 3)

  const controller = new AbortController()
  const aborted = generateScriptVideoCards({ ...input, signal: controller.signal }, async () => {
    setTimeout(() => controller.abort(new DOMException('canceled', 'AbortError')), 10)
    throw new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '等待退避时取消。')
  }, { batchSize: 1, streamRetryDelaysMs: [5_000, 10_000] })
  const startedAt = Date.now()
  await assert.rejects(aborted, { name: 'AbortError' })
  assert.ok(Date.now() - startedAt < 1_000)
})

test('repair stream interruptions retry up to twice without consuming extra repair budget', async () => {
  let repairCalls = 0
  const result = await generateScriptVideoCards(input, async request => {
    if (request.mode === 'episode') return { production, cards: drafts }
    repairCalls++
    if (repairCalls <= 2) throw new ScriptVideoAIError('MODEL_STREAM_INTERRUPTED', '修复流中断。')
    assert.equal(request.attempted, 1)
    return correction
  }, { streamRetryDelaysMs: [1, 2] })
  assert.equal(repairCalls, 3)
  assert.equal(result.cards.length, outline.length)
})
