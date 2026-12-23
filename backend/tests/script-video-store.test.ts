import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { tmpdir } from 'node:os'
import type { ScriptVideoGenerationStatus } from '../src/services/script-video-generation'

const isolatedDbDir = mkdtempSync(join(tmpdir(), 'script-video-store-db-'))
process.env.SQLITE_PATH = join(isolatedDbDir, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = isolatedDbDir
process.env.STORAGE_PATH = join(isolatedDbDir, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
const { OUTLINE_DURATION_POLICY, normalizeStoredScriptVideoCard, refreshScriptVideoAssetPlan, ScriptVideoStore, ScriptVideoStoreError } = await import('../src/services/script-video-store.js')
const { getScriptVideoStylePreset, scriptVideoPromptStylePrefix, SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT } = await import('../src/services/script-video-style.js')
const { getCurrentScriptVideoStylePreset } = await import('../src/services/script-video-style-source.js')
const { diffScriptVideoChanges } = await import('../src/services/script-video-sync.js')
const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
const { buildNextEpisodeTailBlockingHint } = await import('../src/services/script-video-tail-blocking.js')
const { resolveScriptVideoResolution, scriptVideoModelResolutions } = await import('../src/services/script-video-resolution.js')
type ScriptVideoStore = InstanceType<typeof ScriptVideoStore>
after(async () => {
  const [{ db }, { scriptVideoStore }] = await Promise.all([
    import('../src/db/index.js'),
    import('../src/routes/script-video.js'),
  ])
  await scriptVideoStore.close()
  db.$client.close()
  rmSync(isolatedDbDir, { recursive: true, force: true })
})

const STYLE = { id: 'custom' as const, name: '夜色写实', prefix: '  冷色原文\r\n\r\n声音规则  \r\n' }
const STYLE_TWO = { id: 'custom' as const, name: '暖色质感', prefix: '暖色原文\n\n灯光规则\n' }

async function fixture(run: (store: ScriptVideoStore, directory: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'script-video-store-'))
  const store = new ScriptVideoStore(dir)
  try { await run(store, dir) } finally { await store.close(); rmSync(dir, { recursive: true, force: true }) }
}

test('new episodes default to 480P and preserve the resolution explicitly saved on other episodes', async () => fixture(async store => {
  const project = await store.create('分辨率')
  assert.equal(project.episodes[0].resolution, '480P')
  await store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [
      { target: 'episode', id: project.episodeId, fields: { resolution: '720P' } },
      { target: 'episode', id: 'new', value: { id: 'new' } },
      { target: 'episode', id: 'explicit', value: { id: 'explicit', resolution: '1080P' } },
    ],
  })
  assert.deepEqual((await store.get(project.id)).episodes.map(episode => episode.resolution), ['720P', '480P', '1080P'])
}))

test('项目默认分辨率与片段覆盖分别保存并可恢复旧分集默认', async () => fixture(async store => {
  const project = await store.create('分辨率设置')
  const episode = project.episodes[0]
  const card = { duration: 5, title: '分镜', summary: '', assetIds: [], shots: [], prompt: '', status: 'draft' }
  episode.cards = [{ ...card, id: 'first' }, { ...card, id: 'second' }]
  episode.resolution = '720P'
  await store.update(project.id, project, project.revision)
  await store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [
      { target: 'project', fields: { 'settings.defaultVideoResolution': '1080p' } },
      { target: 'episode', id: 'new', value: { id: 'new' } },
    ],
  })
  const base = await store.get(project.id)
  assert.equal(base.settings?.defaultVideoResolution, '1080P')
  assert.deepEqual(base.episodes.map(item => item.resolution), ['720P', '480P'])
  assert.equal((await store.summary(project.id)).settings?.defaultVideoResolution, '1080P')

  for (const [id, resolution] of [['first', '480p'], ['second', '720p']]) {
    const local = structuredClone(base)
    local.episodes[0].videoResolutions = { [id]: resolution }
    const changes = diffScriptVideoChanges(base, local)
    assert.deepEqual(changes[0].fields, { [`videoResolutions.${id}`]: resolution })
    await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1, changes })
  }
  const saved = await store.get(project.id)
  assert.deepEqual(saved.episodes[0].videoResolutions, { first: '480P', second: '720P' })
  assert.equal(saved.episodes[1].videoResolutions, undefined)
  const restored = structuredClone(saved)
  delete restored.settings!.defaultVideoResolution
  delete restored.episodes[0].videoResolutions.first
  await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1, changes: diffScriptVideoChanges(saved, restored) })
  const result = await store.get(project.id)
  assert.equal(result.settings?.defaultVideoResolution, undefined)
  assert.deepEqual(result.episodes[0].videoResolutions, { second: '720P' })
  assert.equal(result.episodes[0].resolution, '720P')
}))

test('有效分辨率优先使用支持的片段覆盖、项目默认、旧分集值或模型可用档位', () => {
  const supported = scriptVideoModelResolutions('volcengine', 'doubao-seedance-2-5-260628')
  assert.equal(resolveScriptVideoResolution({ override: ' 720p ', projectDefault: '4K', legacy: '480P', supported }), '720P')
  assert.equal(resolveScriptVideoResolution({ override: '1440P', projectDefault: '4k', legacy: '720P', supported }), '4K')
  assert.equal(resolveScriptVideoResolution({ projectDefault: '1440P', legacy: '720p', supported }), '480P')
  assert.equal(resolveScriptVideoResolution({ legacy: '720p', supported }), '720P')
  const mini = scriptVideoModelResolutions(undefined, 'jimeng-seedance-2.0-mini')
  assert.deepEqual(mini, ['720P'])
  assert.equal(resolveScriptVideoResolution({ projectDefault: '4K', supported: mini }), '720P')
  assert.deepEqual(scriptVideoModelResolutions(null, null), ['480P', '720P', '1080P'])
  assert.deepEqual(scriptVideoModelResolutions(null, 'doubao-seedance-2-5-flash-261115'), ['480P', '720P'])
  assert.deepEqual(scriptVideoModelResolutions(undefined, 'star-video2.5-draft'), ['480P'])
})

test('视频生成缺省分辨率读取项目与片段设置并兼容显式请求', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const project = await store.create('生成分辨率')
  const { episodeId } = project
  const card = { title: '分镜', duration: 5, version: 1, assetIds: [], shots: [], prompt: '人物站在窗前。', manuallyAdded: true }
  await store.mutate(project.id, ({ project: current }) => {
    const episode = current.episodes[0]
    episode.script = episode.confirmedScript = '人物站在窗前。'
    episode.confirmed = true
    episode.resolution = '480P'
    episode.videoResolutions = { custom: '720P' }
    episode.cards = ['shared', 'custom', 'explicit', 'legacy'].map(id => ({ ...card, id }))
    current.settings = { ...current.settings, defaultVideoResolution: '1080P' }
    return { result: null, documentChanged: true }
  })
  const submitted: string[] = []
  const app = createScriptVideoRoutes(store, {
    startScriptVideoGeneration: async ({ resolution }) => {
      submitted.push(resolution)
      return { taskId: 13100 + submitted.length, status: 'processing' }
    },
  })
  const root = `http://localhost/projects/${project.id}/episodes/${episodeId}`
  const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
  assert.equal((await app.request(`${root}/lock`, { method: 'POST', headers })).status, 200)
  const submit = async (id: string, resolution?: string) => {
    const response = await app.request(`${root}/cards/${id}/video`, { method: 'POST', headers, body: JSON.stringify({
      expectedCardVersion: 1, configId: 13100, model: 'fixture-video', aspectRatio: '16:9', resolution,
    }) })
    assert.equal(response.status, 201, await response.text())
  }
  await submit('shared')
  await submit('custom')
  await submit('explicit', '720p')
  await store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [{ target: 'project', unset: ['settings.defaultVideoResolution'] }],
  })
  await submit('legacy')
  assert.deepEqual(submitted, ['1080P', '720P', '720p', '480P'])
}))

test('逐集保存手动状态，未出片仍可标记完成并恢复自动判断', async () => fixture(async (store, directory) => {
  const project = await store.create('手动分集状态')
  const episodeId = project.episodeId
  const clientId = randomUUID()
  await store.applyChanges(project.id, {
    clientId, sequence: 1,
    changes: [
      { target: 'episode', id: episodeId, fields: { confirmed: true, outlineConfirmed: true } },
      { target: 'episode', id: 'second', value: { id: 'second', number: 2 } },
      { target: 'card', episodeId, id: 'first-card', value: {
        id: 'first-card', title: '第一段', duration: 5, assetIds: [], prompt: '镜头进入庭院。',
        shots: [{ id: 'shot', duration: 5, camera: '近景', action: '转身', dialogue: '' }],
      } },
    ],
  })
  assert.equal((await store.summary(project.id)).episodes[0].progress, '制作中-视频制作')

  const setProgress = (progressOverride: unknown, sequence: number) => store.applyChanges(project.id, {
    clientId, sequence,
    changes: [{ target: 'episode', id: episodeId, fields: { progressOverride } }],
  })
  const marked = await setProgress('已完成', 2)
  assert.equal(marked.project.episodes[0].progress, '已完成')
  assert.equal(marked.project.episodes[1].progress, undefined)
  assert.equal(marked.episodes[0].progressOverride, '已完成')
  assert.equal(marked.episodes[0].cards[0].status, 'draft')
  assert.equal(marked.episodes[0].cards[0].version, 1)

  const restarted = new ScriptVideoStore(directory)
  try {
    assert.equal((await restarted.summary(project.id)).episodes[0].progress, '已完成')
    assert.equal((await restarted.episode(project.id, episodeId)).episode.progressOverride, '已完成')
  } finally { await restarted.close() }

  const legacy = await store.get(project.id)
  delete legacy.episodes[0].progressOverride
  await store.update(project.id, legacy, legacy.revision)
  assert.equal((await store.summary(project.id)).episodes[0].progress, '已完成')

  await assert.rejects(setProgress('其他文字', 3), /分集状态无效/)
  assert.equal((await setProgress('制作中-分镜', 3)).project.episodes[0].progress, '制作中-分镜')
  const automatic = await setProgress(null, 4)
  assert.equal(automatic.episodes[0].progressOverride, null)
  assert.equal(automatic.project.episodes[0].progress, '制作中-视频制作')
}))

test('persists isolated projects and episodes across store instances', async () => fixture(async (store, dir) => {
  const a = await store.create('甲'), b = await store.create('乙')
  a.assets.push({ id: 'asset-1', name: '角色_一', kind: 'character', image: '/static/uploads/a.png' })
  a.episodes[0].script = '原始剧本\n完整内容'
  const saved = await store.update(a.id, a, a.revision)
  const restarted = new ScriptVideoStore(dir)
  try {
    assert.deepEqual(await restarted.get(a.id), saved)
    assert.equal((await restarted.get(b.id)).episodes[0].script, '')
    assert.equal((await restarted.list()).length, 2)
    await assert.rejects(store.get('../escape'), (e: unknown) => e instanceof ScriptVideoStoreError && e.status === 400)
  } finally {
    await restarted.close()
  }
}))

test('conflicting writes cannot overwrite and client cannot forge tasks, status or video URL', async () => fixture(async store => {
  const p = await store.create('剧目')
  p.episodes[0].cards = [{ id: 'card-1', prompt: '画面', shots: [], assetIds: [], version: 200, status: 'ready', videoUrl: '/fake.mp4' }]
  p.episodes[0].tasks = [{ status: 'completed', videoUrl: '/fake.mp4' }]
  const one = await store.update(p.id, p, p.revision)
  assert.equal(one.episodes[0].cards[0].status, 'draft')
  assert.equal(one.episodes[0].cards[0].version, 1)
  assert.equal(one.episodes[0].cards[0].videoUrl, undefined)
  assert.deepEqual(one.episodes[0].tasks, [])
  const same = structuredClone(one), other = structuredClone(one)
  same.title = '修改一'; other.title = '修改二'
  const result = await Promise.allSettled([store.update(p.id, same, one.revision), store.update(p.id, other, one.revision)])
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(result.filter(r => r.status === 'rejected' && r.reason instanceof ScriptVideoStoreError && r.reason.status === 409).length, 1)
  const current = await store.get(p.id)
  assert.equal(current.revision, one.revision + 1)
  assert.ok(['修改一', '修改二'].includes(current.title))
}))

test('rejects nonlocal images without modifying saved data', async () => fixture(async store => {
  const project = await store.create('未改动')
  for (const image of ['blob:bad', 'data:image/png;base64,AA==', 'https://example.test/a.png', '/static/%2e%2e/secret']) {
    const edited = structuredClone(project)
    edited.assets = [{ id: 'a', name: '角色', kind: 'character', image }]
    await assert.rejects(store.update(project.id, edited, project.revision), ScriptVideoStoreError)
    assert.deepEqual(await store.get(project.id), project)
  }
}))

test('分集独立保存角色造型备注，旧客户端省略字段时沿用原值', async () => fixture(async store => {
  const project = await store.create('造型备注')
  const [episode] = project.episodes
  project.episodes.push({ ...episode, id: 'episode-2', number: 2 })
  episode.characterAppearanceNotes = ' 真人用咖妃，小剧场用咖妃_3DQ版。 '
  const saved = await store.update(project.id, project, project.revision)
  assert.equal(saved.episodes[0].characterAppearanceNotes, '真人用咖妃，小剧场用咖妃_3DQ版。')
  assert.equal(saved.episodes[1].characterAppearanceNotes, undefined)
  const olderClient = structuredClone(saved)
  delete olderClient.episodes[0].characterAppearanceNotes
  const preserved = await store.update(project.id, olderClient, saved.revision)
  assert.equal(preserved.episodes[0].characterAppearanceNotes, saved.episodes[0].characterAppearanceNotes)
  const invalid = structuredClone(preserved)
  invalid.episodes[0].characterAppearanceNotes = '造'.repeat(1501)
  await assert.rejects(store.update(project.id, invalid, preserved.revision), ScriptVideoStoreError)
}))

test('video duration preferences survive older clients and leave the storyboard version intact', async () => fixture(async store => {
  const project = await store.create('生成时长')
  project.episodes[0].cards = ['a', 'b', 'c'].map(id => ({ id, duration: 30, shots: [], assetIds: [], prompt: '' }))
  const first = await store.update(project.id, project, project.revision)
  first.episodes[0].videoDurations = { a: 12, b: 8, c: 31, deleted: 5 }
  const adjusted = await store.update(project.id, first, first.revision)
  assert.deepEqual(adjusted.episodes[0].videoDurations, { a: 12, b: 8 })
  assert.deepEqual(adjusted.episodes[0].cards.map((card: any) => [card.duration, card.version]), [[30, 1], [30, 1], [30, 1]])

  delete adjusted.episodes[0].videoDurations
  adjusted.episodes[0].cards.splice(1, 1)
  const preserved = await store.update(project.id, adjusted, adjusted.revision)
  assert.deepEqual(preserved.episodes[0].videoDurations, { a: 12 })

  preserved.episodes[0].videoDurations = {}
  assert.equal((await store.update(project.id, preserved, preserved.revision)).episodes[0].videoDurations, undefined)
}))

test('参考帧按片段和素材独立保存，恢复自动不清掉其他帧，也不改变成片版本', async () => fixture(async store => {
  const project = await store.create('参考帧设置')
  project.episodes[0].cards = ['source', 'target'].map(id => ({ id, duration: 3, shots: [], assetIds: [], prompt: '站在廊下。' }))
  await store.update(project.id, project, project.revision)
  const videoUrl = '/static/videos/source.mp4'
  const currentUrl = '/static/videos/target.mp4'
  await store.mutate(project.id, ({ project }) => {
    const [source, target] = project.episodes[0].cards
    Object.assign(source, { status: 'ready', videoUrl })
    Object.assign(target, { status: 'ready', videoUrl: currentUrl })
    return { result: null, documentChanged: true }
  })
  const baseline = await store.get(project.id)
  const tailDraft = structuredClone(baseline), lightDraft = structuredClone(baseline)
  tailDraft.episodes[0].cards[1].referenceFrameSettings = { tail: { mode: 'off' } }
  const manual = { mode: 'manual', videoUrl, seconds: 1.275 }
  lightDraft.episodes[0].cards[1].referenceFrameSettings = { lighting: { '1': manual } }
  const patch = (base: typeof baseline, next: typeof baseline) => store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1, changes: diffScriptVideoChanges(base, next),
  })
  await patch(baseline, tailDraft)
  await patch(baseline, lightDraft)
  const saved = await store.get(project.id)
  const [source, target] = saved.episodes[0].cards
  assert.deepEqual(target.referenceFrameSettings, { tail: { mode: 'off' }, lighting: { '1': manual } })
  assert.equal(source.referenceFrameSettings, undefined)
  assert.deepEqual([target.status, target.version, target.videoUrl], ['ready', 1, currentUrl])
  // The first tab only knew about the tail override when it restored automatic.
  const restore = structuredClone(tailDraft)
  delete restore.episodes[0].cards[1].referenceFrameSettings
  await patch(tailDraft, restore)
  const restored = await store.get(project.id)
  assert.deepEqual(restored.episodes[0].cards[1].referenceFrameSettings, { lighting: { '1': manual } })
  const forged = structuredClone(restored)
  forged.episodes[0].cards[1].referenceFrameSettings.lighting['1'].videoUrl = '/static/videos/../outside.mp4'
  await assert.rejects(patch(restored, forged), /参考帧设置无效/u)
  assert.deepEqual(await store.get(project.id), restored)

  const custom = structuredClone(restored)
  const reference = { ...manual, sourceCardId: 'source', sourceEpisodeId: project.episodes[0].id, instruction: '参考服饰。' }
  const frames = { 'frame-a': reference, 'frame-b': { ...reference, seconds: 2, instruction: '参考光线。' } }
  custom.episodes[0].cards[1].referenceFrameSettings = { frames }
  await patch(restored, custom)
  const reloaded = await store.get(project.id)
  assert.deepEqual(reloaded.episodes[0].cards[1].referenceFrameSettings, { frames })
  const edit = structuredClone(reloaded)
  edit.episodes[0].cards[1].referenceFrameSettings.frames['frame-b'].instruction = '参考走位。'
  delete edit.episodes[0].cards[1].referenceFrameSettings.frames['frame-a']
  await patch(reloaded, edit)
  const edited = await store.get(project.id)
  assert.deepEqual(edited.episodes[0].cards[1].referenceFrameSettings, { frames: { 'frame-b': { ...frames['frame-b'], instruction: '参考走位。' } } })
  const badSource = structuredClone(edited)
  badSource.episodes[0].cards[1].referenceFrameSettings.frames['frame-b'].sourceCardId = 'other'
  await assert.rejects(patch(edited, badSource), /参考来源成片已更新/u)
  const clear = structuredClone(edited)
  delete clear.episodes[0].cards[1].referenceFrameSettings
  await patch(edited, clear)
  assert.equal((await store.get(project.id)).episodes[0].cards[1].referenceFrameSettings, undefined)
}))

test('editing an unused project asset preserves completed and pending card versions', async () => fixture(async store => {
  const project = await store.create('修改未引用素材')
  const [episode] = project.episodes
  const shown = { id: 'shown', name: '灯笼', kind: 'prop', image: '/static/uploads/shown.png' }
  const unused = { id: 'unused', name: '长剑', kind: 'prop', image: '/static/uploads/unused.png' }
  project.assets = [shown, unused]
  episode.cards = [voiceCard('shown', shown, '无对白。'), voiceCard('unused', unused, '无对白。')]
  await store.update(project.id, project, project.revision)
  const videoUrl = '/static/videos/already-generated.mp4'
  await store.mutate(project.id, ({ project }) => {
    Object.assign(project.episodes[0].cards[0], { status: 'ready', videoUrl })
    return { result: null, documentChanged: true }
  })
  const current = await store.get(project.id)
  current.assets[1].image = '/static/uploads/unused-new.png'
  const saved = await store.update(project.id, current, current.revision)
  const [readyCard, changedCard] = saved.episodes[0].cards
  assert.deepEqual([readyCard.status, readyCard.version, readyCard.videoUrl], ['ready', 1, videoUrl])
  assert.equal(changedCard.version, 2)
  saved.assets[0].image = '/static/uploads/shown-new.png'
  const changed = await store.update(project.id, saved, saved.revision)
  assert.deepEqual([changed.episodes[0].cards[0].status, changed.episodes[0].cards[0].videoUrl], ['draft', videoUrl])
}))

test('restores a missing card result only from a successful current-version job', async () => fixture(async store => {
  const project = await store.create('恢复已生成状态')
  const [episode] = project.episodes
  const asset = { id: 'lamp', name: '灯笼', kind: 'prop', image: '/static/uploads/lamp.png' }
  project.assets = [asset]
  episode.cards = ['matching', 'edited', 'stale'].map(id => voiceCard(id, asset, '无对白。'))
  await store.update(project.id, project, project.revision)
  const time = new Date().toISOString()
  await store.mutate(project.id, ({ project, jobs }) => {
    const episode = project.episodes[0]
    episode.cards[1].version++
    for (const [index, card] of episode.cards.entries()) {
      const common = { id: `completed-${card.id}`, taskId: index + 1, cardId: card.id,
        cardVersion: 1, status: 'completed' as const, staleResult: index === 2, createdAt: time }
      episode.tasks.push({ ...common, videoUrl: `/static/videos/${card.id}.mp4` })
      jobs.push({ ...common, projectId: project.id, episodeId: episode.id, action: 'video', updatedAt: time })
    }
    return { result: null, documentChanged: true }
  })
  const { cards } = (await store.get(project.id)).episodes[0]
  assert.deepEqual(cards.map((card: { status: string; videoUrl?: string }) => [card.status, card.videoUrl]), [
    ['ready', '/static/videos/matching.mp4'],
    ['draft', undefined],
    ['draft', undefined],
  ])
}))

test('角色声音安全持久化，声音变更使分镜版本失效，非法资产拒绝保存', async () => fixture(async store => {
  const project = await store.create('角色声音')
  project.assets = [{id:'a',name:'角色',kind:'character',image:'/static/uploads/a.png',voiceAudio:{url:'/static/uploads/voice.wav',name:'原声.wav',mimeType:'audio/wav',duration:3}}]
  // Legacy delivery without a dialogue field still sends a selected character's voice.
  project.episodes[0].modelName = 'doubao-seedance-2-0-260128'
  project.episodes[0].modelProvider = 'volcengine'
  project.episodes[0].cards = [{id:'card-1',prompt:'@角色',shots:[],assetIds:['a'],status:'draft',version:1}]
  const saved = await store.update(project.id, project, project.revision)
  assert.deepEqual((await store.get(project.id)).assets[0].voiceAudio, project.assets[0].voiceAudio)
  const changed = structuredClone(saved)
  changed.assets[0].voiceAudio.url = '/static/uploads/new.wav'
  const newer = await store.update(project.id, changed, saved.revision)
  assert.ok(newer.episodes[0].cards[0].version > saved.episodes[0].cards[0].version)
  const delivery = buildScriptVideoDelivery(newer.episodes[0].cards[0], newer.assets, {
    model: 'doubao-seedance-2-0-260128', provider: 'volcengine',
  })
  assert.deepEqual(delivery.voices.map(voice => voice.asset.voiceAudio?.url), ['/static/uploads/new.wav'])
  for (const patch of [
    {kind:'scene'}, {voiceAudio:{url:'/static/uploads/../bad.wav',name:'坏文件'}},
    {voiceAudio:{url:'https://example.test/a.wav',name:'坏文件'}},
    {voiceAudio:{url:'/static/uploads/a.wav',name:'x'.repeat(256)}},
    {voiceAudio:{url:'/static/uploads/a.wav',name:'x',duration:-1}},
    {voiceAudio:{url:'/static/uploads/a.wav',name:'x',extra:'x'}},
    {voiceMode:'automatic'},
    {kind:'scene',voiceAudio:undefined,voiceMode:'model'},
  ]) {
    const invalid = structuredClone(newer)
    invalid.assets[0] = {...invalid.assets[0], ...patch}
    await assert.rejects(store.update(project.id, invalid, newer.revision), ScriptVideoStoreError)
    assert.deepEqual(await store.get(project.id), JSON.parse(JSON.stringify(newer)))
  }
}))

function voiceAsset(id: string, name: string) {
  return { id, name, kind: 'character', image: `/static/uploads/${id}.png`,
    voiceAudio: { url: `/static/uploads/${id}.wav`, name: `${name}.wav` } }
}

test('显式引用项目音频后持久化为声音素材，按最新文件生成，普通文字与引号内同名文本不引用', async () => fixture(async store => {
  const project = await store.create('独立音频')
  const media = { id: 'rain', name: '街角雨声', kind: 'audio', image: '', voiceAudio: { name: '雨声.wav', url: '/static/uploads/rain.wav' } }
  project.assets = [media]
  const episode = project.episodes[0]
  const clip = { id: 'rain-card', title: '独立声音', duration: 5, status: 'draft', version: 1, assetIds: [], shots: [],
    prompt: '镜头 01（0–5秒）\n画面与动作：牌上写有“@街角雨声”。\n对白／音效：〈背景持续 @街角雨声〉' }
  episode.cards = [clip, { ...clip, id: 'noise-card', prompt: '街角雨声不断。', assetIds: ['rain'] }]
  const saved = await store.update(project.id, project, project.revision)
  assert.deepEqual(saved.episodes[0].cards[0].assetIds, ['rain'])
  const draft = structuredClone(saved)
  draft.assets[0].voiceAudio.url = '/static/uploads/fresh.wav'
  const replaced = await store.update(project.id, draft, saved.revision)
  const [used, unused] = replaced.episodes[0].cards
  assert.ok(used.version > saved.episodes[0].cards[0].version)
  assert.equal(unused.version, saved.episodes[0].cards[1].version)
  const delivery = buildScriptVideoDelivery(used, replaced.assets)
  assert.deepEqual(delivery.images, [])
  assert.deepEqual(delivery.voices.map(voice => voice.asset.voiceAudio?.url), ['/static/uploads/fresh.wav'])
  assert.deepEqual(delivery.missingVoices, [])
  assert.match(delivery.prompt, /牌上写有“@街角雨声”/u)
  assert.match(delivery.prompt, /背景持续 @音频1/u)
  assert.deepEqual(buildScriptVideoDelivery(unused, replaced.assets).voices, [])
}))

