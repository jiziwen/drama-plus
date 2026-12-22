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
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import {
  assertPackPassesAllGatesBeforePush,
  validateStage3StoryboardsGate,
} from '../../.agents/skills/drama-plus-bridge/scripts/lib/pack-gates.js'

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

  const suites = await listDramaSkillSuites(DEFAULT_REPO_ROOT)
  const femaleSuite = suites.find(s => s.id === 'female-full')
  assert.ok(femaleSuite, 'female-full suite must be registered')
  assert.equal(femaleSuite.novelSkillId, 'female-novel-to-script')
  assert.equal(femaleSuite.assetsSkillId, 'drama-asset-pack')
  assert.equal(femaleSuite.storyboardSkillId, 'female-storyboard-pack')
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

    // 4. Web UI rule update + export .zip + minimum-1-skill delete guard
    const ruleRes = await app.request(`/drama-skills/storyboard/${uploaded.id}/rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: [{ text: '段缝必须拉开一级景别硬切', enabled: true, fromChat: false }] }),
    })
    assert.equal(ruleRes.status, 200)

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
})
