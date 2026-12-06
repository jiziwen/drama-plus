import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createScriptVideoRoutes } from '../src/routes/script-video.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { generateScriptVideoCards, reviseScriptVideoCard } from '../src/services/script-video-ai.js'
import {
  extractCustomPromptSpokenText,
  extractCustomTemplateShots,
  hasUncoveredTrailingDialogue,
  isGenericStoryboardTitle,
  resolveCustomSegmentTitle,
  reviseCustomTemplateCard,
} from '../src/services/script-video-custom-template.js'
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
    (error: any) => {
      assert.equal(error?.code, 'MODEL_FAILED')
      assert.match(String(error?.message), /第2段分镜调用文字模型失败/)
      assert.match(String(error?.cause?.message), /simulated network drop/)
      return true
    },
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

test('custom rolling completion handles final dialogue split across shots with 【配音指令】 and inline quoted directions (Ep 29 regression)', async () => {
  const ep29Script = [
    '29-4',
    '场景：兰若县衙，日，内',
    '人物：方闲_白袍造型、夏叶、陆学真',
    '方闲_白袍造型（抿茶）：谁强我不知道，但我敲门的时候，无人应答。',
    '△陆学真拿起茶杯，眉头终于舒展开。',
    '陆学真：好好好。冥府鬼国，不过尔尔。接下来我会悄悄通知各大仙门，留意鬼国踪迹。',
    '△方闲_白袍造型收起堂前燕。夏叶把剥好的橘子放到他手边。陆学真看看这两人，端着自己的茶，没有再去拿那只橘子。',
    '',
    '【第29集完】',
  ].join('\n')

  const seg8Prompt = [
    '第29集·分镜8（总时长：4.6秒）',
    '（0s—4.6s）',
    '运镜：三人中景。',
    '动作：@方闲_白袍造型 说到“无人应答”时，把茶杯放稳在原处。',
    '【配音指令】：@方闲_白袍造型｜（语气平淡，“无人应答”稍顿后落下）：“谁强我不知道，但我敲门的时候，无人应答。”',
    '声效：杯底轻叩桌面。所有角色声音必须严格调用主体里上传的声音，不能随意更改。',
    '情绪提示：@方闲_白袍造型 平静陈述。',
  ].join('\n')

  const seg9Prompt = [
    '第29集·分镜9（总时长：15.2秒，节奏由端茶释然转入正事落定，以桌边递果收尾）',
    '人物：@方闲_白袍造型、@夏叶、@陆学真。',
    '（0s—2s）',
    '运镜：斜侧固定中景。',
    '动作：@陆学真 端起茶杯。',
    '【配音指令】：无台词',
    '声效：杯底轻擦声。',
    '情绪提示：@陆学真 放松下来。',
    '',
    '（2s—5s）',
    '运镜：过肩固定中近景。',
    '动作：@陆学真 说到“不过尔尔”，他抬了一下眉。',
    '【配音指令】：@陆学真｜（宽了心，连声应下）：“好好好。冥府鬼国，不过尔尔。”',
    '声效：说话间一声很轻的松气。',
    '情绪提示：@陆学真 由释然转为笃定。',
    '',
    '（5s—10.2s）',
    '运镜：侧面三人中景。',
    '动作：@陆学真 端杯不动，说到“悄悄”时压低声线。',
    '【配音指令】：@陆学真｜（语气收定，“悄悄”压低声）：“接下来我会悄悄通知各大仙门，留意鬼国踪迹。”',
    '声效：果皮轻撕声。',
    '情绪提示：@陆学真 定下后续安排。',
    '',
    '（10.2s—15.2s）',
    '运镜：高位斜俯固定三人中景。',
    '动作：@方闲_白袍造型 收起 @堂前燕，@夏叶 放好橘子。',
    '【配音指令】：无台词',
    '声效：果肉轻触木面。',
    '情绪提示：@陆学真 安稳端着自己的茶。',
    '',
    '第29集分镜已全部生成完毕，共9段。',
  ].join('\n')

  // Verify clean spoken extraction strips parenthesized “悄悄” and action-line “不过尔尔”/“悄悄”
  assert.equal(
    extractCustomPromptSpokenText(seg9Prompt).text,
    '好好好冥府鬼国不过尔尔接下来我会悄悄通知各大仙门留意鬼国踪迹',
  )

  let callCount = 0
  const result = await generateScriptVideoCards(
    {
      projectTitle: '天下第一要跑路-1202',
      episodeNumber: 29,
      script: ep29Script,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
      customTemplate: {
        id: 'tpl-seedance25',
        name: 'Seedance 2.5 配音指令适配',
        content: '规则正文',
      },
    },
    async () => {
      callCount++
      if (callCount === 1) {
        return {
          title: '第29集·分镜8',
          duration: 4.6,
          prompt: seg8Prompt,
          summary: '方闲答复鬼国无人应答。',
          dialogueThrough: { line: 1 },
          episodeCompleted: false,
        }
      }
      if (callCount === 2) {
        return {
          title: '第29集·分镜9',
          duration: 15.2,
          prompt: seg9Prompt,
          summary: '陆学真定策，方闲收剑，夏叶递果。',
          dialogueThrough: { line: 2 },
          episodeCompleted: true,
        }
      }
      throw new Error(`Unexpected extra segment call #${callCount}`)
    },
  )

  assert.equal(callCount, 2)
  assert.equal(result.cards.length, 2)
  assert.equal(result.cards[1]!.prompt, seg9Prompt)
})