function voiceCard(id: string, asset: { id: string; name: string }, dialogue: string) {
  const action = `@${asset.name}站在门边。`
  return { id, title: id, duration: 5, version: 1, status: 'draft', assetIds: [asset.id],
    prompt: `镜头 01（0–5秒）\n画面与动作：${action}\n对白／音效：${dialogue}`,
    shots: [{ id: `${id}-shot`, duration: 5, camera: '中景', action, dialogue }] }
}

test('手选音色在录音替换、角色改名和同名音频加入后仍对应原角色', async () => fixture(async store => {
  const project = await store.create('手选音色')
  const lead = voiceAsset('lead', '阿宁')
  const episodeId = project.episodeId
  project.assets = [lead]
  const dialogue = '@阿宁 @音色[阿宁]：“听我说。”'
  project.episodes[0].cards = [
    voiceCard('cut', lead, dialogue),
    { ...voiceCard('edited', lead, dialogue), finalPromptEdit: {
      bodyOnly: true, text: dialogue,
      references: [{ key: 'audio:lead', tag: '@音色[阿宁]', name: '音色[阿宁]', named: true }],
    } },
  ]
  await store.update(project.id, project, project.revision)

  await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1, changes: [
    { target: 'asset', id: lead.id, fields: { name: '阿宁_礼服', voiceAudio: { url: '/static/uploads/new-voice.wav', name: '新录音.wav' } } },
    { target: 'asset', id: 'collision', value: { id: 'collision', kind: 'audio', name: '音色[阿宁_礼服]', image: '',
      voiceAudio: { url: '/static/uploads/unused.wav', name: '音效.wav' } } },
  ] })
  const saved = await store.get(project.id)
  const card = saved.episodes.find(episode => episode.id === episodeId)!.cards[0]
  assert.match(card.prompt, /@阿宁_礼服 @音色\[阿宁_礼服\]-2/u)
  assert.match(card.shots[0].dialogue, /@阿宁_礼服 @音色\[阿宁_礼服\]-2/u)
  const edit = saved.episodes[0].cards[1].finalPromptEdit!
  assert.match(edit.text, /@阿宁_礼服 @音色\[阿宁_礼服\]-2/u)
  assert.equal(edit.references.find(ref => ref.key === 'audio:lead')?.tag, '@音色[阿宁_礼服]-2')
  const delivery = buildScriptVideoDelivery(card, saved.assets)
  assert.deepEqual(delivery.voices.map(voice => voice.asset.voiceAudio?.url), ['/static/uploads/new-voice.wav'])
  assert.match(delivery.prompt, /@音频1/u)
}))

test('配音分析期间允许图片先提交，合并后仅变更实际引用配音且尚未出片的片段', async () => fixture(async store => {
  const project = await store.create('图片优先')
  const lead = { ...voiceAsset('lead', '阿宁'), aliases: ['宁儿'] }
  const other = voiceAsset('other', '小禾')
  project.assets = [lead, other]
  const episode = project.episodes[0]
  episode.modelName = 'seedance2.5-ae-480p'
  episode.modelProvider = 'aicost'
  episode.cards = [
    voiceCard('talk', lead, '@阿宁：“走吧。”'),
    voiceCard('silent', lead, '无对白。'),
    voiceCard('other', other, '@小禾：“走吧。”'),
    voiceCard('finished', lead, '@阿宁：“走吧。”'),
    voiceCard('alias', { ...lead, name: '宁儿' }, '@宁儿：“走吧。”'),
  ].map(card => ({ ...card, preservePromptFormat: true }))
  await store.update(project.id, project, project.revision)
  await store.mutate(project.id, ({ project }) => {
    Object.assign(project.episodes[0].cards[3], { status: 'ready', videoUrl: '/static/videos/task-42.mp4' })
    return { result: null, documentChanged: true }
  })
  const before = await store.get(project.id)
  const catalog = (store as any).catalog
  const read = catalog.episode.bind(catalog)
  const order: string[] = []
  let image: Promise<void> | undefined
  catalog.episode = (id: string, eid: string) => {
    if (!image) image = store.mutateImageAssets(id, assets => ({
      assets: assets.map(a => a.id === other.id ? { ...a, imageTaskId: 81, imageStatus: 'generating' } : a),
      result: undefined,
    })).then(() => { order.push('image') })
    return read(id, eid)
  }
  try {
    await store.mutateVoiceAssets(project.id, assets => ({
      assets: assets.map(a => a.id === lead.id ? { ...a, voiceAudio: { ...a.voiceAudio, url: '/static/uploads/next.wav' } } : a),
      result: undefined,
    }))
    order.push('audio')
    await image
  } finally { catalog.episode = read }
  const after = await store.get(project.id)
  assert.deepEqual(order, ['image', 'audio'])
  assert.equal(after.assets[1].imageTaskId, 81)
  assert.equal(after.assets[0].voiceAudio.url, '/static/uploads/next.wav')
  assert.equal(after.revision, before.revision + 2)
  const cards = after.episodes[0].cards
  assert.deepEqual(cards.map((c: any, i: number) => c.version - before.episodes[0].cards[i].version), [1, 0, 0, 0, 1])
  assert.deepEqual(cards[3], before.episodes[0].cards[3])
}))

test('更新角色声音设置只让实际声音来源变动的未出片分镜升版', async () => fixture(async store => {
  const project = await store.create('只更新受影响的分镜')
  const lead = voiceAsset('lead', '阿宁')
  const other = { id: 'other', name: '小禾', kind: 'character', image: '/static/uploads/other.png', voiceMode: 'model' as const }
  project.assets = [lead, other]
  const episode = project.episodes[0]
  episode.modelName = 'seedance2.5-ae-480p'
  episode.modelProvider = 'aicost'
  episode.cards = [
    voiceCard('dialogue', lead, '@阿宁：“我回来了。”'),
    voiceCard('inner', lead, '@阿宁（OS）：“该走了。”'),
    voiceCard('visual-only', lead, '无对白。'),
    voiceCard('unrelated', other, '@小禾：“轮到我了。”'),
    voiceCard('ready', lead, '@阿宁：“别等我了。”'),
    voiceCard('ready-model', other, '@小禾（OS）：“别等我了。”'),
  ]
  await store.update(project.id, project, project.revision)
  await store.mutate(project.id, ({ project, jobs }) => {
    const episode = project.episodes[0]
    for (const [index, card] of episode.cards.slice(4).entries()) {
      const taskId = 521 + index
      const task = { id: `completed-${card.id}`, taskId, cardId: card.id, cardVersion: card.version, status: 'completed' as const,
        videoUrl: `/static/videos/task-${taskId}.mp4`, createdAt: new Date().toISOString() }
      Object.assign(card, { status: 'ready', videoUrl: task.videoUrl })
      episode.tasks.push(task)
      jobs.push({ ...task, projectId: project.id, episodeId: episode.id, action: 'video', updatedAt: task.createdAt })
    }
    return { result: null, documentChanged: true }
  })

  const before = await store.get(project.id)
  const changed = structuredClone(before)
  changed.assets[0].voiceAudio.url = '/static/uploads/lead-new.wav'
  const saved = await store.update(project.id, changed, before.revision)
  const previousCards = before.episodes[0].cards
  const cards = saved.episodes[0].cards
  for (const index of [0, 1]) {
    assert.equal(cards[index].version, previousCards[index].version + 1)
    assert.equal(cards[index].status, 'draft')
  }
  for (const index of [2, 3, 4, 5]) {
    assert.equal(cards[index].version, previousCards[index].version)
    assert.equal(cards[index].status, previousCards[index].status)
    assert.equal(cards[index].videoUrl, previousCards[index].videoUrl)
  }
  assert.equal(cards[4].status, 'ready')
  assert.equal(cards[4].videoUrl, '/static/videos/task-521.mp4')
  assert.deepEqual(saved.episodes[0].tasks, before.episodes[0].tasks)

  const modeChange = structuredClone(saved)
  modeChange.assets[0].voiceMode = 'model'
  modeChange.assets[0].voiceAudio.name = '重命名.wav'
  modeChange.assets[1].voiceMode = 'reference'
  const savedMode = await store.update(project.id, modeChange, saved.revision)
  assert.deepEqual((await store.get(project.id)).assets, modeChange.assets)
  const modeCards = (await store.episode(project.id, episode.id)).episode.cards
  assert.equal(modeCards[3].version, cards[3].version + 1)
  assert.equal(modeCards[3].status, 'draft')
  for (const index of [0, 1, 2, 4, 5]) {
    assert.equal(modeCards[index].version, cards[index].version)
    assert.equal(modeCards[index].status, cards[index].status)
    assert.equal(modeCards[index].videoUrl, cards[index].videoUrl)
  }
  assert.equal(modeCards[5].status, 'ready')
  assert.equal(modeCards[5].videoUrl, '/static/videos/task-522.mp4')
  assert.deepEqual(savedMode.episodes[0].tasks, saved.episodes[0].tasks)

  // Unsetting a reference-only mode retains the default reference requirement.
  const savedImplicit = await store.applyChanges(project.id, { clientId: 'voice-editor', sequence: 1,
    changes: [{ target: 'asset', id: other.id, unset: ['voiceMode'] }], loadedEpisodeIds: [episode.id] })
  assert.equal(savedImplicit.project.assets[1].voiceMode, undefined)
  assert.deepEqual(savedImplicit.episodes[0].cards, modeCards)

  const savedWithAudio = await store.applyChanges(project.id, { clientId: 'voice-editor', sequence: 2,
    changes: [{ target: 'asset', id: lead.id, fields: { voiceMode: 'reference' } }], loadedEpisodeIds: [episode.id] })
  assert.equal(savedWithAudio.project.assets[0].voiceMode, 'reference')
  assert.deepEqual(savedWithAudio.episodes, savedImplicit.episodes)
}))

test('a shared asset save lets another page read a committed episode before the save finishes', async () => fixture(async store => {
  const project = await store.create('协作保存')
  const lead = voiceAsset('lead', '阿宁')
  project.assets = [lead]
  project.episodes[0].cards = [voiceCard('cut', lead, '@阿宁：“我回来了。”')]
  await store.update(project.id, project, project.revision)
  const before = await store.episode(project.id, project.episodeId)
  let saved = false
  const save = store.applyChanges(project.id, { clientId: 'voice-editor', sequence: 1, changes: [
    { target: 'asset', id: lead.id, fields: { voiceAudio: { ...lead.voiceAudio, url: '/static/uploads/replacement.wav' } } },
  ] }).then(() => { saved = true })
  const duringSave = await new Promise<{ finished: boolean; version: number }>((resolve, reject) => {
    setImmediate(() => {
      store.episode(project.id, project.episodeId).then(({ episode }) => {
        resolve({ finished: saved, version: episode.cards[0].version })
      }, reject)
    })
  })
  await save
  assert.deepEqual(duringSave, { finished: false, version: before.episode.cards[0].version })
  const after = await store.episode(project.id, project.episodeId)
  assert.equal(after.episode.cards[0].version, before.episode.cards[0].version + 1)
}))

test('保存旧风格提示词时只清除前缀标题和多余尾部空行，保留预设原文和手改正文', async () => fixture(async store => {
  const style = getScriptVideoStylePreset('cool')!
  const project = await store.create('风格', style)
  const body = '←承上：开门\n\n镜头 01（0–3秒）\n画面与动作：角色开门\n\n\n手写保留空行'
  project.episodes[0].cards = [{ id:'card-1', prompt:style.prefix + '\n' + body, shots:[{id:'s',action:'开门'}], assetIds:[], status:'draft', version:1 }]
  const saved = await store.update(project.id, project, project.revision)
  const prompt = saved.episodes[0].cards[0].prompt
  assert.equal(saved.settings.stylePreset.prefix, style.prefix)
  assert.ok(!prompt.startsWith('冷色调'))
  assert.ok(prompt.includes('全局核心要求复核确认'))
  assert.ok(prompt.endsWith(body))
  assert.doesNotMatch(prompt, /(?:\r?\n){3,}←承上/)
  const edit = structuredClone(saved)
  edit.episodes[0].cards[0].shots[0].action = '关门'
  edit.episodes[0].cards[0].prompt = style.prefix + '\n' + body
  edit.episodes[0].cards[0].promptNeedsSync = false
  const modified = await store.update(saved.id, edit, saved.revision)
  assert.equal(modified.episodes[0].cards[0].promptNeedsSync, true)
}))

test('读取旧存档时规范当前提示词而不改磁盘及历史', async () => fixture(async (store, directory) => {
  const style = getScriptVideoStylePreset('cool')!
  const project = await store.create('旧项目', style)
  project.episodes[0].cards = [{id:'c',prompt:'正文',shots:[],assetIds:[],status:'draft',version:1}]
  const saved = await store.update(project.id, project, project.revision)
  const legacy = join(directory, 'legacy')
  mkdirSync(legacy)
  const filename = join(legacy, project.id + '.json')
  const record = { project: saved, jobs: [] }
  const oldPrompt = style.prefix + '\n←承上：保留正文'
  record.project.episodes[0].cards[0].prompt = oldPrompt
  record.project.episodes[0].generationsHistory = [{cards:[{prompt:oldPrompt}]}]
  writeFileSync(filename, JSON.stringify(record))
  const before = readFileSync(filename, 'utf8')
  const migrated = new ScriptVideoStore(legacy)
  try {
    for (const retrieved of [await migrated.get(saved.id), (await migrated.list())[0]]) {
      assert.ok(!retrieved.episodes[0].cards[0].prompt.startsWith('冷色调'))
      assert.ok(retrieved.episodes[0].cards[0].prompt.endsWith('←承上：保留正文'))
      assert.equal(retrieved.episodes[0].generationsHistory[0].cards[0].prompt, oldPrompt)
      assert.equal(retrieved.revision, saved.revision)
    }
    assert.equal(readFileSync(filename, 'utf8'), before)
  } finally {
    await migrated.close()
  }
}))

test('已保存的资产提示词只补齐一次，后续编辑会原样保存', () => fixture(async (store, directory) => {
  const project = await store.create('旧资产')
  const rawCloth = '素色柔软布巾，适合甩搭肩部。'
  const rawWolf = '手改的银灰长毛。'
  await store.mutateAssets(project.id, () => ({
    assets: [
      { id: 'cloth', kind: 'prop', name: '擦桌布', image: '/static/images/cloth.png', imagePrompt: rawCloth },
      { id: 'wolf', kind: 'creature', name: '灰狼', image: '', imagePrompt: rawWolf },
    ],
    result: undefined,
  }))
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try { db.pragma('user_version = 0') } finally { db.close() }

  const migrated = new ScriptVideoStore(directory)
  try {
    const { assets: [cloth, wolf] } = await migrated.summary(project.id)
    assert.match(cloth.imagePrompt, /纯白无缝背景/u)
    assert.ok(cloth.imagePrompt.includes(rawCloth))
    assert.equal(cloth.image, '/static/images/cloth.png')
    assert.match(wolf.imagePrompt, /纯白无缝背景/u)
    assert.ok(wolf.imagePrompt.includes(rawWolf))
    await migrated.applyChanges(project.id, {
      clientId: randomUUID(), sequence: 1,
      changes: [{ target: 'asset', id: 'cloth', fields: { imagePrompt: '手动指定灰色背景。' } }],
    })
  } finally {
    await migrated.close()
  }

  const legacyFile = join(directory, 'saved-copy.json')
  const legacy = {
    project: { ...project, id: 'saved-copy', revision: 1, assets: [
      { id: 'cloth', kind: 'prop', name: '擦桌布', image: '', imagePrompt: rawCloth },
    ] },
    jobs: [],
  }
  writeFileSync(legacyFile, JSON.stringify(legacy))
  const restarted = new ScriptVideoStore(directory)
  try {
    assert.equal((await restarted.summary(project.id)).assets[0].imagePrompt, '手动指定灰色背景。')
    const restored = (await restarted.summary('saved-copy')).assets[0]
    assert.match(restored.imagePrompt, /纯白无缝背景/u)
    assert.ok(restored.imagePrompt.includes(rawCloth))
    assert.equal(readFileSync(legacyFile, 'utf8'), JSON.stringify(legacy))
  } finally {
    await restarted.close()
  }
}))

test('interrupted AI jobs fail on restart and do not alter project', async () => fixture(async (store, dir) => {
  const project = await store.create('中断任务')
  const now = new Date().toISOString()
  await store.mutate(project.id, record => { record.jobs.push({ id: 'job-1', projectId: project.id, episodeId: project.episodeId, action: 'storyboard', status: 'running', createdAt: now, updatedAt: now, resumeKey:'private-digest', progress:{phase:'generating',completed:1,total:2}, checkpoint:{cards:[{id:'private-content'} as any]} }); return { result: null } })
  const restarted = new ScriptVideoStore(dir)
  try {
    const job = await restarted.getJob(project.id, 'job-1')
    assert.equal(job.status, 'failed')
    assert.equal(job.code, 'INTERRUPTED')
    assert.deepEqual(job.progress, {phase:'generating',completed:1,total:2})
    assert.equal(job.checkpoint, undefined)
    const privateState = await restarted.mutate(project.id, record => ({result: record.jobs[0].checkpoint}))
    assert.equal(privateState?.cards[0].id, 'private-content')
    assert.deepEqual(await restarted.get(project.id), project)
  } finally {
    await restarted.close()
  }
}))

test('server mutation failure leaves confirmed state untouched', async () => fixture(async store => {
  const project = await store.create('保留原文')
  await assert.rejects(store.mutate(project.id, record => { record.project.episodes[0].script = '不应写入'; throw new Error('模拟生成失败') }))
  assert.deepEqual(await store.get(project.id), project)
}))

test('新大纲的时长规则由服务端维护，确认时校验并兼容旧稿', async () => fixture(async store => {
  let project = await store.create('大纲规则')
  const ep = project.episodes[0]
  ep.cards = [{id:'c1',duration:20,shots:[],assetIds:[],prompt:''},{id:'c2',duration:8,shots:[],assetIds:[],prompt:''}]
  ep.outlineConfirmed = true
  ep.outlineDurationPolicy = '30-except-tail-v1'
  project = await store.update(project.id, project, project.revision)
  assert.equal(project.episodes[0].outlineDurationPolicy, undefined)
  assert.equal(project.episodes[0].outlineConfirmed, true)
  await store.mutate(project.id, record => {
    record.project.episodes[0].outlineDurationPolicy = '30-except-tail-v1'
    record.project.episodes[0].outlineConfirmed = false
    return { result:null, documentChanged:true }
  })
  project = await store.get(project.id)
  const forged = structuredClone(project)
  delete forged.episodes[0].outlineDurationPolicy
  forged.episodes[0].outlineConfirmed = true
  forged.episodes[0].cards[0].duration = 31
  await assert.rejects(store.update(project.id, forged, project.revision), (e:any) => e.code === 'OUTLINE_DURATION' && /重新编排/.test(e.message))
  const draft = structuredClone(project)
  draft.episodes[0].outlineDurationPolicy = 'different'
  const savedDraft = await store.update(project.id, draft, project.revision)
  assert.equal(savedDraft.episodes[0].outlineDurationPolicy, '30-except-tail-v1')
  const fixed = structuredClone(savedDraft)
  fixed.episodes[0].cards[0].duration = 20
  fixed.episodes[0].outlineConfirmed = true
  const confirmed = await store.update(project.id, fixed, savedDraft.revision)
  assert.equal(confirmed.episodes[0].outlineConfirmed, true)
  assert.equal(confirmed.episodes[0].cards[0].duration, 20)
  assert.equal(confirmed.episodes[0].cards[1].duration, 8)
}))


test('server video state is authoritative and interrupted paid submissions cannot be silently retried', async () => fixture(async (store, dir) => {
  const project = await store.create('视频')
  project.episodes[0].cards = [{ id: 'card-1', prompt: '画面', shots: [], assetIds: [], version: 1, status: 'draft' }]
  const saved = await store.update(project.id, project, project.revision)
  const now = new Date().toISOString()
  await store.mutate(project.id, record => {
    const episode = record.project.episodes[0]
    episode.tasks.push({ id: 'video-known', status: 'processing' }, { id: 'video-unknown', status: 'processing' })
    record.jobs.push({ id: 'video-known', projectId: project.id, episodeId: episode.id, action: 'video', status: 'running', taskId: 12, createdAt: now, updatedAt: now })
    record.jobs.push({ id: 'video-unknown', projectId: project.id, episodeId: episode.id, action: 'video', status: 'queued', createdAt: now, updatedAt: now })
    return { result: null, documentChanged: true }
  })
  const restarted = new ScriptVideoStore(dir)
  try {
    assert.equal((await restarted.getJob(project.id, 'video-known')).status, 'running')
    const unknown = await restarted.getJob(project.id, 'video-unknown')
    assert.equal(unknown.status, 'failed')
    assert.equal(unknown.code, 'SUBMISSION_UNKNOWN')
    const latest = await restarted.get(project.id)
    assert.equal(latest.episodes[0].tasks[1].code, 'SUBMISSION_UNKNOWN')
    assert.ok(latest.revision > saved.revision)
  } finally {
    await restarted.close()
  }
}))

