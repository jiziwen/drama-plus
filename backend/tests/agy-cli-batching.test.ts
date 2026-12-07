import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGY_CLI_VIRTUAL_CONFIG_ID } from '../src/services/agy-cli-access.js'
import { extractScriptVideoAssets } from '../src/services/script-video-asset-extraction.js'
import { generateCustomTemplateCards } from '../src/services/script-video-custom-template.js'
import {
  AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE,
  nextCustomBatchSizeAfterFailure,
  parseCustomBatchOutput,
  resolveCustomTemplateBatchSize,
} from '../src/services/script-video-custom-template-batch.js'
import { ScriptVideoAIError, type ScriptVideoInput } from '../src/services/script-video-types.js'

function buildTwoSceneScript(bodyRepeat = 40): string {
  const scene1 = [
    '1-1',
    '场景：郊外雷劫荒地，夜，外',
    '人物：方闲_白袍造型，夏叶_草形本体',
    ...Array.from({ length: bodyRepeat }, (_, i) => `△ 方闲_白袍造型在焦土边缘缓步前行第${i + 1}步，衣袂被狂风卷起，雷光在云层翻涌。`),
    '夏叶_草形本体：又劈我……',
  ].join('\n')
  const scene2 = [
    '1-2',
    '场景：大雪山听雪楼执剑堂，夜，内',
    '人物：钟不慎，易长老',
    ...Array.from({ length: bodyRepeat }, (_, i) => `△ 钟不慎翻开厚重账册核对第${i + 1}页，烛火摇曳，易长老在门边冷笑旁观。`),
    '钟不慎：这些都是白花花的银子啊。',
  ].join('\n')
  return `${scene1}\n\n${scene2}`
}

test('extractScriptVideoAssets uses 10,000-char chunks ONLY for agy-cli while preserving 1,800-char chunks for normal models', async () => {
  const script = buildTwoSceneScript(35)
  assert.ok(script.length > 2_500 && script.length < 8_000, `expected medium script length, got ${script.length}`)

  const normalCalls: string[] = []
  await extractScriptVideoAssets(
    {
      configId: 5,
      model: 'gpt-6.2-sol',
      existingAssets: [],
      sources: [{ title: '第1集', episodeNumber: 1, script }],
    },
    async ({ message }) => {
      normalCalls.push(message)
      return JSON.stringify({ reused: [], assets: [], incomplete: false })
    },
  )
  assert.equal(normalCalls.length, 2, 'normal API model must keep 1,800-char chunking (2 chunks)')

  const agyCalls: string[] = []
  const progressEvents: Array<[number, number]> = []
  await extractScriptVideoAssets(
    {
      configId: AGY_CLI_VIRTUAL_CONFIG_ID,
      model: 'gemini-4-neon-medium',
      existingAssets: [],
      sources: [{ title: '第1集', episodeNumber: 1, script }],
      onProgress: (completed, total) => progressEvents.push([completed, total]),
    },
    async ({ message }) => {
      agyCalls.push(message)
      return JSON.stringify({ reused: [], assets: [], incomplete: false })
    },
  )
  assert.equal(agyCalls.length, 1, 'agy-cli must process a 3k-8k episode in 1 single chunk')
  assert.deepEqual(progressEvents, [[0, 1], [1, 1]])
})

test('resolveCustomTemplateBatchSize enables 2-segment batching strictly for agy-cli', () => {
  assert.equal(resolveCustomTemplateBatchSize(AGY_CLI_VIRTUAL_CONFIG_ID), AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE)
  assert.equal(AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE, 2)
  assert.equal(resolveCustomTemplateBatchSize(undefined), 1)
  assert.equal(resolveCustomTemplateBatchSize(1), 1)
  assert.equal(resolveCustomTemplateBatchSize(42), 1)
})