test('custom rolling handles undercounted dialogueThrough, silent closing segment, minor dialect tweak, and anchored short trailing line', async () => {
  const baseTemplate = { id: 'tpl-1', name: '模板', content: '规则' }

  // 1) Under-counted dialogueThrough + minor Sichuanese dialect tweak on final line -> must NOT force duplicate
  const dialectScript = [
    '1-1 街巷，日，外',
    '方闲：先离开这里。',
    '夏叶：我们赶紧走吧，不然来不及了。',
  ].join('\n')
  let dialectCalls = 0
  const dialectRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script: dialectScript,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-1'),
      customTemplate: baseTemplate,
    },
    async () => {
      dialectCalls++
      return {
        title: '第1集·分镜1',
        duration: 10,
        prompt: [
          '（0s—5s）',
          '【配音指令】：@方闲_白袍造型｜（平静）：“先离开这里。”',
          '（5s—10s）',
          '【配音指令】：@夏叶_黑裙｜（自然口语化的中文四川口音）：“我们赶紧走嘛，不然来不及咯。”',
        ].join('\n'),
        summary: '两人离开。',
        dialogueThrough: { line: 1 }, // Model under-counted by 1 even though line 2 was spoken!
        episodeCompleted: true,
      }
    },
  )
  assert.equal(dialectCalls, 1)
  assert.equal(dialectRes.cards.length, 1)

  // 2) Silent closing segment reporting dialogueThrough: { line: 0 } after prior segment finished dialogue -> must NOT loop
  let silentTailCalls = 0
  const silentTailRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script: dialectScript,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-1'),
      customTemplate: baseTemplate,
    },
    async () => {
      silentTailCalls++
      if (silentTailCalls === 1) {
        return {
          title: '第1集·分镜1',
          duration: 10,
          prompt: [
            '（0s—5s）',
            '【配音指令】：@方闲_白袍造型｜（平静）：“先离开这里。”',
            '（5s—10s）',
            '【配音指令】：@夏叶_黑裙｜（急促）：“我们赶紧走吧，不然来不及了。”',
          ].join('\n'),
          summary: '两人说完对白。',
          dialogueThrough: { line: 2 },
          episodeCompleted: false,
        }
      }
      return {
        title: '第1集·分镜2',
        duration: 6,
        prompt: '（0s—6s）\n运镜：远景目送两人离开。\n动作：两人走入巷口。\n【配音指令】：无台词\n声效：脚步远去。',
        summary: '无台词收尾。',
        dialogueThrough: { line: 0 }, // Model wrote 0 because this closing segment has no new dialogue
        episodeCompleted: true,
      }
    },
  )
  assert.equal(silentTailCalls, 2)
  assert.equal(silentTailRes.cards.length, 2)
  assert.equal(silentTailRes.cards[1]!.dialogueThrough?.line, 2)

  // 3) Repeated short trailing line (“好。”) genuinely omitted at end -> anchored check MUST catch it
  const shortTailScript = [
    '1-1 堂内，日，内',
    '方闲：好。',
    '陆学真：今天正事就谈到这里吧。',
    '方闲：好。',
  ].join('\n')
  let shortTailCalls = 0
  const shortTailRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script: shortTailScript,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-1'),
      customTemplate: baseTemplate,
    },
    async () => {
      shortTailCalls++
      if (shortTailCalls === 1) {
        return {
          title: '第1集·分镜1',
          duration: 8,
          prompt: [
            '（0s—3s）',
            '【配音指令】：@方闲_白袍造型｜（点头）：“好。”',
            '（3s—8s）',
            '【配音指令】：@陆学真｜（收尾）：“今天正事就谈到这里吧。”',
          ].join('\n'),
          summary: '前两句完成。',
          dialogueThrough: { line: 2 },
          episodeCompleted: true, // Premature: missed final “好。”
        }
      }
      return {
        title: '第1集·分镜2',
        duration: 4,
        prompt: '（0s—4s）\n【配音指令】：@方闲_白袍造型｜（起身应下）：“好。”',
        summary: '方闲应好结束。',
        dialogueThrough: { line: 3 },
        episodeCompleted: true,
      }
    },
  )
  assert.equal(shortTailCalls, 2)
  assert.equal(shortTailRes.cards.length, 2)
})

