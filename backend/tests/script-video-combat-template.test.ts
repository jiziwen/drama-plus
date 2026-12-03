import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { createScriptVideoRoutes } from '../src/routes/script-video.js'
import { loadScriptVideoSkill, loadScriptVideoCombatGuidance, COMBAT_CONDITIONAL_GUIDANCE } from '../src/services/script-video-skill.js'
import { generateCustomTemplateCards, reviseCustomTemplateCard } from '../src/services/script-video-custom-template.js'
import { toCustomCombatMode } from '../src/services/script-video-combat-mode.js'
import { toCustomStoryboardMode } from '../src/services/script-video-storyboard-mode.js'
import type { ScriptVideoInput } from '../src/services/script-video-types.js'

const SAMPLE_ASSETS: ScriptVideoInput['assets'] = [
  { id: 'char-hero', name: '方闲', kind: 'character', image: '/static/uploads/hero.png' },
  { id: 'scene-hall', name: '听雪楼大殿', kind: 'scene', image: '/static/uploads/hall.png' },
]

const MIXED_SCRIPT = [
  '【场次 1-1｜听雪楼大殿·夜】',
  '方闲坐在桌前喝茶，神色平静。',
  '方闲：「先聊正事。」',
  '窗外忽然黑影破窗而入，拔剑刺向方闲，两人随即展开激烈交手。',
  '方闲：「来得正好！」',
].join('\n')

const CALM_SCRIPT = [
  '【场次 1-1｜听雪楼大殿·夜】',
  '方闲坐在桌前翻看账册。',
  '方闲：「今年账目清楚得很。」',
].join('\n')

const CUSTOM_COMBAT_TEMPLATE = {
  id: 'cbt-custom-1',
  name: '国漫近身拆招版',
  content: '【专属打斗规则】每一击必须写出起手蓄力、兵器撞击火花与受力后退三步。',
}