test('parseCustomBatchOutput normalizes strings, tolerates single-segment fallback, and caps at remaining slots', () => {
  const fallback = parseCustomBatchOutput(
    {
      title: '尾段收束',
      duration: '12.5秒',
      prompt: '0-12.5s\n运镜：慢推\n动作：方闲收剑\n台词：无',
      summary: '方闲收剑转身离开。',
      combat: 'false',
      episodeCompleted: 'true',
    },
    4,
  )
  assert.equal(fallback.episodeCompleted, true)
  assert.equal(fallback.segments.length, 1)
  assert.equal(fallback.segments[0]!.duration, 12.5)
  assert.equal(fallback.segments[0]!.combat, false)

  const capped = parseCustomBatchOutput(
    {
      segments: [
        { title: '第一段', duration: 15, prompt: '0-15s\n动作：甲', summary: '甲' },
        { title: '第二段', duration: 15, prompt: '0-15s\n动作：乙', summary: '乙' },
        { title: '第三段', duration: 15, prompt: '0-15s\n动作：丙', summary: '丙' },
      ],
      episodeCompleted: true,
    },
    2,
  )
  assert.equal(capped.segments.length, 2)
  assert.equal(capped.episodeCompleted, false, 'truncating returned segments must keep episodeCompleted=false')
})

function makeCustomStoryboardInput(configId?: number): ScriptVideoInput {
  return {
    projectTitle: '测速短剧',
    episodeNumber: 1,
    configId,
    model: configId === AGY_CLI_VIRTUAL_CONFIG_ID ? 'gemini-4-neon-medium' : 'gpt-6.2-sol',
    storyboardMode: 'custom:tpl-1',
    combatEnabled: false,
    customTemplate: {
      id: 'tpl-1',
      name: 'Seedance 自定义模板',
      content: '【时间段】0-15s\n运镜：...\n动作：...\n台词：...',
      updatedAt: '2026-12-07T00:00:00.000Z',
    },
    script: [
      '1-1',
      '场景：雷劫荒地，夜',
      '方闲：第一句台词到了。',
      '夏叶：第二句台词回应。',
      '方闲：第三句台词推进。',
      '夏叶：第四句台词转折。',
      '方闲：第五句台词收尾。',
    ].join('\n'),
    assets: [
      { id: 'a-fx', name: '方闲', kind: 'character' },
      { id: 'a-xy', name: '夏叶', kind: 'character' },
    ],
  }
}

