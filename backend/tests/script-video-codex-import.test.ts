import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Hono } from 'hono'
import Database from 'better-sqlite3'
import { registerCodexImportRoutes } from '../src/routes/script-video-codex-import.js'
import { ScriptVideoStore, ScriptVideoStoreError } from '../src/services/script-video-store.js'
import { importScriptVideoCodex } from '../src/services/script-video-codex-import.js'
import { scriptVideoCodexAssetDigest } from '../src/services/script-video-codex-package.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'

const load = async (name: string) => JSON.parse(await readFile(new URL('./fixtures/codex-production/' + name + '.json', import.meta.url), 'utf8'))
async function fixture(t: { after(cb: () => Promise<void>): void }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cx-import-'))
  const store = new ScriptVideoStore(dir)
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }) })
  const submit = async (packages: unknown[], options: Record<string, unknown> = {}) => {
    const preview = await importScriptVideoCodex(store, { packages, ...options }, false)
    assert.ok(preview.canCommit, JSON.stringify([preview.conflicts, preview.issues]))
    return importScriptVideoCodex(store, { packages, ...options, confirmation: preview.confirmation }, true)
  }
  return { store, submit, dir }
}

test('image delivery produces the same saved card versions and asset plans as a full asset edit', async t => {
  const { store, submit, dir } = await fixture(t)
  const { projectId } = await submit(await Promise.all(['assets', 'e03', 'e04'].map(load)))
  // Clone the imported workspace so the project, cards, and assets have identical IDs.
  const source = new Database(path.join(dir, 'workspace.sqlite3'), { readonly: true })
  const copyPath = await mkdtemp(path.join(tmpdir(), 'image-comparison-'))
  try { await source.backup(path.join(copyPath, 'workspace.sqlite3')) } finally { source.close() }
  const copy = new ScriptVideoStore(copyPath)
  t.after(async () => { await copy.close(); await rm(copyPath, { recursive: true, force: true }) })
  const id = projectId!
  const before = await store.get(id)
  const assetId = before.episodes[0].cards[0].assetPlan.shots[0].visualAssetIds[0]
  for (const image of ['/static/images/first.png', '/static/images/redraw.png']) {
    const change = (assets: any[]) => ({ assets: assets.map(asset => asset.id === assetId
      ? { ...asset, image, imageStatus: 'completed' } : asset), result: undefined })
    await store.mutateImageAssets(id, change)
    await copy.mutateAssets(id, change)
    assert.deepEqual(await store.get(id), await copy.get(id))
  }
})

test('Codex 资产存储完整构图，并安全升级旧版提示词、保留人工修改', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets')
  const { projectId } = await submit([library])
  const first = await store.get(projectId!)
  const char = first.assets.find(a => a.name === '夏叶')!
  const scene = first.assets.find(a => a.kind === 'scene')!
  assert.match(char.imagePrompt!, /角色设定参考图（正脸特写＋服装三视图＋细节特写）/u)
  assert.match(scene.imagePrompt!, /\[5\.四宫格多机位排版\]/u)
  const rawChar = library.assets.find((a: any) => a.name === char.name).imagePrompt
  await store.codexImport(projectId!, library.projectKey, library.title, false, ({ project, ledger }) => {
    project.assets.find(a => a.id === char.id)!.imagePrompt = rawChar
    project.assets.find(a => a.id === scene.id)!.imagePrompt = '用户自定义场景'
    for (const { base } of Object.values(ledger.assets)) if (base) delete base.local
    return { result: null, commit: true }
  })
  const preview = await importScriptVideoCodex(store, { packages: [library], targetProjectId: projectId }, false)
  assert.ok(preview.canCommit, JSON.stringify(preview.issues))
  assert.equal((await store.get(projectId!)).assets.find(a => a.id === char.id)!.imagePrompt, rawChar, '预检不能写入')
  assert.equal(preview.changes.find(c => c.label === char.name)?.action, 'update')
  await submit([library], { targetProjectId: projectId })
  const migrated = await store.get(projectId!)
  assert.match(migrated.assets.find(a => a.id === char.id)!.imagePrompt!, /角色设定参考图[\s\S]*浅青短衫/u)
  assert.equal(migrated.assets.find(a => a.id === scene.id)!.imagePrompt, '用户自定义场景')
  const repeat = await importScriptVideoCodex(store, { packages: [library], targetProjectId: projectId }, false)
  assert.ok(repeat.canCommit)
  assert.equal(repeat.conflicts.length, 0)
  assert.equal(repeat.changes.find(c => c.label === char.name)?.action, 'reuse')
  await store.mutate(projectId!, ({ project }) => {
    project.assets.find(a => a.id === char.id)!.imagePrompt = rawChar
    return { result: null, documentChanged: true }
  })
  await submit([library], { targetProjectId: projectId })
  assert.equal((await store.get(projectId!)).assets.find(a => a.id === char.id)!.imagePrompt, rawChar,
    '使用新版后手动改回短提示词也应保留')
})