test('custom rolling blocks paraphrased duplicate segments and halts cleanly if forced continuation repeats last segment', async () => {
  const baseTemplate = { id: 'tpl-1', name: '模板', content: '规则' }
  const script = [
    '1-1 堂内，日，内',
    '方闲：别一醒来就喊我名字，怪恶心的，你赶紧把东西收好。',
    '夏叶：掌柜的都说没房了，你还愣着干啥子，快点走嘛。',
  ].join('\n')

  // Case A: Mid-episode paraphrased duplicate triggers DUPLICATE_SEGMENT repair, then accepts advancing segment
  let midCalls = 0
  const midRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-1'),
      customTemplate: baseTemplate,
    },
    async () => {
      midCalls++
      if (midCalls === 1) {
        return {
          title: '第1集·分镜1',
          duration: 8,
          prompt: '第1集·分镜1\n（0s—8s）\n运镜：中景。\n【配音指令】：@方闲_白袍造型｜（淡声）：“别一醒来就喊我名字，怪恶心的，你赶紧把东西收好。”',
          summary: '方闲催促收拾东西。',
          dialogueThrough: { line: 1 },
          episodeCompleted: false,
        }
      }
      if (midCalls === 2) {
        // Paraphrased camera prose, but identical spoken dialogue to segment 1!
        return {
          title: '第1集·分镜2',
          duration: 7.5,
          prompt: '第1集·分镜2\n（0s—7.5s）\n运镜：斜侧近景。\n【配音指令】：@方闲_白袍造型｜（不耐烦）：“别一醒来就喊我名字，怪恶心的，你赶紧把东西收好。”',
          summary: '方闲再次催促收拾东西。',
          dialogueThrough: { line: 1 },
          episodeCompleted: false,
        }
      }
      return {
        title: '第1集·分镜2',
        duration: 8,
        prompt: '第1集·分镜2\n（0s—8s）\n运镜：反打中景。\n【配音指令】：@夏叶_黑裙｜（急切）：“掌柜的都说没房了，你还愣着干啥子，快点走嘛。”',
        summary: '夏叶催促快走。',
        dialogueThrough: { line: 2 },
        episodeCompleted: true,
      }
    },
  )
  assert.equal(midCalls, 3)
  assert.equal(midRes.cards.length, 2)
  assert.match(midRes.cards[1]!.prompt, /掌柜的都说没房了/)

  // Case B: Forced continuation repeatedly rewrites last segment -> discards duplicates and keeps clean segment 1
  let forcedCalls = 0
  const forcedRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-1'),
      customTemplate: baseTemplate,
    },
    async () => {
      forcedCalls++
      return {
        title: `第1集·分镜${forcedCalls}`,
        duration: 8 + forcedCalls * 0.5,
        prompt: `第1集·分镜${forcedCalls}\n（0s—8s）\n运镜：版本${forcedCalls}。\n【配音指令】：@方闲_白袍造型｜（淡声）：“别一醒来就喊我名字，怪恶心的，你赶紧把东西收好。”`,
        summary: '方闲催促收拾东西。',
        dialogueThrough: { line: 1 },
        episodeCompleted: true,
      }
    },
  )
  assert.equal(forcedCalls, 3) // Initial + 1st forced duplicate + 1 repair retry -> halts cleanly without appending
  assert.equal(forcedRes.cards.length, 1)
  assert.equal(hasUncoveredTrailingDialogue([], [], {
    title: 't',
    duration: 5,
    prompt: 'p',
    summary: 's',
    episodeCompleted: true,
  }), undefined)
})

