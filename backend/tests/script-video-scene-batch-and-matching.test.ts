import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import { checkSameSceneTailPanoramicGate } from '../../.agents/skills/03-storyboard/female-storyboard-pack/scripts/qc_gates.mjs'
import { isAssetMentionedInPromptText } from '../src/services/script-video-asset-lookup.js'
import { scriptVideoShotHeadings } from '../src/services/script-video-asset-scope.js'
import { resolveScriptVideoCardDuration } from '../src/services/script-video-capabilities.js'
import { buildScriptVideoDelivery, type ScriptVideoDeliveryAsset, type ScriptVideoDeliveryCard } from '../src/services/script-video-delivery.js'
import type { ScriptVideoGenerationInput } from '../src/services/script-video-generation.js'
import { applyScriptVideoChanges } from '../src/services/script-video-sync.js'
import {
  areCardsSameSceneContinuation,
  resolveCardSceneSpan,
  SAME_SCENE_TAIL_BLOCKING_GUIDANCE,
} from '../src/services/script-video-tail-blocking.js'

test('统一 @资产 归一化匹配、新式 [镜头N] 识别、未生图提示与资产改名全局联动', () => {
  const catalog: ScriptVideoDeliveryAsset[] = [
    { id: 'sc-1', name: '地牢牢房_室内_夜', kind: 'scene', image: '/static/uploads/dungeon.jpg' },
    { id: 'ch-anyu', name: '安渔_粗布常服', kind: 'character', image: '' },
    { id: 'ch-17', name: '十七_黑衣_带血迹', kind: 'character', image: '/static/uploads/17.jpg' },
    { id: 'cr-guard', name: '守卫（群众）', kind: 'character', isCrowd: true, image: '/static/uploads/guard.jpg' },
  ]

  // 1) Separator / full-half-width parens / single-outfit base character fallback
  assert.equal(isAssetMentionedInPromptText(catalog[2]!, '画面：@十七-黑衣-带血迹 抬眼。'), true)
  assert.equal(isAssetMentionedInPromptText(catalog[3]!, '画面：@守卫(群众) 巡逻。'), true)
  assert.equal(isAssetMentionedInPromptText(catalog[1]!, '【台词】：1.0–2.5s｜@安渔（OS）｜「不能慌。」'), true)

  const bracketHeadings = scriptVideoShotHeadings('[镜头1] 0.0–1.4s｜1.4s｜血滴落砖\n【复合运镜】：...\n[镜头2] 1.4–4.0s｜2.6s｜走近刑架')
  assert.equal(bracketHeadings.length, 2)

  const card: ScriptVideoDeliveryCard = {
    duration: 6,
    assetIds: [],
    preservePromptFormat: true,
    shots: [],
    prompt: [
      '场景：@地牢牢房-室内-夜',
      '人物：@安渔、@十七-黑衣-带血迹、@守卫(群众)',
      '[镜头1] 0.0–6.0s｜6.0s｜地牢对峙',
      '【复合运镜】：@地牢牢房-室内-夜 内，@十七-黑衣-带血迹 与 @守卫(群众) 对峙，@安渔 停步。',
    ].join('\n'),
  }
  const preview = buildScriptVideoDelivery(card, catalog, { preview: true, promptMode: 'inline' })
  assert.deepEqual(preview.images.map(a => a.id), ['sc-1', 'ch-17', 'cr-guard'])
  assert.ok(
    preview.warnings?.some(w => w.includes('安渔_粗布常服') && w.includes('已匹配成功，但尚未生成或上传参考图')),
    `expected clear missing-image notice, got: ${JSON.stringify(preview.warnings)}`,
  )

  // 2) Asset rename automatically updates @mentions, headers, shots, and finalPromptEdit across episodes
  const projectDoc = {
    id: 'p1',
    title: '改名测试',
    revision: 1,
    assets: [{ id: 'ch-17', name: '十七_布衣', kind: 'character' }],
    episodes: [{
      id: 'ep1',
      number: 1,
      title: '第一集',
      cards: [{
        id: 'c1',
        title: '第一段',
        duration: 5,
        assetIds: ['ch-17'],
        characters: '人物：十七_布衣',
        prompt: '人物：十七_布衣\n[镜头1] 0.0–5.0s\n【极速动势与拆招】：@十七-布衣 抬眸说「十七_布衣不退」。',
        shots: [{ id: 's1', duration: 5, camera: '中景', action: '@十七_布衣 握拳。', dialogue: '「十七_布衣在此」' }],
        finalPromptEdit: {
          bodyOnly: true,
          text: '动作：@十七_布衣 转身。',
          references: [{ key: 'image:ch-17', name: '十七_布衣', tag: '@十七_布衣', named: true }],
        },
      }],
    }],
  }
  const updated = applyScriptVideoChanges(projectDoc, [
    { target: 'asset', id: 'ch-17', fields: { name: '十七_轻甲' } },
  ])
  const updatedCard = updated.episodes[0]!.cards[0]!
  assert.match(updatedCard.prompt, /人物：十七_轻甲/u)
  assert.match(updatedCard.prompt, /@十七_轻甲 抬眸说「十七_布衣不退」/u, 'must update @mention while preserving quoted dialogue')
  assert.equal(updatedCard.shots[0]!.action, '@十七_轻甲 握拳。')
  assert.equal(updatedCard.finalPromptEdit.text, '动作：@十七_轻甲 转身。')
  assert.equal(updatedCard.finalPromptEdit.references[0]!.tag, '@十七_轻甲')
})