test('超长原始生图词不被截断，也不因模板膨胀而阻止导入', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets')
  const char = library.assets.find((a: any) => a.name === '夏叶')
  char.imagePrompt = '衣'.repeat(15950)
  const { projectId } = await submit([library])
  assert.equal((await store.get(projectId!)).assets.find(a => a.name === '夏叶')!.imagePrompt, char.imagePrompt)
})

test('追加分集时同名同版道具即使已有来源登记也先复用，保留图片和文字并合并分集依据', async t => {
  const { store, submit } = await fixture(t)
  const library = {
    schemaVersion: 1, kind: 'codex-assets', projectKey: 'shared-drama', title: '同一部剧', genre: '修仙',
    storyboardMode: 'cultivation', rulesVersion: 'test-v1',
    subjects: [{ id: 'old-bowl-subject', name: '水碗', kind: 'prop' }],
    assets: [{ id: 'old-bowl', subjectId: 'old-bowl-subject', name: '水碗', versionLabel: '剧中版', imagePrompt: '已确认的粗瓷水碗' }],
    episodes: [],
  }
  const { projectId } = await submit([library])
  const original = (await store.get(projectId!)).assets[0]
  await store.mutate(projectId!, ({ project }) => {
    project.assets[0].image = '/static/images/confirmed-bowl.png'
    return { result: null, documentChanged: true }
  })
  const script = '4-1\n场景：客房，日，内\n△ 水碗放在桌上。'
  const next = {
    ...library,
    subjects: [{ id: 'new-bowl-subject', name: '水碗', kind: 'prop' }],
    assets: [{ ...library.assets[0], id: 'new-bowl', subjectId: 'new-bowl-subject', versionLabel: '初版v1', imagePrompt: '新包自动写的水碗' }],
    episodes: [{ id: 'e004', number: 4, title: '第004集', script, scriptDigest: episodeAssetSourceDigest(script),
      allowedAssetIds: ['new-bowl'], evidence: [{ assetId: 'new-bowl', usage: 'visual', label: '水碗', quote: '水碗放在桌上。', offset: script.indexOf('水碗放'), sceneId: '4-01' }] }],
  }
  const preview = await importScriptVideoCodex(store, { packages: [next], targetProjectId: projectId }, false)
  assert.equal(preview.changes.find(c => c.key === 'asset:new-bowl')?.action, 'reuse', '同一个水碗应复用已有记录，不能随新集再新增一只')
  assert.deepEqual(preview.conflicts, [])
  await submit([next], { targetProjectId: projectId })
  const after = await store.get(projectId!)
  assert.equal(after.assets.length, 1)
  assert.equal(after.assets[0].id, original.id)
  assert.equal(after.assets[0].subjectId, original.subjectId)
  assert.equal(after.assets[0].image, '/static/images/confirmed-bowl.png')
  assert.match(after.assets[0].imagePrompt, /^道具单体参考图。纯白无缝背景.*完整展示「水碗」/u)
  assert.ok(after.assets[0].imagePrompt.endsWith('已确认的粗瓷水碗'))
  assert.deepEqual(after.episodes.find(ep => ep.number === 4)!.allowedAssetIds, [original.id])
  assert.ok(after.assets[0].occurrences.some(hit => hit.episodeNumber === 4 && hit.quote === '水碗放在桌上。'))
  await submit([next], { targetProjectId: projectId })
  assert.equal((await store.get(projectId!)).assets.length, 1)
})