test('loadScriptVideoSkill applies custom combat template with conditional guidance to both original and cultivation modes', async () => {
  // 1. cultivation mode with custom combat template (even on a calm scene, model judges whether to use it)
  const cultCustom = await loadScriptVideoSkill('storyboard', {
    scene: CALM_SCRIPT,
    storyboardMode: 'cultivation',
    combatEnabled: true,
    customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
    complete: true,
  })
  assert.ok(cultCustom.instructions.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(cultCustom.instructions.includes('【自定义打斗提示词：国漫近身拆招版】'))
  assert.ok(cultCustom.instructions.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.ok(cultCustom.reads().includes('combat-custom:cbt-custom-1'))

  // 2. cultivation mode with builtin combat on fight scene loads fight-choreography + conditional rule
  const cultBuiltinFight = await loadScriptVideoSkill('storyboard', {
    scene: MIXED_SCRIPT,
    storyboardMode: 'cultivation',
    combatEnabled: true,
    complete: true,
  })
  assert.ok(cultBuiltinFight.instructions.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(cultBuiltinFight.reads().some(p => p.includes('fight-choreography/SKILL.md')))

  // 3. cultivation mode with combatEnabled=false omits both custom and builtin combat prompts
  const cultOff = await loadScriptVideoSkill('storyboard', {
    scene: MIXED_SCRIPT,
    storyboardMode: 'cultivation',
    combatEnabled: false,
    customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
    complete: true,
  })
  assert.ok(!cultOff.instructions.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(!cultOff.instructions.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.ok(!cultOff.reads().some(p => p.includes('fight-choreography')))

  // 4. original mode with custom combat replaces builtin fight-choreography and injects conditional rule
  const origCustom = await loadScriptVideoSkill('storyboard', {
    scene: MIXED_SCRIPT,
    storyboardMode: 'original',
    combatEnabled: true,
    customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
    complete: true,
  })
  assert.ok(origCustom.instructions.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(origCustom.instructions.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.ok(!origCustom.reads().some(p => p.includes('fight-choreography')))

  // 5. custom storyboard builtin combat guidance keeps core fight choreography while omitting conflicting 17-20-output.md & bulky element chapters
  const customBuiltinFight = await loadScriptVideoCombatGuidance({
    stage: 'storyboard',
    scene: MIXED_SCRIPT + ' 雷法 火法 特写 追逐战',
    combatEnabled: true,
    complete: true,
  })
  assert.ok(customBuiltinFight)
  assert.ok(customBuiltinFight.reads.some(p => p.includes('fight-choreography/SKILL.md')))
  assert.ok(customBuiltinFight.reads.some(p => p.includes('07-01-combat-exchanges.md')))
  assert.ok(customBuiltinFight.reads.some(p => p.includes('11-camera.md')))
  assert.ok(!customBuiltinFight.reads.some(p => p.includes('17-20-output.md')))
  assert.ok(!customBuiltinFight.reads.some(p => p.includes('12-05-lightning.md')))
})

test('custom storyboard template receives conditional combat guidance and respects model per-segment combat judgement & off toggle', async () => {
  const seenInstructions: string[] = []
  let callIndex = 0
  const result = await generateCustomTemplateCards(
    {
      projectTitle: '测试剧',
      episodeNumber: 1,
      script: MIXED_SCRIPT,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-demo'),
      customTemplate: { id: 'tpl-demo', name: '自定义主模板', content: '按自然时长写分镜，使用 @资产名。' },
      combatEnabled: true,
      customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
    },
    async (req) => {
      seenInstructions.push(req.instructions)
      callIndex++
      if (callIndex === 1) {
        return {
          title: '第一段·静坐喝茶',
          duration: 8,
          prompt: '(0-8秒)\n动作：@听雪楼大殿内，@方闲坐在桌前喝茶。\n台词：@方闲：「先聊正事。」',
          summary: '方闲平静喝茶。',
          assetIds: ['char-hero', 'scene-hall'],
          combat: false,
          dialogueThrough: { line: 1 },
          episodeCompleted: false,
        }
      }
      return {
        title: '第二段·破窗激战',
        duration: 12,
        prompt: '(0-12秒)\n动作：@听雪楼大殿内黑影破窗拔剑刺来，@方闲起手格挡反击。\n台词：@方闲：「来得正好！」',
        summary: '双方展开激烈交手。',
        assetIds: ['char-hero', 'scene-hall'],
        combat: true,
        dialogueThrough: { line: 2 },
        episodeCompleted: true,
      }
    },
  )

  assert.equal(result.cards.length, 2)
  assert.equal(result.cards[0]!.combat, false, '文戏段由模型判定为非打斗')
  assert.equal(result.cards[1]!.combat, true, '交手段由模型判定为打斗')
  assert.ok(seenInstructions[0]!.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(seenInstructions[0]!.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.ok(result.skillReads.includes('combat-custom:cbt-custom-1'))

  // When combatEnabled=false, neither combat guidance nor combat=true is produced
  const offSeen: string[] = []
  const offResult = await generateCustomTemplateCards(
    {
      projectTitle: '测试剧',
      episodeNumber: 1,
      script: CALM_SCRIPT,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-demo'),
      customTemplate: { id: 'tpl-demo', name: '自定义主模板', content: '按自然时长写分镜。' },
      combatEnabled: false,
      customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
    },
    async (req) => {
      offSeen.push(req.instructions)
      return {
        title: '第一段·查账',
        duration: 6,
        prompt: '(0-6秒)\n动作：@方闲在@听雪楼大殿翻看账册。\n台词：@方闲：「今年账目清楚得很。」',
        summary: '方闲查账。',
        assetIds: ['char-hero', 'scene-hall'],
        combat: true,
        dialogueThrough: { line: 1 },
        episodeCompleted: true,
      }
    },
  )
  assert.ok(!offSeen[0]!.includes(COMBAT_CONDITIONAL_GUIDANCE))
  assert.ok(!offSeen[0]!.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.equal(offResult.cards[0]!.combat, false)

  // Revision also receives custom combat prompt when enabled
  let revisionInstructions = ''
  const revised = await reviseCustomTemplateCard(
    {
      projectTitle: '测试剧',
      episodeNumber: 1,
      script: MIXED_SCRIPT,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-demo'),
      customTemplate: { id: 'tpl-demo', name: '自定义主模板', content: '按自然时长写分镜。' },
      combatEnabled: true,
      customCombatTemplate: CUSTOM_COMBAT_TEMPLATE,
      card: result.cards[1]!,
      instruction: '加强剑光撞击火花',
    },
    async (req) => {
      revisionInstructions = req.instructions
      return {
        title: '第二段·破窗激战',
        duration: 12,
        prompt: '(0-12秒)\n动作：@方闲在@听雪楼大殿拔剑格挡，火花四溅。\n台词：@方闲：「来得正好！」',
        summary: '强化了剑光与火花。',
        assetIds: ['char-hero', 'scene-hall'],
        combat: true,
        changeSummary: '加强了兵器撞击火花。',
      }
    },
  )
  assert.ok(revisionInstructions.includes(CUSTOM_COMBAT_TEMPLATE.content))
  assert.equal(revised.card.combat, true)
})

test('combat template CRUD routes, default combatEnabled=true, and RESUME_MISMATCH diagnostics', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-combat-templates-'))
  try {
    const store = new ScriptVideoStore(dir)
    const app = createScriptVideoRoutes(store)

    // Initially empty
    const list0 = await app.request('/combat-templates')
    assert.equal(list0.status, 200)
    assert.deepEqual((await list0.json()).data.templates, [])

    // Create combat template
    const createRes = await app.request('/combat-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '高燃武侠打斗',
        description: '慢镜停顿与兵刃交锋',
        content: '版本一：兵器相撞时停顿 0.3 秒。',
      }),
    })
    assert.equal(createRes.status, 201)
    const created = (await createRes.json()).data.template
    assert.match(created.id, /^cbt-/)
    assert.equal(created.name, '高燃武侠打斗')

    // Update combat template
    const updateRes = await app.request(`/combat-templates/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '版本二：新增低机位环绕运镜。' }),
    })
    assert.equal(updateRes.status, 200)
    assert.equal((await updateRes.json()).data.template.content, '版本二：新增低机位环绕运镜。')

    // Verify default combatEnabled=true & customCombatTemplate forwarded to generator + RESUME_MISMATCH on template edit
    let capturedInput: ScriptVideoInput | undefined
    let failOnce = true
    const appWithStub = createScriptVideoRoutes(store, {
      generateScriptVideoCards: async (input, _runner, opts) => {
        capturedInput = input
        if (failOnce) {
          failOnce = false
          await opts?.onProgress?.(
            { phase: 'generating', completed: 1, total: 0, batchSize: 1 },
            { cards: [], skillFingerprint: 'fp-combat-v1', attempts: 1 },
          )
          throw new Error('simulated failure')
        }
        throw new Error('should not reach on mismatch')
      },
    })
    const createdProject = await store.create('打斗模板测试')
    const episodeId = createdProject.episodes[0].id
    const combatMode = toCustomCombatMode(created.id)
    await store.update(createdProject.id, {
      ...createdProject,
      settings: { combatMode },
      assets: SAMPLE_ASSETS,
      episodes: [{
        ...createdProject.episodes[0],
        script: MIXED_SCRIPT,
        confirmed: true,
        confirmedScript: MIXED_SCRIPT,
      }],
    }, createdProject.revision)

    // Omit combatEnabled in body & project.settings -> defaults to true!
    const firstRun = await appWithStub.request(`/projects/${createdProject.id}/episodes/${episodeId}/storyboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: 'cultivation' }),
    })
    assert.equal(firstRun.status, 201)
    const firstJob = (await firstRun.json()).data
    let settled: any
    for (let i = 0; i < 40; i++) {
      const poll = await appWithStub.request(`/projects/${createdProject.id}/jobs/${firstJob.id}`)
      settled = (await poll.json()).data
      if (settled.status !== 'queued' && settled.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(settled.status, 'failed')
    assert.equal(capturedInput?.combatEnabled, true, '未传 combatEnabled 时默认启用')
    assert.equal(capturedInput?.combatMode, combatMode)
    assert.equal(capturedInput?.customCombatTemplate?.id, created.id)
    assert.equal(capturedInput?.customCombatTemplate?.content, '版本二：新增低机位环绕运镜。')

    // Modify combat template content -> resume should fail with RESUME_MISMATCH mentioning 高燃打斗设置
    await appWithStub.request(`/combat-templates/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '版本三：改了内容触发断点校验。' }),
    })
    const resumeRes = await appWithStub.request(`/projects/${createdProject.id}/episodes/${episodeId}/storyboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: 'cultivation', resumeFromJobId: firstJob.id }),
    })
    assert.equal(resumeRes.status, 409)
    const resumeBody = await resumeRes.json()
    assert.equal(resumeBody.errorCode, 'RESUME_MISMATCH')
    assert.match(resumeBody.message, /高燃打斗设置/u)

    // Delete combat template
    const delRes = await app.request(`/combat-templates/${created.id}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    const listAfter = await app.request('/combat-templates')
    assert.deepEqual((await listAfter.json()).data.templates, [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