test('视频制作预检按保留的片段校验，允许主动删去原稿的前段', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const project = await store.create('选段制作')
  const episodeId = project.episodeId
  const card = (id: string, name: string, location: string, sceneId: string, dialogue: string) => ({
    id, title: location, scene: `${location}｜${sceneId}｜镜头1`, sourceSceneIds: [sceneId],
    duration: 5, version: 1, status: 'draft', assetIds: [id],
    prompt: `镜头 01（0–5秒）\n画面与动作：@${name} 站在原地。\n对白／音效：${dialogue}`,
    shots: [{ id: `${id}-shot`, duration: 5, camera: '中景', action: `${name}站在原地。`, dialogue }],
  })
  await store.mutate(project.id, ({ project }) => {
    project.assets = [{ id: 'first', name: '乔安', kind: 'character', image: '', imagePrompt: '乔安' },
      { id: 'second', name: '沈冬', kind: 'character', image: '', imagePrompt: '沈冬' }]
    const episode = project.episodes[0]
    episode.confirmed = true
    episode.storyboardMode = 'original'
    episode.allowedAssetIds = ['first', 'second']
    episode.script = episode.confirmedScript = [
      '1-1\n场景：门房\n人物：乔安\n△ 乔安站在原地。\n乔安：“门关了。”',
      '1-2\n场景：院子\n人物：沈冬\n△ 沈冬站在原地。\n沈冬：“我到了。”',
    ].join('\n')
    episode.cards = [card('first', '乔安', '门房', '1-01', '乔安：“门关了。”'), card('second', '沈冬', '院子', '1-02', '沈冬：“我到了。”')]
    refreshScriptVideoAssetPlan(episode, project.assets)
    return { result: null, documentChanged: true }
  })
  await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1,
    changes: [{ target: 'card', id: 'first', episodeId, remove: true }] })
  const app = createScriptVideoRoutes(store, { assertScriptVideoFormal: () => {} } as any)
  const response = await app.request(`http://localhost/projects/${project.id}/episodes/${episodeId}/validate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  const body = await response.json() as { data?: { warnings: Array<{ code: string; message: string }> } }
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.ok(body.data)
  assert.ok(!body.data.warnings.some(issue => /^(?:SOURCE_ROLE_MISSING|DIALOGUE_CHANGED|DIALOGUE_MISSING)/u.test(issue.code)), JSON.stringify(body.data.warnings))
  const missing = body.data.warnings.filter(issue => issue.code === 'ASSET_PLAN_MISSING').map(issue => issue.message)
  assert.ok(missing.some(message => message.includes('沈冬')), JSON.stringify(missing))
  assert.ok(!missing.some(message => message.includes('乔安')), JSON.stringify(missing))
}))

test('风格预设接口按全局设置顺序返回预设，并将空模板放在末尾', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const { stylePresetSeeds } = await import('../src/db/sqlite-schema.js')
  const { globalSettingsStylePresetId } = await import('../src/services/script-video-global-style.js')
  const app = createScriptVideoRoutes(store)
  const response = await app.request('http://localhost/style-presets')
  assert.equal(response.status, 200)
  const { data } = await response.json() as { data: unknown }
  const expected = [...stylePresetSeeds]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(({ value, name, prompt }) => ({ id: globalSettingsStylePresetId(value), name, prefix: prompt }))
  assert.ok(expected.length > 0 && expected.every(preset => preset.prefix.trim().length > 0))
  assert.deepEqual(data, [...expected, { id: 'empty', name: '空模板', prefix: '' }])
}))

// Real Hono endpoints, with delayed provider calls to expose races deterministically.
test('AI and paid video jobs reject stale writes and prevent duplicate submission', async () => {
  // 先在套件的隔离目录中初始化共享路由，避免它持有本用例临时目录中的数据库。
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const dir = mkdtempSync(join(tmpdir(), 'script-video-routes-'))
  const previousDb = process.env.SQLITE_PATH, previousData = process.env.HUOBAO_DATA_DIR
  process.env.SQLITE_PATH = join(dir, 'test.sqlite3'); process.env.HUOBAO_DATA_DIR = dir
  const stores: ScriptVideoStore[] = []
  try {
    const store = new ScriptVideoStore(join(dir, 'projects'))
    stores.push(store)
    let project = await store.create('并发测试', STYLE)
    project.episodes[0].script = project.episodes[0].confirmedScript = '甲推开门。'
    const appearanceNotes = '甲沿用便服。'
    project.episodes[0].characterAppearanceNotes = appearanceNotes
    project.episodes[0].confirmed = true
    project.episodes[0].outlineConfirmed = true
    const oldProduction = { stylePreset: STYLE_TWO, coreRhythm: '旧节奏', characters: [{ name: '甲', appearance: '甲', voice: '原音' }] }
    const newProduction = { stylePreset: STYLE, coreRhythm: '新节奏', characters: [{ name: '甲', appearance: '甲', voice: '原音' }] }
    project.episodes[0].production = oldProduction
    project.episodes[0].cards = [{ id: 'card-1', title: '开门', prompt: '甲推开门', duration: 3, shots: [{ id: 's1', duration: 3, camera: '中景', action: '甲推开门', dialogue: '' }], assetIds: [], status: 'draft', version: 1 }]
    project = await store.update(project.id, project, project.revision)
    const episodeId = project.episodeId
    let finishOutline!: (value: any) => void, outlineCalls = 0
    const outline = new Promise(resolve => { finishOutline = resolve })
    let finishVideo!: (value: any) => void, starts = 0
    const video = new Promise(resolve => { finishVideo = resolve })
    let revisionSource = '', revisionProduction: any, revisionStyle: any, outlineStyle: any, outlineNotes: string | undefined, recovered = 0
    let videoState: any = { taskId: 123, status: 'failed', stage: 'delivery_failed', code: 'DELIVERY_FAILED', error: '保存失败' }
    const plannedCards = structuredClone(project.episodes[0].cards)
    const dependencies: any = {
      generateScriptVideoOutline: (input: any) => { outlineCalls++; outlineStyle = input.stylePreset; outlineNotes = input.characterAppearanceNotes; return outline },
      generateScriptVideoCards: async (input: any) => {
        assert.equal(input.outline, undefined)
        return { cards: plannedCards.map((card: any) => ({ ...card, prompt: 'AI更新后的提示词' })), production: newProduction, skillReads: [], attempts: 1 }
      },
      reviseScriptVideoCard: async ({ card, production, stylePreset }: any) => { revisionSource = card.prompt; revisionProduction = production; revisionStyle = stylePreset; return { card: { ...card, prompt: '候选' }, summary: '调整', skillReads: [], attempts: 1 } },
      assertScriptVideoFormal: ({ production }: any) => { if (!production) throw new Error('missing production') },
      startScriptVideoGeneration: () => { starts++; return starts === 1 ? video : Promise.resolve({ taskId: 124, status: 'processing' }) },
      getScriptVideoGeneration: async (taskId: number) => ({ ...videoState, taskId }),
      recoverVideoTask: async () => { recovered++ },
    }
    const app = createScriptVideoRoutes(store, dependencies)
    const session = randomUUID()
    const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': session }
    const post = (path: string, body: unknown) => app.request(`http://localhost${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const deleteProject = (id: string) => app.request(`http://localhost/projects/${id}`, { method: 'DELETE', headers })
    const root = `/projects/${project.id}/episodes/${episodeId}`
    assert.equal((await post(`${root}/lock`, {})).status, 200)
    const createdWithStyle = await post('/projects', { title: '通过接口创建', stylePreset: STYLE })
    assert.equal(createdWithStyle.status, 201)
    const disposable = ((await createdWithStyle.json()) as any).data
    assert.deepEqual(disposable.settings.stylePreset, STYLE)
    const deleted = await deleteProject(disposable.id)
    assert.equal(deleted.status, 200)
    assert.deepEqual(((await deleted.json()) as any).data, { id: disposable.id })
    assert.equal((await deleteProject(disposable.id)).status, 404)
    assert.deepEqual((await store.list()).map(item => item.id), [project.id])
    assert.equal((await post('/projects', { title: '错误风格', stylePreset: { id: 'custom' } })).status, 400)
    assert.equal((await post(`${root}/validate`, {})).status, 200)
    await store.mutate(project.id, record => { record.project.episodes[0].cards[0].promptNeedsSync = true; return { result: null, documentChanged: true } })
    const unsynced = await post(`${root}/validate`, {})
    assert.equal(unsynced.status, 422)
    assert.equal(((await unsynced.json()) as any).errorCode, 'PROMPT_NEEDS_SYNC')
    const unsyncedVideo = await post(`${root}/cards/card-1/video`, { expectedCardVersion: 1, configId: 1, model: 'm', aspectRatio: '16:9', resolution: '720P' })
    assert.equal(unsyncedVideo.status, 422)
    assert.equal(starts, 0)
    await store.mutate(project.id, record => { record.project.episodes[0].cards[0].promptNeedsSync = false; return { result: null, documentChanged: true } })
    assert.equal((await post(`${root}/validate`, { cardIds: ['missing'] })).status, 404)
    const started = await post(`${root}/outline`, { stylePreset: STYLE_TWO })
    assert.equal(started.status, 201)
    const jobId = ((await started.json()) as any).data.id
    const duplicateAI = await post(`${root}/outline`, {})
    assert.equal(duplicateAI.status, 409)
    assert.equal(((await duplicateAI.json()) as any).errorCode, 'AI_ACTIVE')
    const activeOutlineDeletion = await deleteProject(project.id)
    assert.equal(activeOutlineDeletion.status, 409)
    assert.equal(((await activeOutlineDeletion.json()) as any).errorCode, 'PROJECT_BUSY')
    for (let i = 0; i < 100 && !outlineCalls; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(outlineCalls, 1)
    assert.deepEqual(outlineStyle, STYLE)
    assert.equal(outlineNotes, appearanceNotes)
    let changed = await store.get(project.id)
    changed.episodes[0].cards[0].summary = '生成期间编辑的分镜'
    changed = await store.update(changed.id, changed, changed.revision, session)
    finishOutline({ cards: [{ id: 'fake', title: '过期内容', duration: 30 }], skillReads: [], attempts: 1 })
    let job = await store.getJob(project.id, jobId)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(job.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); job = await store.getJob(project.id, jobId) }
    assert.equal(job.code, 'STALE')
    assert.equal((job.result as any).cards[0].title, '过期内容')
    assert.equal((await store.get(project.id)).episodes[0].cards[0].id, 'card-1')
    assert.equal((await store.get(project.id)).episodes[0].cards[0].summary, '生成期间编辑的分镜')
    changed = await store.get(project.id)
    changed.episodes[0].script = '用户已更新剧本'
    changed = await store.update(changed.id, changed, changed.revision, session)
    const reviseResponse = await post(`${root}/revisions`, { cardId: 'card-1', instruction: '更清楚', sourcePrompt: '未经采用的候选' })
    assert.equal(reviseResponse.status, 201)
    const revisionId = ((await reviseResponse.json()) as any).data.id
    let revision = await store.getJob(project.id, revisionId)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(revision.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); revision = await store.getJob(project.id, revisionId) }
    assert.equal(revision.status, 'completed')
    assert.equal(revisionSource, '未经采用的候选')
    assert.deepEqual(revisionProduction, oldProduction)
    assert.deepEqual(revisionStyle, STYLE_TWO)
    assert.equal((revision.result as any).card.prompt, '候选')
    assert.ok((await store.get(project.id)).episodes[0].cards[0].prompt.endsWith('甲推开门'))
    const videoBody = { expectedCardVersion: changed.episodes[0].cards[0].version, configId: 1, model: 'configured-model', aspectRatio: '16:9', resolution: '720P' }
    const first = post(`${root}/cards/card-1/video`, videoBody)
    for (let i = 0; i < 100 && starts === 0; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(starts, 1)
    const duplicate = await post(`${root}/cards/card-1/video`, videoBody)
    assert.equal(duplicate.status, 409)
    assert.equal(starts, 1)
    const activeVideoDeletion = await deleteProject(project.id)
    assert.equal(activeVideoDeletion.status, 409)
    assert.equal(((await activeVideoDeletion.json()) as any).errorCode, 'PROJECT_BUSY')
    finishVideo({ taskId: 123, status: 'processing' })
    assert.equal((await first).status, 201)
    const failed = await app.request(`http://localhost/projects/${project.id}/video/123`)
    assert.equal(((await failed.json()) as any).data.code, 'DELIVERY_FAILED')
    const blocked = await post(`${root}/cards/card-1/video`, videoBody)
    assert.equal(blocked.status, 409)
    assert.equal(((await blocked.json()) as any).errorCode, 'DELIVERY_FAILED')
    const recovery = await post(`/projects/${project.id}/video/123/recover`, {})
    assert.equal(recovery.status, 200)
    assert.equal(recovered, 1)
    videoState = { taskId: 123, status: 'completed', stage: 'complete', videoUrl: '/static/result.mp4' }
    const latest = await store.get(project.id)
    latest.episodes[0].cards[0].prompt = '用户修改后的画面'
    await store.update(project.id, latest, latest.revision, session)
    const poll = await app.request(`http://localhost/projects/${project.id}/video/123`)
    assert.equal(poll.status, 200)
    const result = await store.get(project.id)
    assert.ok(result.episodes[0].cards[0].prompt.endsWith('用户修改后的画面'))
    assert.equal(result.episodes[0].cards[0].videoUrl, undefined)
    assert.equal(result.episodes[0].tasks[0].status, 'completed')
    const storyboardResponse = await post(`${root}/storyboard`, {})
    assert.equal(storyboardResponse.status, 201)
    const storyboardId = ((await storyboardResponse.json()) as any).data.id
    let storyboard = await store.getJob(project.id, storyboardId)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(storyboard.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); storyboard = await store.getJob(project.id, storyboardId) }
    assert.equal(storyboard.status, 'completed')
    let afterStoryboard = await store.get(project.id)
    assert.equal(afterStoryboard.episodes[0].tasks.length, 1)
    assert.equal(afterStoryboard.episodes[0].tasks[0].taskId, 123)
    assert.equal(afterStoryboard.episodes[0].generationsHistory.length, 1)
    assert.ok(afterStoryboard.episodes[0].generationsHistory[0].cards[0].prompt.endsWith('用户修改后的画面'))
    assert.equal(afterStoryboard.episodes[0].generationsHistory[0].sourceScript, '甲推开门。')
    assert.deepEqual(afterStoryboard.episodes[0].generationsHistory[0].production, oldProduction)
    assert.deepEqual(afterStoryboard.episodes[0].production, newProduction)
    assert.equal(afterStoryboard.episodes[0].cards[0].promptNeedsSync, false)
    assert.ok(afterStoryboard.episodes[0].cards[0].prompt.endsWith('AI更新后的提示词'))
    assert.equal(afterStoryboard.episodes[0].script, '用户已更新剧本')
    // A stale-shaped client snapshot cannot clear server-owned history or tasks.
    const clientSnapshot = structuredClone(afterStoryboard)
    clientSnapshot.episodes[0].generationsHistory = []
    delete clientSnapshot.episodes[0].production
    clientSnapshot.episodes[0].tasks = []
    afterStoryboard = await store.update(project.id, clientSnapshot, clientSnapshot.revision, session)
    assert.equal(afterStoryboard.episodes[0].generationsHistory.length, 1)
    assert.equal(afterStoryboard.episodes[0].tasks.length, 1)
    assert.deepEqual(afterStoryboard.episodes[0].production, newProduction)

    const secondVideo = await post(`${root}/cards/card-1/video`, { ...videoBody, expectedCardVersion: afterStoryboard.episodes[0].cards[0].version })
    assert.equal(secondVideo.status, 201)
    const newOutline = await post(`${root}/outline`, {})
    assert.equal(newOutline.status, 201)
    const outlineId = ((await newOutline.json()) as any).data.id
    let outlineJob = await store.getJob(project.id, outlineId)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(outlineJob.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); outlineJob = await store.getJob(project.id, outlineId) }
    assert.equal(outlineJob.status, 'completed')
    const afterOutline = await store.get(project.id)
    assert.equal(afterOutline.episodes[0].tasks.length, 2)
    assert.equal(afterOutline.episodes[0].generationsHistory.length, 2)
    assert.ok(afterOutline.episodes[0].generationsHistory[1].cards[0].prompt.endsWith('AI更新后的提示词'))
    assert.deepEqual(afterOutline.episodes[0].generationsHistory[1].production, newProduction)
    assert.equal(afterOutline.episodes[0].production, undefined)
    assert.equal(afterOutline.episodes[0].cards[0].id, 'fake')
    assert.equal(afterOutline.episodes[0].outlineDurationPolicy, '30-except-tail-v1')
    await store.mutate(project.id, record => {
      record.project.episodes[0].cards = structuredClone(afterOutline.episodes[0].cards)
      record.project.episodes[0].outlineConfirmed = false
      return { result:null, documentChanged:true }
    })
    const { assertScriptVideoFormal } = await import('../src/services/script-video-types')
    const strictApp = createScriptVideoRoutes(store, { ...dependencies, assertScriptVideoFormal })
    const incomplete = await strictApp.request(`http://localhost${root}/validate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(incomplete.status, 422)
    assert.equal(((await incomplete.json()) as any).errorCode, 'FORMAL_INCOMPLETE')
    const lateVideo = await app.request(`http://localhost/projects/${project.id}/video/124`)
    assert.equal(lateVideo.status, 200)
    afterStoryboard = await store.get(project.id)
    assert.equal(afterStoryboard.episodes[0].tasks[1].status, 'completed')
    assert.equal(afterStoryboard.episodes[0].cards[0].videoUrl, undefined)
    const oldRevision = await post(`${root}/revisions`, { cardId: 'fake', instruction: '调整', sourcePrompt: '旧稿提示词' })
    assert.equal(oldRevision.status, 201)
    const oldRevisionId = ((await oldRevision.json()) as any).data.id
    let oldRevisionJob = await store.getJob(project.id, oldRevisionId)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(oldRevisionJob.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); oldRevisionJob = await store.getJob(project.id, oldRevisionId) }
    assert.equal(oldRevisionJob.status, 'completed')
    assert.equal(revisionStyle, undefined)
    let legacy = await store.create('无效大纲')
    legacy.episodes[0].script = legacy.episodes[0].confirmedScript = '原始剧本'
    legacy.episodes[0].confirmed = true
    legacy.episodes[0].cards = [{id:'old',duration:12,shots:[],assetIds:[],prompt:''}]
    legacy = await store.update(legacy.id, legacy, legacy.revision)
    const invalidApp = createScriptVideoRoutes(store, { ...dependencies,
      generateScriptVideoOutline: async () => ({cards:[{id:'one',duration:31},{id:'two',duration:8}],skillReads:[],attempts:1}),
    })
    assert.equal((await post(`/projects/${legacy.id}/episodes/${legacy.episodeId}/lock`, {})).status, 200)
    const invalidResponse = await invalidApp.request(`http://localhost/projects/${legacy.id}/episodes/${legacy.episodeId}/outline`, {method:'POST',headers,body:'{}'})
    assert.equal(invalidResponse.status, 201)
    const invalidId = ((await invalidResponse.json()) as any).data.id
    let invalidJob = await store.getJob(legacy.id, invalidId)
    for (let i = 0; i < 100 && !['completed','failed'].includes(invalidJob.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); invalidJob = await store.getJob(legacy.id, invalidId) }
    assert.equal(invalidJob.status, 'failed')
    assert.equal(invalidJob.code, 'OUTLINE_DURATION')
    const oldSaved = await store.get(legacy.id)
    assert.equal(oldSaved.episodes[0].cards[0].id, 'old')
    assert.equal(oldSaved.episodes[0].outlineDurationPolicy, undefined)
    let partial = await store.create('逐段断点')
    partial.settings.autoSelectCharacterBases = ['王禄']
    partial.episodes[0].script = partial.episodes[0].confirmedScript = '两段剧本'
    partial.episodes[0].confirmed = partial.episodes[0].outlineConfirmed = true
    partial.episodes[0].cards = [
      {id:'segment-a',duration:30,shots:[],assetIds:[],prompt:''},
      {id:'segment-b',duration:10,shots:[],assetIds:[],prompt:''},
    ]
    partial = await store.update(partial.id, partial, partial.revision)
    const attempts: Array<{model:string;resumed:number;autoSelectCharacterBases?:string[]}> = []
    const checkpointProduction = { coreRhythm:'连续', characters:[] }
    const partialApp = createScriptVideoRoutes(store, { ...dependencies,
      generateScriptVideoCards: async ({model, autoSelectCharacterBases}:any, _runner:any, options:any) => {
        const outline = partial.episodes[0].cards
        attempts.push({model,resumed:options.checkpoint?.cards.length || 0,autoSelectCharacterBases})
        const firstCard = {...outline[0],shots:[{duration:30}],prompt:'已验证第一段'}
        await options.onProgress({phase:'generating',completed:1,total:2,currentCardId:'segment-b'}, {production:checkpointProduction,cards:[firstCard]})
        if (attempts.length < 5) throw Object.assign(new Error('第 2 段超时'), {name:'ScriptVideoAIError',code:'MODEL_TIMEOUT',issues:[]})
        await options.onProgress({phase:'validating',completed:2,total:2}, {production:checkpointProduction,cards:[firstCard,{...outline[1],shots:[{duration:10}],prompt:'第二段'}]})
        return {cards:[firstCard,{...outline[1],shots:[{duration:10}],prompt:'第二段'}],production:checkpointProduction,skillReads:[],attempts:1}
      },
    })
    const partialRoot = `/projects/${partial.id}/episodes/${partial.episodeId}`
    assert.equal((await post(`${partialRoot}/lock`, {})).status, 200)
    const runPartial = async (model:string, autoSelectCharacterBases?:string[]) => {
      const response = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({configId:1,model,autoSelectCharacterBases})})
      assert.equal(response.status, 201)
      const createdJob = ((await response.json()) as any).data
      assert.equal(createdJob.checkpoint, undefined)
      assert.equal(createdJob.resumeKey, undefined)
      assert.equal(createdJob.resumeParts, undefined)
      let state = await store.getJob(partial.id, createdJob.id)
      for (let i = 0; i < 100 && !['completed','failed'].includes(state.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); state = await store.getJob(partial.id, createdJob.id) }
      return state
    }
    const firstPartial = await runPartial('model-a')
    assert.equal(firstPartial.code, 'MODEL_TIMEOUT')
    assert.deepEqual(firstPartial.progress, {phase:'generating',completed:1,total:2,currentCardId:'segment-b'})
    assert.equal(firstPartial.checkpoint, undefined)
    const publicOne = ((await (await partialApp.request(`http://localhost/projects/${partial.id}/jobs/${firstPartial.id}`)).json()) as any).data
    const publicList = ((await (await partialApp.request(`http://localhost/projects/${partial.id}/jobs`)).json()) as any).data
    assert.equal(publicOne.checkpoint, undefined)
    assert.equal(publicOne.resumeKey, undefined)
    assert.equal(publicOne.resumeParts, undefined)
    assert.equal(publicOne.progress.completed, 1)
    assert.ok(publicList.every((item:any) => item.checkpoint === undefined && item.resumeKey === undefined && item.resumeParts === undefined))
    assert.equal((await store.get(partial.id)).revision, partial.revision)
    assert.equal((await store.get(partial.id)).episodes[0].cards[0].prompt, '')
    const staleResume = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({model:'changed-model',resumeFromJobId:firstPartial.id})})
    assert.equal(staleResume.status, 409)
    const staleResumePayload = (await staleResume.json()) as any
    assert.equal(staleResumePayload.errorCode, 'RESUME_MISMATCH')
    assert.match(staleResumePayload.message, /文字模型已变化/)
    assert.equal(attempts.length, 1)
    let appearanceChanged = await store.get(partial.id)
    appearanceChanged.episodes[0].characterAppearanceNotes = '甲改穿外套。'
    appearanceChanged = await store.update(partial.id, appearanceChanged, appearanceChanged.revision, session)
    const changedAppearanceResume = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({configId:1,model:'model-a',resumeFromJobId:firstPartial.id})})
    assert.equal(changedAppearanceResume.status, 409)
    const changedAppearancePayload = (await changedAppearanceResume.json()) as any
    assert.equal(changedAppearancePayload.errorCode, 'RESUME_MISMATCH')
    assert.match(changedAppearancePayload.message, /人物造型设置已变化/)
    assert.equal(attempts.length, 1)
    appearanceChanged.episodes[0].characterAppearanceNotes = ''
    const prevResolution = appearanceChanged.episodes[0].resolution
    appearanceChanged.episodes[0].resolution = prevResolution === '720P' ? '1080P' : '720P'
    appearanceChanged = await store.update(partial.id, appearanceChanged, appearanceChanged.revision, session)
    const changedVideoSpecsResume = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({configId:1,model:'model-a',resumeFromJobId:firstPartial.id})})
    assert.equal(changedVideoSpecsResume.status, 409)
    const changedVideoSpecsPayload = (await changedVideoSpecsResume.json()) as any
    assert.equal(changedVideoSpecsPayload.errorCode, 'RESUME_MISMATCH')
    assert.match(changedVideoSpecsPayload.message, /视频模型或画幅规格已变化/)
    appearanceChanged.episodes[0].resolution = prevResolution
    await store.update(partial.id, appearanceChanged, appearanceChanged.revision, session)
    // Legacy checkpoint without resumeParts should clearly explain why exact diff is unavailable.
    await store.mutate(partial.id, record => {
      record.jobs.push({
        id: 'legacy-failed-job', projectId: partial.id, episodeId: partial.episodeId,
        action: 'storyboard', storyboardMode: 'cultivation', status: 'failed',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        resumeKey: 'legacy-digest', checkpoint: { cards: [], production: checkpointProduction, attempts: 1 },
      })
      return { result: null }
    })
    const legacyResume = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({configId:1,model:'model-a',resumeFromJobId:'legacy-failed-job'})})
    assert.equal(legacyResume.status, 409)
    const legacyResumePayload = (await legacyResume.json()) as any
    assert.equal(legacyResumePayload.errorCode, 'RESUME_MISMATCH')
    assert.match(legacyResumePayload.message, /旧断点未记录细项指纹/)
    const invalidList = await partialApp.request(`http://localhost${partialRoot}/storyboard`, {method:'POST',headers,body:JSON.stringify({autoSelectCharacterBases:['  ']})})
    assert.equal(invalidList.status, 400)
    const changedWhitelist = await runPartial('model-a', ['张三'])
    assert.equal(changedWhitelist.code, 'MODEL_TIMEOUT')
    const changedModel = await runPartial('model-b')
    assert.equal(changedModel.code, 'MODEL_TIMEOUT')
    const changedSource = await store.get(partial.id)
    changedSource.episodes[0].script = '用户修改了剧本'
    await store.update(partial.id, changedSource, changedSource.revision, session)
    const changedInput = await runPartial('model-a')
    assert.equal(changedInput.code, 'MODEL_TIMEOUT')
    const restored = await store.get(partial.id)
    restored.episodes[0].script = '两段剧本'
    await store.update(partial.id, restored, restored.revision, session)
    const resumed = await runPartial('model-a')
    assert.equal(resumed.status, 'completed')
    assert.deepEqual(attempts, [
      {model:'model-a',resumed:0,autoSelectCharacterBases:['王禄']},
      {model:'model-a',resumed:0,autoSelectCharacterBases:['张三']},
      {model:'model-b',resumed:0,autoSelectCharacterBases:['王禄']},
      {model:'model-a',resumed:0,autoSelectCharacterBases:['王禄']},
      {model:'model-a',resumed:1,autoSelectCharacterBases:['王禄']},
    ])
    assert.equal((await store.get(partial.id)).episodes[0].cards[0].prompt, '已验证第一段')
    const listedJobs = await store.listJobs(partial.id)
    assert.ok(listedJobs.every(item => item.checkpoint === undefined && item.resumeKey === undefined))

    // Simulate losing the process after reserving the second repair, before the first
    // valid card can be saved. Restart must never trigger a new model request itself.
    const persisted = Promise.withResolvers<void>()
    const interruptedApp = createScriptVideoRoutes(store, { ...dependencies,
      generateScriptVideoCards: async (_input, _runner, options) => {
        await options!.onProgress!({ phase: 'repairing', completed: 0, total: 2, repairAttempts: 2 }, {
          cards: [], repairAttempts: 2, candidate: { cards: [null, null], production: checkpointProduction },
        })
        persisted.resolve()
        return new Promise<never>(() => {})
      },
    })
    const endpoint = `http://localhost${partialRoot}/storyboard`
    const postOptions = (body: unknown) => ({method:'POST', headers, body:JSON.stringify(body)})
    const crash = await interruptedApp.request(endpoint, postOptions({model:'restart-test'}))
    const { data: crashed } = await crash.json() as any
    await persisted.promise
    const restarted = new ScriptVideoStore(store.directory)
    stores.push(restarted)
    const stopped = await restarted.getJob(partial.id, crashed.id)
    assert.equal(stopped.code, 'INTERRUPTED')
    assert.equal(stopped.progress?.repairAttempts, 2)
    assert.equal(stopped.progress?.completed, 0)
    let manualCalls = 0
    const restartedApp = createScriptVideoRoutes(restarted, { ...dependencies,
      generateScriptVideoCards: async (_input, _runner, options) => {
        manualCalls++
        assert.equal(options!.checkpoint?.repairAttempts, 2)
        assert.equal(options!.checkpoint?.cards.length, 0)
        assert.deepEqual(options!.checkpoint?.candidate?.cards, [null, null])
        const [opening, ending] = partial.episodes[0].cards
        return {
          cards: [
            { ...opening, shots: [{ duration: 30 }], prompt: '已验证第一段' },
            { ...ending, duration: 30, shots: [{ duration: 30 }], prompt: '第二段' },
            { ...ending, id: 'extended-dialogue', duration: 5, shots: [{ duration: 5 }], prompt: '原台词自然收束' },
          ],
          production: newProduction,
          skillReads: [],
          attempts: 1,
        }
      },
    })
    assert.equal(manualCalls, 0)
    assert.equal((await restartedApp.request(`http://localhost${partialRoot}/lock`, postOptions({}))).status, 200)
    const continued = await restartedApp.request(endpoint, postOptions({model:'restart-test', resumeFromJobId:crashed.id}))
    assert.equal(continued.status, 201)
    const { data: accepted } = await continued.json() as any
    let finished = await restarted.getJob(partial.id, accepted.id)
    for (let i = 0; i < 100 && !['completed', 'failed'].includes(finished.status); i++) { await new Promise(resolve => setTimeout(resolve, 10)); finished = await restarted.getJob(partial.id, accepted.id) }
    assert.equal(finished.status, 'completed')
    assert.equal(manualCalls, 1)
    assert.equal(finished.progress?.total, 3)
    assert.equal(finished.progress?.completed, 3)
    assert.deepEqual((finished.result as any).timing, {segments:3, seconds:65})
    const retimedEpisode = (await restarted.get(partial.id)).episodes[0]
    assert.deepEqual(retimedEpisode.cards.map((card: any) => card.duration), [30, 30, 5])
    assert.equal(retimedEpisode.outlineDurationPolicy, OUTLINE_DURATION_POLICY)
    assert.equal(retimedEpisode.generationsHistory.at(-1).cards.length, 2)

    // A previous release asked for a timing decision before producing any card.
    // A normal retry from the confirmed outline may now send a different default prompt.
    const oldDefault = '保持原有分段边界，超时请求确认'
    const newDefault = '压缩次要动作，台词说不完时自动调整时长'
    const withTailHint = (prompt: string) => `${prompt}\n\n${buildNextEpisodeTailBlockingHint(retimedEpisode.number)}`
    const received: string[] = []
    const timingApp = createScriptVideoRoutes(restarted, { ...dependencies,
      generateScriptVideoCards: async (input, _runner, options) => {
        received.push(input.systemPrompt!)
        if (input.systemPrompt === withTailHint(oldDefault)) {
          await options!.onProgress!({phase:'generating', completed:0, total:plannedCards.length, repairAttempts:0}, {
            cards: [], attempts:1, repairAttempts:0, partialRaw:{cards:[]},
          })
          throw Object.assign(new Error('请确认时长处理方式'), {name:'ScriptVideoAIError', code:'USER_INPUT_REQUIRED'})
        }
        assert.equal(options!.checkpoint, undefined)
        return dependencies.generateScriptVideoCards(input)
      },
    })
    for (const systemPrompt of [oldDefault, newDefault]) {
      const response = await timingApp.request(endpoint, postOptions({systemPrompt}))
      assert.equal(response.status, 201)
      const {data} = await response.json() as any
      let job = await restarted.getJob(partial.id, data.id)
      for (let i = 0; i < 100 && !['completed', 'failed'].includes(job.status); i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        job = await restarted.getJob(partial.id, data.id)
      }
      if (systemPrompt === oldDefault) assert.equal(job.code, 'USER_INPUT_REQUIRED')
      else assert.equal(job.status, 'completed')
    }
    assert.deepEqual(received, [withTailHint(oldDefault), withTailHint(newDefault)])

    const { db, schema } = await import('../src/db/index')
    const now = new Date().toISOString()
    assert.ok(db.$client.memory || [isolatedDbDir, dir].some(root => db.$client.name === join(root, 'test.sqlite3')),
      '写入测试模型前必须确认使用本套测试的临时库')
    const [aicost, other, native302, legacy302Ai, legacy302Com] = db.insert(schema.aiServiceConfigs).values([
      { serviceType: 'text', provider: 'openai', name: 'AICost fixture', baseUrl: 'https://www.aicost.me/v1', apiKey: 'fixture', model: '["model-a"]', priority: 1000, createdAt: now, updatedAt: now },
      { serviceType: 'text', provider: 'openai', name: 'Other fixture', baseUrl: 'https://api.example.test/v1', apiKey: 'fixture', model: '["model-a"]', createdAt: now, updatedAt: now },
      { serviceType: 'text', provider: '302ai', name: '302.AI fixture', baseUrl: 'https://router.example.test/v1', apiKey: 'fixture', model: '["model-a"]', createdAt: now, updatedAt: now },
      { serviceType: 'text', provider: 'openai', name: '302.AI alias fixture', baseUrl: 'https://api.302.ai/v1', apiKey: 'fixture', model: '["model-a"]', createdAt: now, updatedAt: now },
      { serviceType: 'text', provider: 'openai', name: '302.AI compatible fixture', baseUrl: 'https://api.302ai.com/v1', apiKey: 'fixture', model: '["model-a"]', createdAt: now, updatedAt: now },
    ]).returning({ id: schema.aiServiceConfigs.id }).all()
    const batchRuns: Array<{ size?: number; received?: number }> = []
    const batchedApp = createScriptVideoRoutes(restarted, { ...dependencies,
      generateScriptVideoCards: async (input, _runner, options) => {
        batchRuns.push({ size: options?.batchSize, received: options?.checkpoint?.partialRaw?.cards.length })
        return dependencies.generateScriptVideoCards(input)
      },
    })
    async function runStoryboard(app: typeof batchedApp, body: Record<string, unknown>) {
      const response = await app.request(endpoint, postOptions({ model: 'model-a', ...body }))
      assert.equal(response.status, 201)
      const { data } = await response.json() as any
      let job = await restarted.getJob(partial.id, data.id)
      for (let i = 0; i < 100 && !['completed', 'failed'].includes(job.status); i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        job = await restarted.getJob(partial.id, data.id)
      }
      return job
    }
    for (const configId of [aicost.id, other.id, native302.id, legacy302Ai.id, legacy302Com.id, undefined]) {
      assert.equal((await runStoryboard(batchedApp, { configId })).status, 'completed')
    }
    assert.deepEqual(batchRuns.map(run => run.size), [1, undefined, 1, 1, 1, 1])

    const legacy302App = createScriptVideoRoutes(restarted, { ...dependencies,
      generateScriptVideoCards: async (input, _runner, options) => {
        const cards = input.systemPrompt === withTailHint('旧任务已收到分镜') ? plannedCards.slice(0, 1) : []
        await options!.onProgress!({
          phase: 'generating', completed: cards.length, total: plannedCards.length,
        }, { cards: [], attempts: 1, partialRaw: { cards } })
        throw Object.assign(new Error('整集分镜超时'), { name: 'ScriptVideoAIError', code: 'MODEL_TIMEOUT' })
      },
    })
    for (const systemPrompt of ['旧任务尚未收到分镜', '旧任务已收到分镜']) {
      const body = { configId: native302.id, storyboardMode: 'cultivation', systemPrompt }
      const previous = await runStoryboard(legacy302App, body)
      assert.equal(previous.code, 'MODEL_TIMEOUT')
      const resumed = await runStoryboard(batchedApp, { ...body, resumeFromJobId: previous.id })
      assert.equal(resumed.status, 'completed')
    }
    assert.deepEqual(batchRuns.slice(-2), [{ size: 1, received: 0 }, { size: undefined, received: 1 }])
  } finally {
    for (const store of stores.reverse()) await store.close()
    if (previousDb === undefined) delete process.env.SQLITE_PATH; else process.env.SQLITE_PATH = previousDb
    if (previousData === undefined) delete process.env.HUOBAO_DATA_DIR; else process.env.HUOBAO_DATA_DIR = previousData
    rmSync(dir, { recursive: true, force: true })
  }
})