test('导入前合并无媒体冲突的历史重复资产，预检不落库并同步分镜、声音和来源引用', async t => {
  const { store, submit } = await fixture(t)
  const packages = await Promise.all(['assets', 'e03'].map(load))
  const { projectId } = await submit(packages)
  const before = await store.get(projectId!)
  const original = before.assets.find(a => a.name === '夏叶')!
  await store.mutate(projectId!, ({ project }) => {
    project.assets.push({ ...original, id: 'duplicate-xia', subjectId: 'duplicate-xia-subject',
      image: '/static/images/existing-xia.png', voiceAudio: { url: '/static/uploads/xia.wav', name: '夏叶.wav' } })
    const episode = project.episodes.find(ep => ep.number === 3)!
    episode.allowedAssetIds.push('duplicate-xia')
    episode.cards[0].openingAssetIds = [...(episode.cards[0].openingAssetIds ?? []), 'duplicate-xia']
    return { result: null, documentChanged: true }
  })
  const preview = await importScriptVideoCodex(store, { packages, targetProjectId: projectId }, false)
  assert.ok(preview.canCommit, JSON.stringify([preview.conflicts, preview.issues]))
  assert.ok(preview.changes.some(c => c.action === 'merge' && c.label.includes('夏叶')))
  assert.equal((await store.get(projectId!)).assets.length, before.assets.length + 1, '预检不能修改现有数据')
  await submit(packages, { targetProjectId: projectId })
  const after = await store.get(projectId!)
  assert.equal(after.assets.length, before.assets.length)
  const xia = after.assets.find(a => a.name === '夏叶')!
  assert.equal(xia.id, 'duplicate-xia')
  assert.equal(xia.image, '/static/images/existing-xia.png')
  assert.equal(xia.voiceAudio.url, '/static/uploads/xia.wav')
  assert.ok(!JSON.stringify(after).includes(original.id), '所有旧资产编号应指向保留记录')
  const card = after.episodes.find(ep => ep.number === 3)!.cards[0]
  assert.ok(card.shots[0].visualAssetIds.includes(xia.id))
  assert.ok(card.shots[0].speakerAssetIds.includes(xia.id))
  assert.equal(new Set(card.openingAssetIds).size, card.openingAssetIds.length)
  const repeated = await importScriptVideoCodex(store, { packages, targetProjectId: projectId }, false)
  assert.ok(repeated.canCommit, JSON.stringify([repeated.conflicts, repeated.issues]))
  assert.ok(!repeated.changes.some(c => c.action === 'merge'))
})

test('同名资产的不同实际版本或不同图片不能被自动合并', async t => {
  const { store, submit } = await fixture(t)
  const library = {
    schemaVersion: 1, kind: 'codex-assets', projectKey: 'versions-drama', title: '版本测试', genre: '修仙',
    storyboardMode: 'cultivation', rulesVersion: 'test-v1',
    subjects: [{ id: 's-sword', name: '宝剑', kind: 'prop' }],
    assets: [
      { id: 'whole', subjectId: 's-sword', name: '宝剑', versionLabel: '完整', imagePrompt: '完整的宝剑' },
      { id: 'broken', subjectId: 's-sword', name: '宝剑', versionLabel: '断裂', imagePrompt: '断裂的宝剑' },
    ], episodes: [],
  }
  const { projectId } = await submit([library])
  assert.equal((await store.get(projectId!)).assets.length, 2)
  await store.mutate(projectId!, ({ project }) => {
    const whole = project.assets.find(a => a.versionLabel === '完整')!
    whole.image = '/static/images/sword-a.png'
    project.assets.push({ ...whole, id: 'different-sword-image', image: '/static/images/sword-b.png' })
    return { result: null, documentChanged: true }
  })
  const incoming = { ...library, assets: [{ ...library.assets[0], id: 'another-whole' }], subjects: [] }
  const preview = await importScriptVideoCodex(store, { packages: [incoming], targetProjectId: projectId }, false)
  assert.equal(preview.canCommit, false)
  assert.ok(preview.issues.some(i => i.code === 'AMBIGUOUS_ASSET'))
  assert.ok(!preview.changes.some(c => c.action === 'merge'))
  assert.equal((await store.get(projectId!)).assets.length, 3)
})

