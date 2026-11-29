import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  generateScriptVideoCards,
  reviewScriptVideoEpisode,
  reviseScriptVideoCard,
  type ScriptVideoModelRunner,
  type ScriptVideoStoryboardCheckpoint,
} from '../src/services/script-video-ai.js'
import { loadScriptVideoSkill } from '../src/services/script-video-skill.js'
import type { ScriptVideoStoryboardMode } from '../src/services/script-video-storyboard-mode.js'
import { ScriptVideoAIError } from '../src/services/script-video-types.js'

const input = {
  script: '场次 4-01 院门前，清晨\n来客推开木门，提起藤篮，迈入院中。',
  assets: [{ id: 'door', kind: 'prop', name: '木门' }, { id: 'basket', kind: 'prop', name: '藤篮' }],
  episodeAssetIds: ['door'],
}
const planned = [
  { title: '推开院门', summary: '来客推开木门。', duration: 30, assetIds: ['door'], combat: false },
  { title: '迈入院中', summary: '来客提起藤篮，迈入院中。', duration: 8, assetIds: [], combat: false },
]
const production = {
  coreRhythm: '院门打开以后才迈步。', visualSpecs: '清晨自然光', shotRhythm: '开门慢，迈步切镜',
  dialogueRules: '无对白', interfaceRules: '无界面', costumeRules: '沿用原衣', sceneAndCamera: '透过门口拍入院子',
  soundAndEditing: '木门响后接脚步', continuityReview: '持门的手收回后才提藤篮', characters: [],
}
function draft(id: string, index: number) {
  const card = planned[index]
  return {
    ...card, id, opening: card.summary, scene: '4-01 院门前，清晨', characters: '来客站在院门前。',
    ending: card.summary, independentGeneration: card.summary,
    shots: [{
      duration: card.duration, camera: '全景固定', action: card.summary + '\n情绪提示：从容。',
      dialogue: '无台词\n音效：脚步声。', visualAssetIds: card.assetIds, speakerAssetIds: [],
    }],
  }
}

test('direct storyboarding persists an internal plan and resumes from a stable segment ID', async () => {
  let checkpoint: ScriptVideoStoryboardCheckpoint | undefined
  let plans = 0
  const steps: { phase: string; total: number }[] = []
  const original: ScriptVideoModelRunner = async request => {
    const data = JSON.parse(request.message)
    assert.deepEqual(data.assets.map((asset: { id: string }) => asset.id), ['door'])
    if (request.stage === 'outline') {
      plans++
      return { cards: planned }
    }
    assert.equal(data.directFromScript, true)
    if (data.timing.lockedSegmentCount) throw { status: 524 }
    return { production, cards: [draft(data.targetCardIds[0], 0)] }
  }
  await assert.rejects(generateScriptVideoCards({ ...input, storyboardMode: 'original' }, original, {
    batchSize: 1,
    onProgress(progress, snapshot) {
      steps.push({ phase: progress.phase, total: progress.total })
      checkpoint = snapshot
    },
  }), { code: 'MODEL_TIMEOUT' })
  assert.deepEqual(steps[0], { phase: 'planning', total: 0 })
  assert.ok(steps.slice(1).every(step => step.total === 2))
  assert.equal(checkpoint?.cards.length, 1)
  assert.equal(checkpoint?.directOutline?.length, 2)
  assert.match(checkpoint?.skillFingerprint ?? '', /^[a-f0-9]{64}$/u)
  const expected = checkpoint?.directOutline?.map(card => card.id)

  const result = await generateScriptVideoCards({ ...input, storyboardMode: 'original' }, async request => {
    assert.equal(request.stage, 'storyboard')
    const data = JSON.parse(request.message)
    assert.equal(data.timing.lockedSegmentCount, 1)
    assert.equal(data.previousCard.lastShot.action, draft('previous', 0).shots[0].action)
    return { cards: [draft(data.targetCardIds[0], 1)] }
  }, { batchSize: 1, checkpoint })
  assert.equal(plans, 1)
  assert.deepEqual(result.cards.map(card => card.id), expected)
  assert.deepEqual(result.cards.map(card => card.duration), [30, 8])

  const mustNotWrite: ScriptVideoModelRunner = async () => assert.fail('不应在核对技能指纹失败后调用模型')
  await assert.rejects(generateScriptVideoCards({ ...input, storyboardMode: 'original', systemPrompt: '启用 SD2.0 平台配置' },
    mustNotWrite, { batchSize: 1, checkpoint }), { code: 'STORYBOARD_SKILL_CHANGED' })
  await assert.rejects(generateScriptVideoCards({ ...input, storyboardMode: 'original' }, mustNotWrite, {
    batchSize: 1, checkpoint: { ...checkpoint!, skillFingerprint: undefined },
  }), { code: 'STORYBOARD_SKILL_CHANGED', message: /请重新生成本集分镜/u })
})

test('storyboard model drafts accept explicit seconds in known duration fields', async () => {
  const calls: string[] = []
  const result = await generateScriptVideoCards({ ...input, storyboardMode: 'original' }, async request => {
    calls.push(request.stage)
    if (request.stage === 'outline')
      return { cards: [{ ...planned[0], duration: '30s' }, { ...planned[1], duration: '8秒' }] }

    const { targetCardIds } = JSON.parse(request.message)
    const first = draft(targetCardIds[0], 0)
    const second = draft(targetCardIds[1], 1)
    const action = second.shots[0].action + '停留3s。'
    return {
      production,
      timingPlan: { durations: ['30', '8s'], reason: '沿用原定节奏。' },
      cards: [
        { ...first, shots: [{ ...first.shots[0], duration: '30s' }] },
        { ...second, shots: [
          { ...second.shots[0], duration: '3.5秒', action },
          { ...second.shots[0], duration: '3s' },
          { ...second.shots[0], duration: '1.5' },
        ] },
      ],
    }
  })
  assert.deepEqual(calls, ['outline', 'storyboard'])
  assert.deepEqual(result.cards.map(card => card.duration), [30, 8])
  assert.deepEqual(result.cards.map(card => card.shots.map(shot => shot.duration)), [[30], [3.5, 3, 1.5]])
  assert.match(result.cards[1].shots[0].action, /停留3s。/u)
})