test('changing only shot reference bindings or JSON key order does not require rewriting the prompt', async () => fixture(async store => {
  const project = await store.create('更新镜头素材引用')
  const lead = voiceAsset('lead', '阿宁')
  project.assets = [lead]
  const card = voiceCard('card-1', lead, '@阿宁：“我回来了。”')
  const { id, duration, camera, action, dialogue } = card.shots[0]
  project.episodes[0].cards = [{
    ...card,
    openingAssetIds: [lead.id],
    shots: [{ id, duration, camera, action, dialogue, visualAssetIds: [lead.id], speakerAssetIds: [lead.id] }],
  }]
  const before = await store.update(project.id, project, project.revision)
  const incoming = structuredClone(before)
  const changed = incoming.episodes[0].cards[0]
  delete changed.openingAssetIds
  changed.shots = [{ dialogue, action, camera, duration, id }]
  const after = await store.update(project.id, incoming, incoming.revision)
  const saved = after.episodes[0].cards[0]
  assert.equal(saved.prompt, before.episodes[0].cards[0].prompt)
  assert.equal(saved.promptNeedsSync, false)
  assert.equal(saved.version, before.episodes[0].cards[0].version + 1)

  const withAudio = await store.get(project.id)
  const owner = randomUUID()
  const savedAudio = await store.updateCharacterVoice(project.id, project.episodeId, lead.id, owner,
    'voiceAudio', withAudio.assets[0].voiceAudio, { url: '/static/uploads/new-voice.wav', name: '新音频.wav' })
  assert.equal(savedAudio.episodes[0].cards[0].prompt, saved.prompt)
  assert.equal(savedAudio.episodes[0].cards[0].promptNeedsSync, false)
}))

test('changed shots require prompt resynchronization even if a client forges the flag', async () => fixture(async store => {
  const project = await store.create('修改镜头')
  project.episodes[0].cards = [{ id: 'card-1', prompt: '旧提示词', shots: [{ id: 's1', action: '开门' }], assetIds: [] }]
  let saved = await store.update(project.id, project, project.revision)
  saved.episodes[0].cards[0].shots[0].action = '关门'
  saved.episodes[0].cards[0].promptNeedsSync = false
  saved = await store.update(project.id, saved, saved.revision)
  assert.equal(saved.episodes[0].cards[0].promptNeedsSync, true)
  saved.episodes[0].cards[0].promptNeedsSync = false
  saved = await store.update(project.id, saved, saved.revision)
  assert.equal(saved.episodes[0].cards[0].promptNeedsSync, true)
  saved.episodes[0].cards[0].prompt = '不完整的修改'
  saved.episodes[0].cards[0].promptNeedsSync = true
  saved = await store.update(project.id, saved, saved.revision)
  assert.equal(saved.episodes[0].cards[0].promptNeedsSync, true)
  saved.episodes[0].cards[0].promptNeedsSync = false
  saved = await store.update(project.id, saved, saved.revision)
  assert.equal(saved.episodes[0].cards[0].promptNeedsSync, true)
  saved.episodes[0].cards[0].prompt = '关门的新提示词'
  saved.episodes[0].cards[0].promptNeedsSync = false
  saved = await store.update(project.id, saved, saved.revision)
  assert.equal(saved.episodes[0].cards[0].promptNeedsSync, false)
}))


test('style snapshots persist, validate strictly and preserve existing settings and formal content', async () => fixture(async (store, dir) => {
  let project = await store.create('风格项目', STYLE)
  assert.deepEqual(project.settings.stylePreset, STYLE)
  project.settings.extra = '继续保留'
  project.episodes[0].cards = [{ id: 'card-1', prompt: '既有提示词', shots: [{id: 's1', action: '开门'}], assetIds: [], status: 'draft', version: 1 }]
  project.episodes[0].production = { stylePreset: STYLE, visualSpecs: '原风格' }
  project = await store.update(project.id, project, project.revision)
  const oldCard = structuredClone(project.episodes[0].cards[0])
  const newVersion = structuredClone(project)
  newVersion.settings = { stylePreset: STYLE_TWO }
  project = await store.update(project.id, newVersion, newVersion.revision)
  assert.equal(project.settings.extra, '继续保留')
  assert.deepEqual(project.settings.stylePreset, STYLE_TWO)
  const restarted = new ScriptVideoStore(dir)
  try {
    assert.equal((await restarted.get(project.id)).episodes[0].production.stylePreset.prefix, STYLE.prefix)
  } finally {
    await restarted.close()
  }
  assert.deepEqual(project.episodes[0].production.stylePreset, STYLE)
  assert.deepEqual(project.episodes[0].cards[0], oldCard)
  for (const invalid of [null, { ...STYLE, id: 'unknown' }, { ...STYLE, name: '' }, { ...STYLE, id: 'cool', prefix: '' }, { ...STYLE, prefix: 'x'.repeat(20001) }, { ...STYLE, extra: 'unexpected' }]) {
    const attempt = structuredClone(project)
    attempt.settings.stylePreset = invalid
    await assert.rejects(store.update(project.id, attempt, attempt.revision), ScriptVideoStoreError)
    assert.deepEqual((await store.get(project.id)).settings.stylePreset, STYLE_TWO)
  }
  await assert.rejects(store.create('坏风格', null as any), ScriptVideoStoreError)
}))

test('custom styles are isolated by project and update the selected project style atomically', async () => fixture(async (store, dir) => {
  const project = await store.create('自定义项目风格', STYLE)
  const other = await store.create('另外一个项目')
  const [episode] = project.episodes
  const body = '镜头 01（0–3秒）\n画面与动作：木门缓缓推开。'
  episode.production = { stylePreset: STYLE, visualSpecs: '旧规格' }
  episode.cards = [{ id: 'card', prompt: scriptVideoPromptStylePrefix(STYLE) + '\n\n' + body,
    duration: 3, assetIds: [], shots: [] }]
  await store.update(project.id, project, project.revision)

  const first = { id: `custom-${randomUUID()}` as const, name: '水墨', prefix: '水墨渲染，淡墨山景。' }
  const second = { id: `custom-${randomUUID()}` as const, name: '黑白', prefix: '高反差黑白。' }
  const field = (preset: typeof first) => `settings.customStylePresets.${preset.id}`
  const clientId = randomUUID()
  const save = (sequence: number, fields: Record<string, unknown>, unset?: string[]) =>
    store.applyChanges(project.id, { clientId, sequence, changes: [{ target: 'project', fields, unset }] })
  await save(1, { [field(first)]: first, [field(second)]: second, 'settings.stylePreset': first })
  const added = await store.get(project.id)
  assert.deepEqual(added.settings.customStylePresets, { [first.id]: first, [second.id]: second })
  assert.deepEqual(added.settings.stylePreset, first)
  assert.deepEqual(added.episodes[0].production.stylePreset, first)
  assert.equal(added.episodes[0].cards[0].prompt, first.prefix + '\n\n' + body)
  assert.equal((await store.get(other.id)).settings.customStylePresets, undefined)
  const manualHead = '分镜光线与影调：\n镜头1「客栈」：清晨。\n\n'
  const manualBody = '\n\n镜头01（0–3秒）\n画面与动作：手改的推门动作。'
  await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1, changes: [
    { target: 'card', episodeId: episode.id, id: 'card',
      fields: { finalPromptEdit: { text: manualHead + first.prefix + manualBody, references: [] } } },
  ] })

  const edited = { ...first, name: '淡墨', prefix: '淡墨纸本，留白。' }
  await save(2, { [field(first)]: edited, 'settings.stylePreset': edited })
  const active = await store.get(project.id)
  assert.equal(active.episodes[0].cards[0].prompt, edited.prefix + '\n\n' + body)
  assert.equal(active.episodes[0].cards[0].finalPromptEdit?.text, manualHead + edited.prefix + manualBody)
  await assert.rejects(save(3, {}, [field(first)]), { code: 'STYLE_PRESET_CHANGED', status: 409 })
  await assert.rejects(save(3, { [field(second)]: { ...first, prefix: '无效的条目标识' } }), /自定义风格无效/u)
  await assert.rejects(save(3, { [field(second)]: { ...second, name: '长'.repeat(61) } }), /自定义风格无效/u)
  const tooMany = Object.fromEntries(Array.from({ length: SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT + 1 }, () => {
    const preset = { ...second, id: `custom-${randomUUID()}` }
    return [preset.id, preset]
  }))
  await assert.rejects(save(3, { 'settings.customStylePresets': tooMany }), /每个项目最多保存/u)
  assert.equal((await store.get(project.id)).revision, active.revision)
  const emptyStyle = { id: `custom-${randomUUID()}` as const, name: '无风格', prefix: '' }
  await save(3, { [field(emptyStyle)]: emptyStyle, 'settings.stylePreset': emptyStyle })
  const withEmpty = await store.get(project.id)
  assert.equal(withEmpty.settings.stylePreset.prefix, '')
  assert.equal(withEmpty.episodes[0].cards[0].prompt, body)
  assert.equal(withEmpty.episodes[0].cards[0].finalPromptEdit?.text, manualHead.trimEnd() + '\n\n' + manualBody.trimStart())
  const listed = await store.listCustomStylePresets()
  assert.ok(listed.some(item => item.preset.id === emptyStyle.id && item.preset.prefix === ''))
  await save(4, { 'settings.stylePreset': second }, [field(edited), field(emptyStyle)])

  const reopened = new ScriptVideoStore(dir)
  try {
    const saved = await reopened.get(project.id)
    assert.deepEqual(saved.settings.customStylePresets, { [second.id]: second })
    assert.deepEqual(saved.settings.stylePreset, second)
    assert.equal(saved.episodes[0].cards[0].prompt, second.prefix + '\n\n' + body)
    assert.equal(saved.episodes[0].cards[0].finalPromptEdit?.text, manualHead + second.prefix + manualBody)
    assert.ok(saved.episodes[0].cards[0].promptVersions.some((version: { prompt: string }) => version.prompt.startsWith(edited.prefix)))
  } finally {
    await reopened.close()
  }

  await assert.rejects(store.deleteCustomStylePreset('cool'), ScriptVideoStoreError)
  const deleted = await store.deleteCustomStylePreset(second.id)
  assert.equal(deleted.removedFromProjects, 1)
  assert.deepEqual(deleted.updatedProjectIds, [project.id])
  assert.equal((await store.listCustomStylePresets()).some(item => item.preset.id === second.id), false)
  const afterDelete = await store.get(project.id)
  assert.equal(afterDelete.settings.customStylePresets, undefined)
  assert.equal(afterDelete.settings.stylePreset.id, 'custom')
  assert.equal(afterDelete.settings.stylePreset.prefix, second.prefix)
}))

test('分集排序通过 episode order 与集号互换原子持久化，并同步资产集号引用', async () => fixture(async (store, dir) => {
  const project = await store.create('分集排序')
  const ep1 = project.episodes[0].id
  await store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [
      { target: 'episode', id: 'ep-24', value: { id: 'ep-24', number: 24, title: '第二十四集' } },
      { target: 'episode', id: 'ep-25', value: { id: 'ep-25', number: 25, title: '未命名分集' } },
    ],
  })
  await store.mutateAssets(project.id, () => ({
    assets: [
      {
        id: 'asset-24', kind: 'character', name: '甲', image: '/static/uploads/a24.png', sourceEpisodes: [1, 24],
        occurrences: [{ label: '甲', quote: '甲出场', sourceTitle: '第24集', episodeNumber: 24, offset: 0 }],
      },
      {
        id: 'asset-25', kind: 'character', name: '乙', image: '/static/uploads/a25.png', sourceEpisodes: [25],
        occurrences: [{ label: '乙', quote: '乙出场', sourceTitle: '第25集', episodeNumber: 25, offset: 0 }],
      },
    ],
    result: undefined,
  }))
  // Move ep-25 up above ep-24 and swap their episode numbers (25 -> 24, 24 -> 25).
  await store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [
      { target: 'episode', id: 'ep-25', fields: { number: 24 } },
      { target: 'episode', id: 'ep-24', fields: { number: 25 } },
      { target: 'episode', order: [ep1, 'ep-25', 'ep-24'] },
    ],
  })
  const after = await store.get(project.id)
  assert.deepEqual(after.episodes.map(ep => [ep.id, ep.number]), [[ep1, 1], ['ep-25', 24], ['ep-24', 25]])
  const asset24 = after.assets.find((a: any) => a.id === 'asset-24')
  const asset25 = after.assets.find((a: any) => a.id === 'asset-25')
  assert.deepEqual(asset24.sourceEpisodes, [1, 25])
  assert.equal(asset24.occurrences[0].episodeNumber, 25)
  assert.deepEqual(asset25.sourceEpisodes, [24])
  assert.equal(asset25.occurrences[0].episodeNumber, 24)
  const reopened = new ScriptVideoStore(dir)
  try {
    assert.deepEqual((await reopened.get(project.id)).episodes.map(ep => [ep.id, ep.number]), [[ep1, 1], ['ep-25', 24], ['ep-24', 25]])
  } finally {
    await reopened.close()
  }
}))

test('明确重应用相同项目风格时同步旧分集，保留历史且重复提交幂等', async t => {
  for (const nested of [false, true]) await t.test(nested ? '通过 settings 对象重应用' : '通过 settings.stylePreset 重应用', async () => fixture(async store => {
    const latest = STYLE_TWO
    const previous = STYLE
    const body = '←承上：门前停住。\n镜头 01（0–3秒）\n画面与动作：木门缓缓推开。\n对白／音效：无对白。'
    const project = await store.create('重应用风格', latest)
    const [first] = project.episodes
    const makeEpisode = (id: string, preset: typeof latest) => ({ ...first, id,
      production: { stylePreset: preset, visualSpecs: '保留当前规格' },
      cards: [{ id: 'card', prompt: preset.prefix + '\n\n' + body, assetIds: [], duration: 3,
        shots: [{ id: 'shot', duration: 3, camera: '固定', action: '木门缓缓推开。', dialogue: '无对白。' }],
        promptVersions: [{ id: 'original-history', prompt: '历史原稿不变。' }] }],
    })
    project.episodes = [makeEpisode(first.id, previous), makeEpisode('unloaded', previous), makeEpisode('synced', latest)]
    await store.update(project.id, project, project.revision)
    await store.mutate(project.id, ({ project }) => {
      for (const episode of project.episodes) Object.assign(episode.cards[0], { status: 'ready', version: 5, videoUrl: `/static/videos/${episode.id}.mp4` })
      return { result: null, documentChanged: true }
    })
    const before = await store.get(project.id)
    const synced = structuredClone(before.episodes[2])
    const settings = structuredClone(before.settings)
    const fields = nested ? { settings } : { 'settings.stylePreset': latest }
    const clientId = randomUUID()
    const result = await store.applyChanges(project.id, { clientId, sequence: 1, loadedEpisodeIds: [first.id],
      changes: [{ target: 'project', fields }] })
    assert.deepEqual(result.episodes.map(episode => episode.id), [first.id])
    const after = await store.get(project.id)
    assert.deepEqual(after.episodes[2], synced)
    for (const [index, episode] of after.episodes.entries()) {
      if (episode.id === 'synced') continue
      const previousCard = before.episodes[index].cards[0]
      const card = episode.cards[0]
      assert.deepEqual(episode.production.stylePreset, latest)
      assert.equal(card.prompt, scriptVideoPromptStylePrefix(latest) + '\n\n' + body)
      assert.equal(card.version, previousCard.version + 1)
      assert.equal(card.status, 'draft')
      assert.equal(card.videoUrl, previousCard.videoUrl)
      assert.deepEqual(card.promptVersions.slice(0, -1), previousCard.promptVersions)
      assert.equal(card.promptVersions.at(-1).prompt, previousCard.prompt)
      assert.deepEqual(card.shots, previousCard.shots)
      assert.deepEqual(episode.tasks, before.episodes[index].tasks)
    }
    await store.applyChanges(project.id, { clientId, sequence: 2, changes: [{ target: 'project', fields }] })
    assert.deepEqual((await store.get(project.id)).episodes, after.episodes)
  }))
})

test('普通读取和正文保存不重应用项目风格，也不覆盖分集自定义快照', async () => fixture(async store => {
  const latest = getScriptVideoStylePreset('cool')!
  const custom = { ...STYLE, prefix: '自定义柔光原文，保留作者设定。' }
  const project = await store.create('保留自定义快照', latest)
  const [episode] = project.episodes
  const body = '镜头 01（0–3秒）\n画面与动作：窗帘轻轻摆动。'
  episode.production = { stylePreset: custom, visualSpecs: '自定义规格' }
  episode.cards = [{ id: 'card', prompt: custom.prefix + '\n\n' + body, duration: 3, assetIds: [], shots: [],
    promptVersions: [{ prompt: '更早的自定义原稿。' }] }]
  const saved = await store.update(project.id, project, project.revision)
  const before = (await store.get(project.id)).episodes[0]
  assert.deepEqual(before, JSON.parse(JSON.stringify(saved.episodes[0])))
  const editedPrompt = before.cards[0].prompt + '\n手写备注继续保留。'
  await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1,
    changes: [{ target: 'card', id: 'card', episodeId: episode.id, fields: { prompt: editedPrompt } }] })
  const after = (await store.get(project.id)).episodes[0]
  assert.deepEqual(after.production, before.production)
  assert.equal(after.cards[0].prompt, editedPrompt)
  assert.deepEqual(after.cards[0].promptVersions, before.cards[0].promptVersions)
}))