test('generateCustomTemplateCards batches up to 2 segments per call ONLY for agy-cli and keeps 1-by-1 for normal models', async () => {
  // 1) Normal model stays strictly single-segment rolling.
  const normalPayloads: Array<Record<string, unknown>> = []
  const normalProgressBatchSizes: Array<number | undefined> = []
  const normalRes = await generateCustomTemplateCards(
    makeCustomStoryboardInput(7),
    async (req) => {
      const payload = JSON.parse(req.message) as Record<string, unknown>
      normalPayloads.push(payload)
      const n = normalPayloads.length
      if (n === 1) {
        return {
          title: '荒地相遇问话',
          duration: 15,
          prompt: '0-15s\n运镜：近景\n动作：@方闲 看向 @夏叶\n台词：方闲：「第一句台词到了。」\n夏叶：「第二句台词回应。」',
          summary: '方闲与夏叶对话开场。',
          assetIds: ['a-fx', 'a-xy'],
          dialogueThrough: { line: 2 },
          episodeCompleted: false,
        }
      }
      return {
        title: '荒地收尾定局',
        duration: 15,
        prompt: '0-15s\n运镜：中景\n动作：@方闲 挥剑\n台词：方闲：「第三句台词推进。」\n夏叶：「第四句台词转折。」\n方闲：「第五句台词收尾。」',
        summary: '本集完结。',
        assetIds: ['a-fx', 'a-xy'],
        dialogueThrough: { line: 5 },
        episodeCompleted: true,
      }
    },
    { onProgress: (p) => { normalProgressBatchSizes.push(p.batchSize) } },
  )
  assert.equal(normalPayloads.length, 2)
  assert.equal(normalPayloads[0]!.segmentNumber, 1)
  assert.equal(normalPayloads[0]!.targetBatchSize, undefined)
  assert.ok(normalProgressBatchSizes.every(size => size === 1))
  assert.equal(normalRes.cards.length, 2)

  // 2) agy-cli batches up to 2 segments per call (5 total segments in 3 calls instead of 5).
  const agyPayloads: Array<Record<string, unknown>> = []
  const agyProgressEvents: Array<{ completed: number; batchSize?: number }> = []
  const agyRes = await generateCustomTemplateCards(
    makeCustomStoryboardInput(AGY_CLI_VIRTUAL_CONFIG_ID),
    async (req) => {
      const payload = JSON.parse(req.message) as Record<string, unknown>
      agyPayloads.push(payload)
      if (agyPayloads.length === 1) {
        assert.match(req.instructions, /连续生成从第 1 段起最多 2 个连续片段/)
        assert.match(req.instructions, /严禁为了凑满 2 段或凑满单段时长而注水拉长/)
        return {
          segments: [
            {
              title: '荒地落脚开场',
              duration: 15,
              prompt: '0-15s\n运镜：全景\n动作：@方闲 落地\n台词：方闲：「第一句台词到了。」',
              summary: '方闲落在荒地。',
              assetIds: ['a-fx'],
              dialogueThrough: { line: 1 },
            },
            {
              title: '野草开口回应',
              duration: 12,
              prompt: '0-12s\n运镜：特写\n动作：@夏叶 晃动叶片\n台词：夏叶：「第二句台词回应。」',
              summary: '夏叶开口说话。',
              assetIds: ['a-xy'],
              dialogueThrough: { line: 2 },
            },
          ],
          episodeCompleted: false,
        }
      }
      if (agyPayloads.length === 2) {
        assert.equal(payload.startSegmentNumber, 3)
        assert.equal(payload.targetBatchSize, 2)
        assert.equal((payload.previousSegments as unknown[]).length, 2)
        return {
          segments: [
            {
              title: '凝剑指天蓄势',
              duration: 14,
              prompt: '0-14s\n运镜：仰拍\n动作：@方闲 抬手凝剑\n台词：方闲：「第三句台词推进。」',
              summary: '方闲抬剑蓄势。',
              assetIds: ['a-fx'],
              dialogueThrough: { line: 3 },
            },
            {
              title: '雷云压顶变局',
              duration: 16,
              prompt: '0-16s\n运镜：俯拍\n动作：@夏叶 警觉抬头\n台词：夏叶：「第四句台词转折。」',
              summary: '雷云突变。',
              assetIds: ['a-xy'],
              dialogueThrough: { line: 4 },
            },
          ],
          episodeCompleted: false,
        }
      }
      assert.equal(payload.startSegmentNumber, 5)
      assert.equal(payload.targetBatchSize, 2)
      assert.equal((payload.previousSegments as unknown[]).length, 4)
      return {
        segments: [
          {
            title: '一剑破云收官',
            duration: 18,
            prompt: '0-18s\n运镜：大远景\n动作：@方闲 一剑劈开乌云，@夏叶 仰望\n台词：方闲：「第五句台词收尾。」',
            summary: '方闲劈开雷云，本集收官。',
            assetIds: ['a-fx', 'a-xy'],
            dialogueThrough: { line: 5 },
          },
        ],
        episodeCompleted: true,
      }
    },
    { onProgress: (p) => { agyProgressEvents.push({ completed: p.completed, batchSize: p.batchSize }) } },
  )

  assert.equal(agyPayloads.length, 3, '5 segments completed in 3 batched calls (2+2+1)')
  assert.equal(agyPayloads[0]!.startSegmentNumber, 1)
  assert.equal(agyPayloads[0]!.targetBatchSize, 2)
  assert.equal(agyRes.cards.length, 5)
  assert.deepEqual(agyRes.cards.map(c => c.dialogueThrough?.line), [1, 2, 3, 4, 5])
  assert.ok(agyProgressEvents.every(e => e.batchSize === 2))
  assert.equal(agyProgressEvents[1]?.completed, 2)
  assert.equal(agyProgressEvents[2]?.completed, 4)
})

test('generateCustomTemplateCards trims intra-batch trailing duplicate and continues cleanly for agy-cli', async () => {
  let calls = 0
  const res = await generateCustomTemplateCards(
    makeCustomStoryboardInput(AGY_CLI_VIRTUAL_CONFIG_ID),
    async () => {
      calls++
      if (calls === 1) {
        const seg1 = {
          title: '荒地开场对话',
          duration: 15,
          prompt: '0-15s\n运镜：近景\n动作：@方闲 落地\n台词：方闲：「第一句台词到了。」\n夏叶：「第二句台词回应。」',
          summary: '开场。',
          dialogueThrough: { line: 2 },
        }
        return {
          // Segment 2 repeats segment 1 verbatim -> should keep segment 1 and continue!
          segments: [seg1, { ...seg1 }],
          episodeCompleted: true,
        }
      }
      return {
        segments: [
          {
            title: '后续剧情收尾',
            duration: 20,
            prompt: '0-20s\n运镜：全景\n动作：@方闲 挥剑破云\n台词：方闲：「第三句台词推进。」\n夏叶：「第四句台词转折。」\n方闲：「第五句台词收尾。」',
            summary: '完结。',
            dialogueThrough: { line: 5 },
          },
        ],
        episodeCompleted: true,
      }
    },
  )
  assert.equal(calls, 2)
  assert.equal(res.cards.length, 2)
  assert.deepEqual(res.cards.map(c => c.dialogueThrough?.line), [2, 5])
})