test('同名场景以主体注明的日夜区分版本，不因通用版本标签而合并', async t => {
  const { store, submit } = await fixture(t)
  const library = {
    schemaVersion: 1, kind: 'codex-assets', projectKey: 'room-times', title: '日夜版本', genre: '修仙',
    storyboardMode: 'cultivation', rulesVersion: 'test-v1',
    subjects: [{ id: 's-day', name: '客房-日', kind: 'scene' }, { id: 's-night', name: '客房-夜', kind: 'scene' }],
    assets: [
      { id: 'day', subjectId: 's-day', name: '客房', versionLabel: '初版v1', imagePrompt: '清晨客房' },
      { id: 'night', subjectId: 's-night', name: '客房', versionLabel: '初版v1', imagePrompt: '夜间客房' },
    ], episodes: [],
  }
  const { projectId } = await submit([library])
  assert.equal((await store.get(projectId!)).assets.length, 2)
  const repeated = await importScriptVideoCodex(store, { packages: [library], targetProjectId: projectId }, false)
  assert.ok(!repeated.changes.some(c => c.action === 'merge'))
})

test('专用路由预检无写入，双包原子导入并保留画外音及待制素材，同包重复提交幂等', async t => {
  const { store } = await fixture(t)
  const packages = await Promise.all(['assets','e03','e04'].map(load))
  const app = new Hono()
  registerCodexImportRoutes(app, store, (c, e) => c.json({ message: String(e) }, e instanceof ScriptVideoStoreError ? 409 : 500))
  const post = (action: string, data: unknown) => app.request('/codex-import/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
  const preview = (await (await post('preview', { packages })).json() as any).data
  assert.ok(preview.canCommit, JSON.stringify(preview.issues))
  assert.deepEqual(await store.list(), [])
  const body = { packages, confirmation: preview.confirmation }
  for (let i = 0; i < 2; i++) assert.equal((await post('commit', body)).status, 200)
  const project = await store.get(preview.targetProjectId)
  assert.equal(project.revision, 1)
  assert.equal(project.assets.length, 6)
  assert.equal(project.episodes.length, 2)
  const [episode] = project.episodes
  assert.equal(episode.stage, 'production')
  const [card] = episode.cards
  const [shot] = card.assetPlan.shots
  const names = (ids: string[]) => ids.map(id => project.assets.find(asset => asset.id === id).name).sort()
  assert.deepEqual(names(shot.visualAssetIds), ['书房（夜）', '夏叶'].sort())
  assert.deepEqual(names(shot.speakerAssetIds), ['夏叶', '方闲（易容）'].sort())
  assert.deepEqual(card.shots[0].soundNotes, ['轻微衣料摩擦'])
  assert.ok(card.shots[0].evidence.every((hit: any) => project.assets.some(a => a.id === hit.assetId)))
  assert.ok(preview.issues.some((i: any) => i.code === 'IMAGE_PENDING'))
  assert.ok(preview.issues.some((i: any) => i.code === 'VOICE_PENDING'))
})

test('删除后旧草稿不能恢复分集，明确采用制作包可恢复原编号、剧本和分镜', async t => {
  const { store, submit } = await fixture(t)
  const packages = await Promise.all(['assets', 'e03'].map(load))
  const imported = await submit(packages)
  const projectId = imported.projectId!
  const original = (await store.get(projectId)).episodes.find(ep => ep.number === 3)!
  assert.ok(original.script && original.cards.length)
  await store.applyChanges(projectId, {
    clientId: 'explicit-delete', sequence: 1, changes: [{ target: 'episode', id: original.id, remove: true }],
  })
  const staleDraft = {
    clientId: 'stale-draft', sequence: 1,
    changes: [{ target: 'episode' as const, id: original.id, value: { id: original.id, title: '旧草稿' } }],
  }
  await assert.rejects(store.applyChanges(projectId, staleDraft), { code: 'CHANGE_CONFLICT' })
  const preview = await importScriptVideoCodex(store, { packages, targetProjectId: projectId }, false)
  assert.ok(preview.issues.some(issue => issue.code === 'EPISODE_DELETED'))
  const conflict = preview.conflicts.find(item => item.key.startsWith('episode:'))!
  await submit(packages, { targetProjectId: projectId, decisions: { [conflict.key]: 'import' } })
  const restored = (await store.episode(projectId, original.id)).episode
  assert.equal(restored.number, original.number)
  assert.equal(restored.script, original.script)
  assert.deepEqual(restored.cards.map((card: { id: string }) => card.id), original.cards.map((card: { id: string }) => card.id))
  await store.applyChanges(projectId, staleDraft)
  assert.equal((await store.episode(projectId, original.id)).episode.title, original.title)
})

test('恢复分集时画外人物的普通文字不应绑定集外同名资产', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets'), board = await load('e03')
  const incognito = library.assets.find((a: any) => a.id === 'fang-incognito')
  library.assets.push({ ...incognito, id: 'fang-old', name: '方闲', versionLabel: '旧造型', aliases: [] })
  library.subjects.push({ id: 's-waiter', name: '店小二', kind: 'character' })
  library.assets.push({ ...incognito, id: 'waiter-old', subjectId: 's-waiter', name: '店小二', versionLabel: '旧造型', aliases: [] })
  const { projectId } = await submit([library, board])
  const original = (await store.get(projectId!)).episodes.find(ep => ep.number === 3)!
  await store.applyChanges(projectId!, {
    clientId: 'delete-for-restore', sequence: 1, changes: [{ target: 'episode', id: original.id, remove: true }],
  })
  const shot = board.cards[0].shots[0]
  const action = shot.action + '方闲在画外，未入镜。店小二的叙述跨切镜延续。'
  board.cards[0].prompt = board.cards[0].prompt.replace(shot.action, action)
  shot.action = action
  const packages = [library, board]
  const preview = await importScriptVideoCodex(store, { packages, targetProjectId: projectId }, false)
  const conflict = preview.conflicts.find(item => item.key.startsWith('episode:'))!
  const options = { targetProjectId: projectId, decisions: { [conflict.key]: 'import' } }
  await submit(packages, options)
  const project = await store.get(projectId!)
  const restored = project.episodes.find(ep => ep.number === 3)!
  const old = project.assets.find(a => a.name === '方闲')!
  const expected = project.assets.find(a => a.name === '方闲（易容）')!
  const stored = restored.cards[0]
  assert.equal(stored.shots[0].action, action)
  assert.doesNotMatch(stored.prompt, /@店小二|@方闲在画外/u)
  assert.ok(!stored.assetPlan.shots[0].visualAssetIds.includes(old.id))
  assert.ok(!stored.assetPlan.shots[0].visualAssetIds.includes(expected.id))
  assert.ok(stored.assetPlan.shots[0].speakerAssetIds.includes(expected.id))
})

