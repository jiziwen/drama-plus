import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { createScriptVideoRoutes } from '../src/routes/script-video.js'
import {
  extractScriptVideoAssets,
  formatCustomAssetExtractionPrompt,
  type ScriptVideoAssetExtractionCheckpoint,
} from '../src/services/script-video-asset-extraction.js'
import { toCustomAssetExtractionMode } from '../src/services/script-video-asset-extraction-mode.js'

const SAMPLE_SCRIPT = [
  '【场次 1-1｜旧书肆·夜】',
  '场景：旧书肆',
  '人物：沈舟',
  '雨夜，沈舟推门走进旧书肆，随手将青铜罗盘放在木桌上。',
  '沈舟：「这罗盘指针终于动了。」',
].join('\n')

const CUSTOM_TEMPLATE = {
  id: 'aet-custom-1',
  name: '国漫全身定妆照版',
  content: '【专属提取规则】人物统一生成单人全身定妆照提示词，禁止三视图；场景输出单机位电影氛围空镜提示词。',
}

test('extractScriptVideoAssets uses custom template instructions and skips built-in layout wrappers', async () => {
  const customSeen: string[] = []
  const customItems = await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-1', title: '第1集', episodeNumber: 1, script: SAMPLE_SCRIPT }],
      existingAssets: [],
      style: '国漫厚涂',
      customTemplate: CUSTOM_TEMPLATE,
    },
    async ({ instructions }) => {
      customSeen.push(instructions)
      return JSON.stringify({
        reused: [],
        assets: [
          {
            kind: 'character',
            name: '沈舟',
            assetIdentity: '沈舟',
            imagePrompt: '国漫厚涂单人全身定妆照，青衫少年沈舟，雨夜灯火暖光。',
            voice: { character: '沈舟', design: { tag: '清朗沉稳青年男声（22岁左右）' } },
            occurrences: [{ label: '沈舟', quote: '沈舟推门走进旧书肆' }],
          },
          {
            kind: 'scene',
            name: '旧书肆-夜',
            assetIdentity: '旧书肆｜夜间',
            imagePrompt: '国漫厚涂单机位雨夜旧书肆空镜，木架书卷与昏黄油灯。',
            occurrences: [{ label: '旧书肆', quote: '沈舟推门走进旧书肆' }],
          },
          {
            kind: 'prop',
            name: '青铜罗盘',
            assetIdentity: '青铜罗盘',
            imagePrompt: '国漫厚涂青铜罗盘特写，铜绿包浆与细密八卦刻度。',
            occurrences: [{ label: '青铜罗盘', quote: '随手将青铜罗盘放在木桌上' }],
          },
        ],
        incomplete: false,
      })
    },
  )

  assert.equal(customSeen.length, 1)
  assert.equal(customSeen[0], formatCustomAssetExtractionPrompt(CUSTOM_TEMPLATE))
  assert.ok(customSeen[0]!.includes(`【自定义资产提取模板：${CUSTOM_TEMPLATE.name}】`))
  assert.ok(customSeen[0]!.includes(CUSTOM_TEMPLATE.content))
  assert.ok(!customSeen[0]!.includes('【资产提取.md】'), '自定义模板模式不应混入内置资产提取.md')

  const character = customItems.find(item => item.kind === 'character')
  const scene = customItems.find(item => item.kind === 'scene')
  const prop = customItems.find(item => item.kind === 'prop')
  assert.equal(character?.imagePrompt, '国漫厚涂单人全身定妆照，青衫少年沈舟，雨夜灯火暖光。')
  assert.ok(!character?.imagePrompt.includes('角色设定参考图（正脸特写＋服装三视图＋细节特写）'))
  assert.equal(scene?.imagePrompt, '国漫厚涂单机位雨夜旧书肆空镜，木架书卷与昏黄油灯。')
  assert.ok(!scene?.imagePrompt.includes('[5.三宫格多机位排版]'))
  assert.ok(!scene?.imagePrompt.includes('[5.四宫格多机位排版]'))
  assert.equal(prop?.imagePrompt, '国漫厚涂青铜罗盘特写，铜绿包浆与细密八卦刻度。')
  assert.ok(!prop?.imagePrompt.includes('道具单体参考图'))
  assert.equal(character?.voiceProfile?.design?.tag, '清朗沉稳青年男声（22岁左右）')

  // Builtin mode keeps built-in skill & fixed layout wrappers unchanged
  const builtinSeen: string[] = []
  const builtinItems = await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-1', title: '第1集', episodeNumber: 1, script: SAMPLE_SCRIPT }],
      existingAssets: [],
      style: '国漫厚涂',
    },
    async ({ instructions }) => {
      builtinSeen.push(instructions)
      return JSON.stringify({
        reused: [],
        assets: [
          {
            kind: 'character',
            name: '沈舟',
            assetIdentity: '沈舟',
            imagePrompt: '青衫少年沈舟，眉目清朗。',
            voice: { character: '沈舟', design: { tag: '清朗沉稳青年男声（22岁左右）' } },
          },
        ],
        incomplete: false,
      })
    },
  )
  assert.ok(builtinSeen[0]!.includes('【资产提取.md】'))
  assert.ok(builtinItems[0]!.imagePrompt.includes('角色设定参考图（正脸特写＋服装三视图＋细节特写）'))
})

