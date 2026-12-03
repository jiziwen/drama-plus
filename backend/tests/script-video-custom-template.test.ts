import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createScriptVideoRoutes } from '../src/routes/script-video.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { generateScriptVideoCards, reviseScriptVideoCard } from '../src/services/script-video-ai.js'
import { extractCustomTemplateShots } from '../src/services/script-video-custom-template.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { planScriptVideoEpisodeAssets } from '../src/services/script-video-asset-plan.js'
import { toCustomStoryboardMode } from '../src/services/script-video-storyboard-mode.js'
import { getScriptVideoStylePreset } from '../src/services/script-video-style.js'
import type { ScriptVideoAsset, ScriptVideoCard, ScriptVideoInput } from '../src/services/script-video-types.js'

const SAMPLE_ASSETS: ScriptVideoAsset[] = [
  {
    id: 'asset-fang',
    name: '方闲_白袍造型',
    kind: 'character',
    image: '/static/uploads/fang.png',
    voiceAudio: { url: '/static/uploads/fang.mp3', name: '方闲音色.mp3' },
  },
  {
    id: 'asset-xia',
    name: '夏叶_黑裙',
    kind: 'character',
    image: '/static/uploads/xia.png',
    voiceAudio: { url: '/static/uploads/xia.mp3', name: '夏叶音色.mp3' },
  },
  {
    id: 'asset-room',
    name: '樊雨婷家卧房-夜',
    kind: 'scene',
    image: '/static/uploads/room.png',
  },
  {
    id: 'asset-sword',
    name: '堂前燕',
    kind: 'prop',
    image: '/static/uploads/sword.png',
  },
]

const SAMPLE_SEGMENT_1 = [
  '第1集·分镜1（总时长：18.5秒，节奏由静转急）',
  '',
  '人物：@方闲_白袍造型、@夏叶_黑裙。',
  '',
  '场景：@樊雨婷家卧房-夜。昏黄烛火摇曳，左侧木窗半掩，右侧案几前站着 @方闲_白袍造型。',
  '',
  '道具：@堂前燕。',
  '',
  '（0s—4.5s）',
  '运镜：高位斜俯拍全景，@方闲_白袍造型 位于画面右侧，@夏叶_黑裙 位于左侧门边，焦点清晰。',
  '动作：@方闲_白袍造型 将 @堂前燕 轻放案几，抬眼望向 @夏叶_黑裙。',
  '台词 @方闲_白袍造型：“别一醒来就喊我名字。怪恶心的。”',
  '声效：木门轻响与烛火噼啪声。所有角色声音必须严格调用主体里上传的声音，不能随意更改。',
  '情绪提示：@方闲_白袍造型 嫌弃克制。',
  '',
  '（4.5s—18.5s）',
  '运镜：从 @方闲_白袍造型 背后过肩拍摄，@方闲_白袍造型 虚化肩背在画面左侧，焦点落在 @夏叶_黑裙 脸上。',
  '动作：@夏叶_黑裙 抿嘴上前两步，伸手扶住桌沿。',
  '台词 @夏叶_黑裙（自然口语化的中文四川口音）：“掌柜的都说没房了，你还愣着干啥子？”',
  '声效：脚步声与茶盏微碰声。所有角色声音必须严格调用主体里上传的声音，不能随意更改。',
  '情绪提示：@夏叶_黑裙 急切又带点埋怨。',
].join('\n')

const SAMPLE_SEGMENT_2 = [
  '第1集·分镜2（总时长：12秒，节奏利落收束）',
  '',
  '人物：@方闲_白袍造型、@夏叶_黑裙。',
  '',
  '场景：@樊雨婷家卧房-夜。延续上段站位，@方闲_白袍造型 仍在案几右侧，@夏叶_黑裙 在桌前。',
  '',
  '道具：@堂前燕。',
  '',
  '（0s—12s）',
  '运镜：中景平视跟拍，@方闲_白袍造型 抓起 @堂前燕 转身迈向右侧门外，镜头随动拉远确认两人先后跨出门槛。',
  '动作：@方闲_白袍造型 收剑入袖，示意 @夏叶_黑裙 跟上，两人依次跨过门槛离开房间。',
  '台词 @方闲_白袍造型（os）：“今晚这地方不能久留。”',
  '声效：剑鞘扣合声与踏出木门槛脚步声。所有角色声音必须严格调用主体里上传的声音，不能随意更改。',
  '情绪提示：@方闲_白袍造型 警惕果断。',
].join('\n')