test('先导资产、后导分镜，局部更新复用稳定编号，保留小李的既有媒体和其他字段修改', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets')
  const first = await submit([library])
  const before = await store.get(first.projectId!)
  assert.ok(before.episodes.every(ep => ep.assetPlan.assetIds.length && ep.cards.length === 0))
  await submit([await load('e03')], { targetProjectId: first.projectId })
  const xia = before.assets.find(a => a.name === '夏叶')
  await store.mutate(first.projectId!, ({ project }) => {
    const current = project.assets.find(a => a.id === xia.id)
    Object.assign(current, { aliases: ['本地叫法'], image: '/static/uploads/test.png', voiceMode: 'model',
      voiceAudio: { url: '/static/uploads/test.wav', name: '用户录音.wav' } })
    return { documentChanged: true, result: null }
  })
  const update = { ...library, subjects: [], episodes: [], assets: [
    { ...library.assets.find((a: any) => a.name === '夏叶'), imagePrompt: '来源修改了服装纹样。' },
  ] }
  await submit([update], { targetProjectId: first.projectId })
  const final = await store.get(first.projectId!)
  const result = final.assets.find(a => a.id === xia.id)
  assert.deepEqual(result.aliases, ['本地叫法'])
  assert.equal(result.image, '/static/uploads/test.png')
  assert.equal(result.voiceAudio.url, '/static/uploads/test.wav')
  assert.equal(result.voiceMode, 'model')
  assert.match(result.imagePrompt, /角色设定参考图[\s\S]*来源修改了服装纹样。/u)
  assert.equal(final.episodes.length, 2)
  assert.equal(final.episodes[1].cards.length, 0)
})