test('源预设修改后轮询同步所有内置风格分集，保留自定义、历史并幂等缓存', async () => fixture(async (store, directory) => {
  const previousSource = process.env.SCRIPT_VIDEO_STYLE_SOURCE
  const sourceFile = join(directory, '项目风格前缀原文.txt')
  process.env.SCRIPT_VIDEO_STYLE_SOURCE = sourceFile
  try {
    writeFileSync(sourceFile, '冷色调\n\n旧版泛光说明。\n\n暖色调\n\n旧暖色原文。\n')
    const oldStyle = getCurrentScriptVideoStylePreset('cool')!
    const project = await store.create('源文件全局同步', oldStyle)
    const [first] = project.episodes
    const body = '镜头 01（0–3秒）\n画面与动作：木门缓缓推开。\n对白／音效：无对白。'
    const makeEpisode = (id: string, style?: typeof oldStyle) => ({ ...first, id,
      ...(style && { production: { stylePreset: style, visualSpecs: '旧规格' } }),
      cards: [{ id: 'card', duration: 3, assetIds: [], shots: [],
        prompt: scriptVideoPromptStylePrefix(style ?? oldStyle) + '\n\n' + body,
        promptVersions: [{ id: 'history', prompt: '更早的风格原稿。' }] }],
    })
    project.episodes = [makeEpisode(first.id, oldStyle), makeEpisode('unloaded'), makeEpisode('custom', STYLE)]
    await store.update(project.id, project, project.revision)
    const now = new Date().toISOString()
    await store.mutate(project.id, ({ project, jobs }) => {
      for (const episode of project.episodes) {
        Object.assign(episode.cards[0], { status: 'ready', version: 8, videoUrl: `/static/videos/${episode.id}.mp4` })
        episode.generationsHistory = [{ cards: [{ prompt: oldStyle.prefix }] }]
        episode.tasks.push({ id: 'old-' + episode.id, status: 'completed', cardId: 'card', videoUrl: `/static/videos/${episode.id}.mp4` })
      }
      jobs.push({ id: 'saved-job', projectId: project.id, episodeId: first.id, action: 'video', status: 'completed',
        createdAt: now, updatedAt: now, result: { prompt: oldStyle.prefix } })
      return { result: null, documentChanged: true }
    })
    const before = await store.get(project.id)
    const previousJob = await store.getJob(project.id, 'saved-job')
    writeFileSync(sourceFile, '冷色调\n\n最新清晰方向光，不包含泛光说明。\n\n暖色调\n\n新的暖色原文。\n')
    const latest = getCurrentScriptVideoStylePreset('cool')!
    const activity = await store.activity(project.id, first.id)
    assert.equal(activity.revision, before.revision + 1)
    const after = await store.get(project.id)
    assert.deepEqual(after.settings.stylePreset, latest)
    assert.deepEqual(after.episodes[2], before.episodes[2])
    for (const [index, episode] of after.episodes.entries()) {
      if (episode.id === 'custom') continue
      const card = episode.cards[0], oldCard = before.episodes[index].cards[0]
      if (episode.production) assert.deepEqual(episode.production.stylePreset, latest)
      assert.equal(card.prompt, scriptVideoPromptStylePrefix(latest) + '\n\n' + body)
      assert.equal(card.version, oldCard.version + 1)
      assert.equal(card.status, 'draft')
      assert.equal(card.videoUrl, oldCard.videoUrl)
      assert.deepEqual(card.promptVersions.slice(0, -1), oldCard.promptVersions)
      assert.equal(card.promptVersions.at(-1).prompt, oldCard.prompt)
      assert.deepEqual(episode.generationsHistory, before.episodes[index].generationsHistory)
      assert.deepEqual(episode.tasks, before.episodes[index].tasks)
    }
    assert.equal((await store.summary(project.id)).revision, after.revision)
    assert.equal((await store.episodeSnapshot(project.id, 'unloaded')).project.episodes[0].cards[0].prompt, after.episodes[1].cards[0].prompt)
    assert.deepEqual(await store.getJob(project.id, 'saved-job'), previousJob)
    const catalog = (store as any).catalog
    const allEpisodes = catalog.allEpisodes
    let fullReads = 0
    catalog.allEpisodes = function (...args: unknown[]) { fullReads++; return allEpisodes.apply(this, args) }
    try {
      for (let count = 0; count < 3; count++) assert.equal((await store.activity(project.id, first.id)).revision, after.revision)
      assert.equal(fullReads, 0)
    } finally { catalog.allEpisodes = allEpisodes }
    assert.deepEqual(await store.get(project.id), after)
  } finally {
    if (previousSource === undefined) delete process.env.SCRIPT_VIDEO_STYLE_SOURCE
    else process.env.SCRIPT_VIDEO_STYLE_SOURCE = previousSource
  }
}))

test('保存旧内置快照直接使用最新源前缀，名称不符的自定义快照保持原文', async () => fixture(async (store, directory) => {
  const previousSource = process.env.SCRIPT_VIDEO_STYLE_SOURCE
  const sourceFile = join(directory, '项目风格前缀原文.txt')
  process.env.SCRIPT_VIDEO_STYLE_SOURCE = sourceFile
  try {
    writeFileSync(sourceFile, '冷色调\n\n全局最新的清晰方向光。\n\n暖色调\n\n暖色原文。\n')
    const latest = getCurrentScriptVideoStylePreset('cool')!
    const stale = { ...latest, prefix: '冷色调\n\n旧的柔和泛光。' }
    const project = await store.create('保存时同步', stale)
    assert.deepEqual(project.settings.stylePreset, latest)
    const body = '镜头 01（0–3秒）\n画面与动作：窗帘轻轻摆动。\n手写备注保留。'
    const oldPrompt = scriptVideoPromptStylePrefix(stale) + '\n\n' + body
    project.episodes[0].production = { stylePreset: stale, visualSpecs: '旧规格' }
    project.episodes[0].cards = [{ id: 'card', prompt: oldPrompt, assetIds: [], shots: [], duration: 3 }]
    const saved = await store.update(project.id, project, project.revision)
    assert.deepEqual(saved.episodes[0].production.stylePreset, latest)
    assert.equal(saved.episodes[0].cards[0].prompt, scriptVideoPromptStylePrefix(latest) + '\n\n' + body)
    assert.equal(saved.episodes[0].cards[0].promptVersions.at(-1).prompt, oldPrompt)
    const custom = { ...stale, name: '作者自己的冷色调' }
    const authored = await store.create('名称不符保持自定义', custom)
    authored.episodes[0].production = { stylePreset: custom, visualSpecs: '自定义规格' }
    authored.episodes[0].cards = [{ id: 'card', prompt: custom.prefix + '\n\n' + body, assetIds: [], shots: [], duration: 3 }]
    const authoredSaved = await store.update(authored.id, authored, authored.revision)
    const reloaded = await store.get(authored.id)
    assert.deepEqual(reloaded.settings.stylePreset, custom)
    assert.deepEqual(reloaded.episodes[0].production, authoredSaved.episodes[0].production)
    assert.equal(reloaded.episodes[0].cards[0].prompt, authoredSaved.episodes[0].cards[0].prompt)
    assert.equal(reloaded.episodes[0].cards[0].promptVersions, undefined)
  } finally {
    if (previousSource === undefined) delete process.env.SCRIPT_VIDEO_STYLE_SOURCE
    else process.env.SCRIPT_VIDEO_STYLE_SOURCE = previousSource
  }
}))

test('legacy prompts get asset markers and short OS cues without rewriting the speech or history', async () => fixture(async (store, directory) => {
  const project = await store.create('引用旧稿')
  const legacy = join(directory, 'legacy')
  mkdirSync(legacy)
  const recordFile = join(legacy, project.id + '.json')
  const record = { project, jobs: [] }
  record.project.assets = [
    {id:'base',name:'顾凌天',kind:'character',image:'/static/base.png'},
    {id:'robe',name:'顾凌天_龙袍',kind:'character',image:'/static/robe.png'},
    {id:'bowl',name:'毒酒碗',kind:'prop',image:'/static/bowl.png'},
  ]
  const raw = '镜头侧拍顾凌天。毒酒碗落地。\n对白／音效：顾凌天_龙袍(OS)：“顾凌天。”'
  record.project.episodes[0].cards = [{id:'c', prompt:raw, assetIds:['robe'], shots:[], status:'ready', version:7,
    promptVersions:[{prompt:raw, assetIds:['robe']}] }]
  writeFileSync(recordFile, JSON.stringify(record))
  const disk = readFileSync(recordFile,'utf8')
  const migrated = new ScriptVideoStore(legacy)
  try {
    const card = (await migrated.get(project.id)).episodes[0].cards[0]
    assert.equal(card.prompt,'镜头侧拍@顾凌天_龙袍。@毒酒碗落地。\n对白／音效：@顾凌天_龙袍(OS) ：“顾凌天。”')
    assert.deepEqual(card.assetIds,['robe','bowl'])
    assert.equal(card.status,'ready')
    assert.equal(card.version,7)
    assert.equal(card.promptVersions[0].prompt,raw)
    assert.equal(readFileSync(recordFile,'utf8'),disk)
  } finally {
    await migrated.close()
  }
}))

test('import restores a visible @ reference missed in a saved prompt after dialogue', async () => fixture(async (store, directory) => {
  const project = await store.create('已保存的引用')
  project.assets = [
    { id: 'pendant', name: '玉佩', kind: 'prop', image: '/static/pendant.png' },
    { id: 'courtyard', name: '院落', kind: 'scene', image: '/static/courtyard.png' },
  ]
  const prompt = '镜头 01（0–3秒）\n对白／音效：无。\n近拍 @玉佩 。\n→衔接至第2段：切到 @院落 。'
  project.episodes[0].cards = [{
    id: 'card', prompt, assetIds: [], shots: [{ id: 'shot', duration: 3, visualAssetIds: [] }],
    status: 'draft', version: 1,
  }]
  const legacy = join(directory, 'legacy')
  mkdirSync(legacy)
  const original = JSON.stringify({ project, jobs: [] })
  const recordFile = join(legacy, project.id + '.json')
  writeFileSync(recordFile, original)
  const migrated = new ScriptVideoStore(legacy)
  try {
    const card = (await migrated.get(project.id)).episodes[0].cards[0]
    assert.deepEqual(card.assetIds, ['pendant'])
    assert.equal(card.prompt, prompt)
    assert.equal(readFileSync(recordFile, 'utf8'), original)
  } finally {
    await migrated.close()
  }
}))

test('reading a saved SQLite draft restores visible @ assets missed on a sound line', async () => fixture(async (store, directory) => {
  const project = await store.create('本段素材')
  const [episode] = project.episodes
  const prompt = '镜头 01（0–4秒）\n对白／音效：无对白。仅保留旗布轻响 @麻雀  @京兆府-大堂 '
  project.assets = [
    { id: 'bird', name: '麻雀', kind: 'creature', image: '/static/bird.png' },
    { id: 'hall', name: '京兆府-大堂', kind: 'scene', image: '/static/hall.png' },
  ]
  episode.cards = [{ id: 'card', prompt, assetIds: [], shots: [{ id: 'shot', duration: 4 }], duration: 4 }]
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare("UPDATE episodes SET document=json_set(document,'$.cards[0].assetIds',json('[\"bird\"]')) WHERE project_id=?").run(project.id)
    const card = (await store.episode(project.id, episode.id)).episode.cards[0]
    assert.deepEqual(card.assetIds, ['bird', 'hall'])
    assert.equal(card.prompt, prompt)
    const { project: snapshot } = await store.episodeSnapshot(project.id, episode.id)
    const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
    const delivery = buildScriptVideoDelivery(snapshot.episodes[0].cards[0], snapshot.assets)
    assert.deepEqual(delivery.images.map(asset => asset.id), ['hall', 'bird'])
    assert.match(delivery.prompt, /@图片1京兆府-大堂/u)
    assert.equal(db.prepare("SELECT json_extract(document,'$.cards[0].assetIds') FROM episodes WHERE project_id=?")
      .pluck().get(project.id), '["bird"]')
  } finally {
    db.close()
  }
}))

test('保存回顾和独立生成中的人物正式引用，同时保留对白和背景物件原文', async () => fixture(async store => {
  const project = await store.create('完整人物参考')
  project.assets = [
    { id: 'lead', name: '顾凌天_龙袍', kind: 'character', image: '/static/uploads/lead.png' },
    { id: 'guard', name: '赵峰_微服便装', kind: 'character', image: '/static/uploads/guard.png' },
    { id: 'spoken', name: '张浩', kind: 'character', image: '/static/uploads/spoken.png' },
    { id: 'bell', name: '钟房', kind: 'scene', image: '/static/uploads/bell.png' },
    { id: 'jade', name: '玉佩', kind: 'prop', image: '/static/uploads/jade.png' },
  ]
  const body = [
    '前镜回顾：顾凌天_龙袍与赵峰_微服便装来过钟房，带着玉佩。',
    '独立生成：顾凌天_龙袍听见赵峰_微服便装的脚步。',
    '镜头 01（0–3秒）',
    '画面与动作：顾凌天_龙袍在门前站定。',
    '对白／音效：顾凌天_龙袍：“张浩，赵峰回来了。”',
  ].join('\n')
  project.episodes[0].cards = [{
    id: 'card', prompt: body, assetIds: [], duration: 3,
    shots: [{ id: 'shot', duration: 3, visualAssetIds: ['lead'], speakerAssetIds: ['lead'] }],
  }]
  const saved = await store.update(project.id, project, project.revision)
  const [card] = saved.episodes[0].cards
  assert.deepEqual(new Set(card.assetIds), new Set(['lead', 'guard']))
  assert.match(card.prompt, /^前镜回顾：@顾凌天_龙袍与@赵峰_微服便装来过钟房，带着玉佩。/u)
  assert.match(card.prompt, /独立生成：@顾凌天_龙袍听见@赵峰_微服便装的脚步。/u)
  assert.match(card.prompt, /对白／音效：@顾凌天_龙袍：“张浩，赵峰回来了。”/u)
  const reloaded = (await store.get(project.id)).episodes[0].cards[0]
  assert.equal(reloaded.prompt, card.prompt)
  assert.deepEqual(reloaded.assetIds, card.assetIds)
}))

test('手写旧稿重开时按人物清单找回缺失子造型，预览与生成一致，不覆盖手动排除或历史成片', async () => fixture(async (store, directory) => {
  const project = await store.create('手写造型')
  const name = '苏夜_破烂麻衣'
  project.assets = [
    { id: 'armor', name: '苏夜_黑金重甲染血黑披风', kind: 'character', image: '/static/uploads/armor.png' },
    { id: 'shirt', name: '苏夜_破旧单衣', kind: 'character', assetIdentity: '苏夜｜子资产', image: '/static/uploads/shirt.png' },
    { id: 'linen', name, kind: 'character', assetIdentity: '苏夜｜子资产 2', image: '/static/uploads/linen.png' },
  ]
  await store.update(project.id, project, project.revision)
  const text = '人物：苏夜_破烂麻衣、苏小弟\n【动作】：苏夜_破烂麻衣抬头。\n【台词】：「苏夜_破烂麻衣。」'
  const expected = text.replace('人物：苏夜', '人物：@苏夜').replace('【动作】：苏夜', '【动作】：@苏夜')
  const base = { id: 'manual', manuallyAdded: true, version: 4, duration: 5, status: 'draft', prompt: text,
    assetIds: [], shots: [], finalPromptEdit: { text, bodyOnly: true, references: [] } }
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?").run(JSON.stringify([
      base, { ...base, id: 'removed', excludedAssetIds: ['linen'] },
      { ...base, id: 'history', status: 'ready', videoUrl: '/static/uploads/history.mp4' },
      { ...base, id: 'manual-removal', prompt: expected },
      { ...base, id: 'source', finalPromptEdit: undefined },
    ]), project.id)
    const disk = () => db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
    const original = disk()
    const episodeId = project.episodes[0].id
    const episode = (await store.episode(project.id, episodeId)).episode
    const snapshot = (await store.episodeSnapshot(project.id, episodeId, true)).project.episodes[0]
    for (const { cards } of [episode, snapshot]) {
      assert.equal(cards[0].finalPromptEdit?.text, expected)
      assert.equal(cards[0].version, 4)
      assert.deepEqual(buildScriptVideoDelivery(cards[0], project.assets).images.map(a => a.id), ['linen'])
      assert.equal(cards[1].finalPromptEdit?.text, text)
      assert.equal(cards[2].finalPromptEdit?.text, text)
      assert.equal(cards[3].finalPromptEdit?.text, text)
      assert.equal(cards[4].prompt, expected)
    }
    assert.equal(disk(), original)
  } finally { db.close() }
}))

test('手写分镜保存原稿和独立编辑稿时补齐各类清单，重开和发送引用同一批素材', async () => fixture(async (store, directory) => {
  const project = await store.create('分镜清单')
  project.assets = [
    { id: 'scene', name: '云州城外流民窝棚区·外景·日', kind: 'scene', image: '/static/scene.png' },
    { id: 'hero', name: '苏夜_破烂麻衣', kind: 'character', assetIdentity: '苏夜｜子资产 2', image: '/static/hero.png' },
    { id: 'crowd', name: '流民（群众）', kind: 'character', isCrowd: true, image: '/static/crowd.png' },
    { id: 'stake', name: '断裂尖木桩', kind: 'prop', image: '/static/stake.png' },
    { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/static/cake.png' },
    { id: 'fox', name: '雪狐', kind: 'creature', image: '/static/fox.png' },
    { id: 'wind', name: '寒风实录', kind: 'audio', image: '', voiceAudio: { name: '寒风实录.wav', url: '/static/uploads/wind.wav' } },
    { id: 'other', name: '半块黑糖饼', kind: 'prop', image: '/static/other.png' },
  ]
  const prompt = [
    '背景：云州城外流民窝棚区·外景·日', '人物：苏夜_破烂麻衣、流民（群众）',
    '道具：断裂尖木桩、半块黑糠饼', '生物：雪狐', '音频：寒风实录',
    '【动作】：半块黑糠饼落地。半块黑糠饼被抢走。', '【台词】：「半块黑糖饼呢？」',
  ].join('\n')
  const episodeId = project.episodeId
  project.episodes[0].cards = ['source', 'body', 'removed'].map(id => ({
    id, manuallyAdded: true, assetIds: [], duration: 5, shots: [], prompt: '',
  }))
  await store.update(project.id, project, project.revision)
  const saved = await store.applyChanges(project.id, { clientId: randomUUID(), sequence: 1, changes: [
    { target: 'card', episodeId, id: 'source', fields: { prompt } },
    { target: 'card', episodeId, id: 'body', fields: { finalPromptEdit: { text: prompt, bodyOnly: true, references: [] } } },
    { target: 'card', episodeId, id: 'removed', fields: { prompt, excludedAssetIds: ['cake'] } },
  ] })
  const reopened = new ScriptVideoStore(directory)
  try {
    const read = await reopened.episode(project.id, episodeId)
    const snapshot = await reopened.episodeSnapshot(project.id, episodeId, true)
    const db = new Database(join(directory, 'workspace.sqlite3'), { readonly: true })
    let stored
    try {
      stored = JSON.parse(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id) as string)
    } finally { db.close() }
    for (const { cards } of [saved.episodes[0], stored, read.episode, snapshot.project.episodes[0]]) {
      assert.equal(cards.length, 3)
      for (const card of cards) {
        const body = card.finalPromptEdit?.text ?? card.prompt
        const removed = card.id === 'removed'
        const imageIds = ['scene', 'hero', 'crowd', 'stake', ...(removed ? [] : ['cake']), 'fox']
        assert.equal(body.split('@半块黑糠饼').length - 1, removed ? 0 : 3, card.id)
        assert.match(body, /音频：@寒风实录/u)
        assert.match(body, /【台词】：「半块黑糖饼呢？」/u)
        assert.deepEqual([...card.assetIds].sort(), [...imageIds, 'wind'].sort())
        const delivery = buildScriptVideoDelivery(card, project.assets, { promptMode: 'inline' })
        assert.deepEqual(delivery.images.map(asset => asset.id).sort(), imageIds.sort())
        assert.deepEqual(delivery.voices.map(voice => voice.asset.id), ['wind'])
      }
    }
  } finally { await reopened.close() }
}))

test('手贴第二段的裸道具在旧稿读取和分集范围内规范化时可恢复，保留排除、历史与磁盘原文', async () => fixture(async (store, directory) => {
  const project = await store.create('旧稿道具')
  project.assets = [
    { id: 'stake', name: '断裂尖木桩', kind: 'prop', image: '/static/stake.png' },
    { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/static/cake.png' },
  ]
  await store.update(project.id, project, project.revision)
  const prompt = '分镜1-02-2 | 场次1-02（下） | 25秒\n场景：地上散落半截@断裂尖木桩。\n道具：断裂尖木桩、半块黑糠饼、远处云州高大城门\n【动作】：半块黑糠饼落地。半块黑糠饼被抢走。'
  const card = { id: 'source', title: '新的片段', summary: '', combat: false, manuallyAdded: true as const,
    version: 4, duration: 5, status: 'draft' as const, prompt,
    assetIds: ['stake'], shots: [{ id: 'shot', duration: 5, camera: '', action: '', dialogue: '' }] }
  const edit = { text: prompt, bodyOnly: true, references: [] }
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?").run(JSON.stringify([
      card, { ...card, id: 'edited', finalPromptEdit: edit },
      { ...card, id: 'removed', excludedAssetIds: ['cake'] },
      { ...card, id: 'history', status: 'ready', videoUrl: '/static/history.mp4' },
      { ...card, id: 'prior-version', videoVersions: [{ url: '/static/earlier.mp4' }] },
      { ...card, id: 'explicit-removal', prompt: prompt.replaceAll('半块黑糠饼', '@半块黑糠饼'), finalPromptEdit: edit },
    ]), project.id)
    const disk = () => db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
    const original = disk()
    const read = await store.episode(project.id, project.episodeId)
    const snapshot = await store.episodeSnapshot(project.id, project.episodeId, true)
    const scoped = structuredClone(card)
    normalizeStoredScriptVideoCard(scoped, project.assets, undefined, undefined, new Set(['stake']))
    const history = { ...card, status: 'ready' as const, videoUrl: '/static/history.mp4' }
    normalizeStoredScriptVideoCard(history, project.assets)
    assert.equal(history.prompt, prompt)
    for (const cards of [read.episode.cards, snapshot.project.episodes[0].cards, [scoped]]) {
      for (const current of cards) {
        const body = current.finalPromptEdit?.text ?? current.prompt
        const expected = ['source', 'edited'].includes(current.id)
        assert.equal(body.split('@半块黑糠饼').length - 1, expected ? 3 : 0, current.id)
        assert.equal(current.version, 4)
        if (expected) assert.deepEqual(current.assetIds, ['stake', 'cake'])
        const delivery = buildScriptVideoDelivery(current, project.assets, { promptMode: 'inline' })
        assert.equal(delivery.images.filter(asset => asset.id === 'cake').length, expected ? 1 : 0, current.id)
      }
    }
    assert.equal(disk(), original)
    const clientId = randomUUID(), episodeId = project.episodeId
    const rename = await store.applyChanges(project.id, { clientId, sequence: 1, changes: [
      { target: 'card', episodeId, id: 'history', fields: { title: '换标题' } },
    ] })
    assert.equal(rename.episodes[0].cards[3].prompt, prompt)
    const edited = await store.applyChanges(project.id, { clientId, sequence: 2, changes: [
      { target: 'card', episodeId, id: 'history', fields: { prompt: prompt + '\n【动作】：半块黑糠饼滚落。' } },
    ] })
    assert.equal(edited.episodes[0].cards[3].prompt.split('@半块黑糠饼').length - 1, 4)
    assert.equal(edited.episodes[0].cards[3].videoUrl, '/static/history.mp4')
  } finally { db.close() }
}))

test('读取 SQLite 旧稿补齐人物正式引用和参考绑定，保留版本、历史与磁盘原文', async () => fixture(async (store, directory) => {
  const project = await store.create('旧稿完整人物参考')
  project.assets = [
    { id: 'lead', name: '顾凌天_龙袍', kind: 'character', image: '/static/uploads/lead.png' },
    { id: 'guard', name: '赵峰_微服便装', kind: 'character', image: '/static/uploads/guard.png' },
  ]
  const [episode] = project.episodes
  episode.cards = [{ id: 'card', prompt: '静态镜头。', assetIds: [], shots: [], duration: 3 }]
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    for (const at of ['', '@']) {
      const prompt = `前镜回顾：${at}顾凌天_龙袍在门内，${at}赵峰_微服便装守在门外。\n独立生成：${at}顾凌天_龙袍原地等候。`
      const legacyCard = { id: 'card', prompt, assetIds: [], shots: [], duration: 3,
        version: 7, status: 'ready', videoUrl: '/static/videos/kept.mp4', promptVersions: [{ prompt }] }
      db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?")
        .run(JSON.stringify([legacyCard]), project.id)
      const disk = db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
      const card = (await store.episode(project.id, episode.id)).episode.cards[0]
      assert.equal(card.prompt, '前镜回顾：@顾凌天_龙袍在门内，@赵峰_微服便装守在门外。\n独立生成：@顾凌天_龙袍原地等候。')
      assert.deepEqual(card.assetIds, ['lead', 'guard'])
      assert.deepEqual([card.version, card.status, card.videoUrl], [7, 'ready', '/static/videos/kept.mp4'])
      assert.equal(card.promptVersions[0].prompt, prompt)
      assert.equal((await store.get(project.id)).episodes[0].cards[0].prompt, card.prompt)
      assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id), disk)
    }
  } finally {
    db.close()
  }
}))