test('outline model drafts reject ambiguous seconds and values beyond the existing duration range', async () => {
  for (const duration of ['3-5s', '3秒动作', '31s']) {
    await assert.rejects(generateScriptVideoCards({ ...input, storyboardMode: 'original' }, async request => {
      assert.equal(request.stage, 'outline')
      return { cards: [{ ...planned[0], duration }] }
    }), (error: unknown) => {
      assert.ok(error instanceof ScriptVideoAIError)
      assert.equal(error.code, 'OUTPUT_FORMAT')
      assert.equal(error.issues.length, 1)
      assert.match(error.issues[0].message, /^cards\.0\.duration /u)
      return true
    })
  }
})

test('each mode sends its complete source documents to writing, repair, revision and review', async t => {
  const root = new URL('../workspace/skills/script-to-video/', import.meta.url)
  const original = await readFile(new URL('references/sd25-v2.1/02-当前有效总规则.txt', root), 'utf8')
  const main = await readFile(new URL('SKILL.md', root), 'utf8')
  const template = await readFile(new URL('references/sd25-v2.1/04-正式输出模板.md', root), 'utf8')
  const checklist = await readFile(new URL('references/sd25-v2.1/08-交付前自检表.md', root), 'utf8')
  const cultivation = await readFile(new URL('cultivation/SD2.5_30秒连续3D动漫分镜第三版.txt', root), 'utf8')
  for (const mode of ['original', 'cultivation'] as const satisfies readonly ScriptVideoStoryboardMode[]) {
    await t.test(mode, async () => {
      const phases: string[] = []
      const assertModeSkill = (instructions: string) => {
        assert.ok(instructions.includes(mode === 'original' ? original : cultivation))
        assert.ok(!instructions.includes(mode === 'original' ? cultivation : original))
        if (mode === 'original') for (const doc of [main, template, checklist]) assert.ok(instructions.includes(doc))
      }
      const result = await generateScriptVideoCards({ ...input, storyboardMode: mode }, async request => {
        if (request.stage === 'outline') return { cards: [planned[0]] }
        assertModeSkill(request.instructions)
        phases.push(request.mode ?? '')
        const data = JSON.parse(request.message)
        if (request.mode === 'repair') return {
          patches: [{ id: data.targetCardIds[0], fields: { ending: '来客松手，木门停在半开。' } }],
        }
        return { production, cards: [{ ...draft(data.targetCardIds[0], 0), ending: undefined }] }
      })
      assert.deepEqual(phases, ['episode', 'repair'])
      assert.equal(result.cards[0].ending, '来客松手，木门停在半开。')

      const reviewed = await reviewScriptVideoEpisode({ ...input, storyboardMode: mode, ...result }, async request => {
        assert.equal(request.mode, 'continuity_review')
        assertModeSkill(request.instructions)
        return { passed: true, issues: [], continuityReview: '来客松手，木门停在半开。' }
      })
      assert.equal(reviewed.passed, true)

      const card = result.cards[0]
      const revised = await reviseScriptVideoCard({ ...input, storyboardMode: mode,
        production: result.production, card, instruction: '改为稍低的固定机位。' }, async request => {
        assert.equal(request.stage, 'revision')
        assertModeSkill(request.instructions)
        return { card: { ...card, shots: card.shots.map(shot => ({ ...shot, camera: '稍低机位固定' })) }, summary: '调整机位。' }
      })
      assert.equal(revised.card.shots[0].camera, '稍低机位固定')
    })
  }
})

test('original mode includes complete applicable chapters and selects one platform', async () => {
  const root = new URL('../workspace/skills/script-to-video/', import.meta.url)
  const skill = await loadScriptVideoSkill('storyboard', {
    scene: '学长在校园追逐，连续动作。', complete: true, storyboardMode: 'original',
    instruction: '按 SD20 或 SD25 平台规范执行，使用 AUTO-HYBRID。',
    videoModel: 'doubao-seedance-2-5-260628',
  })
  for (const pattern of ['06-校园喜剧恋爱模块', 'v8-core-template', 'SD25-001', 'SD25-AUTO-HYBRID']) {
    const file = skill.reads().find(name => name.includes(pattern))
    assert.ok(file, pattern)
    assert.ok(skill.instructions.includes(await readFile(new URL(file, root), 'utf8')))
  }
  for (const pattern of ['SD20-001', '01-一键启动提示词', '原始条例-', '05-高武题材模块'])
    assert.ok(!skill.reads().some(name => name.includes(pattern)), pattern)
})

test('a model input limit stops direct generation without retrying with a shortened skill', async () => {
  let requests = 0
  await assert.rejects(generateScriptVideoCards({ ...input, storyboardMode: 'original' }, async request => {
    if (request.stage === 'outline') return { cards: [planned[0]] }
    requests++
    throw { statusCode: 400, responseBody: '{"error":{"code":"context_length_exceeded"}}' }
  }), { code: 'INPUT_CONTEXT_LIMIT', message: /完整输入超过所选文字模型的上下文上限/u })
  assert.equal(requests, 1)
})