test('同字段修改展示双值，过期预检与活动任务拒绝提交', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets')
  const { projectId } = await submit([library])
  const update = structuredClone(library)
  update.assets[0].imagePrompt = '来源新提示词'
  const stale = await importScriptVideoCodex(store, { packages: [update], targetProjectId: projectId }, false)
  const episodeId = (await store.get(projectId!)).episodes[0].id
  await store.mutate(projectId!, ({ project }) => {
    project.assets[0].imagePrompt = '现场手改提示词'
    return { documentChanged: true, result: null }
  })
  await assert.rejects(importScriptVideoCodex(store, { packages: [update], targetProjectId: projectId, confirmation: stale.confirmation }, true),
    { code: 'CODEX_PREVIEW_CHANGED' })
  const conflicted = await importScriptVideoCodex(store, { packages: [update], targetProjectId: projectId }, false)
  assert.equal(conflicted.canCommit, false)
  const [field] = conflicted.conflicts
  assert.equal(field.localValue, '现场手改提示词')
  assert.equal(field.incomingValue, '来源新提示词')
  const options = { targetProjectId: projectId, decisions: { [field.key]: 'keep' } }
  await submit([update], options)
  assert.equal((await store.get(projectId!)).assets[0].imagePrompt, '现场手改提示词')
  await store.mutate(projectId!, ({ jobs }) => {
    const now = new Date().toISOString()
    jobs.push({ id: 'test-job', projectId: projectId!, episodeId, action: 'storyboard', status: 'running', createdAt: now, updatedAt: now })
    return { result: null }
  })
  update.assets[1].imagePrompt += '测试'
  const busy = await importScriptVideoCodex(store, { packages: [update], targetProjectId: projectId }, false)
  assert.equal(busy.canCommit, false)
  assert.ok(busy.issues.some(i => i.code === 'PROJECT_BUSY'))
})

test('落库中途失败回滚项目与台账，不能将另一来源导到已绑定项目', async t => {
  const { store, submit, dir } = await fixture(t)
  const assets = await load('assets')
  const { projectId } = await submit([assets])
  const before = await store.get(projectId!)
  await assert.rejects(importScriptVideoCodex(store, { packages: [{ ...assets, projectKey: 'other' }], targetProjectId: projectId }, false),
    { code: 'CODEX_PROJECT_MISMATCH' })
  const db = new Database(path.join(dir, 'workspace.sqlite3'))
  try {
    db.exec("CREATE TRIGGER simulate_import_failure BEFORE UPDATE ON codex_import_sources BEGIN SELECT RAISE(ABORT,'simulated import failure'); END;")
    const board = await load('e03')
    await assert.rejects(submit([board]), /simulated import failure/u)
    assert.deepEqual(await store.get(projectId!), before)
    db.exec('DROP TRIGGER simulate_import_failure')
    await submit([board])
    assert.equal((await store.get(projectId!)).episodes[0].stage, 'production')
  } finally { db.close() }
})

test('更新分镜保留其他镜头字段的编辑，有成片的版本不会被替换', async t => {
  const { store, submit } = await fixture(t)
  const assets = await load('assets'), board = await load('e03')
  const { projectId } = await submit([assets, board])
  await store.mutate(projectId!, ({ project }) => {
    project.episodes[0].cards[0].shots[0].camera = '用户选的低角度'
    return { result: null, documentChanged: true }
  })
  board.cards[0].summary = '新编排摘要'
  await submit([board])
  const card = (await store.get(projectId!)).episodes[0].cards[0]
  assert.equal(card.shots[0].camera, '用户选的低角度')
  assert.equal(card.summary, '新编排摘要')
  board.cards[0].shots[0].camera = '新的高角度'
  const diff = await importScriptVideoCodex(store, { packages: [board] }, false)
  assert.ok(diff.conflicts.some(x => x.localValue === '用户选的低角度' && x.incomingValue === '新的高角度'))
  await store.mutate(projectId!, ({ project }) => {
    project.episodes[0].cards[0].videoUrl = '/static/videos/completed.mp4'
    return { result: null, documentChanged: true }
  })
  const guarded = await importScriptVideoCodex(store, { packages: [board] }, false)
  assert.ok(guarded.issues.some(i => i.code === 'VIDEO_HISTORY'))
  assert.equal((await store.get(projectId!)).episodes[0].cards[0].videoUrl, '/static/videos/completed.mp4')
})