test('resolveCustomSegmentTitle upgrades generic numbered titles while preserving real titles and ready video state', async () => {
  assert.equal(isGenericStoryboardTitle('第1集·分镜1'), true)
  assert.equal(isGenericStoryboardTitle('第29集·分镜10'), true)
  assert.equal(isGenericStoryboardTitle('分镜3'), true)
  assert.equal(isGenericStoryboardTitle('第2段'), true)
  assert.equal(isGenericStoryboardTitle('04｜追问忠心，两位皇帝都不敢信'), false)
  assert.equal(isGenericStoryboardTitle('一剑破云月下化形'), false)
  assert.equal(isGenericStoryboardTitle('新的片段'), false)

  // Real titles stay untouched; redundant generic prefixes are stripped
  assert.equal(resolveCustomSegmentTitle('一剑破云月下化形', SAMPLE_SEGMENT_1, '任意摘要'), '一剑破云月下化形')
  assert.equal(resolveCustomSegmentTitle('04｜追问忠心，两位皇帝都不敢信', SAMPLE_SEGMENT_1, '任意摘要'), '04｜追问忠心，两位皇帝都不敢信')
  assert.equal(resolveCustomSegmentTitle('第1集·分镜3：红尘客栈问闹鬼', SAMPLE_SEGMENT_1, '任意摘要'), '红尘客栈问闹鬼')

  // Concrete rhythm descriptor from Seedance 2.5 prompt heading
  assert.equal(
    resolveCustomSegmentTitle(
      '第1集·分镜1',
      '第1集·分镜1（总时长：29.5秒，节奏由迎风落地到一剑破云、月下化形）\n（0s—5s）\n动作：出剑。',
      '@郊外·雷劫荒地-夜 段尾共两人在场。@方闲_白袍造型 击碎巨石。',
    ),
    '迎风落地到一剑破云、月下化形',
  )
  assert.equal(
    resolveCustomSegmentTitle(
      '第1集·分镜2',
      '第1集·分镜2（总时长：27.5秒，节奏由月下苏醒到错认仙人，再到一句话引起误会）',
      '@郊外·雷劫荒地-夜 仍只有两人在场。@夏叶 苏醒后坐在右侧低洼处。',
    ),
    '月下苏醒到错认仙人',
  )

  // Pure abstract pacing ("由静转急", "利落收束") skips heading and derives from cleaned summary
  assert.equal(
    resolveCustomSegmentTitle('第1集·分镜1', SAMPLE_SEGMENT_1, '方闲与夏叶在卧房内对话，方闲放下堂前燕。'),
    '方闲与夏叶在卧房内对话',
  )
  assert.equal(
    resolveCustomSegmentTitle('第1集·分镜2', SAMPLE_SEGMENT_2, '两人收剑离开房间。'),
    '两人收剑离开房间',
  )
  assert.equal(
    resolveCustomSegmentTitle(
      '第2集·分镜1',
      '第2集·分镜1（总时长：28秒）\n（0s—5s）',
      '在 @临安·红尘客栈大堂-日，@方闲_白袍造型 追问闹鬼缘由并亮明身份。',
    ),
    '方闲追问闹鬼缘由并亮明身份',
  )

  // Rolling generation instructions explicitly forbid generic numbered titles and auto-upgrade fallback output
  let capturedInstructions = ''
  const gen = await generateScriptVideoCards(
    {
      projectTitle: '测试项目',
      episodeNumber: 2,
      script: '2-1 客栈，日，内\n方闲：来两间房。',
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-title-check'),
      customTemplate: { id: 'tpl-title-check', name: '模板', content: '规则正文' },
    },
    async (req) => {
      capturedInstructions = req.instructions
      return {
        title: '第2集·分镜1',
        duration: 12,
        prompt: '第2集·分镜1（总时长：12秒，节奏由明快入店转为低声试探）\n（0s—12s）\n【配音指令】：@方闲_白袍造型｜“来两间房。”',
        summary: '@方闲_白袍造型 入店要两间房。',
        dialogueThrough: { line: 1 },
        episodeCompleted: true,
      }
    },
  )
  assert.match(capturedInstructions, /严禁只写“第N集·分镜X”/)
  assert.equal(gen.cards[0]!.title, '明快入店转为低声试探')

  // Saved legacy custom card with generic title auto-resolves on read without resetting ready status or version on save
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-auto-title-'))
  try {
    const store = new ScriptVideoStore(dir)
    const created = await store.create('旧分镜自动标题回填测试')
    const episodeId = created.episodes[0].id
    const legacyCard: ScriptVideoCard = {
      id: 'card-legacy-1',
      title: '第1集·分镜1',
      duration: 18.5,
      summary: '方闲与夏叶在卧房内对话，方闲放下堂前燕。',
      assetIds: [],
      combat: false,
      shots: extractCustomTemplateShots(SAMPLE_SEGMENT_1, 18.5).shots,
      prompt: SAMPLE_SEGMENT_1,
      preservePromptFormat: true,
      storyboardTemplateId: 'tpl-seedance25',
      status: 'ready',
      videoUrl: '/static/uploads/done.mp4',
      version: 3,
    }
    await store.mutateEpisode(created.id, episodeId, (record) => {
      const target = record.project.episodes[0]
      target.cards = [legacyCard]
      target.outlineConfirmed = true
      target.stage = 'production'
      return { result: null, documentChanged: true }
    })

    const readEp = await store.episode(created.id, episodeId)
    assert.equal(readEp.episode.cards[0].title, '方闲与夏叶在卧房内对话')

    const fullProject = await store.get(created.id)
    assert.equal(fullProject.episodes[0].cards[0].title, '方闲与夏叶在卧房内对话')

    // Re-saving the returned episode must NOT bump version or reset ready status
    const saved = await store.update(created.id, fullProject, fullProject.revision)
    assert.equal(saved.episodes[0].cards[0].title, '方闲与夏叶在卧房内对话')
    assert.equal(saved.episodes[0].cards[0].status, 'ready')
    assert.equal(saved.episodes[0].cards[0].version, 3)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('custom rolling handles Ep 23 4-shot OS monologue with 1 dropped char and blocks tail-subset duplicate segments', async () => {
  const ep23Script = [
    '23-4',
    '场景：兰若县府衙及城外书生住处，日暮至夜，内／外',
    '人物：方闲_白袍造型、夏叶、书生、刘捕头、算命先生',
    '算命先生：今天先算了。',
    '算命先生（OS）：白天在府衙没机会动手，晚上有洞虚妖怪保护。多一事不如少一事，大不了再让那书生多活几日。胆大心细，这才叫能成大事的人，像无骨老人那种魔门之耻，只配在阴暗的角落里度过一段相对失败的人生。',
    '',
    '【第二十三集完】',
  ].join('\n')

  const seg7Prompt = [
    '第23集·分镜7（总时长：24秒，节奏由暗中观望到收手自许）',
    '人物：@算命先生。',
    '（0s—3.6s）',
    '【配音指令】：@算命先生｜（低声自语，句尾收住）：“今天先算了。”',
    '（3.6s—8s）',
    '【配音指令】：@算命先生｜（os）：“白天在府衙没机会动手，晚上有洞虚妖怪保护。”',
    '（8s—14s）',
    '【配音指令】：@算命先生｜（os）：“多一事不如少一事，大不了再让那书生活几日。”',
    '（14s—19.5s）',
    '动作：心声说到“能成大事的人”时，下巴微微抬起。说到“魔门之耻”时，鼻间轻轻出气。',
    '【配音指令】：@算命先生｜（os）：“胆大心细，这才叫能成大事的人，像无骨老人那种魔门之耻，”',
    '（19.5s—24s）',
    '【配音指令】：@算命先生｜（os）：“只配在阴暗的角落里度过一段相对失败的人生。”',
    '',
    '第 23 集分镜已全部生成完毕，共 7 段。',
  ].join('\n')

  let ep23Calls = 0
  const ep23Res = await generateScriptVideoCards(
    {
      projectTitle: '天下第一要跑路-1202',
      episodeNumber: 23,
      script: ep23Script,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
      customTemplate: { id: 'tpl-seedance25', name: 'Seedance 2.5', content: '规则' },
    },
    async () => {
      ep23Calls++
      if (ep23Calls === 1) {
        return {
          title: '第23集·分镜7｜暗处收手',
          duration: 24,
          prompt: seg7Prompt,
          summary: '算命先生收手静坐并内心独白。',
          dialogueThrough: { line: 2 },
          episodeCompleted: true,
        }
      }
      throw new Error(`Unexpected extra Ep23 segment call #${ep23Calls}`)
    },
  )
  assert.equal(ep23Calls, 1)
  assert.equal(ep23Res.cards.length, 1)

  // Tail-subset duplicate: segment 1 has long earlier speech + tail speech, segment 2 repeats ONLY the tail speech -> blocked
  const subsetScript = [
    '1-1 堂内，日，内',
    '方闲：前面先交代清楚兰若县这些年的失踪案和黑山老妖的来历，再谈后面的安排。',
    '陆学真：好好好。冥府鬼国，不过尔尔。接下来我会悄悄通知各大仙门。',
    '夏叶：我们回客栈休息吧。',
  ].join('\n')
  let subsetCalls = 0
  const subsetRes = await generateScriptVideoCards(
    {
      projectTitle: '测试',
      episodeNumber: 1,
      script: subsetScript,
      assets: SAMPLE_ASSETS,
      storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
      customTemplate: { id: 'tpl-seedance25', name: 'Seedance 2.5', content: '规则' },
    },
    async () => {
      subsetCalls++
      if (subsetCalls === 1) {
        return {
          title: '第1集·分镜1',
          duration: 20,
          prompt: [
            '（0s—12s）',
            '【配音指令】：@方闲_白袍造型｜：“前面先交代清楚兰若县这些年的失踪案和黑山老妖的来历，再谈后面的安排。”',
            '（12s—20s）',
            '【配音指令】：@陆学真｜：“好好好。冥府鬼国，不过尔尔。接下来我会悄悄通知各大仙门。”',
          ].join('\n'),
          summary: '交代完毕并定策。',
          dialogueThrough: { line: 2 },
          episodeCompleted: false,
        }
      }
      if (subsetCalls === 2) {
        // Repeats ONLY the tail speech from segment 1 (subset of lastSpoken!)
        return {
          title: '第1集·分镜2',
          duration: 8,
          prompt: '（0s—8s）\n【配音指令】：@陆学真｜：“好好好。冥府鬼国，不过尔尔。接下来我会悄悄通知各大仙门。”',
          summary: '重复陆学真台词。',
          dialogueThrough: { line: 2 },
          episodeCompleted: false,
        }
      }
      return {
        title: '第1集·分镜2',
        duration: 6,
        prompt: '（0s—6s）\n【配音指令】：@夏叶_黑裙｜：“我们回客栈休息吧。”',
        summary: '夏叶提议回客栈。',
        dialogueThrough: { line: 3 },
        episodeCompleted: true,
      }
    },
  )
  assert.equal(subsetCalls, 3)
  assert.equal(subsetRes.cards.length, 2)
  assert.match(subsetRes.cards[1]!.prompt, /我们回客栈休息吧/)
})

test('custom template rolling & revision auto-retry unbilled 502 empty_response and classify non-retryable upstream errors', async () => {
  const aicost502 = () => Object.assign(new Error('Gemini 上游返回错误，本次不计费'), {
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
  const baseInput: ScriptVideoInput = {
    projectTitle: '测试',
    episodeNumber: 1,
    script: '1-1 堂内，日，内\n方闲：出发吧。',
    assets: SAMPLE_ASSETS,
    storyboardMode: toCustomStoryboardMode('tpl-seedance25'),
    customTemplate: { id: 'tpl-seedance25', name: 'Seedance 2.5', content: '规则' },
  }

  // 1) Rolling retries unbilled 502 empty_response up to backoff schedule and succeeds.
  let rollingCalls = 0
  const recovered = await generateScriptVideoCards(
    baseInput,
    async () => {
      rollingCalls++
      if (rollingCalls <= 2) throw aicost502()
      return {
        title: '堂内启程',
        duration: 8,
        prompt: '（0s—8s）\n【配音指令】：@方闲_白袍造型｜：“出发吧。”',
        summary: '方闲决定启程。',
        dialogueThrough: { line: 1 },
        episodeCompleted: true,
      }
    },
    { streamRetryDelaysMs: [0, 0] },
  )
  assert.equal(rollingCalls, 3)
  assert.equal(recovered.cards.length, 1)

  // 2) Exhausted unbilled 502 throws classified MODEL_EMPTY_RESPONSE (not generic AI_FAILED).
  let exhaustedCalls = 0
  await assert.rejects(
    () => generateScriptVideoCards(
      baseInput,
      async () => {
        exhaustedCalls++
        throw aicost502()
      },
      { streamRetryDelaysMs: [0, 0] },
    ),
    (error: any) => {
      assert.equal(error?.code, 'MODEL_EMPTY_RESPONSE')
      assert.match(String(error?.message), /第1段分镜.*HTTP 502.*本次不计费/)
      return true
    },
  )
  assert.equal(exhaustedCalls, 3)

  // 3) Generic 502 without unbilled marker does NOT retry and surfaces HTTP 502 directly.
  let generic502Calls = 0
  await assert.rejects(
    () => generateScriptVideoCards(
      baseInput,
      async () => {
        generic502Calls++
        throw Object.assign(new Error('upstream_error'), { statusCode: 502 })
      },
      { streamRetryDelaysMs: [0, 0] },
    ),
    (error: any) => {
      assert.equal(error?.code, 'MODEL_FAILED')
      assert.match(String(error?.message), /第1段分镜.*HTTP 502/)
      return true
    },
  )
  assert.equal(generic502Calls, 1)

  // 4) Socket disconnect surfaces MODEL_CONNECTION_CLOSED directly.
  await assert.rejects(
    () => generateScriptVideoCards(
      baseInput,
      async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
        })
      },
      { streamRetryDelaysMs: [0, 0] },
    ),
    (error: any) => {
      assert.equal(error?.code, 'MODEL_CONNECTION_CLOSED')
      assert.match(String(error?.message), /第1段分镜.*连接中断/)
      return true
    },
  )

  // 5) Custom card revision also retries unbilled 502 empty_response without burning format attempts.
  let revisionCalls = 0
  const revised = await reviseCustomTemplateCard(
    {
      ...baseInput,
      card: recovered.cards[0]!,
      instruction: '加强眼神特写',
    },
    async () => {
      revisionCalls++
      if (revisionCalls === 1) throw aicost502()
      return {
        title: '堂内凝目启程',
        duration: 8,
        prompt: '（0s—8s）\n动作：@方闲_白袍造型 眼神一凝。\n【配音指令】：@方闲_白袍造型｜：“出发吧。”',
        summary: '加强眼神特写后启程。',
        changeSummary: '补足了眼神特写。',
      }
    },
    { streamRetryDelaysMs: [0, 0] },
  )
  assert.equal(revisionCalls, 2)
  assert.equal(revised.attempts, 1)
  assert.equal(revised.card.title, '堂内凝目启程')
})

test('bracketed 【台词】 and 【信息音频】 lines match speaker voices, parse [镜头N] timelines, and extract spoken text cleanly', () => {
  const directorPrompt = [
    '### 第1集-第4段 | 10秒 | 樊雨婷家卧房-夜 · 方闲 vs 夏叶 | 冷声拒留与系统播报',
    '',
    '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印。',
    '',
    '- **场景**：@樊雨婷家卧房-夜（昏黄烛火摇曳）',
    '- **人物**：@方闲_白袍造型、@夏叶_黑裙',
    '- **道具**：@堂前燕',
    '- **特效基准**：纯写实光影渲染，不使用冲击帧。',
    '',
    '#### [镜头1] 0.0–3.4s｜3.4s｜方闲置剑冷言｜正面近景微推',
    '- **【复合运镜】**：0.0–3.4s 高位斜俯拍切近景，锁死【画面右侧】@方闲_白袍造型。',
    '- **【极速动势与拆招】**：【承接上段】@方闲_白袍造型 将 @堂前燕 轻放案几。',
    '- **【锚定特效与碰撞】**：纯写实烛火侧光，不使用冲击帧。',
    '- **【环境反馈】**：烛影轻晃。',
    '- **【音效】**：1.0s 剑鞘轻叩桌面「啪」声。',
    '- **【台词】**：0.2–3.2s｜@方闲_白袍造型｜「别一醒来就喊我名字。怪恶心的。」｜嫌弃冷淡（跨镜起，本镜覆「别一醒来就喊我名字。」）。',
    '- **【信息音频】**：无。',
    '',
    '[镜头2] 3.4–6.8s | 3.4s | 夏叶扶桌急问 | 过肩反打近景',
    '- **【复合运镜】**：3.4–6.8s 越过虚化肩背拍向【画面左侧】夏叶_黑裙。',
    '- **【极速动势与拆招】**：【承接上镜】夏叶_黑裙 上前扶住桌沿。',
    '- **【锚定特效与碰撞】**：纯写实光影，不使用冲击帧。',
    '- **【环境反馈】**：木窗微震。',
    '- **【音效】**：急促脚步「嗒嗒」声。',
    '- **【台词】**：方闲_白袍造型原声延续收尾（3.4–4.2s，覆「怪恶心的。」）；4.2–6.8s｜夏叶_黑裙｜「掌柜的都说没房了，你还愣着干啥子？」｜冲着@方闲_白袍造型急切埋怨。',
    '- **【信息音频】**：无。',
    '',
    '#### [镜头3] 6.8–10.0s｜3.2s｜系统光幕播报任务｜侧面穿焦近景',
    '- **【复合运镜】**：6.8–10.0s 侧面近景穿焦眼前光幕。',
    '- **【极速动势与拆招】**：【承接上镜】方闲_白袍造型 眼神微凝。',
    '- **【锚定特效与碰撞】**：淡蓝全息界面微光，不使用冲击帧。',
    '- **【环境反馈】**：室内静谧。',
    '- **【音效】**：6.8s 清脆电子音「叮！」。',
    '- **【台词】**：无。',
    '- **【信息音频】**：7.0–9.8s｜系统面板｜【叮！领路人系统已激活！】｜剧内仅@方闲_白袍造型脑海可闻。',
  ].join('\n')

  const parsedShots = extractCustomTemplateShots(directorPrompt, 10)
  assert.equal(parsedShots.duration, 10)
  assert.equal(parsedShots.shots.length, 3)
  assert.deepEqual(parsedShots.shots.map(s => s.duration), [3.4, 3.4, 3.2])
  assert.match(parsedShots.shots[0]!.camera, /高位斜俯拍切近景/)
  assert.match(parsedShots.shots[0]!.action, /【锚定特效与碰撞】/)

  // Only shot 1 has only 方闲 speaking if we isolate shot 3 (only system speaking, mentioning @方闲 in listener note)
  const shot3OnlyCard: ScriptVideoCard = {
    id: 'card-shot3',
    title: '系统播报',
    duration: 3.2,
    summary: '系统播报',
    opening: '',
    scene: '樊雨婷家卧房-夜',
    characters: '方闲_白袍造型',
    independentGeneration: '',
    ending: '',
    assetIds: ['asset-fang', 'asset-room'],
    preservePromptFormat: true,
    shots: [parsedShots.shots[2]!],
    prompt: [
      '- **场景**：@樊雨婷家卧房-夜',
      '- **人物**：@方闲_白袍造型',
      '#### [镜头1] 0.0–3.2s｜3.2s｜系统播报｜近景',
      '- **【台词】**：无。',
      '- **【信息音频】**：0.2–3.0s｜系统面板｜【叮！领路人系统已激活！】｜剧内仅@方闲_白袍造型脑海可闻。',
    ].join('\n'),
  }
  const shot3Delivery = buildScriptVideoDelivery(shot3OnlyCard, SAMPLE_ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  // @方闲_白袍造型 is only in the listener note after the quote, NOT in the speaker slot!
  assert.equal(shot3Delivery.voices.length, 0)

  // Full card: both 方闲 (explicit @ in 【台词】) and 夏叶 (bare name in 【台词】 after explicit @ in 人物) get bound as speakers!
  const fullCard: ScriptVideoCard = {
    id: 'card-full',
    title: resolveCustomSegmentTitle('', directorPrompt, ''),
    duration: parsedShots.duration,
    summary: '冷声拒留与系统播报',
    opening: '',
    scene: '樊雨婷家卧房-夜',
    characters: '方闲_白袍造型、夏叶_黑裙',
    independentGeneration: '',
    ending: '',
    assetIds: ['asset-fang', 'asset-xia', 'asset-room', 'asset-sword'],
    preservePromptFormat: true,
    shots: parsedShots.shots,
    prompt: directorPrompt,
  }

  const inlineDelivery = buildScriptVideoDelivery(fullCard, SAMPLE_ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(inlineDelivery.voices.length, 2)
  assert.match(inlineDelivery.prompt, /0\.2–3\.2s｜@图片\d+方闲_白袍造型 @音频1｜「别一醒来就喊我名字。怪恶心的。」/)
  assert.match(inlineDelivery.prompt, /4\.2–6\.8s｜@图片\d+夏叶_黑裙 @音频2｜「掌柜的都说没房了，你还愣着干啥子？」/)

  const guideDelivery = buildScriptVideoDelivery(fullCard, SAMPLE_ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'reference-guide',
  })
  assert.equal(guideDelivery.voices.length, 2)
  assert.match(guideDelivery.prompt, /@音频1 是 方闲_白袍造型 的配音音色参考/)
  assert.match(guideDelivery.prompt, /@音频2 是 夏叶_黑裙 的配音音色参考/)

  const spoken = extractCustomPromptSpokenText(directorPrompt)
  assert.equal(spoken.hasExplicitDialogueFields, true)
  assert.match(spoken.text, /别一醒来就喊我名字怪恶心的/)
  assert.match(spoken.text, /掌柜的都说没房了你还愣着干啥子/)
  assert.match(spoken.text, /叮领路人系统已激活/)
  assert.doesNotMatch(spoken.text, /原声延续/)
  assert.doesNotMatch(spoken.text, /啪|嗒嗒/)
})