test('nextCustomBatchSizeAfterFailure and AGY_STORYBOARD_BATCH_SIZE handle fallback cleanly', () => {
  const prev = process.env.AGY_STORYBOARD_BATCH_SIZE
  try {
    delete process.env.AGY_STORYBOARD_BATCH_SIZE
    assert.equal(resolveCustomTemplateBatchSize(AGY_CLI_VIRTUAL_CONFIG_ID), 2)
    process.env.AGY_STORYBOARD_BATCH_SIZE = '3'
    assert.equal(resolveCustomTemplateBatchSize(AGY_CLI_VIRTUAL_CONFIG_ID), 3)
    process.env.AGY_STORYBOARD_BATCH_SIZE = '9'
    assert.equal(resolveCustomTemplateBatchSize(AGY_CLI_VIRTUAL_CONFIG_ID), 4)
    process.env.AGY_STORYBOARD_BATCH_SIZE = '0'
    assert.equal(resolveCustomTemplateBatchSize(AGY_CLI_VIRTUAL_CONFIG_ID), 1)
  } finally {
    if (prev === undefined) delete process.env.AGY_STORYBOARD_BATCH_SIZE
    else process.env.AGY_STORYBOARD_BATCH_SIZE = prev
  }

  assert.equal(nextCustomBatchSizeAfterFailure(4, 'MODEL_TIMEOUT'), 2)
  assert.equal(nextCustomBatchSizeAfterFailure(2, 'MODEL_TIMEOUT'), 1)
  assert.equal(nextCustomBatchSizeAfterFailure(2, 'MODEL_STREAM_INTERRUPTED'), 1)
  assert.equal(nextCustomBatchSizeAfterFailure(1, 'MODEL_TIMEOUT'), undefined)
  assert.equal(nextCustomBatchSizeAfterFailure(2, 'OUTPUT_FORMAT'), undefined)
})

test('generateCustomTemplateCards halves agy-cli batch size on MODEL_TIMEOUT and finishes cleanly', async () => {
  const seenBatchSizes: Array<number | undefined> = []
  let calls = 0
  const res = await generateCustomTemplateCards(
    makeCustomStoryboardInput(AGY_CLI_VIRTUAL_CONFIG_ID),
    async (req) => {
      const payload = JSON.parse(req.message) as Record<string, unknown>
      seenBatchSizes.push(payload.targetBatchSize as number | undefined)
      calls++
      if (calls === 1) {
        throw new ScriptVideoAIError('MODEL_TIMEOUT', '第1–2段分镜等待文字模型响应超时。', [], 504)
      }
      if (calls === 2) {
        assert.equal(payload.segmentNumber, 1)
        assert.equal(payload.targetBatchSize, undefined)
        return {
          title: '降批单段开场',
          duration: 15,
          prompt: '0-15s\n运镜：近景\n动作：@方闲 落地\n台词：方闲：「第一句台词到了。」\n夏叶：「第二句台词回应。」',
          summary: '开场。',
          dialogueThrough: { line: 2 },
          episodeCompleted: false,
        }
      }
      assert.equal(payload.segmentNumber, 2)
      return {
        title: '降批单段收尾',
        duration: 18,
        prompt: '0-18s\n运镜：全景\n动作：@方闲 挥剑破云\n台词：方闲：「第三句台词推进。」\n夏叶：「第四句台词转折。」\n方闲：「第五句台词收尾。」',
        summary: '完结。',
        dialogueThrough: { line: 5 },
        episodeCompleted: true,
      }
    },
  )
  assert.deepEqual(seenBatchSizes, [2, undefined, undefined])
  assert.equal(res.cards.length, 2)
  assert.deepEqual(res.cards.map(c => c.dialogueThrough?.line), [2, 5])
})