test('智能同场景段尾 0.8–1.2s 正面/俯视全景站位判定（含段内换场与集尾跨集同场景判断）', async (t) => {
  const assets = [
    { id: 's-cell', name: '地牢牢房_室内_夜', kind: 'scene' },
    { id: 's-hall', name: '地牢走廊_室内_夜', kind: 'scene' },
  ]
  const seg1 = {
    prompt: '场景：@地牢牢房_室内_夜（0.0–16.0s）；16.0–26.8s 切入 @地牢走廊_室内_夜\n[镜头1] ...',
    assetIds: ['s-cell', 's-hall'],
  }
  const seg2 = {
    prompt: '场景：@地牢走廊_室内_夜\n[镜头1] ...',
    assetIds: ['s-hall'],
  }
  const seg3 = {
    prompt: '场景：@地牢牢房_室内_夜\n[镜头1] ...',
    assetIds: ['s-cell'],
  }
  const span1 = resolveCardSceneSpan(seg1, assets)
  assert.equal(span1.openingSceneLabel, '地牢牢房_室内_夜')
  assert.equal(span1.endingSceneLabel, '地牢走廊_室内_夜')
  assert.equal(areCardsSameSceneContinuation(seg1, seg2, assets), true)
  assert.equal(areCardsSameSceneContinuation(seg2, seg3, assets), false)

  // QC gate enforces panoramic tail ONLY when next segment (or next episode!) opens in the same scene
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tail-gate-'))
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
  const ep1Script = path.join(tmpDir, 'ep001.md')
  const ep2Script = path.join(tmpDir, 'ep002.md')
  await fs.writeFile(ep1Script, '第1集：初见\n**场景**：地牢走廊_室内_夜\n', 'utf8')
  await fs.writeFile(ep2Script, '第2集：走廊对峙\n**场景**：地牢走廊_室内_夜\n', 'utf8')

  const closeUpTailShots = [
    '[镜头1] 0.0–3.0s｜3.0s｜眼角微颤｜面部极近特写\n【复合运镜】：机位位于面前0.5米，朝向面部特写。\n【极速动势与拆招】：眉心紧锁。',
  ]
  const panoramicTail = '[镜头1] 0.0–1.0s｜1.0s｜走廊定格｜微俯视全景站位\n【复合运镜】：微俯视全景站位，稳定拍清两人在走廊左右相对站位。\n【台词】：无。\n【信息音频】：无。'

  // Episode 2 opens in the same scene, so Episode 1 must end on a separate silent wide shot.
  const checkTail = (shots: string[]) => checkSameSceneTailPanoramicGate(shots, 1, {
    rawSegs: ['场景：@地牢走廊_室内_夜'],
    segIdx: 0,
    epNum: 1,
    opts: { scriptPath: ep1Script },
  })
  const crossEpErrors = checkTail(closeUpTailShots)
  assert.equal(crossEpErrors.length, 1)
  assert.match(crossEpErrors[0]!, /Gate-SameSceneTailWide/u)
  assert.deepEqual(checkTail([panoramicTail]), [])
  assert.match(checkTail([panoramicTail.replace('0.0–1.0s｜1.0s', '0.0–3.0s｜3.0s')])[0]!, /standalone final shot/u)
  assert.match(checkTail([panoramicTail.replace('【台词】：无。', '【台词】：走。')])[0]!, /silent/u)

  // Episode 2 finale with NO Episode 3 -> cliffhanger close-up is allowed!
  const finalePass = checkSameSceneTailPanoramicGate(closeUpTailShots, 1, {
    rawSegs: ['场景：@地牢走廊_室内_夜'],
    segIdx: 0,
    epNum: 2,
    opts: { scriptPath: ep2Script },
  })
  assert.deepEqual(finalePass, [])
})

