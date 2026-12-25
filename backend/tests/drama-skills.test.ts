import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Hono } from 'hono'
import { ZipFile } from 'yazl'
import { createDramaSkillsRoutes } from '../src/routes/drama-skills.js'
import { DEFAULT_REPO_ROOT, listDramaSkills } from '../src/services/drama-skill-catalog.js'
import { listDramaSkillSuites } from '../src/services/drama-skill-suites-novels.js'
import {
  adaptStylePrefixForAsset,
  mergeAdaptedStyleIntoAssetPrompt,
} from '../src/services/script-video-asset-style-filter.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import {
  assertPackPassesAllGatesBeforePush,
  validateStage3StoryboardsGate,
} from '../../.agents/skills/drama-plus-bridge/scripts/lib/pack-gates.js'
import { buildStage2AssetPack } from '../../.agents/skills/drama-plus-bridge/scripts/lib/packs.js'
import { compileAndBuildStandardThreeViewAssetPack } from '../../.agents/skills/02-assets/drama-asset-pack/scripts/compile_and_pack.mjs'

function buildTestZip(entries: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile()
    for (const [name, content] of Object.entries(entries)) {
      zip.addBuffer(Buffer.from(content, 'utf8'), name)
    }
    zip.end()
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

test('real workspace .agents/skills/01-script, 02-assets, 03-storyboard are all discovered cleanly', async () => {
  const skills = await listDramaSkills(DEFAULT_REPO_ROOT)
  const byStage = (st: string) => skills.filter(s => s.stage === st).map(s => s.id)
  assert.ok(byStage('novel').includes('novel-to-standard-script'))
  assert.ok(byStage('novel').includes('female-novel-to-script'))
  assert.ok(byStage('novel').includes('anwei-shiqi-drama'))
  assert.ok(byStage('novel').includes('xiaosuji-script'))
  assert.ok(byStage('novel').includes('korean-cinema-script'))
  assert.ok(byStage('assets').includes('drama-asset-pack'))
  assert.ok(byStage('assets').includes('xiaosuji-assets'))
  assert.ok(byStage('assets').includes('korean-cinema-assets'))
  assert.ok(byStage('storyboard').includes('fengzi-storyboard-pack'))
  assert.ok(byStage('storyboard').includes('female-storyboard-pack'))
  assert.ok(byStage('storyboard').includes('xiaosuji-aesthetic-asset-storyboard'))
  assert.ok(byStage('storyboard').includes('short-drama-director-custom'))
  assert.ok(byStage('storyboard').includes('laotang-seedance25-30s'))
  assert.ok(skills.every(s => s.builtin === true), 'all default repository skills must be marked builtin')

  const suites = await listDramaSkillSuites(DEFAULT_REPO_ROOT)
  const femaleSuite = suites.find(s => s.id === 'female-full')
  assert.ok(femaleSuite, 'female-full suite must be registered')
  assert.equal(femaleSuite.novelSkillId, 'female-novel-to-script')
  assert.equal(femaleSuite.assetsSkillId, 'drama-asset-pack')
  assert.equal(femaleSuite.storyboardSkillId, 'female-storyboard-pack')

  const laotangSuite = suites.find(s => s.id === 'laotang-female-full')
  assert.ok(laotangSuite, 'laotang-female-full suite must be registered')
  assert.equal(laotangSuite.builtin, true)
  assert.equal(laotangSuite.storyboardSkillId, 'laotang-seedance25-30s')
})

test('drama-skills routes support zip/blank/copy creation, Agy chat TUNING.md sync, undo, export, and 1-click local pack import', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-skills-test-'))
  const storeDir = path.join(tmpDir, 'store')
  const repoRoot = path.join(tmpDir, 'repo')
  const dataRoot = path.join(tmpDir, 'data')
  const store = new ScriptVideoStore(storeDir)

  try {
    const app = new Hono()
    app.route('/drama-skills', createDramaSkillsRoutes(store, { rootDir: repoRoot, dataRoot }))

    // 1. Blank skill creation initializes skills.json, SKILL.md, and TUNING.md
    const blankRes = await app.request('/drama-skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'blank', stage: 'novel', displayName: '悬疑快节奏剧本' }),
    })
    assert.equal(blankRes.status, 201)
    const blankPayload = (await blankRes.json()) as { data: { id: string; displayName: string; relDir: string } }
    assert.equal(blankPayload.data.displayName, '悬疑快节奏剧本')
    assert.match(blankPayload.data.relDir, /^\.agents\/skills\/01-script\//u)

    const skillsJsonRaw = await fs.readFile(path.join(repoRoot, '.agents', 'skills.json'), 'utf8')
    assert.match(skillsJsonRaw, /01-script/u)
    assert.match(skillsJsonRaw, /02-assets/u)
    assert.match(skillsJsonRaw, /03-storyboard/u)

    // 2. Upload external .zip skill (with nested root dir + references/) — verify SKILL.md is preserved byte-for-byte untouched!
    const pristineAuthorSkillMd = '---\nname: Noir Director\ndescription: 冷调悬疑实拍运镜与低压侧逆光\n---\n# 冷调悬疑实拍分镜\n正文规则一字不改...\n'
    const zipBuf = await buildTestZip({
      'external-director-pack/SKILL.md': pristineAuthorSkillMd,
      'external-director-pack/references/lighting.md': '# 低压侧逆光细则\n1:6 光比...',
    })
    const form = new FormData()
    form.set('stage', 'storyboard')
    form.set('file', new File([new Uint8Array(zipBuf)], 'noir-director.zip', { type: 'application/zip' }))

    const uploadRes = await app.request('/drama-skills/upload', { method: 'POST', body: form })
    assert.equal(uploadRes.status, 201)
    const uploaded = ((await uploadRes.json()) as { data: { id: string; displayName: string; files: string[] } }).data
    assert.equal(uploaded.displayName, '冷调悬疑实拍分镜')
    assert.ok(uploaded.files.includes('SKILL.md'))
    assert.ok(uploaded.files.includes('TUNING.md'))
    assert.ok(uploaded.files.includes('references/lighting.md'))

    const extractedSkillMd = await fs.readFile(
      path.join(repoRoot, '.agents', 'skills', '03-storyboard', uploaded.id, 'SKILL.md'),
      'utf8',
    )
    assert.equal(extractedSkillMd, pristineAuthorSkillMd, 'Imported SKILL.md must remain 100% untouched')

    // 3. Simulate Agy chat writing `[Agy 对话沉淀]` + `.backup.json` directly on disk, verify GET reflects it & Undo restores it
    const noirDir = path.join(repoRoot, '.agents', 'skills', '03-storyboard', uploaded.id)
    const prevTuning = await fs.readFile(path.join(noirDir, 'TUNING.md'), 'utf8')
    await fs.writeFile(
      path.join(noirDir, '.backup.json'),
      JSON.stringify({ savedAt: new Date().toISOString(), files: { 'TUNING.md': prevTuning } }),
      'utf8',
    )
    await fs.writeFile(
      path.join(noirDir, 'TUNING.md'),
      '# 实战调优规则\n\n- [x] [Agy 对话沉淀] 夜戏禁用死白顶光，统一使用暖侧光与冷轮廓光\n',
      'utf8',
    )

    const overview1 = ((await (await app.request('/drama-skills')).json()) as {
      data: { skills: Array<{ id: string; hasUndo: boolean; activeRuleCount: number; rules: Array<{ text: string; fromChat: boolean }> }> }
    }).data
    const syncedNoir = overview1.skills.find(s => s.id === uploaded.id)!
    assert.equal(syncedNoir.activeRuleCount, 1)
    assert.equal(syncedNoir.hasUndo, true)
    assert.equal(syncedNoir.rules[0]?.fromChat, true)
    assert.match(syncedNoir.rules[0]?.text || '', /禁用死白顶光/u)

    // Undo Agy's write via Web API
    const undoRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/undo`, { method: 'POST' })
    assert.equal(undoRes.status, 200)
    const undone = ((await undoRes.json()) as { data: { activeRuleCount: number; hasUndo: boolean } }).data
    assert.equal(undone.activeRuleCount, 0)
    assert.equal(undone.hasUndo, false)

    // 4. Web UI rule update + file history diff fields + reset-baseline + export .zip
    const ruleRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: [{ text: '段缝必须拉开一级景别硬切', enabled: true, fromChat: false }] }),
    })
    assert.equal(ruleRes.status, 200)

    const diffFileRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/file?path=TUNING.md`)
    assert.equal(diffFileRes.status, 200)
    const diffFilePayload = ((await diffFileRes.json()) as {
      data: { content: string; previousContent: string; baselineContent: string; hasRecentDiff: boolean; hasBaselineDiff: boolean }
    }).data
    assert.equal(diffFilePayload.hasRecentDiff, true)
    assert.equal(diffFilePayload.hasBaselineDiff, true)
    assert.match(diffFilePayload.content, /段缝必须拉开一级景别硬切/u)
    assert.doesNotMatch(diffFilePayload.previousContent, /段缝必须拉开一级景别硬切/u)

    const resetBaseRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/reset-baseline`, { method: 'POST' })
    assert.equal(resetBaseRes.status, 200)
    const resetItem = ((await resetBaseRes.json()) as { data: { hasUndo: boolean; hasBaselineDiff: boolean; activeRuleCount: number } }).data
    assert.equal(resetItem.hasUndo, false)
    assert.equal(resetItem.hasBaselineDiff, false)
    assert.equal(resetItem.activeRuleCount, 0)

    const expRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/export`)
    assert.equal(expRes.status, 200)
    assert.equal(expRes.headers.get('Content-Type'), 'application/zip')
    assert.ok((await expRes.arrayBuffer()).byteLength > 50)

    // Cannot delete the sole storyboard skill
    const blockedDel = await app.request(`/drama-skills/storyboard/${uploaded.id}`, { method: 'DELETE' })
    assert.equal(blockedDel.status, 400)

    // Copy storyboard skill, bind a suite to it, then deleting the copied skill succeeds and prunes its referencing suite
    const copyRes = await app.request('/drama-skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'copy', stage: 'storyboard', sourceId: uploaded.id, displayName: '冷调悬疑（副本）' }),
    })
    assert.equal(copyRes.status, 201)
    const copiedId = ((await copyRes.json()) as { data: { id: string } }).data.id
    const linkedSuiteRes = await app.request('/drama-skills/suites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '绑定副本的临时套',
        novelSkillId: blankPayload.data.id,
        assetsSkillId: 'drama-asset-pack',
        storyboardSkillId: copiedId,
      }),
    })
    assert.equal(linkedSuiteRes.status, 201)
    const linkedSuiteId = ((await linkedSuiteRes.json()) as { data: { id: string } }).data.id

    const okDel = await app.request(`/drama-skills/storyboard/${copiedId}`, { method: 'DELETE' })
    assert.equal(okDel.status, 200)
    const suitesAfterSkillDel = ((await (await app.request('/drama-skills')).json()) as {
      data: { suites: Array<{ id: string }> }
    }).data.suites
    assert.ok(!suitesAfterSkillDel.some(s => s.id === linkedSuiteId), 'Referencing suite should be pruned when skill is deleted')

    // Built-in skill IDs cannot be deleted even when multiple skills exist in the stage
    const builtinSkillDir = path.join(repoRoot, '.agents', 'skills', '01-script', 'novel-to-standard-script')
    await fs.mkdir(builtinSkillDir, { recursive: true })
    await fs.writeFile(path.join(builtinSkillDir, 'SKILL.md'), '# Builtin V6.4\n', 'utf8')
    const blockedBuiltinDel = await app.request('/drama-skills/novel/novel-to-standard-script', { method: 'DELETE' })
    assert.equal(blockedBuiltinDel.status, 400)

    // 5. Auto-detect local pack in data/agy-studio/ and 1-click import into project store
    const studioDramaDir = path.join(dataRoot, 'agy-studio', '测试暗卫剧')
    await fs.mkdir(studioDramaDir, { recursive: true })
    await fs.writeFile(
      path.join(studioDramaDir, '测试暗卫剧_01_剧本包.drama-pack.json'),
      JSON.stringify({
        schema: 'drama-pack-v1',
        project: { title: '测试暗卫剧' },
        assets: [],
        episodes: [{ number: 1, title: '第一集', script: '第1集：初见\n**场次**：1-01\n△安渔：“你好。”', segments: [] }],
      }),
      'utf8',
    )

    const overview2 = ((await (await app.request('/drama-skills')).json()) as {
      data: { localPacks: Array<{ relPath: string; dramaTitle: string; stageTag: string }> }
    }).data
    assert.equal(overview2.localPacks.length, 1)
    assert.equal(overview2.localPacks[0]?.dramaTitle, '测试暗卫剧')
    assert.equal(overview2.localPacks[0]?.stageTag, 'stage1')

    const importLocalRes = await app.request('/drama-skills/local-packs/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: overview2.localPacks[0]!.relPath }),
    })
    assert.equal(importLocalRes.status, 200)
    const importedData = ((await importLocalRes.json()) as {
      data: { projectTitle: string; createdNew: boolean; summary: { createdEpisodes: number } }
    }).data
    assert.equal(importedData.projectTitle, '测试暗卫剧')
    assert.equal(importedData.createdNew, true)
    assert.equal(importedData.summary.createdEpisodes, 1)

    // 6. Save & delete custom suite preset + upload & delete novel in fixed data/agy-studio/novels/
    const suiteRes = await app.request('/drama-skills/suites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '我的悬疑混搭套',
        novelSkillId: blankPayload.data.id,
        assetsSkillId: 'drama-asset-pack',
        storyboardSkillId: uploaded.id,
      }),
    })
    assert.equal(suiteRes.status, 201)
    const createdSuite = ((await suiteRes.json()) as { data: { id: string; name: string } }).data
    assert.equal(createdSuite.name, '我的悬疑混搭套')

    const novelForm = new FormData()
    novelForm.set('file', new File(['第一章 雨夜暗卫\n刀光一闪。'], '雨夜暗卫录.txt', { type: 'text/plain' }))
    const novelRes = await app.request('/drama-skills/novels', { method: 'POST', body: novelForm })
    assert.equal(novelRes.status, 201)
    const savedNovel = ((await novelRes.json()) as { data: { fileName: string; relPath: string; title: string; charCount: number } }).data
    assert.equal(savedNovel.title, '雨夜暗卫录')
    assert.equal(savedNovel.relPath, 'data/agy-studio/novels/雨夜暗卫录.txt')
    assert.ok(savedNovel.charCount > 5)

    const delNovelRes = await app.request(`/drama-skills/novels/${encodeURIComponent(savedNovel.fileName)}`, { method: 'DELETE' })
    assert.equal(delNovelRes.status, 200)
    const delSuiteRes = await app.request(`/drama-skills/suites/${createdSuite.id}`, { method: 'DELETE' })
    assert.equal(delSuiteRes.status, 200)
  } finally {
    await store.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('pack-gates hard-blocks malformed Stage 1/2/3 packs and unreplaced external Skill placeholders before push', () => {
  // 1. Stage 1: missing **场次**： or leaked _服装 in spoken dialogue is blocked
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: [],
      episodes: [{ number: 1, title: '测试集', script: '第1集：测试集\n随便写了一段没有场头的小说文字，超过四十个字但是格式完全不对无法被站内分场识别。', segments: [] }],
    }),
    /缺少标准「\*\*场次\*\*：」/u,
  )

  // 2. Stage 2: stray Latin diacritic typo in CJK asset name ("十七_黑衣_带血迹å") is blocked
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: [{ name: '十七_黑衣_带血迹å', kind: 'character', imagePrompt: '22岁古装暗卫青年男子，深炭黑粗麻交领右衽短打，干爽雾面自然哑光肤质。' }],
      episodes: [],
    }),
    /末尾疑似误触乱码字符/u,
  )

  // 3. Stage 3: unreplaced external Skill template placeholders (@CHR- / <node>) or non-whitelisted @Asset in prompt are blocked
  assert.throws(
    () => validateStage3StoryboardsGate(
      [{
        number: 1,
        title: '第一集',
        script: '',
        segments: [{
          title: '片段 1',
          duration: 15,
          prompt: '【核心人物】@CHR-十七（图1）在牢房里抬头看向窗外冷月光，铁链轻响，呼吸克制。',
        }],
      }],
      { whitelistNames: ['十七_黑衣_带血迹', '地牢牢房_室内_夜'] },
    ),
    /残留未转换的外部 Skill 模板标记/u,
  )

  assert.throws(
    () => validateStage3StoryboardsGate(
      [{
        number: 1,
        title: '第一集',
        script: '',
        segments: [{
          title: '片段 1',
          duration: 15,
          prompt: '画面中 @瞎编的未建档刺客 持刀冲入 @地牢牢房_室内_夜，烛火剧烈晃动。',
        }],
      }],
      { whitelistNames: ['十七_黑衣_带血迹', '地牢牢房_室内_夜'] },
    ),
    /未在项目资产白名单建档的 @提及/u,
  )

  // 4. Universal Stage 2 gate blocks extreme API-400 gore across all skills, without false-blocking external skill moonlit/compass terms
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: [{
        name: '反派刺客',
        kind: 'character',
        imagePrompt: '黑衣蒙面刺客全身照，伤口血肉模糊皮肉翻卷，手持短刃。',
      }],
      episodes: [],
    }),
    /API-400 高危血腥违禁词/u,
  )
})