test('读取 SQLite 旧稿补齐画面人物时，不把机位参照还原为本段素材', async () => fixture(async (store, directory) => {
  const project = await store.create('旧稿机位参照')
  project.assets = [
    { id: 'lead', name: '司琴', kind: 'character', image: '/static/uploads/lead.png' },
    { id: 'crowd', name: '茶铺喝茶看客群', kind: 'character', image: '/static/uploads/crowd.png' },
  ]
  const [episode] = project.episodes
  const camera = '机位摆在@茶铺喝茶看客群背后。'
  const action = '@司琴回身。'
  const prompt = `镜头 01（0–4秒）\n景别／机位／运动：${camera}\n画面与动作：${action}`
  const card = { id: 'card', prompt, assetIds: [], shots: [{ id: 'shot', camera, action, duration: 4 }], duration: 4, version: 7 }
  episode.cards = [card]
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?").run(JSON.stringify([card]), project.id)
    const disk = db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
    const read = (await store.episode(project.id, episode.id)).episode.cards[0]
    assert.deepEqual(read.assetIds, ['lead'])
    assert.equal(read.version, 7)
    assert.match(read.prompt, /机位摆在@?茶铺喝茶看客群背后。/u)
    assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id), disk)
  } finally {
    db.close()
  }
}))

test('当前集旧稿读取与生成快照使用同一场景补齐，保留手动解绑和历史成片', async () => fixture(async (store, directory) => {
  const project = await store.create('旧分镜场景参考')
  const image = '/static/uploads/lobby.png'
  project.assets = [{ id: 'lobby', name: '临安·红尘客栈大堂', kind: 'scene', image }]
  const [episode] = project.episodes
  episode.confirmedScript = '场次：3-01\n场景：红尘客栈·大堂\n众人留在桌边。'
  const prompt = '场景：场景一：红尘客栈·大堂（唯一空间）｜3-1｜清晨，内景；窗边光线微弱｜镜头1\n\n镜头 01（0–5秒）\n画面与动作：众人留在桌边。'
  const card = { id: 'draft', assetIds: [], prompt, duration: 5, version: 4, status: 'draft',
    shots: [{ id: 'shot', duration: 5, camera: '中景', action: '众人留在桌边。', dialogue: '', visualAssetIds: [] }] }
  episode.cards = [card, { ...card, id: 'excluded', excludedAssetIds: ['lobby'] }, { ...card, id: 'ready' }]
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare(`UPDATE episodes SET document=json_set(document,'$.cards[2].status','ready','$.cards[2].videoUrl','/static/videos/kept.mp4') WHERE project_id=?`).run(project.id)
    const disk = db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
    const read = (await store.episode(project.id, episode.id)).episode.cards
    const snapshot = (await store.episodeSnapshot(project.id, episode.id)).project.episodes[0].cards
    assert.deepEqual(read, snapshot)
    assert.equal(read[0].prompt, prompt)
    assert.deepEqual(read[0].assetIds, ['lobby'])
    assert.deepEqual(buildScriptVideoDelivery(snapshot[0], project.assets, { promptMode: 'inline' }).images.map(asset => asset.image), [image])
    assert.deepEqual(read[1].assetIds, [])
    assert.deepEqual(read[1].excludedAssetIds, ['lobby'])
    assert.deepEqual([read[2].status, read[2].videoUrl, read[2].assetIds], ['ready', '/static/videos/kept.mp4', []])
    assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id), disk)
  } finally {
    db.close()
  }
}))

test('旧草稿读取跳过镜头明确未拍到的自动素材，保留手选、历史和存储原文', async () => fixture(async (store, directory) => {
  const project = await store.create('旧分镜道具参考')
  project.assets = [{ id: 'sword', kind: 'prop', name: '佩剑', image: '/static/uploads/sword.png' }]
  const [episode] = project.episodes
  await store.update(project.id, project, project.revision)
  const action = '停在门边，寻找佩剑未果。'
  const prompt = `镜头 01（0–5秒）\n画面与动作：${action}`
  const card = { id: 'draft', assetIds: ['sword'], prompt, duration: 5, version: 4, status: 'draft',
    shots: [{ id: 'shot', duration: 5, camera: '中景', action, dialogue: '', visualAssetIds: ['sword'] }] }
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?").run(JSON.stringify([
      card, { ...card, id: 'manual', manualAssetIds: ['sword'] },
      { ...card, id: 'rendered', status: 'ready', videoUrl: '/static/videos/kept.mp4' },
    ]), project.id)
    const disk = db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
    const read = (await store.episode(project.id, episode.id)).episode.cards
    assert.deepEqual(read.map(card => card.shots[0].visualAssetIds), [[], ['sword'], ['sword']])
    assert.deepEqual(read.map(card => card.assetIds), [[], ['sword'], ['sword']])
    assert.equal(read[0].prompt, prompt)
    assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id), disk)
  } finally {
    db.close()
  }
}))

test('保存旧长 OS 时只保留短 OS，原有音频与表演提示及对白不变', async () => fixture(async store => {
  const project = await store.create('短心声标注')
  const longOs = '（内心 OS，角色闭口，嘴唇不动，不对口型）'
  const prompt = `对白／音效：两下干脆的木门叩响。顾凌天_青布长衫 @音频2【画外只闻心声／低沉冷淡／短促】${longOs} ：“进来！${longOs}”`
  project.episodes[0].cards = [{ id: 'card', prompt, assetIds: [], shots: [], duration: 3,
    promptVersions: [{ prompt }] }]
  const saved = await store.update(project.id, project, project.revision)
  const [card] = saved.episodes[0].cards
  assert.equal(card.prompt, `对白／音效：两下干脆的木门叩响。顾凌天_青布长衫 @音频2【画外只闻心声／低沉冷淡／短促】(OS) ：“进来！${longOs}”`)
  assert.equal(card.promptVersions[0].prompt, prompt)
  assert.equal((await store.get(project.id)).episodes[0].cards[0].prompt, card.prompt)
}))

test('手工编辑的简短内心 OS 标注在自动保存、后台读取和重开后保持原样', async () => fixture(async (store, directory) => {
  const project = await store.create('手工心声编辑')
  project.assets = [{ id: 'lead', name: '魏忠国', kind: 'character', image: '/static/uploads/lead.png' }]
  const [episode] = project.episodes
  const continued = '对白／音效：@魏忠国 @音频1（内心OS、续）【焦躁／紧凑】 '
  const prompt = [...['(内心OS)', '(内心 OS)', '（内心OS）', '（内心 OS）', '内心 (OS)']
    .map(cue => `${continued}${cue}：“他说的是内心(OS)。”`),
    '对白／音效：@魏忠国内心 (OS)：“还是得回去。”'].join('\n')
  episode.cards = [{ id: 'card', prompt: `${continued}(OS)：“还是得回去。”`, assetIds: ['lead'], shots: [], duration: 3 }]
  await store.update(project.id, project, project.revision)
  const saved = await store.applyChanges(project.id, {
    clientId: 'editor', sequence: 1, changes: [
      { target: 'card', episodeId: episode.id, id: 'card', fields: { prompt } },
    ],
  })
  assert.equal(saved.episodes[0].cards[0].prompt, prompt)
  assert.equal((await store.episode(project.id, episode.id)).episode.cards[0].prompt, prompt)
  const reopened = new ScriptVideoStore(directory)
  try {
    assert.equal((await reopened.episode(project.id, episode.id)).episode.cards[0].prompt, prompt)
  } finally { await reopened.close() }
}))

test('旧分镜保存和重开都保留机位行明确引用的上传图片与音频', async () => fixture(async (store, directory) => {
  const project = await store.create('提示词上传引用')
  const episode = project.episodes[0]
  project.assets = [
    { id: 'lead', name: '方闲', kind: 'character', image: '/static/uploads/lead.png' },
    { id: 'picture', name: '现场参考_1', kind: 'prop', sourcePath: '现场参考_1.png', image: '/static/uploads/picture.png' },
    { id: 'audio', name: '风声实录', kind: 'audio', image: '', requiresPromptMention: true,
      voiceAudio: { name: '风声实录.wav', url: '/static/uploads/wind.wav' } },
  ]
  const prompt = '人物：方闲。\n镜头 01（0–3秒）\n景别／机位／运动：从@方闲身后拍，参考 @现场参考_1 和 @风声实录。'
  episode.cards = [{ id: 'card', title: '固定镜头', duration: 3, summary: '', assetIds: ['lead', 'picture', 'audio'],
    manualAssetIds: ['picture', 'audio'], shots: [{ id: 'shot', duration: 3, camera: '固定', action: '方闲起身。', dialogue: '无对白' }],
    prompt, combat: false, status: 'draft', version: 1 }]
  const saved = await store.update(project.id, project, project.revision)
  const expected = '人物：@方闲。\n镜头 01（0–3秒）\n景别／机位／运动：从方闲身后拍，参考 @现场参考_1 和 @风声实录。'
  assert.equal(saved.episodes[0].cards[0].prompt, expected)
  const reopened = new ScriptVideoStore(directory)
  try {
    const restored = (await reopened.episode(project.id, episode.id)).episode
    assert.equal(restored.cards[0].prompt, expected)
    assert.deepEqual(restored.cards[0].manualAssetIds, ['picture', 'audio'])
  } finally { await reopened.close() }
}))

test('正式分镜的画面 @ 可引用集外资产，手动引用按分镜保存', async () => fixture(async (store, directory) => {
  const project = await store.create('分镜集外手动引用')
  const episodeId = project.episodeId
  const script = '场次：4-01\n方闲走进房内。\n场次：4-02\n方闲走到门外后回头。'
  const previousPrompt = [
    '镜头 01（0–3秒）',
    '景别／机位／运动：中景固定。',
    '画面与动作：@方闲 走进房内，旧案后有@玉屏风。',
    '对白／音效：@方闲：“谁在外面？”',
  ].join('\n')
  const editedPrompt = previousPrompt
    .replace('中景固定。', '绕着@云纹烛台推近。')
    .replace('旧案后有@玉屏风。', '旧案后有@玉屏风，他抬手拿起@青铜令牌。')
    .replace('谁在外面？', '别动@朱红画轴。')
  const makeCard = (id: string, sceneId: string, action: string, prompt: string) => ({
    id, title: id, duration: 3, summary: action, combat: false,
    assetIds: ['lead'], sourceSceneIds: [sceneId], status: 'draft', version: 1, prompt,
    shots: [{ id: id + '-shot', duration: 3, camera: '中景固定', action, dialogue: '无台词' }],
  })
  await store.mutate(project.id, record => {
    record.project.assets = [
      { id: 'lead', kind: 'character', name: '方闲', sourceEpisodes: [4], image: '/static/uploads/lead.png' },
      ...[
        ['foreign', '青铜令牌'], ['old-ai', '玉屏风'], ['camera', '云纹烛台'],
        ['quoted', '朱红画轴'], ['ordinary', '黑釉茶盏'],
      ].map(([id, name]) => ({ id, name, kind: 'prop', sourceEpisodes: [5], image: `/static/uploads/${id}.png` })),
    ]
    const episode = record.project.episodes.find(item => item.id === episodeId)
    Object.assign(episode, {
      number: 4, script, confirmedScript: script, confirmed: true, outlineConfirmed: true,
      stage: 'production', storyboardMode: 'original',
      cards: [
        makeCard('first', '4-01', '方闲走进房内。', previousPrompt),
        makeCard('second', '4-02', '方闲走到门外后回头。', [
          '镜头 01（0–3秒）',
          '画面与动作：@方闲 走出门后回头，望向案上的@青铜令牌和@黑釉茶盏。',
        ].join('\n')),
      ],
    })
    refreshScriptVideoAssetPlan(episode, record.project.assets)
    return { result: null, documentChanged: true }
  })
  const initial = (await store.episode(project.id, episodeId)).episode
  assert.deepEqual(initial.cards.map((card: any) => card.assetPlan.imageAssetIds), [
    ['lead', 'old-ai'], ['lead', 'foreign', 'ordinary'],
  ])
  assert.deepEqual(initial.cards.map((card: any) => card.manualReferenceAssetIds), [undefined, undefined])

  const clientId = randomUUID()
  const saved = await store.applyChanges(project.id, {
    clientId, sequence: 1,
    changes: [{ target: 'card', episodeId, id: 'first',
      fields: { prompt: editedPrompt, assetIds: ['lead', 'ordinary'], manualAssetIds: ['ordinary'] } }],
  })
  assert.deepEqual(saved.episodes[0].cards[0].manualReferenceAssetIds, ['foreign'])
  const reopened = new ScriptVideoStore(directory)
  try {
    const restored = (await reopened.episode(project.id, episodeId)).episode
    assert.deepEqual(restored.assetPlan.assetIds, ['lead'])
    assert.deepEqual(restored.cards[0].manualReferenceAssetIds, ['foreign'])
    assert.deepEqual(restored.cards[0].manualAssetIds, ['ordinary'])
    assert.deepEqual([...restored.cards[0].assetPlan.imageAssetIds].sort(), ['foreign', 'lead', 'old-ai', 'ordinary'])
    assert.deepEqual([...restored.cards[0].assetPlan.shots[0].visualAssetIds].sort(), ['foreign', 'lead', 'old-ai'])
    assert.deepEqual(restored.cards[1].assetPlan.imageAssetIds, ['lead', 'foreign', 'ordinary'])
    assert.equal(restored.cards[1].manualReferenceAssetIds, undefined)
    assert.equal(restored.cards[1].manualAssetIds, undefined)

    await reopened.applyChanges(project.id, { clientId, sequence: 2, changes: [
      { target: 'card', episodeId, id: 'first', fields: { prompt: editedPrompt.replace('@青铜令牌', '青铜令牌') } },
    ] })
    const removed = (await store.episode(project.id, episodeId)).episode
    assert.equal(removed.cards[0].manualReferenceAssetIds, undefined)
    assert.deepEqual(removed.cards[0].assetPlan.shots[0].visualAssetIds, ['lead', 'old-ai'])
    assert.deepEqual([...removed.cards[0].assetPlan.imageAssetIds].sort(), ['lead', 'old-ai', 'ordinary'])
    assert.deepEqual(removed.cards[1].assetPlan.imageAssetIds, ['lead', 'foreign', 'ordinary'])
    assert.deepEqual(removed.assetPlan.assetIds, ['lead'])
  } finally { await reopened.close() }
}))

test('读取有无素材的旧稿都缩短 OS，保留风格、对白、历史、版本和磁盘原文', async () => fixture(async (store, directory) => {
  const longOs = '（内心 OS，角色闭口，嘴唇不动，不对口型）'
  const style = { id: 'custom' as const, name: '心声格式测试', prefix: `对白／音效：顾凌天${longOs}：“风格原文。”` }
  const project = await store.create('读取短心声', style)
  const [episode] = project.episodes
  episode.cards = [{ id: 'card', prompt: '静态镜头。', assetIds: [], shots: [], duration: 3 }]
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    for (const assets of [[], [{ id: 'lead', name: '顾凌天_青布长衫', kind: 'character', image: '/static/uploads/lead.png' }]]) {
      const body = `对白／音效：@顾凌天_青布长衫 @音频2【画外只闻心声／低沉冷淡／短促】${longOs} ：“进来！${longOs}”`
      const prompt = style.prefix + '\n\n' + body
      const legacyCard = { id: 'card', prompt, assetIds: assets.map(asset => asset.id), shots: [], duration: 3,
        version: 9, status: 'ready', videoUrl: '/static/videos/unchanged.mp4', promptVersions: [{ prompt }] }
      db.prepare("UPDATE episodes SET document=json_set(document,'$.cards',json(?)) WHERE project_id=?")
        .run(JSON.stringify([legacyCard]), project.id)
      db.prepare('UPDATE projects SET assets=? WHERE id=?')
        .run(JSON.stringify(assets), project.id)
      const disk = db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id)
      const card = (await store.episode(project.id, episode.id)).episode.cards[0]
      assert.equal(card.prompt, style.prefix + '\n\n' + `对白／音效：@顾凌天_青布长衫 @音频2【画外只闻心声／低沉冷淡／短促】(OS) ：“进来！${longOs}”`)
      assert.deepEqual([card.version, card.status, card.videoUrl], [9, 'ready', '/static/videos/unchanged.mp4'])
      assert.equal(card.promptVersions[0].prompt, prompt)
      assert.equal((await store.get(project.id)).episodes[0].cards[0].prompt, card.prompt)
      assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=?').pluck().get(project.id), disk)
    }
  } finally {
    db.close()
  }
}))

test('confirmed video rejections repair stale unknown failures on status and retry, while genuine unknowns require acknowledgement', async () => fixture(async (store, directory) => {
  const previousDb = process.env.SQLITE_PATH, previousData = process.env.HUOBAO_DATA_DIR
  process.env.SQLITE_PATH = join(directory, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = directory
  try {
    const { createScriptVideoRoutes } = await import('../src/routes/script-video')
    const project = await store.create('视频重试')
    const priorTasks = [
      { taskId: 11, id: 'prior-status', cardId: 'status-card' },
      { taskId: 12, id: 'prior-retry', cardId: 'retry-card' },
      { taskId: 13, id: 'prior-unknown', cardId: 'unknown-card' },
    ]
    await store.mutate(project.id, record => {
      const episode = record.project.episodes[0]
      episode.script = episode.confirmedScript = '甲推开门。'
      episode.confirmed = true
      const now = new Date().toISOString()
      for (const prior of priorTasks) {
        const recoverable = prior.id === 'prior-unknown'
        episode.cards.push({ id: prior.cardId, version: 1, prompt: '甲推开门。', shots: [], assetIds: [] })
        episode.tasks.push({ ...prior, status: 'failed', code: 'SUBMISSION_UNKNOWN', error: '旧错误', ...(recoverable && { canRecover: true }) })
        record.jobs.push({
          ...prior, projectId: project.id, episodeId: episode.id, action: 'video', status: 'failed',
          code: 'SUBMISSION_UNKNOWN', error: '旧错误', ...(recoverable && { canRecover: true }), createdAt: now, updatedAt: now,
        })
      }
      return { result: null, documentChanged: true }
    })

    let submitted = 0
    const message = '当前模型在 AICost 没有可用渠道，可更换视频模型后重试。'
    const app = createScriptVideoRoutes(store, {
      assertScriptVideoFormal: () => {},
      getScriptVideoGeneration: async (taskId: number) => {
        if (taskId === 13) throw new Error('本地状态暂不可用')
        return { taskId, status: 'failed', stage: 'submitting', code: 'VIDEO_FAILED', error: message }
      },
      startScriptVideoGeneration: async () => ({ taskId: 20 + ++submitted, status: 'processing' }),
    } as any)
    const base = `http://localhost/projects/${project.id}`
    const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
    assert.equal((await app.request(`${base}/episodes/${project.episodeId}/lock`, { method: 'POST', headers })).status, 200)
    const submit = (cardId: string, confirmRetryAfterUnknown?: boolean) =>
      app.request(`${base}/episodes/${project.episodeId}/cards/${cardId}/video`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedCardVersion: 1, configId: 1, model: 'aicost-model', aspectRatio: '16:9', resolution: '720P', confirmRetryAfterUnknown }),
      })
    const poll = await app.request(`${base}/video/11`)
    assert.equal(poll.status, 200)
    assert.deepEqual([(await store.getJob(project.id, 'prior-status')).code, submitted], ['VIDEO_FAILED', 0])
    assert.equal((await store.get(project.id)).episodes[0].tasks[0].error, message)

    assert.equal((await submit('retry-card')).status, 201)
    assert.equal((await store.getJob(project.id, 'prior-retry')).code, 'VIDEO_FAILED')
    assert.deepEqual([(await store.get(project.id)).episodes[0].tasks[1].error, submitted], [message, 1])

    const blocked = await submit('unknown-card')
    assert.equal(blocked.status, 409)
    const error = await blocked.json() as any
    assert.equal(error.errorCode, 'SUBMISSION_UNKNOWN')
    assert.match(error.message, /重复计费/)
    assert.doesNotMatch(error.message, /核对服务商/)
    assert.equal(submitted, 1)
    assert.equal((await submit('unknown-card', true)).status, 201)
    const acknowledgedJob = await store.getJob(project.id, 'prior-unknown')
    const acknowledgedTask = (await store.get(project.id)).episodes[0].tasks[2]
    assert.equal(acknowledgedJob.code, 'SUBMISSION_UNKNOWN_ACKNOWLEDGED')
    assert.equal(acknowledgedJob.canRecover, undefined)
    assert.equal(acknowledgedTask.code, 'SUBMISSION_UNKNOWN_ACKNOWLEDGED')
    assert.equal(acknowledgedTask.canRecover, undefined)
  } finally {
    if (previousDb === undefined) delete process.env.SQLITE_PATH
    else process.env.SQLITE_PATH = previousDb
    if (previousData === undefined) delete process.env.HUOBAO_DATA_DIR
    else process.env.HUOBAO_DATA_DIR = previousData
  }
}))

test('空剧本直接新增片段，保存后可预览最终提示词并提交手写分镜', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const { db, schema } = await import('../src/db/index')
  const { id, episodeId } = await store.create('直接制作视频')
  // 新片段应直接存下手写标记，无需依赖旧版编辑器的 ID 格式。
  const cardId = 'manual-direct'
  const prompt = '夕阳落在山路上，镜头缓慢推近。'
  const clientId = randomUUID()
  await store.applyChanges(id, { clientId, sequence: 1, changes: [
    { target: 'card', episodeId, id: cardId, value: {
      id: cardId, title: '新的片段', duration: 5, assetIds: [], manuallyAdded: true, prompt: '',
      shots: [{ id: cardId + '-shot', duration: 5, camera: '', action: '', dialogue: '' }],
    } },
  ] })
  await store.applyChanges(id, { clientId, sequence: 2, changes: [
    { target: 'card', episodeId, id: cardId, fields: { prompt } },
  ] })
  const episode = (await store.get(id)).episodes[0]
  const card = episode.cards[0]
  assert.equal(episode.confirmedScript, '')
  const now = new Date().toISOString()
  const model = 'star-video2.5'
  const { id: configId } = db.insert(schema.aiServiceConfigs).values({
    name: '手写分镜测试', provider: 'libtv', serviceType: 'video', model: JSON.stringify([model]),
    baseUrl: '', apiKey: '', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  const submitted: string[] = []
  const app = createScriptVideoRoutes(store, {
    async startScriptVideoGeneration(input) {
      submitted.push(input.card.prompt)
      return { taskId: 13001, status: 'processing' }
    },
  })
  const selection = { configId, model, aspectRatio: '16:9', resolution: '480p' }
  const post = (suffix: string, body: object) => app.request(`/projects/${id}/episodes/${episodeId}/${suffix}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Script-Video-Session': clientId },
    body: JSON.stringify(body),
  })
  try {
    const preview = await post('final-prompt', { ...selection, cardId, cardVersion: card.version })
    assert.equal(preview.status, 200, await preview.clone().text())
    assert.ok((await preview.json() as any).data.prompt.includes(prompt))
    assert.equal(card.manuallyAdded, true)
    assert.equal((await post('lock', {})).status, 200)
    const result = await post(`cards/${cardId}/video`, { ...selection, expectedCardVersion: card.version })
    assert.equal(result.status, 201, await result.clone().text())
    assert.deepEqual(submitted, [card.prompt])
  } finally {
    const { eq } = await import('drizzle-orm')
    db.delete(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).run()
  }
}))

test('旧版只恢复编辑器手动新增的空剧本片段，不改变普通分镜来源', async () => fixture(async store => {
  const { id } = await store.create('旧手写片段')
  const makeCard = (id: string, shotId = id + '-shot') => ({
    id, title: '改过的标题', duration: 5, assetIds: [], prompt: '远山隐入薄雾。', version: 1, status: 'draft',
    shots: [{ id: shotId, duration: 5, camera: '', action: '', dialogue: '' }],
  })
  await store.mutate(id, record => {
    record.project.episodes[0].cards = [
      makeCard('card-1797745062000-1-abcd1234'), makeCard('card-1797745062000-2-abcd1234', 'shot-1'), makeCard('formal'),
    ]
    return { result: null, documentChanged: true }
  })
  const saved = (await store.get(id)).episodes[0]
  assert.deepEqual(saved.cards.map(card => card.manuallyAdded), [true, undefined, undefined])
  assert.equal(saved.cards[0].prompt, '远山隐入薄雾。')
}))

test('only a new manual production card can submit a free-form prompt without formal validation', async () => fixture(async (store, directory) => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const { ScriptVideoAIError } = await import('../src/services/script-video-types')
  const { getScriptVideoStylePreset, scriptVideoPromptStylePrefix } = await import('../src/services/script-video-style')
  const project = await store.create('手动片段')
  const episode = project.episodes[0]
  const card = { id: 'formal', duration: 5, shots: [], assetIds: [], prompt: '薄雾掠过城门。' }
  episode.script = episode.confirmedScript = '远处有一座城门。'
  episode.confirmed = episode.outlineConfirmed = true
  episode.stage = 'production'
  episode.cards = [{ ...card, manuallyAdded: true }]
  const baseline = await store.update(project.id, project, project.revision)
  assert.equal(baseline.episodes[0].cards[0].manuallyAdded, undefined)

  baseline.episodes[0].cards = [
    { ...baseline.episodes[0].cards[0], manuallyAdded: true },
    { ...card, id: 'manual', manuallyAdded: true, promptNeedsSync: true },
    { ...card, id: 'empty', manuallyAdded: true, prompt: ' ' },
    { ...card, id: 'style-only', manuallyAdded: true, prompt: scriptVideoPromptStylePrefix(getScriptVideoStylePreset('cool')!) },
  ]
  const saved = await store.update(project.id, baseline, baseline.revision)
  assert.equal(saved.episodes[0].cards[0].manuallyAdded, undefined)
  const manual = saved.episodes[0].cards[1]
  assert.equal(manual.manuallyAdded, true)
  assert.equal(manual.promptNeedsSync, false)
  delete manual.manuallyAdded
  await store.update(project.id, saved, saved.revision)

  const restarted = new ScriptVideoStore(directory)
  try {
    const current = await restarted.get(project.id)
    assert.equal(current.episodes[0].cards[1].manuallyAdded, true)
    let formalChecks = 0
    const submitted: string[] = []
    const app = createScriptVideoRoutes(restarted, {
      assertScriptVideoFormal() { formalChecks++; throw new ScriptVideoAIError('FORMAL_REQUIRED', '正式分镜必须通过校验') },
      async startScriptVideoGeneration({ card: submittedCard }: { card: { id: string } }) {
        submitted.push(submittedCard.id)
        return { taskId: 501, status: 'processing' }
      },
    } as any)
    const base = `http://localhost/projects/${project.id}/episodes/${episode.id}`
    const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
    assert.equal((await app.request(`${base}/lock`, { method: 'POST', headers })).status, 200)
    const submit = (id: string) => app.request(`${base}/cards/${id}/video`, { method: 'POST', headers,
      body: JSON.stringify({ expectedCardVersion: current.episodes[0].cards.find((item: { id: string }) => item.id === id).version,
        configId: 1, model: 'test-video', aspectRatio: '16:9', resolution: '720p', manuallyAdded: true }),
    })
    assert.equal((await (await submit('formal')).json() as any).errorCode, 'FORMAL_REQUIRED')
    assert.equal((await (await submit('empty')).json() as any).errorCode, 'PROMPT_REQUIRED')
    assert.equal((await (await submit('style-only')).json() as any).errorCode, 'PROMPT_REQUIRED')
    assert.equal((await submit('manual')).status, 201)
    assert.equal(formalChecks, 1)
    assert.deepEqual(submitted, ['manual'])
  } finally {
    await restarted.close()
  }
}))