test('同镜变身由镜头中的两处造型和变身动作核验', async t => {
  const { store, submit } = await fixture(t)
  const library = await load('assets'), board = await load('e03')
  const episode = library.episodes[0], card = board.cards[0], shot = card.shots[0]
  const plain = library.assets.find((a: any) => a.id === 'xia-default')
  plain.name = '夏叶（青衣）'
  plain.versionLabel = '青衣'
  const red = { ...plain, id: 'xia-red', name: '夏叶（红衣）', versionLabel: '红衣', imagePrompt: '红衣束袖，全身图。' }
  library.assets.push(red)
  const action = '@夏叶（青衣） 站在门边，变成@夏叶（红衣）。'
  episode.script += '\n△ ' + action.replaceAll('@', '')
  episode.scriptDigest = board.scriptDigest = episodeAssetSourceDigest(episode.script)
  const hit = { assetId: red.id, usage: 'visual', label: red.name, quote: red.name, offset: episode.script.indexOf(red.name), sceneId: '3-01' }
  episode.evidence.push(hit)
  shot.evidence.push(hit)
  for (const ids of [episode.allowedAssetIds, card.assetIds, board.outline[0].assetIds, shot.visualAssetIds]) ids.push(red.id)
  board.dependencies.find((d: any) => d.assetId === plain.id).digest = scriptVideoCodexAssetDigest(plain)
  board.dependencies.push({ assetId: red.id, digest: scriptVideoCodexAssetDigest(red) })
  card.prompt = card.prompt.replace(shot.action, action)
  shot.action = action
  const { projectId } = await submit([library, board])
  const project = await store.get(projectId!)
  const stored = project.episodes[0].cards[0]
  assert.deepEqual(stored.assetPlan.shots[0].visualAssetIds.map((id: string) => project.assets.find(a => a.id === id).name).sort(),
    ['书房（夜）', plain.name, red.name].sort())
  card.prompt = card.prompt.replace('变成', '旁边站着')
  shot.action = shot.action.replace('变成', '旁边站着')
  const ambiguous = await importScriptVideoCodex(store, { packages: [board] }, false)
  assert.ok(ambiguous.issues.some(i => i.code === 'ASSET_PLAN_AMBIGUOUS'))
  assert.equal(ambiguous.canCommit, false)
})

test('只给第 51 集增加共享造型的引用，已导入的前 50 集分镜和版本保持稳定', async t => {
  const { store, submit } = await fixture(t)
  const assets = await load('assets'), template = await load('e03')
  const groups = Array.from({ length: 51 }, (_, i) => {
    const number = i + 1
    const replaceScene = (doc: unknown) => JSON.parse(JSON.stringify(doc).replaceAll('3-01', number + '-01'))
    const episode = replaceScene(assets.episodes[0]), board = replaceScene(template)
    episode.number = number
    episode.id = board.episodeId = 'episode-' + number
    episode.title = '第' + number + '集'
    episode.scriptDigest = board.scriptDigest = episodeAssetSourceDigest(episode.script)
    for (const hit of [...episode.evidence, ...board.cards[0].shots[0].evidence]) hit.offset = episode.script.indexOf(hit.quote)
    return { episode, board }
  })
  const first = groups.slice(0, 50), last = groups[50]
  const pack = { ...assets, episodes: first.map(group => group.episode) }
  const { projectId } = await submit([pack, ...first.map(group => group.board).reverse()])
  const retry = await submit([pack, ...first.map(group => group.board)])
  assert.ok(retry.changes.every(change => change.action === 'reuse'))
  const before = (await store.get(projectId!)).episodes
  await store.mutate(projectId!, ({ jobs }) => {
    const now = new Date().toISOString()
    jobs.push({ id: 'active-older-episode', projectId: projectId!, episodeId: before[0].id, action: 'storyboard',
      status: 'running', createdAt: now, updatedAt: now })
    return { result: null }
  })
  await submit([{ ...pack, episodes: [last.episode], assets: [], subjects: [] }, last.board])
  const after = (await store.get(projectId!)).episodes
  assert.equal(after.length, 51)
  assert.equal((await store.getJob(projectId!, 'active-older-episode')).status, 'running')
  assert.deepEqual(after[0].cards[0].assetPlan, before[0].cards[0].assetPlan)
  assert.deepEqual(after.slice(0, 50).map(ep => ep.cards[0].version), before.map(ep => ep.cards[0].version))
  assert.deepEqual(after.slice(0, 50).map(ep => ep.cards), before.map(ep => ep.cards))
})
