import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('项目设置中的 videoPromptMode 持久化存储、校验非法值，并在预览与提交时优先于全局默认', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-project-prompt-mode-'))
  Object.assign(process.env, {
    SQLITE_PATH: path.join(root, 'test.sqlite3'),
    HUOBAO_DATA_DIR: root,
    STORAGE_PATH: path.join(root, 'static'),
    MYSQL_AUTO_IMPORT: 'false',
  })
  const { db, schema } = await import('../src/db/index.js')
  const { getVideoPromptMode, setVideoPromptMode } = await import('../src/services/app-settings.js')
  const { createVideoCliAccount, setActiveVideoCliAccount } = await import('../src/services/video-cli-accounts.js')
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const stores = new Set<InstanceType<typeof ScriptVideoStore>>()
  const getQueue = Object.getOwnPropertyDescriptor(ScriptVideoStore.prototype, 'queue')!.get!
  t.mock.getter(ScriptVideoStore.prototype, 'queue', function (this: InstanceType<typeof ScriptVideoStore>) {
    stores.add(this)
    return getQueue.call(this)
  })
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const store = new ScriptVideoStore(path.join(root, 'projects'))
  t.after(async () => {
    await Promise.all([...stores].map(item => item.close()))
    db.$client.close()
    await fs.rm(root, { recursive: true, force: true })
  })

  const provider = 'libtv', model = 'star-video2.5'
  const account = createVideoCliAccount(provider, '测试账号')
  setActiveVideoCliAccount(provider, 'default')
  const ts = new Date().toISOString()
  const config = db.insert(schema.aiServiceConfigs).values({
    provider, model: JSON.stringify([model]), name: account.name, videoCliAccountId: account.id,
    serviceType: 'video', baseUrl: '', apiKey: '', isActive: true, createdAt: ts, updatedAt: ts,
  }).returning().get()
  await fs.mkdir(path.join(root, 'static', 'uploads'), { recursive: true })
  await fs.writeFile(path.join(root, 'static', 'uploads', 'prop.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64'))

  const { id } = await store.create('项目入参模式测试')
  assert.equal((await store.get(id)).settings?.videoPromptMode, 'inline')
  assert.equal((await store.summary(id)).settings?.videoPromptMode, 'inline')
  const episodeId = await store.mutate(id, record => {
    record.project.assets = [{ id: 'prop', kind: 'prop', name: '古伞', image: '/static/uploads/prop.png' }]
    const episode = record.project.episodes[0]
    episode.confirmed = true
    episode.confirmedScript = '场景：外墙\n时间：早晨'
    episode.script = episode.confirmedScript
    episode.cards = [{
      id: 'part-0', title: '第一段', scene: '外墙', version: 2, status: 'draft', duration: 4,
      manuallyAdded: true, prompt: '窗外一束日光落在 @古伞 上。', assetIds: ['prop'], shots: [],
    }]
    return { documentChanged: true, result: episode.id }
  })

  setVideoPromptMode('reference-guide')
  const submissions: { promptMode?: string }[] = []
  const unused = () => { throw new Error('不应调用其他生成服务') }
  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused, generateScriptVideoCards: unused,
    reviseScriptVideoCard: unused, assertScriptVideoFormal: unused, recoverVideoTask: unused,
    async getScriptVideoGeneration(taskId) { return { taskId, status: 'processing', stage: 'polling' } },
    async startScriptVideoGeneration(input) {
      submissions.push({ promptMode: input.promptMode })
      return { taskId: 501 + submissions.length, status: 'processing' }
    },
  })

  const endpoint = `/projects/${id}/episodes/${episodeId}`
  const post = (suffix: string, body: unknown) => app.request(endpoint + suffix, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Script-Video-Session': '12345678-1234-4567-8234-123456789012' },
    body: JSON.stringify(body),
  })
  const previewBody = { cardId: 'part-0', cardVersion: 2, configId: config.id, model, aspectRatio: '16:9', resolution: '480p' }

  // 1. 新建项目默认 inline，缺省请求优先于全局 reference-guide
  const globalPreview = await post('/final-prompt', previewBody)
  assert.equal(globalPreview.status, 200, await globalPreview.clone().text())
  assert.doesNotMatch((await globalPreview.json()).data.prompt, /^参考素材：/u)

  // 旧项目没有项目级设置时，仍沿用原有全局模式。
  await store.mutate(id, record => {
    delete record.project.settings!.videoPromptMode
    return { documentChanged: true, result: null }
  })
  const legacyPreview = await post('/final-prompt', previewBody)
  assert.equal(legacyPreview.status, 200, await legacyPreview.clone().text())
  assert.match((await legacyPreview.json()).data.prompt, /^参考素材：/u)
  setVideoPromptMode('inline')

  // 2. 通过项目设置写入 reference-guide 后，缺省请求优先使用项目设置且不改全局设置
  const saveMode = await app.request(`/projects/${id}/changes`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'settings-editor', sequence: 1, changes: [
      { target: 'project', fields: { 'settings.videoPromptMode': 'reference-guide' } },
    ] }),
  })
  assert.equal(saveMode.status, 200, await saveMode.clone().text())
  assert.equal((await store.summary(id)).settings?.videoPromptMode, 'reference-guide')
  assert.equal(getVideoPromptMode(), 'inline')

  const projectPreview = await post('/final-prompt', previewBody)
  assert.equal(projectPreview.status, 200, await projectPreview.clone().text())
  assert.match((await projectPreview.json()).data.prompt, /^参考素材：[\s\S]+@图片1 是 古伞/u)

  const submitRes = await post('/cards/part-0/video', {
    configId: config.id, model, aspectRatio: '16:9', resolution: '480p', expectedCardVersion: 2,
  })
  assert.equal(submitRes.status, 201, await submitRes.clone().text())
  assert.deepEqual(submissions, [{ promptMode: 'reference-guide' }])

  // 3. 非法值被后端 store 拒绝
  const invalidSave = await app.request(`/projects/${id}/changes`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'settings-editor', sequence: 2, changes: [
      { target: 'project', fields: { 'settings.videoPromptMode': 'invalid-mode' } },
    ] }),
  })
  assert.equal(invalidSave.status, 400, await invalidSave.clone().text())
  assert.match((await invalidSave.json()).message, /请选择有效的视频提示词入参模式/u)
})