test('分镜场次素材待确认时不会提交视频，选择后按正确的场景 ID 提交', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const { resolveScriptVideoAssetBinding } = await import('../src/services/script-video-asset-bindings')
  let project = await store.create('场次素材审核')
  project.assets = ['day', 'night'].map((id, index) => ({
    id, name: `宫门_${index ? '夜间' : '白天'}`, kind: 'scene', assetIdentity: `宫门｜${index ? '夜间' : '白天'}`,
    image: `/static/uploads/${id}.png`,
  }))
  const episode = project.episodes[0]
  episode.script = episode.confirmedScript = '场次：1-01\n场景：宫门\n夜色渐浓。'
  episode.confirmed = episode.outlineConfirmed = true
  episode.cards = [{ id: 'board', title: '门前', duration: 5, status: 'draft', version: 1,
    prompt: '镜头1\n画面与动作：宫门处灯影渐亮。', assetIds: [],
    sourceSceneIds: ['1-01'], assetBindingRequirements: [{ key: 'gate', kind: 'scene', label: '宫门', sceneId: '1-01', candidateIds: ['day', 'night'] }],
    shots: [{ id: 'first', duration: 5, camera: '固定', action: '宫门处灯影渐亮。', dialogue: '无对白。', visualAssetIds: [] }],
  }]
  project = await store.update(project.id, project, project.revision)
  const submissions: string[][] = []
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal: () => {},
    startScriptVideoGeneration: async ({ card }) => { submissions.push(card.assetIds); return { taskId: 512, status: 'processing' } },
  } as Parameters<typeof createScriptVideoRoutes>[1])
  const root = `http://localhost/projects/${project.id}/episodes/${project.episodeId}`
  const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
  assert.equal((await app.request(`${root}/lock`, { method: 'POST', headers })).status, 200)
  const submit = () => app.request(`${root}/cards/board/video`, { method: 'POST', headers, body: JSON.stringify({
    expectedCardVersion: project.episodes[0].cards[0].version, configId: 1, model: 'test-video', aspectRatio: '16:9', resolution: '720p',
  }) })
  const rejected = await submit()
  assert.equal(rejected.status, 422)
  assert.equal((await rejected.json() as { errorCode: string }).errorCode, 'ASSET_BINDING_REQUIRED')
  assert.deepEqual(submissions, [])
  project.episodes[0].cards[0] = resolveScriptVideoAssetBinding(project.episodes[0].cards[0], 'gate', 'night', project.assets)
  project = await store.update(project.id, project, project.revision, headers['X-Script-Video-Session'])
  const accepted = await submit()
  assert.equal(accepted.status, 201, await accepted.clone().text())
  assert.deepEqual(submissions, [['night']])
}))

test('视频提交默认需要参考音频，只有显式开启才允许模型配音', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  let project = await store.create('对白与心声音频')
  const episodeId = project.episodeId
  const dialogue = '@阿宁：“我来了。”；@小禾（OS）：“她总算来了。”；音效：风吹树叶。'
  project.assets = [
    { id: 'a', name: '阿宁', kind: 'character', image: '/static/uploads/a.png' },
    { id: 'b', name: '小禾', kind: 'character', image: '/static/uploads/b.png', voiceMode: 'model' },
    { id: 'c', name: '阿川', kind: 'character', image: '/static/uploads/c.png' },
  ]
  const episode = project.episodes[0]
  episode.script = episode.confirmedScript = '阿宁说话，小禾心想，阿川没有出声。'
  episode.confirmed = episode.outlineConfirmed = true
  episode.cards = [{
    id: 'c1', title: '碰面', duration: 5, assetIds: ['a', 'b', 'c'], status: 'draft', version: 1,
    prompt: `镜头 01（0–5秒）\n画面与动作：@阿宁问候，@小禾和@阿川静立。\n对白／音效：${dialogue}`,
    shots: [{ duration: 5, dialogue }],
  }, voiceCard('unbound', project.assets[2], '巡夜人（OS）：“有人来过。”')]
  project = await store.update(project.id, project, project.revision)
  let submitted = 0
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal: () => {},
    startScriptVideoGeneration: async () => { submitted++; return { taskId: 501, status: 'processing' } },
  } as any)
  const root = `http://localhost/projects/${project.id}/episodes/${episodeId}`
  const session = randomUUID()
  const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': session }
  assert.equal((await app.request(`${root}/lock`, { method: 'POST', headers })).status, 200)
  const submit = (cardId = 'c1') => app.request(`${root}/cards/${cardId}/video`, { method: 'POST', headers, body: JSON.stringify({
    expectedCardVersion: project.episodes[0].cards.find((card: { id: string }) => card.id === cardId)!.version,
    configId: 1, model: 'test-video', aspectRatio: '16:9', resolution: '720p',
  }) })

  const rejected = await submit()
  assert.equal(rejected.status, 422)
  const { errorCode, message } = await rejected.json() as { errorCode: string; message: string }
  assert.equal(errorCode, 'VOICE_REFERENCE_REQUIRED')
  assert.match(message, /阿宁.*上传角色参考音频/u)
  assert.doesNotMatch(message, /小禾|阿川|音效/u)
  const unbound = await submit('unbound')
  assert.equal(unbound.status, 422)
  assert.match((await unbound.json() as { message: string }).message, /巡夜人/u)
  assert.equal(submitted, 0)
  assert.deepEqual(await store.listJobs(project.id), [])
  assert.deepEqual((await store.get(project.id)).episodes[0].tasks, [])

  project.assets[0].voiceAudio = { url: '/static/uploads/a.wav', name: '阿宁.wav' }
  project = await store.update(project.id, project, project.revision, session)
  assert.equal((await submit()).status, 201)
  assert.equal(submitted, 1)
}))

test('in-flight renders ignore other model selections and only their own audio change makes them historic', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const project = await store.create('出片时核对各自音频')
  const lead = voiceAsset('lead', '阿宁')
  const other = { id: 'other', name: '小禾', kind: 'character', image: '/static/uploads/other.png', voiceMode: 'model' as const }
  project.assets = [lead, other]
  const episode = project.episodes[0]
  episode.script = episode.confirmedScript = '阿宁说：“我回来了。”小禾想：“轮到我了。”'
  episode.confirmed = episode.outlineConfirmed = true
  episode.modelName = 'seedance2.5-ae-480p'
  episode.modelProvider = 'aicost'
  const scene = '院落（唯一空间）'
  episode.cards = [
    { ...voiceCard('changed', lead, '@阿宁：“我回来了。”'), scene, ending: '阿宁站在门边。下一段从本段尾帧继续。' },
    { ...voiceCard('continued', lead, '无对白。'), scene, opening: '同一镜头续接上一段尾帧，阿宁站在门边。' },
    voiceCard('independent', other, '@小禾（OS）：“轮到我了。”'),
  ]
  await store.update(project.id, project, project.revision)

  let nextTaskId = 530
  const complete = new Set<number>()
  const submittedPrompts: string[] = []
  let continuedFrom: number | undefined
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal: () => {},
    startScriptVideoGeneration: async ({ card, continuationSource }: { card: { prompt: string }; continuationSource?: { previousTaskId: number } }) => {
      submittedPrompts.push(card.prompt)
      continuedFrom = continuationSource?.previousTaskId
      return { taskId: ++nextTaskId, status: 'processing' }
    },
    getScriptVideoGeneration: async (taskId: number) => complete.has(taskId)
      ? { taskId, status: 'completed', stage: 'complete', videoUrl: `/static/videos/task-${taskId}.mp4` }
      : { taskId, status: 'processing', stage: 'polling' },
  } as any)
  const base = `http://localhost/projects/${project.id}`
  const root = `${base}/episodes/${episode.id}`
  const session = randomUUID()
  const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': session }
  assert.equal((await app.request(`${root}/lock`, { method: 'POST', headers })).status, 200)
  const submit = async (id: string) => {
    const current = await store.get(project.id)
    const card = current.episodes[0].cards.find((item: { id: string }) => item.id === id)!
    const response = await app.request(`${root}/cards/${id}/video`, { method: 'POST', headers, body: JSON.stringify({
      expectedCardVersion: card.version, configId: 1, model: episode.modelName, aspectRatio: '16:9', resolution: '480P',
    }) })
    const payload = await response.json() as { data: { taskId: number } }
    assert.equal(response.status, 201, JSON.stringify(payload))
    return payload.data.taskId
  }
  const finish = async (taskId: number) => {
    complete.add(taskId)
    assert.equal((await app.request(`${base}/video/${taskId}`)).status, 200)
  }

  const originalTask = await submit('changed')
  await finish(originalTask)
  const changedTask = await submit('changed')
  const independentTask = await submit('independent')
  await store.mutate(project.id, ({ project, jobs }) => {
    // Under the prior digest, the same model source was used for an unset mode.
    jobs.find(item => item.taskId === independentTask)!.videoDigestVersion = 7
    delete project.assets[1].voiceMode
    return { result: null, documentChanged: true }
  })
  const before = await store.get(project.id)
  const changed = structuredClone(before)
  changed.assets[0].voiceAudio.url = '/static/uploads/lead-new.wav'
  changed.assets.push({ id: 'unreferenced', name: '石碑', kind: 'prop', image: '/static/uploads/unreferenced.png' })
  // The user can switch models while earlier paid tasks are still processing.
  changed.episodes[0].modelName = 'jimeng-seedance-2.5'
  changed.episodes[0].modelProvider = 'jimeng'
  changed.episodes[0].resolution = '720P'
  const saved = await store.update(project.id, changed, before.revision, session)
  assert.deepEqual(saved.episodes[0].cards.map((card: { version: number }) => card.version),
    before.episodes[0].cards.map((card: { version: number }) => card.version))

  await finish(changedTask)
  await finish(independentTask)
  const result = (await store.get(project.id)).episodes[0]
  assert.equal(result.cards[0].status, 'ready')
  assert.equal(result.cards[0].videoUrl, `/static/videos/task-${originalTask}.mp4`)
  const historical = result.tasks.find((task: { taskId: number }) => task.taskId === changedTask)
  assert.equal(historical.status, 'completed')
  assert.equal(historical.videoUrl, `/static/videos/task-${changedTask}.mp4`)
  assert.equal(historical.staleResult, true)
  assert.equal(result.cards[2].status, 'ready')
  assert.equal(result.cards[2].videoUrl, `/static/videos/task-${independentTask}.mp4`)
  await submit('continued')
  assert.equal(continuedFrom, undefined)

  const beforeLegacy = await store.get(project.id)
  beforeLegacy.assets = beforeLegacy.assets.filter(asset => asset.id !== 'unreferenced')
  beforeLegacy.assets[1].voiceMode = 'model'
  beforeLegacy.episodes[0].modelName = episode.modelName
  beforeLegacy.episodes[0].modelProvider = episode.modelProvider
  beforeLegacy.episodes[0].resolution = '480P'
  await store.update(project.id, beforeLegacy, beforeLegacy.revision, session)
  const legacyTask = await submit('independent')
  await store.mutate(project.id, ({ project, jobs }) => {
    const job = jobs.find(item => item.taskId === legacyTask)!
    assert.equal(job.videoDigestVersion, 10)
    // Captured from the previous release for this exact legacy fixture.
    job.baseDigest = '6f050eae23c54670cc11d634a05d6095509d45a8ca0913f4a359b7732ab55ab8'
    job.videoDigestVersion = 4
    // The version-4 digest was recorded before projects had a video prompt mode.
    delete project.settings?.videoPromptMode
    // An unset mode used the same model voice source under version 4.
    delete project.assets[1].voiceMode
    return { result: null, documentChanged: true }
  })
  await finish(legacyTask)
  const legacy = (await store.get(project.id)).episodes[0]
  assert.equal(legacy.cards[2].status, 'ready')
  assert.equal(legacy.cards[2].videoUrl, `/static/videos/task-${legacyTask}.mp4`)
  assert.match(legacy.cards[2].prompt, /@小禾\(OS\) ：“轮到我了。”/u)
  assert.equal(legacy.cards[2].shots[0].dialogue, '@小禾（OS）：“轮到我了。”')
  assert.ok(submittedPrompts.some(prompt => /@小禾\(OS\) ：“轮到我了。”/u.test(prompt)))
  for (const prompt of submittedPrompts) assert.doesNotMatch(prompt, /角色闭口|嘴唇不动|不对口型/u)
}))

test('concurrent same-scene segments submit independently and manual references pin a saved take', async () => fixture(async (store) => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const project = await store.create('跨段尾帧')
  const scene = '院落（唯一空间）'
  const shot = { duration: 5, camera: '近景，平视，固定', action: '小旗半抬右手扶住门闩。', dialogue: '' }
  const card = { version: 1, duration: 5, scene, assetIds: [], shots: [shot], prompt: '全段 5 秒。' }
  await store.mutate(project.id, ({ project }) => {
    const episode = project.episodes[0]
    episode.script = episode.confirmedScript = '小旗抬手扶住门闩。'
    episode.confirmed = true
    episode.cards = [
      { ...card, id: 'prior', shots: [{ ...shot, duration: 2.5 }, { ...shot, duration: 2.5 }],
        ending: '小旗半抬右手扶住门闩。下一段从本段尾帧继续。' },
      { ...card, id: 'next', opening: '同一镜头续接上一段尾帧，小旗半抬右手扶住门闩。' },
      { ...card, id: 'cut', scene: '书房（唯一空间）', opening: '切场，书房里旁人正在等待。' },
    ]
    return { result: null, documentChanged: true }
  })
  const complete = new Set<number>()
  const submitted: Array<{ cardId: string; duration?: number; source?: unknown }> = []
  const lookedUp: number[] = []
  const app = createScriptVideoRoutes(store, {
    assertScriptVideoFormal: () => {},
    getScriptVideoGeneration: async (taskId: number) => {
      lookedUp.push(taskId)
      return complete.has(taskId)
        ? { taskId, status: 'completed', stage: 'completed', videoUrl: `/static/videos/task-${taskId}.mp4` }
        : { taskId, status: 'processing', stage: 'polling' }
    },
    startScriptVideoGeneration: async ({ card, duration, continuationSource }: any) => {
      submitted.push({ cardId: card.id, source: continuationSource, ...(duration === undefined ? {} : { duration }) })
      return { taskId: 30 + submitted.length, status: 'processing' }
    },
  } as any)
  const base = `http://localhost/projects/${project.id}`
  const episode = `${base}/episodes/${project.episodeId}`
  const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': randomUUID() }
  assert.equal((await app.request(`${episode}/lock`, { method: 'POST', headers })).status, 200)
  const submit = (id: string, duration?: number) => app.request(`${episode}/cards/${id}/video`, { method: 'POST', headers,
    body: JSON.stringify({ expectedCardVersion: 1, configId: 1, model: 'test-video', aspectRatio: '16:9', resolution: '720p', duration }) })
  const finish = async (taskId: number) => {
    complete.add(taskId)
    assert.equal((await app.request(`${base}/video/${taskId}`)).status, 200)
  }
  const taskId = async (response: Response) => {
    assert.equal(response.status, 201, await response.clone().text())
    return (await response.json() as any).data.taskId as number
  }

  const [prior, next] = await Promise.all([submit('prior', 9), submit('next')])
  const [priorTask, nextTask] = await Promise.all([taskId(prior), taskId(next)])
  assert.deepEqual(lookedUp, [], '提交下一段不查询上一段的生成结果')
  assert.deepEqual(submitted.find(item => item.cardId === 'next'), { cardId: 'next', source: undefined })
  assert.deepEqual(submitted.find(item => item.cardId === 'prior'), { cardId: 'prior', duration: 9, source: undefined })
  assert.equal((await submit('next')).status, 409, '同一段仍不重复提交')
  await finish(priorTask)
  await store.mutate(project.id, ({ project }) => {
    project.episodes[0].cards[0].ending = '上一段描述改动。'
    return { result: null, documentChanged: true }
  })
  await finish(nextTask)
  assert.equal((await store.get(project.id)).episodes[0].cards[1].videoUrl, `/static/videos/task-${nextTask}.mp4`)
  const priorUrl = `/static/videos/task-${priorTask}.mp4`
  const otherTab = randomUUID()
  store.queue.reserve(project.id, project.episodeId, otherTab, 'quote-predecessor', ['prior'])
  await store.mutate(project.id, ({ project }) => {
    project.episodes[0].cards[1].referenceFrameSettings = { tail: { mode: 'manual', videoUrl: priorUrl, seconds: 2 } }
    return { result: null, documentChanged: true }
  })
  try {
    await taskId(await submit('next'))
  } finally {
    store.queue.release(project.id, project.episodeId, otherTab, 'quote-predecessor')
  }
  assert.deepEqual(submitted.at(-1)?.source, { previousCardId: 'prior', previousTaskId: priorTask, videoUrl: priorUrl, manualSeconds: 2 })
}))