const SAMPLE_SCRIPT = [
  '1-1 樊雨婷家卧房，夜，内',
  '方闲：“别一醒来就喊我名字。怪恶心的。”',
  '夏叶：“掌柜的都说没房了，你还愣着干啥子？”',
  '方闲（内心OS）：“今晚这地方不能久留。”',
  '△ 两人收剑离开房间。',
].join('\n')

test('extractCustomTemplateShots parses Chinese decimal timeline and reconciles total duration', () => {
  const parsed = extractCustomTemplateShots(SAMPLE_SEGMENT_1, 18.5)
  assert.equal(parsed.duration, 18.5)
  assert.equal(parsed.shots.length, 2)
  assert.equal(parsed.shots[0]!.duration, 4.5)
  assert.equal(parsed.shots[1]!.duration, 14)
  assert.match(parsed.shots[0]!.camera, /高位斜俯拍全景/)
  assert.match(parsed.shots[1]!.dialogue, /四川口音/)
})

test('custom template rolling generation skips outline, preserves format, guards premature completion, and resumes cleanly', async () => {
  const seenMessages: any[] = []
  const seenInstructions: string[] = []
  let callCount = 0

  const baseInput: ScriptVideoInput = {
    projectTitle: '测试项目',
    episodeNumber: 1,
    script: SAMPLE_SCRIPT,
    assets: SAMPLE_ASSETS,
    storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
    customTemplate: {
      id: 'tpl-seedance25',
      name: 'Seedance 2.5 优化版',
      content: '规则正文：每段 0 < T <= 30 秒，全行资产加 @，台词使用 ：“。',
    },
  }

  // Simulate premature completion on segment 1 (model forgot line 3) -> engine should auto-continue to segment 2
  const result = await generateScriptVideoCards(
    baseInput,
    async (req) => {
      callCount++
      assert.equal(req.stage, 'storyboard')
      seenInstructions.push(req.instructions)
      seenMessages.push(JSON.parse(req.message))
      if (callCount === 1) {
        return {
          title: '第1集·分镜1',
          duration: 18.5,
          prompt: SAMPLE_SEGMENT_1,
          summary: '方闲与夏叶在卧房内对话，方闲放下堂前燕。',
          assetIds: ['asset-fang', 'asset-xia', 'asset-room'],
          dialogueThrough: { line: 2 },
          coveredUpTo: '你还愣着干啥子？',
          episodeCompleted: true, // Premature! Line 3 is uncovered.
        }
      }
      return {
        title: '第1集·分镜2',
        duration: 12,
        prompt: SAMPLE_SEGMENT_2,
        summary: '两人收剑离开房间。',
        assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
        dialogueThrough: { line: 3 },
        coveredUpTo: '两人收剑离开房间。',
        episodeCompleted: true,
      }
    },
  )

  assert.equal(callCount, 2)
  assert.equal(result.cards.length, 2)
  assert.match(seenInstructions[0]!, /Seedance 2\.5 优化版/)
  assert.equal(seenMessages[1].previousSegmentFullPrompt, SAMPLE_SEGMENT_1)
  assert.match(seenMessages[1].continuationNote, /仍有 1 句台词尚未演完/)
  assert.equal(result.cards[0]!.prompt, SAMPLE_SEGMENT_1)
  assert.equal(result.cards[0]!.preservePromptFormat, true)
  assert.equal(result.cards[0]!.storyboardTemplateId, 'tpl-seedance25')
  // @堂前燕 was in prompt even though model omitted asset-sword from segment 1 assetIds -> auto-matched!
  assert.ok(result.cards[0]!.assetIds.includes('asset-sword'))
  assert.equal(result.cards[1]!.duration, 12)
  assert.equal(result.cards[1]!.prompt, SAMPLE_SEGMENT_2)

  // Resume from checkpoint after segment 1 failure on segment 2
  let savedCheckpoint: any
  await assert.rejects(
    () => generateScriptVideoCards(
      baseInput,
      async () => {
        if (!savedCheckpoint?.cards?.length) {
          return {
            title: '第1集·分镜1',
            duration: 18.5,
            prompt: SAMPLE_SEGMENT_1,
            summary: '第一段完成',
            assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
            dialogueThrough: { line: 2 },
            episodeCompleted: false,
          }
        }
        throw new Error('simulated network drop')
      },
      {
        onProgress: (_progress, checkpoint) => {
          savedCheckpoint = structuredClone(checkpoint)
        },
      },
    ),
    /simulated network drop/,
  )
  assert.equal(savedCheckpoint.cards.length, 1)

  let resumedCalls = 0
  const resumed = await generateScriptVideoCards(
    baseInput,
    async (req) => {
      resumedCalls++
      const msg = JSON.parse(req.message)
      assert.equal(msg.segmentNumber, 2)
      assert.equal(msg.previousSegmentFullPrompt, SAMPLE_SEGMENT_1)
      return {
        title: '第1集·分镜2',
        duration: 12,
        prompt: SAMPLE_SEGMENT_2,
        summary: '第二段完成',
        assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
        dialogueThrough: { line: 3 },
        episodeCompleted: true,
      }
    },
    { checkpoint: savedCheckpoint },
  )
  assert.equal(resumedCalls, 1)
  assert.equal(resumed.cards.length, 2)
  assert.equal(resumed.cards[0]!.prompt, SAMPLE_SEGMENT_1)
  assert.equal(resumed.cards[1]!.prompt, SAMPLE_SEGMENT_2)
})