test('后端同场景串行排队 + 跨场景并行 + 自动截取非黑屏全景尾帧做 @图片N 站位参考 + 前序失败熔断 + 轻量 revisions 轮询', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scene-batch-route-'))
  process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = path.join(root, 'static')
  process.env.MYSQL_AUTO_IMPORT = 'false'

  const { checkFfmpegSuite, ffmpegPath } = await import('../src/utils/ffmpeg.js')
  const { AUTO_BLOCKING_FRAME_ID, pickBestNonBlackTailFrameIndex } = await import('../src/utils/video-blocking-frame.js')
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const { createDramaSkillsRoutes } = await import('../src/routes/drama-skills.js')
  const { db, schema } = await import('../src/db/index.js')

  const store = new ScriptVideoStore(path.join(root, 'projects'))
  t.after(async () => {
    await store.close()
    db.$client.close()
    await fs.rm(root, { recursive: true, force: true })
  })

  // Unit-check RGB non-black / fade-to-black tail picker directly (48x32x3 = 4608 bytes/frame)
  const frameBytes = 48 * 32 * 3
  const syntheticFrames = Buffer.concat([
    Buffer.alloc(frameBytes, 160), // frame 0: bright panoramic
    Buffer.alloc(frameBytes, 162), // frame 1: settled bright panoramic (diff = 2 < 18 -> ideal!)
    Buffer.alloc(frameBytes, 60),  // frame 2: fading (< 0.65 * 162)
    Buffer.alloc(frameBytes, 8),   // frame 3: black tail
    Buffer.alloc(frameBytes, 4),   // frame 4: black EOF
  ])
  assert.equal(pickBestNonBlackTailFrameIndex(syntheticFrames), 1, 'must skip black & fading frames and pick settled panoramic frame 1')

  // Limited-range black tail (RGB = 18) with no visible highlights must still be skipped
  const limitedRangeBlackTail = Buffer.concat([
    Buffer.alloc(frameBytes, 150),
    Buffer.alloc(frameBytes, 150),
    Buffer.alloc(frameBytes, 18),
    Buffer.alloc(frameBytes, 18),
  ])
  assert.equal(pickBestNonBlackTailFrameIndex(limitedRangeBlackTail), 1, 'must skip limited-range black tail frames')

  // Bright close-up hard-cutting into a settled low-key dark night panorama (meanLuma ~ 20, localized lamp/subject highlights)
  const makeNightPanoramaFrame = () => {
    const buf = Buffer.alloc(frameBytes, 12)
    const pixelCount = 48 * 32
    const litCount = Math.floor(pixelCount * 0.18)
    for (let i = 0; i < litCount; i++) {
      buf[i * 3] = 95
      buf[i * 3 + 1] = 95
      buf[i * 3 + 2] = 95
    }
    return buf
  }
  const brightCutToNightPanorama = Buffer.concat([
    Buffer.alloc(frameBytes, 55),
    Buffer.alloc(frameBytes, 55),
    Buffer.alloc(frameBytes, 55),
    Buffer.alloc(frameBytes, 55),
    ...Array.from({ length: 10 }, () => makeNightPanoramaFrame()),
  ])
  assert.equal(
    pickBestNonBlackTailFrameIndex(brightCutToNightPanorama),
    12,
    'must pick settled dark night panoramic tail frame instead of stepping back across hard cut into bright close-up',
  )

  const { STORAGE_ROOT } = await import('../src/utils/paths.js')
  const videosDir = path.join(STORAGE_ROOT, 'videos')
  const uploadsDir = path.join(STORAGE_ROOT, 'uploads')
  await fs.mkdir(videosDir, { recursive: true })
  await fs.mkdir(uploadsDir, { recursive: true })

  const testNonce = randomUUID().slice(0, 8)
  const seg1VideoName = `test_${testNonce}_seg1_fadeblack.mp4`
  const sceneImgName = `test_${testNonce}_scene.jpg`
  const mockTailName = `test_${testNonce}_tail_lighting.jpg`
  const hasSystemFfmpeg = (await checkFfmpegSuite()).ffmpeg
  const seg1VideoAbs = path.join(videosDir, seg1VideoName)
  const sceneImgAbs = path.join(uploadsDir, sceneImgName)
  const seg1VideoUrl = `/static/videos/${seg1VideoName}`
  const sceneImgUrl = `/static/uploads/${sceneImgName}`
  const mockTailJpgUrl = `/static/videos/${mockTailName}`

  t.after(async () => {
    await fs.rm(seg1VideoAbs, { force: true }).catch(() => {})
    await fs.rm(sceneImgAbs, { force: true }).catch(() => {})
    await fs.rm(path.join(videosDir, mockTailName), { force: true }).catch(() => {})
  })

  if (hasSystemFfmpeg) {
    execFileSync(ffmpegPath, [
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=0xb8d4e8:s=160x90:r=12:d=1.5',
      '-f', 'lavfi', '-i', 'color=0x040404:s=160x90:r=12:d=0.5',
      '-filter_complex', '[0:v]drawgrid=w=16:h=16:t=2:c=0x224466[v0];[v0][1:v]concat=n=2:v=1:a=0[outv]',
      '-map', '[outv]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', seg1VideoAbs,
    ])
    execFileSync(ffmpegPath, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x446688:s=64x64:d=0.1', '-frames:v', '1', sceneImgAbs])
  } else {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    await fs.writeFile(seg1VideoAbs, Buffer.from('mock-mp4'))
    await fs.writeFile(sceneImgAbs, tinyJpeg)
    await fs.writeFile(path.join(videosDir, mockTailName), tinyJpeg)
  }

  const nowIso = new Date().toISOString()
  assert.equal(db.$client.name, process.env.SQLITE_PATH)
  db.insert(schema.aiServiceConfigs).values({
    id: 1,
    serviceType: 'video',
    provider: 'aicost',
    name: 'Test Video',
    baseUrl: 'https://api.example.test',
    apiKey: 'sk-test',
    model: JSON.stringify(['seedance2.5-ae-480p']),
    isDefault: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  }).run()

  const { id } = await store.create('同场景排队抽卡测试')
  const episodeId = await store.mutate(id, (record) => {
    record.project.assets = [
      { id: 'sc-dungeon', name: '地牢牢房_室内_夜', kind: 'scene', image: sceneImgUrl },
      { id: 'sc-bedroom', name: '地面卧房_室内_日', kind: 'scene', image: sceneImgUrl },
    ]
    const ep = record.project.episodes[0]
    ep.confirmed = true
    ep.confirmedScript = '**场景**：地牢牢房_室内_夜\n**场景**：地面卧房_室内_日'
    const mkCard = (cid: string, sceneName: string, title: string) => ({
      id: cid,
      title,
      scene: sceneName,
      prompt: `场景：@${sceneName}\n[镜头1] 0.0–4.0s｜4.0s｜${title}\n【复合运镜】：@${sceneName} 内景。`,
      preservePromptFormat: true,
      assetIds: [sceneName === '地牢牢房_室内_夜' ? 'sc-dungeon' : 'sc-bedroom'],
      duration: 4,
      shots: [],
      version: 1,
      status: 'draft',
    })
    ep.cards = [
      mkCard('seg-1', '地牢牢房_室内_夜', '地牢第一段'),
      mkCard('seg-2', '地牢牢房_室内_夜', '地牢第二段'),
      mkCard('seg-3', '地牢牢房_室内_夜', '地牢第三段'),
      mkCard('seg-4', '地面卧房_室内_日', '卧房独立段'),
    ]
    return { result: ep.id, documentChanged: true }
  })

  // Quick check of DramaSkills lightweight SQL & /revisions endpoint on the same store!
  const skillsApp = new Hono()
  skillsApp.route('/drama-skills', createDramaSkillsRoutes(store, { dataRoot: root }))
  const overviewRes = await skillsApp.request('/drama-skills')
  assert.equal(overviewRes.status, 200)
  const overviewData = ((await overviewRes.json()) as { data: { projects: Array<{ id: string; title: string }> } }).data
  assert.ok(overviewData.projects.some(p => p.id === id && p.title === '同场景排队抽卡测试'))
  const revRes = await skillsApp.request('/drama-skills/revisions')
  assert.equal(revRes.status, 200)
  const revData = ((await revRes.json()) as { data: { revisions: Record<string, string> } }).data
  assert.ok(Object.keys(revData.revisions).length >= 5)

  const launchedInputs: ScriptVideoGenerationInput[] = []
  const taskByCard = new Map<string, number>()
  const taskStates = new Map<number, { status: 'processing' | 'completed' | 'failed'; videoUrl?: string; error?: string }>()
  let nextTaskId = 500
  const unused = () => { throw new Error('unexpected call') }

  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused,
    generateScriptVideoCards: unused,
    reviseScriptVideoCard: unused,
    recoverVideoTask: unused,
    assertScriptVideoFormal() {},
    startScriptVideoGeneration: async (input) => {
      const tid = ++nextTaskId
      launchedInputs.push(input)
      taskByCard.set(input.card.id, tid)
      taskStates.set(tid, { status: 'processing' })
      return { taskId: tid, status: 'processing', lightingRanges: input.lightingRanges?.slice() }
    },
    getScriptVideoGeneration: async (tid) => {
      const st = taskStates.get(tid) || { status: 'processing' as const }
      return { taskId: tid, ...st } as any
    },
    ...(!hasSystemFfmpeg && {
      selectTailTimestamp: async () => ({ seconds: 1.25, imageUrl: mockTailJpgUrl }),
      extractReferenceFrame: async () => mockTailJpgUrl,
    }),
  })

  const headers = { 'Content-Type': 'application/json', 'X-Script-Video-Session': randomUUID() }
  const epRoute = `/projects/${id}/episodes/${episodeId}`

  // 1) Submit all 4 segments in one batch: seg-1 (地牢) and seg-4 (卧房) MUST start in parallel; seg-2 and seg-3 MUST wait!
  const batchRes = await app.request(`${epRoute}/video-batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId: 'req-batch-1',
      configId: 1,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      promptMode: 'inline',
      items: [
        { cardId: 'seg-1', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-2', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-3', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'seg-4', expectedCardVersion: 1, resolution: '480p' },
      ],
    }),
  })
  assert.equal(batchRes.status, 201, await batchRes.clone().text())
  const batchJson = ((await batchRes.json()) as { data: { startedCount: number; queuedCount: number; startedCardIds: string[]; queuedCardIds: string[] } }).data
  assert.deepEqual(batchJson.startedCardIds, ['seg-1', 'seg-4'])
  assert.deepEqual(batchJson.queuedCardIds, ['seg-2', 'seg-3'])
  assert.deepEqual(launchedInputs.map(i => i.card.id), ['seg-1', 'seg-4'])
  assert.equal(launchedInputs.find(i => i.card.id === 'seg-1')?.sameSceneTailBlocking, true, 'seg-1 has same-scene follower seg-2')
  assert.equal(launchedInputs.find(i => i.card.id === 'seg-4')?.sameSceneTailBlocking, false, 'seg-4 is isolated scene')

  // 2) Complete seg-1 with the real fade-to-black video -> polling seg-1's task must skip the 0.5s black tail (< 1.5s),
  //    extract a real JPEG frame, write frame-auto-blocking onto seg-2, and automatically launch seg-2 (while seg-3 still waits)!
  const seg1TaskId = taskByCard.get('seg-1')!
  taskStates.set(seg1TaskId, { status: 'completed', videoUrl: seg1VideoUrl })
  const poll1 = await app.request(`/projects/${id}/video/${seg1TaskId}`)
  assert.equal(poll1.status, 200)

  assert.deepEqual(launchedInputs.map(i => i.card.id), ['seg-1', 'seg-4', 'seg-2'])
  const seg2Launch = launchedInputs[2]!
  const autoFrame = seg2Launch.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]
  assert.ok(autoFrame, 'seg-2 must receive auto-blocking reference frame from seg-1')
  assert.equal(autoFrame.sourceCardId, 'seg-1')
  assert.ok(autoFrame.seconds < 1.5 && autoFrame.seconds >= 0.6, `expected non-black timestamp before 1.5s black fade, got ${autoFrame.seconds}s`)
  const blockingRange = seg2Launch.lightingRanges?.find(r => r.frameId === AUTO_BLOCKING_FRAME_ID)
  assert.ok(blockingRange?.imageUrl?.endsWith('_lighting.jpg'), 'extracted non-black tail JPEG must be attached')

  // Verify buildScriptVideoDelivery injects the @图片2 spatial blocking reference instruction!
  const seg2Delivery = buildScriptVideoDelivery(seg2Launch.card, seg2Launch.assets, {
    promptMode: 'inline',
    lightingRanges: seg2Launch.lightingRanges,
  })
  assert.equal(seg2Delivery.lightingImages.length, 1)
  assert.match(seg2Delivery.prompt, /@图片2 为上一段同场景收尾实拍全景站位参考图/u)

  // 3) Simulate seg-2 failing -> seg-3 must immediately halt with PREDECESSOR_FAILED (never wasting upstream credits!), while seg-4 completes!
  const seg2TaskId = taskByCard.get('seg-2')!
  const seg4TaskId = taskByCard.get('seg-4')!
  taskStates.set(seg2TaskId, { status: 'failed', error: '上游服务繁忙' })
  taskStates.set(seg4TaskId, { status: 'completed', videoUrl: seg1VideoUrl })
  await app.request(`/projects/${id}/video/${seg2TaskId}`)
  await app.request(`/projects/${id}/video/${seg4TaskId}`)

  assert.equal(taskByCard.has('seg-3'), false, 'seg-3 must not be sent upstream after seg-2 failed')
  const finalProject = await store.get(id)
  const finalEp = finalProject.episodes[0]!
  const seg3Task = finalEp.tasks.find((t: any) => t.cardId === 'seg-3')
  assert.equal(seg3Task?.status, 'failed')
  assert.equal(seg3Task?.code, 'PREDECESSOR_FAILED')
  assert.equal(finalEp.cards.find((c: any) => c.id === 'seg-4')?.status, 'ready')

  // 4) Enforce <= 30s hard duration ceiling even with 0.8–1.2s tail blocking, plus cross-episode live batch queueing!
  assert.match(SAME_SCENE_TAIL_BLOCKING_GUIDANCE, /严禁超过 30 秒/u)
  assert.equal(resolveScriptVideoCardDuration({ duration: 32, prompt: '[镜头1] 0.0–31.0s｜31.0s｜超时测试' }), 30)
  const over30Err = checkSameSceneTailPanoramicGate(
    ['[镜头6] 29.2–30.4s｜1.2s｜正面全景站位\n【复合运镜】：正面全景收尾。'],
    1,
    { rawSegs: ['场景：@地面卧房_室内_日', '场景：@地面卧房_室内_日'], segIdx: 0 },
  )
  assert.equal(over30Err.length, 1)
  assert.match(over30Err[0]!, /> 30\.0s hard cap/u)

  // Add Episode 2 & Episode 3 and submit Ep 2 + Ep 3 batches WHILE a new Ep 1 tail job (ep1-tail) is still running!
  const { ep2Id, ep3Id } = await store.mutate(id, (record) => {
    const mk = (cid: string, sceneName: string, title: string) => ({
      id: cid,
      title,
      scene: sceneName,
      prompt: `场景：@${sceneName}\n[镜头1] 0.0–4.0s｜4.0s｜${title}\n【复合运镜】：@${sceneName} 内景。`,
      preservePromptFormat: true,
      assetIds: [sceneName === '地牢牢房_室内_夜' ? 'sc-dungeon' : 'sc-bedroom'],
      duration: 4,
      shots: [],
      version: 1,
      status: 'draft',
    })
    // Reset ep1 to a fresh running finale card in 地面卧房_室内_日
    record.project.episodes[0]!.cards.push(mk('ep1-finale', '地面卧房_室内_日', '一集末尾卧房'))
    record.project.episodes.push(
      {
        id: 'ep-2',
        number: 2,
        title: '第二集',
        script: '**场景**：地面卧房_室内_日',
        confirmedScript: '**场景**：地面卧房_室内_日\n**场景**：地牢牢房_室内_夜',
        confirmed: true,
        cards: [
          mk('ep2-seg1', '地面卧房_室内_日', '二集开场跨集同场景卧房'),
          mk('ep2-seg2', '地牢牢房_室内_夜', '二集独立新场景地牢'),
        ],
        tasks: [],
      } as any,
      {
        id: 'ep-3',
        number: 3,
        title: '第三集',
        script: '**场景**：地牢牢房_室内_夜',
        confirmedScript: '**场景**：地牢牢房_室内_夜',
        confirmed: true,
        cards: [
          mk('ep3-seg1', '地牢牢房_室内_夜', '三集开场跨集同场景地牢'),
        ],
        tasks: [],
      } as any,
    )
    return { result: { ep2Id: 'ep-2', ep3Id: 'ep-3' }, documentChanged: true }
  })

  // Submit Ep 1 finale, Ep 2 (2 segs), and Ep 3 (1 seg) back-to-back before ANY of them finishes:
  const rEp1 = await app.request(`${epRoute}/video-batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      configId: 1,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      items: [{ cardId: 'ep1-finale', expectedCardVersion: 1, resolution: '480p' }],
    }),
  })
  assert.equal(rEp1.status, 201)

  const rEp2 = await app.request(`/projects/${id}/episodes/${ep2Id}/video-batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      configId: 1,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      items: [
        { cardId: 'ep2-seg1', expectedCardVersion: 1, resolution: '480p' },
        { cardId: 'ep2-seg2', expectedCardVersion: 1, resolution: '480p' },
      ],
    }),
  })
  assert.equal(rEp2.status, 201)
  const ep2Batch = ((await rEp2.json()) as { data: { startedCardIds: string[]; queuedCardIds: string[] } }).data
  assert.deepEqual(ep2Batch.startedCardIds, ['ep2-seg2'], 'different scene in Ep 2 starts immediately in parallel!')
  assert.deepEqual(ep2Batch.queuedCardIds, ['ep2-seg1'], 'same-scene Ep 2 opening card waits for running Ep 1 finale!')

  const rEp3 = await app.request(`/projects/${id}/episodes/${ep3Id}/video-batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      configId: 1,
      model: 'seedance2.5-ae-480p',
      aspectRatio: '16:9',
      items: [{ cardId: 'ep3-seg1', expectedCardVersion: 1, resolution: '480p' }],
    }),
  })
  assert.equal(rEp3.status, 201)
  const ep3Batch = ((await rEp3.json()) as { data: { startedCardIds: string[]; queuedCardIds: string[] } }).data
  assert.deepEqual(ep3Batch.queuedCardIds, ['ep3-seg1'], 'same-scene Ep 3 opening card waits for running Ep 2 finale!')

  // Now complete Ep 1 finale -> Ep 2 seg 1 must automatically extract Ep 1 finale tail frame (with sourceEpisodeId) and launch!
  const ep1FinaleTid = taskByCard.get('ep1-finale')!
  taskStates.set(ep1FinaleTid, { status: 'completed', videoUrl: seg1VideoUrl })
  await app.request(`/projects/${id}/video/${ep1FinaleTid}`)

  const ep2Seg1Launch = launchedInputs.find(i => i.card.id === 'ep2-seg1')
  assert.ok(ep2Seg1Launch, 'ep2-seg1 must launch automatically once ep1-finale settles')
  assert.equal(ep2Seg1Launch.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]?.sourceEpisodeId, episodeId)
  assert.equal(ep2Seg1Launch.card.referenceFrameSettings?.frames?.[AUTO_BLOCKING_FRAME_ID]?.sourceCardId, 'ep1-finale')
})