test('extractScriptVideoAssets binds checkpoint fingerprint to customTemplate content', async () => {
  let savedCheckpoint: ScriptVideoAssetExtractionCheckpoint | undefined
  await extractScriptVideoAssets(
    {
      sources: [{ episodeId: 'ep-1', title: '第1集', episodeNumber: 1, script: SAMPLE_SCRIPT }],
      existingAssets: [],
      customTemplate: CUSTOM_TEMPLATE,
      onCheckpoint: checkpoint => {
        if (!savedCheckpoint && checkpoint.pending.length > 0) savedCheckpoint = checkpoint
      },
    },
    async () => JSON.stringify({ reused: [], assets: [], incomplete: false }),
  )
  assert.ok(savedCheckpoint)

  await assert.rejects(
    extractScriptVideoAssets(
      {
        sources: [{ episodeId: 'ep-1', title: '第1集', episodeNumber: 1, script: SAMPLE_SCRIPT }],
        existingAssets: [],
        customTemplate: { ...CUSTOM_TEMPLATE, content: '已修改的模板正文' },
        checkpoint: savedCheckpoint,
      },
      async () => JSON.stringify({ reused: [], assets: [], incomplete: false }),
    ),
    /资产提取进度与原任务不一致/u,
  )
})

test('asset extraction template CRUD routes and forwarding in single, batch, and storyboard auto-extraction', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-asset-ext-templates-'))
  try {
    const store = new ScriptVideoStore(dir)
    const capturedCustomTemplates: Array<{ id: string; name: string; content: string } | undefined> = []
    const app = createScriptVideoRoutes(store, {
      extractScriptVideoAssets: async (input) => {
        capturedCustomTemplates.push(input.customTemplate)
        return []
      },
      generateScriptVideoCards: async () => ({
        cards: [{
          id: 'card-1',
          title: '第一段',
          duration: 6,
          prompt: '沈舟走进旧书肆。',
          summary: '沈舟进门。',
          shots: [],
          assetIds: [],
          status: 'draft',
          version: 1,
        }],
        skillReads: [],
      }),
    })

    // Initially empty
    const list0 = await app.request('/asset-extraction-templates')
    assert.equal(list0.status, 200)
    assert.deepEqual((await list0.json()).data.templates, [])

    // Create template
    const createRes = await app.request('/asset-extraction-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '动漫精简提取',
        description: '仅保留关键主配角和核心场景',
        content: '版本一：只提取核心角色单人立绘。',
      }),
    })
    assert.equal(createRes.status, 201)
    const created = (await createRes.json()).data.template
    assert.match(created.id, /^aet-/)
    assert.equal(created.name, '动漫精简提取')

    // Update template
    const updateRes = await app.request(`/asset-extraction-templates/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '版本二：输出电影级单视点场景与角色全身定妆照。' }),
    })
    assert.equal(updateRes.status, 200)
    assert.equal((await updateRes.json()).data.template.content, '版本二：输出电影级单视点场景与角色全身定妆照。')

    // Create project with assetExtractionMode configured in project.settings
    const project = await store.create('资产提取模板测试')
    const episodeId = project.episodes[0].id
    const customMode = toCustomAssetExtractionMode(created.id)
    await store.update(project.id, {
      ...project,
      settings: { assetExtractionMode: customMode },
      episodes: [{
        ...project.episodes[0],
        script: SAMPLE_SCRIPT,
        confirmed: true,
        confirmedScript: SAMPLE_SCRIPT,
      }],
    }, project.revision)

    // 1. Single-episode extract reads project.settings.assetExtractionMode
    const singleRes = await app.request(`/projects/${project.id}/assets/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sources: [{ episodeId, title: '第1集', script: SAMPLE_SCRIPT, episodeNumber: 1 }],
      }),
    })
    assert.equal(singleRes.status, 201)
    for (let i = 0; i < 40; i++) {
      const poll = await (await app.request(`/projects/${project.id}/assets/extract`)).json()
      if (poll.data?.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(capturedCustomTemplates.length, 1)
    assert.equal(capturedCustomTemplates[0]?.id, created.id)
    assert.equal(capturedCustomTemplates[0]?.content, '版本二：输出电影级单视点场景与角色全身定妆照。')

    // 2. Batch extract supports explicit builtin override & project setting
    const batchRes = await app.request(`/projects/${project.id}/assets/extract/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIds: [episodeId], force: true }),
    })
    assert.equal(batchRes.status, 201)
    for (let i = 0; i < 40; i++) {
      const poll = await (await app.request(`/projects/${project.id}/assets/extract/jobs`)).json()
      if (!poll.data?.jobs?.some((job: any) => job.status === 'running')) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(capturedCustomTemplates.length, 2)
    assert.equal(capturedCustomTemplates[1]?.id, created.id)

    const batchBuiltinRes = await app.request(`/projects/${project.id}/assets/extract/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIds: [episodeId], force: true, assetExtractionMode: 'builtin' }),
    })
    assert.equal(batchBuiltinRes.status, 201)
    for (let i = 0; i < 40; i++) {
      const poll = await (await app.request(`/projects/${project.id}/assets/extract/jobs`)).json()
      if (!poll.data?.jobs?.some((job: any) => job.status === 'running')) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(capturedCustomTemplates.length, 3)
    assert.equal(capturedCustomTemplates[2], undefined, '显式传入 builtin 时应回退内置模板')

    // 3. Invalid mode returns 400; missing template returns 404
    const badMode = await app.request(`/projects/${project.id}/assets/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetExtractionMode: 'invalid-mode' }),
    })
    assert.equal(badMode.status, 400)

    const missingTpl = await app.request(`/projects/${project.id}/assets/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetExtractionMode: toCustomAssetExtractionMode('aet-missing') }),
    })
    assert.equal(missingTpl.status, 404)
    assert.equal((await missingTpl.json()).errorCode, 'ASSET_EXTRACTION_TEMPLATE_NOT_FOUND')

    // 4. Storyboard auto-extraction when script changed also forwards project's custom assetExtractionMode
    const latest = await store.get(project.id)
    const updatedScript = SAMPLE_SCRIPT + '\n沈舟收起罗盘，快步离开。'
    await store.update(project.id, {
      ...latest,
      episodes: [{
        ...latest.episodes[0],
        script: updatedScript,
        confirmed: true,
        confirmedScript: updatedScript,
      }],
    }, latest.revision)
    const sbRes = await app.request(`/projects/${project.id}/episodes/${episodeId}/storyboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyboardMode: 'cultivation' }),
    })
    assert.equal(sbRes.status, 201)
    const sbJob = (await sbRes.json()).data
    for (let i = 0; i < 40; i++) {
      const poll = await (await app.request(`/projects/${project.id}/jobs/${sbJob.id}`)).json()
      if (poll.data?.status !== 'queued' && poll.data?.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(capturedCustomTemplates.length, 4)
    assert.equal(capturedCustomTemplates[3]?.id, created.id)

    // Delete template
    const delRes = await app.request(`/asset-extraction-templates/${created.id}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    const listAfter = await app.request('/asset-extraction-templates')
    assert.deepEqual((await listAfter.json()).data.templates, [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