test('concurrent editors can save fields; legacy whole PUT still needs its revision', async () => fixture(async store => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  let project = await store.create('协作项目', STYLE)
  const first = project.episodeId, second = 'episode-2'
  project.episodes.push({ ...project.episodes[0], id: second, number: 2, cards: [], script: 'other episode' })
  project.episodes[0].cards.push({ id: 'c', prompt: '镜头', assetIds: [], shots: [{ id: 's', camera: '固定', duration: 2 }] })
  project = await store.update(project.id, project, project.revision)
  const app = createScriptVideoRoutes(store)
  const request = (url: string, method = 'GET', session?: string, body?: unknown) => app.request(url, {
    method, headers: { 'Content-Type': 'application/json', ...(session && { 'X-Script-Video-Session': session }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const base = '/projects/' + project.id
  const a = randomUUID(), b = randomUUID()
  const legacyHeartbeat = await request(base + '/episodes/' + first + '/lock', 'POST', a)
  assert.equal(legacyHeartbeat.status, 200)
  assert.deepEqual((await (await request(base + '/episode-locks', 'GET', b)).json() as any).data, {})
  const directory = (await (await request('/projects?view=summary')).json() as any).data
  assert.deepEqual(Object.keys(directory[0]).sort(), ['id', 'revision', 'title'])
  const summary = (await (await request(base + '?view=summary')).json() as any).data
  assert.deepEqual(summary.episodes.map((ep: any) => ep.cardCount), [1, 0])
  for (const ep of summary.episodes) assert.ok(!('script' in ep) && !('cards' in ep))
  const patch = (clientId: string, sequence: number, changes: any[], loadedEpisodeIds?: string[]) =>
    request(base + '/changes', 'PATCH', clientId, { clientId, sequence, changes, loadedEpisodeIds })
  const set = (id: string, fields: Record<string, unknown>) => ({ target: 'episode', id, fields })
  const [one, two] = await Promise.all([patch(a, 1, [set(first, { script: '甲脚本' })]), patch(b, 1, [set(first, { title: '乙标题' })])])
  assert.equal(one.status, 200)
  assert.equal(two.status, 200)
  const changed = await patch(a, 2, [set(first, { script: '新脚本' }), { target: 'card', episodeId: first, id: 'c', fields: { prompt: '新分镜' } }], [first, second])
  const ack = (await changed.json() as any).data
  assert.equal(ack.sequence, 2)
  assert.deepEqual(ack.episodes.map((ep: any) => ep.id), [first, second])
  assert.equal(ack.episodes[0].title, '乙标题')
  assert.ok(ack.episodes[0].cards[0].prompt.endsWith('新分镜'))
  const duplicate = await patch(a, 1, [set(first, { script: '过时重放' })])
  assert.equal((await duplicate.json() as any).data.revision, ack.revision)
  const get = async (id: string) => (await (await request(base + '/episodes/' + id)).json() as any).data
  assert.equal((await get(first)).episode.script, '新脚本')
  assert.equal((await get(second)).episode.script, 'other episode')
  assert.equal((await get(second)).episodeRevision, 1)
  const shotEdit = await patch(b, 2, [{ target: 'shot', episodeId: first, cardId: 'c', id: 's', fields: { camera: '缓慢跟拍', duration: 4 } }])
  const changedCard = (await shotEdit.json() as any).data.episodes[0].cards[0]
  assert.equal(changedCard.shots[0].camera, '缓慢跟拍')
  assert.equal(changedCard.duration, 4)
  assert.equal((await request(base, 'PUT', a, { project, expectedRevision: project.revision })).status, 409)
  assert.equal((await request(base + '/changes', 'PATCH', a, { expectedUser: 'another-user', clientId: a, sequence: 3, changes: [] })).status, 403)
  assert.equal((await patch(a, 3, [{ target: 'card', episodeId: first, id: 'c', fields: { videoUrl: 'forged' } }])).status, 400)
}))

test('episode restore returns only the latest review, latest text run and live text job', async () => fixture(async store => {
  const project = await store.create('任务恢复')
  await store.mutateEpisode(project.id, project.episodeId, ({ jobs }) => {
    const time = new Date().toISOString()
    for (const [id, action, status] of [
      ['old', 'storyboard', 'failed'], ['review', 'review', 'completed'], ['active', 'outline', 'running'],
      ['new', 'revisions', 'failed'], ['video', 'video', 'running'],
    ] as const) jobs.push({      id, action, status, projectId: project.id, episodeId: project.episodeId,
      createdAt: time, updatedAt: time, result: { id }, resumeKey: 'private'    })
    return { result: null }
  })
  const jobs = await store.listJobs(project.id, project.episodeId, true)
  assert.deepEqual(jobs.map(job => [job.id, job.result]), [['review', { id: 'review' }], ['active', undefined], ['new', undefined]])
  assert.ok(jobs.every(job => !('resumeKey' in job)))
}))

test('pending server reservations protect deletion and allow normal edits until release', async () => fixture(async store => {
  let project = await store.create('等待生成')
  const episodeId = project.episodeId, session = randomUUID(), requestId = randomUUID()
  project.episodes[0].cards = [{ id: 'c', prompt: '输入', assetIds: [], shots: [] }]
  project = await store.update(project.id, project, project.revision)
  store.queue.reserve(project.id, episodeId, session, requestId, ['c'])
  const clientId = randomUUID()
  const edited = await store.applyChanges(project.id, {    clientId, sequence: 1, changes: [
      { target: 'card', episodeId, id: 'c', fields: { title: '等待时仍可编辑' } },
    ]  })
  const current = await store.get(project.id)
  current.episodes[0].cards = []
  const running = (error: unknown) => error instanceof ScriptVideoStoreError && error.code === 'VIDEO_RUNNING'
  await assert.rejects(store.update(project.id, current, edited.revision), running)
  await assert.rejects(store.applyChanges(project.id, {    clientId, sequence: 2, changes: [
      { target: 'card', episodeId, id: 'c', remove: true },
    ]  }), running)
  await assert.rejects(store.applyChanges(project.id, {    clientId, sequence: 2, changes: [
      { target: 'episode', id: episodeId, remove: true },
    ]  }), running)
  await assert.rejects(store.delete(project.id), running)
  store.queue.release(project.id, episodeId, session, requestId)
  assert.equal((await store.applyChanges(project.id, {    clientId, sequence: 2, changes: [
      { target: 'card', episodeId, id: 'c', remove: true },
    ]  })).episodes[0].cards.length, 0)
}))

test('episode deletion removes its jobs and keeps project assets when the last episode is deleted', async () => fixture(async store => {
  const project = await store.create('删除分集')
  const first = project.episodeId, second = 'other-episode'
  const clientId = randomUUID(), viewer = randomUUID()
  const asset = { id: 'shared-asset', name: '共用道具', kind: 'prop', image: '/static/shared.png' }
  project.assets = [asset]
  project.episodes.push({ ...project.episodes[0], id: second, number: 2 })
  await store.update(project.id, project, project.revision)
  await store.mutate(project.id, record => {
    for (const [episodeId, id] of [[first, 'done-first'], [second, 'done-second']]) {
      record.jobs.push({ id, projectId: project.id, episodeId, action: 'storyboard', status: 'completed', createdAt: '', updatedAt: '' })
    }
    return { result: undefined }
  })

  const command = { clientId, sequence: 1, changes: [{ target: 'episode' as const, id: first, remove: true }] }
  const extraction = await store.assetExtractionJobsFor(project.id)
  const { job } = extraction.start(project.id, { sources: [{ title: '第一集', script: '测试剧本' }], existingAssets: [] })
  await assert.rejects(store.applyChanges(project.id, command, '', viewer), { code: 'PROJECT_BUSY' })
  extraction.cancel(project.id, job.id)
  const deleted = await store.applyChanges(project.id, command, '', viewer)
  assert.deepEqual(deleted.project.episodes.map(episode => episode.id), [second])
  assert.equal(deleted.project.episodeId, second)
  assert.deepEqual(deleted.project.assets, [asset])
  await assert.rejects(store.episode(project.id, first), { code: 'NOT_FOUND' })
  assert.deepEqual((await store.listJobs(project.id)).map(job => job.id), ['done-second'])
  assert.equal((await store.applyChanges(project.id, command, '', viewer)).revision, deleted.revision)
  await assert.rejects(store.applyChanges(project.id, {
    clientId: randomUUID(), sequence: 1,
    changes: [{ target: 'episode', id: first, value: { id: first, title: '由旧草稿恢复' } }],
  }), { code: 'CHANGE_CONFLICT' })

  const remaining = await store.get(project.id)
  remaining.episodes = []
  remaining.episodeId = ''
  const empty = await store.update(project.id, remaining, remaining.revision, viewer)
  assert.equal(empty.episodeId, '')
  assert.deepEqual(empty.assets, [asset])
  assert.deepEqual(await store.listJobs(project.id), [])
}))

test('single-episode writes and directory edits never decode an unloaded episode', async () => fixture(async (store, directory) => {
  const project = await store.create('拆分存储')
  const own = project.episodeId
  project.episodes.push({ ...project.episodes[0], id: 'unloaded', number: 2, script: '只读校验' })
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    // A JSON parse of this unrelated row would fail immediately.
    db.prepare('UPDATE episodes SET document=? WHERE project_id=? AND id=?').run('undecodable', project.id, 'unloaded')
    // Legacy summaries missing hasScript are backfilled on startup without decoding invalid rows or touching document at runtime.
    db.prepare("UPDATE episodes SET summary=json_remove(summary,'$.hasScript','$.hasStoryboard') WHERE project_id=? AND id=?").run(project.id, own)
    db.close()
    const reopened = new ScriptVideoStore(directory)
    try {
      const summaryAfterMigration = await reopened.summary(project.id)
      assert.equal(summaryAfterMigration.episodes.find(ep => ep.id === own)?.hasScript, false)
    } finally {
      await reopened.close()
    }
    const verifyDb = new Database(join(directory, 'workspace.sqlite3'))
    try {
      const clientId = randomUUID()
      assert.equal((await store.episode(project.id, own)).episode.id, own)
      const unloadedSummary = (await store.summary(project.id)).episodes
      assert.equal(unloadedSummary.length, 2)
      assert.equal(unloadedSummary.find(ep => ep.id === 'unloaded')?.hasScript, true)
      const saved = await store.applyChanges(project.id, {      clientId, sequence: 1, changes: [
          { target: 'episode', id: own, fields: { title: '独立改动' } },
          { target: 'episode', id: 'new', value: { id: 'new', script: '第三集' } },
          { target: 'episode', order: ['unloaded', 'new', own] },
        ]    })
      assert.deepEqual(saved.project.episodes.map(ep => ep.id), ['unloaded', 'new', own])
      assert.deepEqual(saved.episodes.map(ep => ep.title), ['独立改动', '未命名分集'])
      assert.deepEqual(verifyDb.prepare('SELECT document, revision FROM episodes WHERE project_id=? AND id=?').get(project.id, 'unloaded'),
        { document: 'undecodable', revision: 1 })
    } finally { verifyDb.close() }
  } catch (err) { db.close(); throw err }
}))

test('shared edits propagate to unloaded episodes and offline references cannot revive a deleted asset', async () => fixture(async store => {
  const project = await store.create('共享资产', STYLE)
  const second = 'unloaded', cardId = 'cut'
  project.assets = [{ id: 'prop', name: '玉玺', kind: 'prop', image: '/static/prop.png' }]
  project.episodes.push({    ...project.episodes[0], id: second, cards: [{
      id: cardId, prompt: '镜头：@玉玺。', assetIds: ['prop'], openingAssetIds: ['prop'],
      shots: [{ id: 'shot', camera: '特写@玉玺', action: '@玉玺落下', visualAssetIds: ['prop'] }],
      promptVersions: [{ prompt: '旧版本@玉玺' }],
    }], production: { stylePreset: STYLE }  })
  await store.update(project.id, project, project.revision)
  const clientId = randomUUID()
  const changed = await store.applyChanges(project.id, {    clientId, sequence: 1, changes: [
      { target: 'asset', id: 'prop', fields: { name: '金印' } }, { target: 'project', fields: { 'settings.stylePreset': STYLE_TWO } },
    ]  })
  assert.equal(changed.episodes.length, 0)
  const episode = (await store.episode(project.id, second)).episode
  assert.equal(episode.production.stylePreset.name, STYLE_TWO.name)
  assert.ok(episode.cards[0].prompt.includes('@金印'))
  assert.equal(episode.cards[0].promptVersions[0].prompt, '旧版本@玉玺')
  await store.applyChanges(project.id, { clientId, sequence: 2, changes: [{ target: 'asset', id: 'prop', remove: true }] })
  const card = (await store.episode(project.id, second)).episode.cards[0]
  assert.deepEqual([card.assetIds, card.openingAssetIds, card.shots[0].visualAssetIds], [[], [], []])
  await assert.rejects(store.applyChanges(project.id, {    clientId, sequence: 3, changes: [
      { target: 'card', id: cardId, episodeId: second, fields: { assetIds: ['prop'] } },
    ]  }), (error: unknown) => error instanceof ScriptVideoStoreError && error.code === 'ASSET_REMOVED')
  assert.deepEqual((await store.episode(project.id, second)).episode.cards[0].assetIds, [])
}))

test('character voice binding works while another episode is open without overwriting its edits', async () => fixture(async (store) => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const owner = randomUUID(), other = randomUUID()
  let project = await store.create('共享角色声音')
  const first = project.episodeId, second = 'episode-2'
  project.episodes.push({ ...project.episodes[0], id: second, number: 2 })
  project.assets = [
    { id: 'lead', name: '阿宁', kind: 'character', image: '/static/uploads/lead.png' },
    { id: 'palace', name: '宫殿', kind: 'scene', image: '/static/uploads/palace.png' },
  ]
  project = await store.update(project.id, project, project.revision)
  const otherDraft = structuredClone(project)
  otherDraft.episodes[1].script = '另一个标签页正在编辑这集'
  await store.update(project.id, otherDraft, project.revision, other)

  const app = createScriptVideoRoutes(store)
  const bind = (session: string, episodeId: string, assetId: string, body: unknown) =>
    app.request(`/projects/${project.id}/episodes/${episodeId}/assets/${assetId}/voice`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'X-Script-Video-Session': session },
      body: JSON.stringify(body),
    })
  const audio = { url: '/static/uploads/lead.wav', name: '角色参考.wav', mimeType: 'audio/wav' }
  const upload = { field: 'voiceAudio', expected: null, value: audio }
  const legacySave = await store.get(project.id)
  legacySave.assets[0].voiceAudio = audio
  await store.update(project.id, legacySave, legacySave.revision, owner)
  assert.equal((await bind(other, first, 'lead', upload)).status, 200)
  const attached = await bind(owner, first, 'lead', upload)
  assert.equal(attached.status, 200)
  const after = await store.get(project.id)
  assert.deepEqual(after.assets[0].voiceAudio, audio)
  assert.equal(after.episodes[1].script, otherDraft.episodes[1].script)
  assert.equal((await bind(owner, first, 'lead', upload)).status, 200)
  assert.equal((await store.get(project.id)).revision, after.revision)
  assert.equal((await bind(other, second, 'lead', { ...upload, value: { ...audio, url: '/static/uploads/new.wav' } })).status, 200)
  assert.equal((await bind(owner, first, 'palace', upload)).status, 400)
  assert.equal((await bind(owner, first, 'lead', { field: 'image', expected: null, value: 'elsewhere' })).status, 400)

  await store.mutate(project.id, ({ jobs }) => {
    jobs.push({ id: 'text-job', projectId: project.id, episodeId: second, action: 'storyboard', status: 'running',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    return { result: null }
  })
  const remove = { field: 'voiceAudio', expected: audio, value: null }
  const busy = await bind(owner, first, 'lead', remove)
  assert.equal(busy.status, 200)
  await store.mutate(project.id, ({ jobs }) => {
    jobs[0].status = 'completed'
    return { result: null }
  })
  assert.equal((await bind(owner, first, 'lead', remove)).status, 200)
  assert.equal((await bind(owner, first, 'lead', { field: 'voiceMode', expected: null, value: 'model' })).status, 200)
  const restored = await store.get(project.id)
  assert.equal(restored.assets[0].voiceAudio, undefined)
  assert.equal(restored.assets[0].voiceMode, 'model')
  assert.deepEqual((await store.update(project.id, { ...restored, assets: [] }, restored.revision, owner)).assets, [])
}))

test('episode video polling batches active tasks without rewriting progress, and finalizes once', async () => fixture(async (store, directory) => {
  const { createScriptVideoRoutes } = await import('../src/routes/script-video')
  const project = await store.create('视频状态批量查询')
  const first = project.episodeId, second = 'episode-2'
  await store.mutate(project.id, ({ project, jobs }) => {
    const initial = project.episodes[0]
    project.episodes.push({ ...initial, id: second, number: 2, tasks: [] })
    const now = new Date().toISOString()
    for (const [index, episode] of project.episodes.entries()) {
      for (const taskId of index === 0 ? [101, 102] : [103, 104]) {
        const id = `job-${taskId}`
        episode.tasks.push({ id, taskId, status: 'processing' })
        jobs.push({ id, taskId, projectId: project.id, episodeId: episode.id,
          action: 'video', status: 'running', createdAt: now, updatedAt: now })
      }
    }
    return { result: null, documentChanged: true }
  })
  const videoStates = new Map<number, Omit<ScriptVideoGenerationStatus, 'taskId'>>()
  const queried: number[] = []
  const app = createScriptVideoRoutes(store, {
    getScriptVideoGeneration: async (taskId: number) => {
      queried.push(taskId)
      return { taskId, ...(videoStates.get(taskId) || { status: 'processing', stage: 'polling' }) }
    },
  } as any)
  const base = `http://localhost/projects/${project.id}`
  const endpoint = `${base}/episodes/${first}/video-status`
  const getData = async (url: string) => {
    const response = await app.request(url)
    assert.equal(response.status, 200)
    return (await response.json() as any).data
  }
  const observer = new Database(join(directory, 'workspace.sqlite3'), { readonly: true })
  const diskVersion = () => observer.pragma('data_version', { simple: true })
  let marked = diskVersion()
  const revision = (await store.get(project.id)).revision
  assert.deepEqual((await getData(endpoint)).tasks.map((task: any) => task.taskId), [101, 102])
  assert.deepEqual(queried, [101, 102])
  assert.deepEqual((await getData(`${base}/jobs?episodeId=${first}`)).map((job: any) => job.taskId), [101, 102])
  assert.equal((await getData(`${base}/video/101`)).status, 'processing')
  assert.equal(diskVersion(), marked)

  videoStates.set(101, { status: 'completed', stage: 'completed', videoUrl: '/static/videos/video.mp4' })
  videoStates.set(102, { status: 'failed', stage: 'failed', code: 'VIDEO_FAILED', error: '视频生成失败' })
  const [activity] = await Promise.all([getData(base + '/episodes/' + first + '/activity'), getData(endpoint)])
  assert.deepEqual(activity.activeCardIds, [])
  assert.deepEqual(activity.tasks.map((task: any) => task.status), ['completed', 'failed'])
  const settled = await store.get(project.id)
  assert.equal(settled.revision, revision + 1)
  assert.deepEqual(settled.episodes[0].tasks.map((task: any) => task.status), ['completed', 'failed'])
  assert.equal(settled.episodes[0].tasks[0].videoUrl, '/static/videos/video.mp4')
  assert.equal(settled.episodes[0].tasks[1].code, 'VIDEO_FAILED')
  assert.deepEqual(settled.episodes[1].tasks.map((task: any) => task.status), ['processing', 'processing'])
  marked = diskVersion()
  assert.deepEqual(await getData(endpoint), { tasks: [] })
  assert.equal((await getData(`${base}/video/101`)).status, 'completed')
  assert.equal(diskVersion(), marked)

  observer.close()
  videoStates.set(103, { status: 'completed', stage: 'completed', videoUrl: '/static/videos/offline.mp4' })
  const reopened = await getData(base)
  assert.deepEqual(reopened.episodes[1].tasks.map((task: any) => task.status), ['completed', 'processing'])
  assert.equal(reopened.revision, revision + 2)
  assert.equal((await app.request(base, { method: 'DELETE' })).status, 409)
  videoStates.set(104, { status: 'failed', stage: 'failed', code: 'VIDEO_FAILED' })
  assert.equal((await app.request(base, { method: 'DELETE' })).status, 200)
}))

test('replacing an asset image or adding a prompt-scoped upload skips decoding unrelated episodes', async () => fixture(async (store, directory) => {
  const project = await store.create('换图快速路径')
  const own = project.episodeId
  const untouched = 'unrelated-episode'
  project.assets = [
    { id: 'hero', name: '林青', kind: 'character', image: '/static/uploads/old-hero.png' },
    { id: 'sword', name: '古剑', kind: 'prop', image: '/static/uploads/sword.png' },
  ]
  project.episodes[0].cards = [{
    id: 'card-1', duration: 4, version: 1, assetIds: ['hero'],
    prompt: '镜头 01（0–4秒）\n画面与动作：@林青 拔刀。',
    shots: [{ id: 's1', duration: 4, action: '林青拔刀', visualAssetIds: ['hero'] }],
  }]
  project.episodes.push({
    ...project.episodes[0],
    id: untouched,
    number: 2,
    cards: [{
      id: 'card-2', duration: 4, version: 1, assetIds: ['sword'],
      prompt: '镜头 01（0–4秒）\n画面与动作：@古剑 落桌。',
      shots: [{ id: 's2', duration: 4, action: '古剑落桌', visualAssetIds: ['sword'] }],
    }],
  })
  await store.update(project.id, project, project.revision)
  const db = new Database(join(directory, 'workspace.sqlite3'))
  try {
    // 故意把未引用 hero 的第 2 集写成不可解析 JSON，验证换图快速路径不会全库解码未关联分集
    db.prepare('UPDATE episodes SET document=? WHERE project_id=? AND id=?').run('undecodable-unrelated-episode', project.id, untouched)
    const clientId = randomUUID()
    const replaced = await store.applyChanges(project.id, {
      clientId,
      sequence: 1,
      changes: [{ target: 'asset', id: 'hero', fields: { image: '/static/uploads/new-hero.png' } }],
    })
    assert.equal(replaced.project.assets.find(asset => asset.id === 'hero')?.image, '/static/uploads/new-hero.png')
    const ownAfterReplace = (await store.episode(project.id, own)).episode
    assert.equal(ownAfterReplace.cards[0].version, 2)
    assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=? AND id=?').pluck().get(project.id, untouched), 'undecodable-unrelated-episode')

    // 提示词区上传 requiresPromptMention: true 的临时参考图也不应触发全项目其他分集扫描
    const uploaded = await store.applyChanges(project.id, {
      clientId,
      sequence: 2,
      changes: [
        { target: 'asset', id: 'prompt-ref', value: { id: 'prompt-ref', name: '构图参考', kind: 'prop', image: '/static/uploads/ref.png', requiresPromptMention: true } },
        { target: 'card', id: 'card-1', episodeId: own, fields: { assetIds: ['hero', 'prompt-ref'] } },
      ],
    })
    assert.ok(uploaded.project.assets.some(asset => asset.id === 'prompt-ref'))
    assert.equal(db.prepare('SELECT document FROM episodes WHERE project_id=? AND id=?').pluck().get(project.id, untouched), 'undecodable-unrelated-episode')
  } finally {
    db.close()
  }
}))

test('删除提取资产并将导入资产改名为同名时，运镜/动作/配音指令及 finalPromptEdit 全部一致同步并自动恢复 @ 与声音引用', async () => fixture(async store => {
  const project = await store.create('删提改名同步')
  const episodeId = project.episodeId
  const extracted = {
    id: 'extracted-red',
    name: '方闲_梦境凤冠红袍',
    kind: 'character' as const,
    image: '/static/uploads/extracted.png',
    voiceAudio: { url: '/static/uploads/old.mp3', name: '旧.mp3' },
  }
  const imported = {
    id: 'imported-red',
    name: '导入红袍造型',
    kind: 'character' as const,
    image: '/static/uploads/imported.png',
    voiceAudio: { url: '/static/uploads/new.mp3', name: '方闲.mp3' },
  }
  const palace = { id: 'palace', name: '梦境·宫殿-夜', kind: 'scene' as const, image: '/static/uploads/palace.png' }
  const promptText = [
    '人物：@方闲_梦境凤冠红袍。',
    '场景：@梦境·宫殿-夜。',
    '（0s—4.2s）',
    '运镜：高机位俯拍，@方闲_梦境凤冠红袍 坐在高处。',
    '动作：@方闲_梦境凤冠红袍 低头翻袖。',
    '【配音指令】：@方闲_梦境凤冠红袍｜（惊讶）：“方闲_梦境凤冠红袍怎会在此？”',
    '情绪提示：@方闲_梦境凤冠红袍 满意。',
  ].join('\n')
  project.assets = [palace, extracted, imported]
  await store.update(project.id, project, project.revision)
  await store.mutate(project.id, ({ project: current }) => {
    current.episodes[0].storyboardMode = 'custom:tpl-1'
    current.episodes[0].cards = [{
      id: 'card-5',
      title: '第26集·分镜5',
      duration: 5,
      version: 1,
      preservePromptFormat: true,
      assetIds: ['palace', 'extracted-red'],
      prompt: promptText,
      finalPromptEdit: {
        bodyOnly: true,
        text: promptText,
        references: [
          { key: 'image:extracted-red', tag: '@方闲_梦境凤冠红袍', name: '方闲_梦境凤冠红袍', named: true },
          { key: 'image:palace', tag: '@梦境·宫殿-夜', name: '梦境·宫殿-夜', named: true },
        ],
      },
      shots: [{
        id: 'shot-1',
        duration: 5,
        camera: '俯拍 @方闲_梦境凤冠红袍',
        action: '@方闲_梦境凤冠红袍 低头翻袖',
        dialogue: '【配音指令】：@方闲_梦境凤冠红袍｜（惊讶）：“方闲_梦境凤冠红袍怎会在此？”',
        visualAssetIds: ['palace', 'extracted-red'],
        speakerAssetIds: ['extracted-red'],
      }],
    }]
    return { result: null, documentChanged: true }
  })

  const clientId = randomUUID()
  // 1. 删除提取出来的资产：运镜、动作、配音指令、情绪提示及 finalPromptEdit 全部统一去掉 @（不再遗留半残 @）
  await store.applyChanges(project.id, {
    clientId,
    sequence: 1,
    changes: [{ target: 'asset', id: 'extracted-red', remove: true }],
  })
  const afterDelete = (await store.episode(project.id, episodeId)).episode.cards[0]
  assert.doesNotMatch(afterDelete.prompt, /@方闲_梦境凤冠红袍/u)
  assert.doesNotMatch(afterDelete.finalPromptEdit!.text, /@方闲_梦境凤冠红袍/u)
  assert.ok(!afterDelete.finalPromptEdit!.references.some((ref: { key: string }) => ref.key === 'image:extracted-red'))
  assert.match(afterDelete.prompt, /运镜：高机位俯拍，方闲_梦境凤冠红袍 坐在高处。/u)

  // 2. 将导入资产改名为「方闲_梦境凤冠红袍」：全段正文（含运镜、动作、配音指令、情绪提示、finalPromptEdit）自动恢复 @，引号内原话不加 @
  await store.applyChanges(project.id, {
    clientId,
    sequence: 2,
    changes: [{ target: 'asset', id: 'imported-red', fields: { name: '方闲_梦境凤冠红袍' } }],
  })
  const savedProject = await store.get(project.id)
  const afterRename = savedProject.episodes.find(ep => ep.id === episodeId)!.cards[0]
  assert.match(afterRename.prompt, /人物：@方闲_梦境凤冠红袍。/u)
  assert.match(afterRename.prompt, /运镜：高机位俯拍，@方闲_梦境凤冠红袍 坐在高处。/u)
  assert.match(afterRename.prompt, /动作：@方闲_梦境凤冠红袍 低头翻袖。/u)
  assert.match(afterRename.prompt, /【配音指令】：@方闲_梦境凤冠红袍｜（惊讶）：“方闲_梦境凤冠红袍怎会在此？”/u)
  assert.match(afterRename.prompt, /情绪提示：@方闲_梦境凤冠红袍 满意。/u)
  assert.match(afterRename.finalPromptEdit!.text, /【配音指令】：@方闲_梦境凤冠红袍｜（惊讶）：“方闲_梦境凤冠红袍怎会在此？”/u)
  assert.ok(afterRename.assetIds.includes('imported-red'))

  // 3. 编译逐处引用最终提示词：无顶部音频描述，对话直接带上新导入资产的图片和声音
  const delivery = buildScriptVideoDelivery(afterRename, savedProject.assets, {
    provider: 'jimeng',
    model: 'jimeng-seedance-2.5',
    promptMode: 'inline',
  })
  assert.doesNotMatch(delivery.prompt, /对白音色参考|角色音色参考|只参考音色，不照搬音频中的内容/u)
  assert.deepEqual(delivery.voices.map(voice => voice.asset.voiceAudio?.url), ['/static/uploads/new.mp3'])
  assert.match(delivery.prompt, /【配音指令】：@图片2方闲_梦境凤冠红袍 @音频1｜（惊讶）：“方闲_梦境凤冠红袍怎会在此？”/u)
}))

test('资产库支持手动新建无图视觉资产与待上传音频占位资产，仍拒绝非法音频地址', async () => fixture(async store => {
  const project = await store.create('手动新增资产占位')
  const clientId = randomUUID()
  await store.applyChanges(project.id, {
    clientId,
    sequence: 1,
    changes: [
      {
        target: 'asset',
        id: 'manual-prop',
        value: { id: 'manual-prop', name: '青铜古镜', kind: 'prop', image: '', imagePrompt: '' },
      },
      {
        target: 'asset',
        id: 'manual-audio',
        value: { id: 'manual-audio', name: '夜雨环境音', kind: 'audio', image: '' },
      },
    ],
  })

  const saved = await store.get(project.id)
  assert.equal(saved.assets.length, 2)
  assert.deepEqual(
    saved.assets.map(item => ({ id: item.id, name: item.name, kind: item.kind, image: item.image, imagePrompt: item.imagePrompt })),
    [
      { id: 'manual-prop', name: '青铜古镜', kind: 'prop', image: '', imagePrompt: '' },
      { id: 'manual-audio', name: '夜雨环境音', kind: 'audio', image: '', imagePrompt: undefined },
    ],
  )

  await assert.rejects(
    store.applyChanges(project.id, {
      clientId,
      sequence: 2,
      changes: [
        {
          target: 'asset',
          id: 'manual-audio',
          fields: { voiceAudio: { url: 'https://evil.example/a.mp3', name: 'a.mp3' } },
        },
      ],
    }),
    /参考音频信息无效/u,
  )
}))