test('reviseScriptVideoCard keeps preservePromptFormat and verbatim custom layout', async () => {
  const card: ScriptVideoCard = {
    id: 'card-1',
    title: '第1集·分镜1',
    duration: 18.5,
    summary: '原摘要',
    assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
    combat: false,
    shots: extractCustomTemplateShots(SAMPLE_SEGMENT_1, 18.5).shots,
    prompt: SAMPLE_SEGMENT_1,
    preservePromptFormat: true,
    storyboardTemplateId: 'tpl-seedance25',
    status: 'draft',
    version: 1,
  }
  const revisedPrompt = SAMPLE_SEGMENT_1.replace('嫌弃克制', '冷淡克制')
  const revised = await reviseScriptVideoCard(
    {
      script: SAMPLE_SCRIPT,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
      customTemplate: {
        id: 'tpl-seedance25',
        name: 'Seedance 2.5 优化版',
        content: '规则正文',
      },
      card,
      instruction: '把方闲情绪改成冷淡克制',
    },
    async () => ({
      title: '第1集·分镜1',
      duration: 18.5,
      prompt: revisedPrompt,
      summary: '方闲冷淡克制回应夏叶。',
      assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
      changeSummary: '已将方闲情绪提示调整为冷淡克制。',
    }),
  )
  assert.equal(revised.card.preservePromptFormat, true)
  assert.equal(revised.card.prompt, revisedPrompt)
  assert.match(revised.summary, /冷淡克制/)
})