test('generic pack-stage2 passes external Skill prompts (Korean gray 8-grid / Xiaosuji G5 cold moonlight) 100% untouched, while drama-asset-pack owns its 0.618 compiler & gates', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stage2-decouple-test-'))
  try {
    // A. External Skill pure pass-through: neutral-gray 8-grid + G5 cold moonlight + compass term "南侧" pass verbatim with ZERO code prompt injection
    const koreanEightGridPrompt = '【角色形象参考图 · 八格拼版】中性灰渐变底，左58%带头正/侧/背全身 + 右42%五格细节特写，韩系院线写实定妆质感，无任何白底三视图壳。'
    const xiaosujiNightPrompt = '【场景参考图 · 小苏记五色HEX色卡 #1B263B】G5 深夜单灯 × 冷白月光，书桌南侧摆放旧台灯，雨夜清冷唯美氛围。'
    const rawExternalPath = path.join(tmpDir, 'external-assets.json')
    await fs.writeFile(
      rawExternalPath,
      JSON.stringify({
        assets: [
          { name: '姜书意_风衣', kind: 'character', episodeNumbers: [1], imagePrompt: koreanEightGridPrompt, voiceTag: '清冷知性青年女声（26岁左右）' },
          { name: '顶楼书房_夜', kind: 'scene', episodeNumbers: [1], imagePrompt: xiaosujiNightPrompt },
        ],
      }),
      'utf8',
    )

    const passthroughRes = buildStage2AssetPack({
      workDir: tmpDir,
      dramaName: '外部流派兼容测试剧',
      styleQuery: 'photoreal-live',
      assetsInputPath: rawExternalPath,
    })
    const passthroughPack = JSON.parse(await fs.readFile(passthroughRes.packPath, 'utf8')) as {
      assets: Array<{ name: string; imagePrompt: string }>
    }
    assert.equal(
      passthroughPack.assets[0]?.imagePrompt,
      koreanEightGridPrompt,
      'Generic pack-stage2 must NOT inject 0.618 white-BG 3-view wrapper or global style.prefix onto external skills',
    )
    assert.equal(
      passthroughPack.assets[1]?.imagePrompt,
      xiaosujiNightPrompt,
      'Generic pack-stage2 must NOT false-reject external skill G5 cold moonlight or compass terms',
    )

    // B. In-house `drama-asset-pack` compiler: enforces its own compass/night gates AND wraps 0.618 3-view + smart-filtered style
    const badStdPath = path.join(tmpDir, 'bad-std.json')
    await fs.writeFile(
      badStdPath,
      JSON.stringify({
        assets: [{ name: '牢房_室内_夜', kind: 'scene', visualDescription: '[1.空间档案]类型：室内；东墙挂铁链，银白月光均匀洒满地面。' }],
      }),
      'utf8',
    )
    assert.throws(
      () => compileAndBuildStandardThreeViewAssetPack({
        workDir: tmpDir,
        dramaName: '标准三视图剧',
        styleQuery: 'photoreal-live',
        assetsInputPath: badStdPath,
      }),
      /标准 0\.618 三视图流派门禁拦截/u,
    )

    const goodStdPath = path.join(tmpDir, 'good-std.json')
    await fs.writeFile(
      goodStdPath,
      JSON.stringify({
        assets: [{
          name: '十七_黑衣',
          kind: 'character',
          episodeNumbers: [1],
          visualDescription: '22岁清瘦古装暗卫青年男子，炭黑粗麻交领右衽短打（观者视角左襟压右襟呈y字形），双手自然空置。',
        }],
      }),
      'utf8',
    )
    const stdRes = compileAndBuildStandardThreeViewAssetPack({
      workDir: tmpDir,
      dramaName: '标准三视图剧',
      styleQuery: 'photoreal-live',
      assetsInputPath: goodStdPath,
    })
    const stdPack = JSON.parse(await fs.readFile(stdRes.packPath, 'utf8')) as {
      assets: Array<{ name: string; imagePrompt: string }>
    }
    assert.match(stdPack.assets[0]?.imagePrompt || '', /角色设定参考图（正脸特写＋服装三视图＋细节特写）/u)
    assert.match(stdPack.assets[0]?.imagePrompt || '', /真人实拍摄影质感/u)
    assert.doesNotMatch(stdPack.assets[0]?.imagePrompt || '', /白平衡|漫反射散射光/u)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('adaptStylePrefixForAsset strips 4200K/5500K/white-balance/daylight and portrait skin tokens by asset kind & night time', () => {
  const mixedStyle = '8K 东方古装真人实拍摄影质感，全画幅电影定焦实景拍摄，白平衡 4200K，5500K 正午清澈浅暖白日光，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部黑位扎实，白平衡中性微暖，f/1.4 大光圈，超浅景深，保留人物与服化道固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥略毛躁自然黑发与真实微表情，粗麻斜纹织物、哑光皮毛与做旧哑光黄铜器物质感朴实厚重，未修图古装剧组单反定妆照与实拍纪实电影氛围。'

  // 1. Night scene: keeps 8K & camera medium & material texture, removes 4200K/5500K/WB/daylight/scatter-light/shallow-DOF AND human skin/pores/hair/portrait
  const nightScenePrompt = mergeAdaptedStyleIntoAssetPrompt(mixedStyle, {
    kind: 'scene',
    name: '地牢最里间牢房_室内_夜',
    description: '[1.空间档案]类型：室内；古代地下密闭青砖牢房，深夜。\n[4.光影与色彩]深夜地下极低照度深靛蓝昏暗色调。',
  })
  assert.match(nightScenePrompt, /\[0\.画风与光影\] 8K 东方古装真人实拍摄影质感/u)
  assert.match(nightScenePrompt, /保留建筑与环境器物固有色/u)
  assert.doesNotMatch(nightScenePrompt, /4200K|5500K|白平衡|正午|漫反射散射光|曝光均匀|超浅景深|f\/1\.4/iu)
  assert.doesNotMatch(nightScenePrompt, /人物皮肤|细微毛孔|自然黑发|微表情|单反定妆照/u)

  // 2. Character 3-view: keeps 8K & matte skin/hair/fabric texture, strips 4200K/5500K/WB/daylight/f1.4 shallow bokeh
  const charStyle = adaptStylePrefixForAsset(mixedStyle, {
    kind: 'character',
    name: '十七_黑衣_带血迹',
  })
  assert.match(charStyle, /8K 东方古装真人实拍摄影质感/u)
  assert.match(charStyle, /人物皮肤覆薄层哑光定妆散粉感/u)
  assert.match(charStyle, /保留人物与服化道固有色/u)
  assert.doesNotMatch(charStyle, /4200K|5500K|白平衡|正午|漫反射散射光|曝光均匀|超浅景深|f\/1\.4/iu)

  // 3. Prop white-BG isolated item: keeps medium & aged brass/material texture, strips skin/hair AND environment/daylight/Kelvin
  const propStyle = adaptStylePrefixForAsset(mixedStyle, {
    kind: 'prop',
    name: '安渔的铜钥匙',
  })
  assert.match(propStyle, /8K 东方古装真人实拍摄影质感/u)
  assert.match(propStyle, /保留器物固有色/u)
  assert.match(propStyle, /做旧哑光黄铜器物质感朴实厚重/u)
  assert.doesNotMatch(propStyle, /4200K|5500K|白平衡|人物皮肤|细微毛孔|自然黑发|暗部黑位扎实|实拍纪实电影氛围/iu)
})