test('preservePromptFormat delivery preserves custom layout in editor while converting @mentions to @图片N/@音频N in final prompt', () => {
  const card: ScriptVideoCard = {
    id: 'card-1',
    title: '第1集·分镜1',
    duration: 18.5,
    summary: '方闲与夏叶对话',
    assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
    combat: false,
    shots: extractCustomTemplateShots(SAMPLE_SEGMENT_1, 18.5).shots,
    prompt: SAMPLE_SEGMENT_1,
    preservePromptFormat: true,
    storyboardTemplateId: 'tpl-seedance25',
    status: 'draft',
    version: 1,
  }

  const plan = planScriptVideoEpisodeAssets({
    script: SAMPLE_SCRIPT,
    episodeNumber: 1,
    assets: SAMPLE_ASSETS,
    cards: [card],
  })
  assert.equal(plan.cards.length, 1)
  assert.deepEqual(plan.cards[0]!.issues, [])
  assert.ok(plan.cards[0]!.imageAssetIds.includes('asset-fang'))
  assert.ok(plan.cards[0]!.imageAssetIds.includes('asset-xia'))
  assert.ok(plan.cards[0]!.imageAssetIds.includes('asset-room'))
  assert.ok(plan.cards[0]!.imageAssetIds.includes('asset-sword'))

  const stylePreset = getScriptVideoStylePreset('cool')

  // Inline mode: editableBody keeps verbatim custom layout & @names; final prompt converts @names to @图片N/@音频N without rewriting custom headings
  const inlineDelivery = buildScriptVideoDelivery(card, SAMPLE_ASSETS, {
    provider: 'volcengine',
    model: 'doubao-seedance-2-5',
    promptMode: 'inline',
    stylePreset,
    preview: true,
  })
  assert.equal(inlineDelivery.editableBody, SAMPLE_SEGMENT_1)
  assert.equal(inlineDelivery.images.length, 4)
  assert.equal(inlineDelivery.voices.length, 2)
  assert.match(inlineDelivery.prompt, /@图片1/u)
  assert.match(inlineDelivery.prompt, /@音频1/u)
  assert.ok(inlineDelivery.prompt.includes('（0s—4.5s）'), '保留自定义模板原始镜头标题与排版')
  assert.ok(!inlineDelivery.prompt.includes('参考素材：'))

  // Reference-guide mode: top 参考素材 lists @图片N/@音频N; body strips @ and preserves custom layout
  const guideDelivery = buildScriptVideoDelivery(card, SAMPLE_ASSETS, {
    provider: 'volcengine',
    model: 'doubao-seedance-2-5',
    promptMode: 'reference-guide',
    stylePreset,
    preview: true,
  })
  assert.equal(guideDelivery.editableBody, SAMPLE_SEGMENT_1)
  assert.equal(guideDelivery.images.length, 4)
  assert.equal(guideDelivery.voices.length, 2)
  assert.ok(guideDelivery.prompt.startsWith('参考素材：\n'))
  assert.match(guideDelivery.prompt, /@图片1 是 /u)
  assert.match(guideDelivery.prompt, /@音频1 是 /u)
  const guideBody = guideDelivery.prompt.slice(guideDelivery.bodyStart)
  assert.ok(guideBody.includes('（0s—4.5s）'))
  assert.ok(!guideBody.includes('@方闲_白袍造型'), '置前模式正文不把 @资产名 发给视频模型')
})

test('storyboard template CRUD routes and customTemplate RESUME_MISMATCH diagnostics', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-templates-'))
  try {
    const store = new ScriptVideoStore(dir)
    const app = createScriptVideoRoutes(store)

    // Initially empty (no pre-seeded templates)
    const list0 = await app.request('/storyboard-templates')
    assert.equal(list0.status, 200)
    assert.deepEqual((await list0.json()).data.templates, [])

    // Create template
    const createRes = await app.request('/storyboard-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '我的 Seedance 模板',
        description: '逐段滚动生成',
        content: '版本一：按 0 < T <= 30 秒自然合并。',
      }),
    })
    assert.equal(createRes.status, 201)
    const created = (await createRes.json()).data.template
    assert.match(created.id, /^tpl-/)
    assert.equal(created.name, '我的 Seedance 模板')

    // Update template
    const updateRes = await app.request(`/storyboard-templates/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '版本二：新增过肩虚化规则。' }),
    })
    assert.equal(updateRes.status, 200)
    assert.equal((await updateRes.json()).data.template.content, '版本二：新增过肩虚化规则。')

    // Verify RESUME_MISMATCH reports 自定义分镜模板已变化 when template content changes
    let failOnce = true
    const appWithStub = createScriptVideoRoutes(store, {
      generateScriptVideoCards: async (_input, _runner, opts) => {
        if (failOnce) {
          failOnce = false
          await opts?.onProgress?.(
            { phase: 'generating', completed: 1, total: 0, batchSize: 1 },
            { cards: [], skillFingerprint: 'fp-v1', attempts: 1 },
          )
          throw new Error('simulated failure')
        }
        throw new Error('should not be reached on mismatch')
      },
    })
    const createdProject = await store.create('模板续传测试')
    const episodeId = createdProject.episodes[0].id
    await store.update(createdProject.id, {
      ...createdProject,
      assets: SAMPLE_ASSETS,
      episodes: [{
        ...createdProject.episodes[0],
        script: SAMPLE_SCRIPT,
        confirmed: true,
        confirmedScript: SAMPLE_SCRIPT,
      }],
    }, createdProject.revision)
    const customMode = toCustomStoryboardMode(created.id)
    const firstRun = await appWithStub.request(`/projects/${createdProject.id}/episodes/${episodeId}/storyboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: customMode }),
    })
    assert.equal(firstRun.status, 201)
    const firstJob = (await firstRun.json()).data
    // Wait for stubbed failure to settle
    let settled: any
    for (let i = 0; i < 40; i++) {
      const poll = await appWithStub.request(`/projects/${createdProject.id}/jobs/${firstJob.id}`)
      settled = (await poll.json()).data
      if (settled.status !== 'queued' && settled.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(settled.status, 'failed')
    assert.equal(settled.resumable, true)

    // Edit the custom template content -> resume must report exact reason
    await store.updateStoryboardTemplate(created.id, { content: '版本三：修改了节奏规则。' })
    const resumeAttempt = await appWithStub.request(`/projects/${createdProject.id}/episodes/${episodeId}/storyboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: customMode, resumeFromJobId: firstJob.id }),
    })
    assert.equal(resumeAttempt.status, 409)
    const mismatch = await resumeAttempt.json()
    assert.equal(mismatch.errorCode, 'RESUME_MISMATCH')
    assert.match(mismatch.message, /自定义分镜模板已变化/)

    // Delete template
    const delRes = await app.request(`/storyboard-templates/${created.id}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    const listAfter = await app.request('/storyboard-templates')
    assert.deepEqual((await listAfter.json()).data.templates, [])

    // Store save preserves preservePromptFormat and never overwrites custom prompt with style prefix
    const latestProject = await store.get(createdProject.id)
    const customCard: ScriptVideoCard = {
      id: 'card-custom-1',
      title: '第1集·分镜1',
      duration: 18.5,
      summary: '方闲与夏叶对话',
      assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
      combat: false,
      shots: extractCustomTemplateShots(SAMPLE_SEGMENT_1, 18.5).shots,
      prompt: SAMPLE_SEGMENT_1,
      preservePromptFormat: true,
      storyboardTemplateId: created.id,
      status: 'draft',
      version: 1,
    }
    await store.mutateEpisode(createdProject.id, episodeId, (record) => {
      const target = record.project.episodes[0]
      target.cards = [customCard]
      target.storyboardMode = customMode
      target.outlineConfirmed = true
      target.stage = 'production'
      return { result: null, documentChanged: true }
    })
    const afterCardSave = await store.get(createdProject.id)
    const savedWarm = await store.update(createdProject.id, {
      ...afterCardSave,
      settings: { ...afterCardSave.settings, stylePreset: getScriptVideoStylePreset('warm') },
    }, afterCardSave.revision)
    assert.equal(savedWarm.episodes[0].cards[0].preservePromptFormat, true)
    assert.equal(savedWarm.episodes[0].cards[0].prompt, SAMPLE_SEGMENT_1)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
