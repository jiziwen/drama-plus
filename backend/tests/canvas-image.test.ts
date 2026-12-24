import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eq } from 'drizzle-orm'
import { serve } from '@hono/node-server'
import sharp from 'sharp'
import { defaultTestStorageDirectory } from '../src/utils/test-storage.js'

test('画布生图按所选账号、模型和参考图提交，恢复时只取回原图', async t => {
  const root = defaultTestStorageDirectory()
  Object.assign(process.env, {
    HUOBAO_DATA_DIR: root, SQLITE_PATH: path.join(root, 'canvas.sqlite3'), STORAGE_PATH: path.join(root, 'static'),
    VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'accounts'), JIMENG_CLI_BIN: process.execPath, LIBTV_CLI_BIN: process.execPath,
    LIBTV_PROJECT_ID: 'a'.repeat(32),
  })
  const { db, dbPath, schema } = await import('../src/db/index.js')
  assert.equal(dbPath, process.env.SQLITE_PATH)
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); db.$client.close() })
  const png = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#eee' } }).png().toBuffer()
  const calls: string[][] = []
  let draft: unknown
  let empty = false
  const account = { kind: 'personal', userId: 'user1' }
  const lookup = (id: number) => db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!
  const recorded = (taskId: string) => db.select().from(schema.sysTask).where(eq(schema.sysTask.taskId, taskId)).get()
  t.mock.method(childProcess, 'execFile', (_binary: string, raw: string[], options: ExecFileOptions,
    done: (error: Error | null, stdout: string, stderr: string) => void) => {
    assert.equal(options.windowsHide, true)
    const jimeng = raw[0] === '--format=json'
    const args = jimeng ? raw.slice(3) : raw
    calls.push(args)
    const command = args.slice(0, 2).join(' ')
    const flag = (key: string) => args.find(a => a.startsWith('--' + key + '='))?.slice(key.length + 3)
    const nodeId = flag('node-id')
    const respond = (data: unknown) => queueMicrotask(() => done(null, JSON.stringify(jimeng ? { ok: true, data } : data), ''))
    if (command === 'model list') respond({ items: [{ type: 'image', model: 'seedream_5.5', displayName: 'Seedream 5.5',
      modes: [{ name: 't2i', flags: [{ flag: '--ratio', values: ['1:1'] }, { flag: '--resolution', values: ['2K'] }] }] }] })
    else if (command === 'space current') respond(account)
    else if (command === 'canvas create') respond({ project: { projectId: flag('project-id') } })
    else if (command === 'node create' && jimeng) {
      assert.equal(args[2], 'image')
      assert.ok(!args.includes('--run'), '保存草稿时不能直接触发生成')
      const title = flag('title')?.trim()
      assert.ok(title && title.length <= 512, 'title is required when creating an image node.')
      const references = args.filter(a => a.startsWith('--ref=res:')).map(a => ({ kind: 'resource', type: 'image', id: a.slice('--ref=res:'.length) }))
      draft = { nodeId, type: 'image', generation: { prompt: flag('prompt'), model: flag('model'), mode: flag('mode'),
        outputCount: 1, ratio: flag('ratio'), resolution: flag('resolution'), references } }
      respond({ node: draft })
    } else if (command === 'node show') respond({ nodes: [{ result: 'FOUND', node: draft }] })
    else if (command === 'node quote') respond({ consumptionSubject: account, totalMaxCredits: 0, draftVersion: 1, items: [{ nodeId, maxCredits: 0 }] })
    else if (command === 'node confirm') respond({ consumptionSubject: account, creditConfirmationToken: 'temporary', creditCeiling: 0 })
    else if (command === 'node run') {
      const submitId = flag('submit-id')!
      assert.equal(recorded(submitId)?.stage, 'polling')
      respond({ items: [{ nodeId, submitId, state: 'ACCEPTED' }] })
    } else if (command === 'operation status') respond({ state: 'completed', resources: [{ resourceId: 'image1' }] })
    else if (command === 'resource get') respond({ type: 'image', resourceId: 'image1', status: 'completed' })
    else if (command === 'resource download') {
      writeFileSync(flag('output')!, png)
      respond({ resourceId: 'image1', size: png.length })
    } else if (command === 'account info') respond({ user: { uuid: 'lib-user' } })
    else if (command === 'model search') respond({ nodeType: 'image', matches: empty ? [] : [
      { modelKey: 'nebula-3', modelName: 'General Image 3' }, { modelKey: 'qwen-edit', modelName: 'Qwen Edit' },
    ] })
    else if (command === 'model qwen-edit') respond({ modelKey: 'qwen-edit', modality: 'image',
      schema: { properties: { ratio: { enum: ['1:1'] }, modeType: { items: { image2image: [1, 2] } } } } })
    else if (args[0] === 'upload') respond({ nodeKey: 'ref1' })
    else if (command === 'node create') respond({ newNodeKey: 'result1' })
    else if (command === 'node result1') respond({ status: 2, data: { taskInfo: {
      taskResult: JSON.stringify({ images: [{ originalPath: 'https://image.liblib.cloud/test.png' }] }),
    } } })
    else assert.fail('意外调用 ' + command)
    return {}
  })
  syncBuiltinESMExports()
  const { editCanvasImage, imagePreferences, listCanvasImageModels, syncCanvasImage, unlinkCanvasImage } = await import('../src/services/canvas-image-models.js')
  const { projectModelOptions } = await import('../src/services/project-model-options.js')
  const { generateImage, recoverImageTask } = await import('../src/services/generation.js')
  const { submitCanvasImage, pollCanvasImage } = await import('../src/services/canvas-image.js')
  const createdAt = new Date().toISOString()
  const source = (provider: string) => db.insert(schema.aiServiceConfigs).values({
    provider, name: provider, serviceType: 'video', videoCliAccountId: 'default', model: '["v1"]',
    createdAt, updatedAt: createdAt, apiKey: '', baseUrl: '',
  }).returning().get()
  const jm = source('jimeng'), lib = source('libtv')
  const image = syncCanvasImage(jm, await listCanvasImageModels('jimeng', 'default'))!
  const libImage = syncCanvasImage(lib, await listCanvasImageModels('libtv', 'default'))!
  const { default: routes } = await import('../src/routes/aiConfigs.js')
  const server = serve({ fetch: routes.fetch, hostname: '127.0.0.1', port: 0, overrideGlobalObjects: false })
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  const put = (id: number, data: object) => fetch(base + '/' + id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  })
  assert.equal((await put(image.id, { api_key: 'invalid' })).status, 400)
  assert.equal((await put(libImage.id, { model: ['not-found'] })).status, 400)
  assert.equal((await put(libImage.id, { is_active: false })).status, 200)
  assert.equal((await fetch(base + '/canvas-image-models', { method: 'POST' })).status, 200)
  assert.equal(projectModelOptions({ configId: libImage.id }).length, 0)
  assert.equal((await put(libImage.id, { is_active: true })).status, 200)
  assert.equal(syncCanvasImage(lib, await listCanvasImageModels('libtv', 'default'))!.id, libImage.id)
  empty = true
  await assert.rejects(listCanvasImageModels('libtv', 'default'), /为空/)
  empty = false
  assert.deepEqual(projectModelOptions({ imageMode: 'text', configId: libImage.id }).map(m => m.label), ['General Image 3'])
  assert.equal(projectModelOptions({ imageMode: 'reference', configId: libImage.id }).length, 2)
  const selected = editCanvasImage(libImage, { model: ['nebula-3'], name: '我的生图' })
  assert.equal(Object.keys(imagePreferences(selected.settings).imageModelLabels).length, 2)
  assert.throws(() => editCanvasImage(selected, { model: ['fake'] }), /可选模型已变更/)
  assert.throws(() => editCanvasImage(selected, { model: [] }), /至少选择/)
  assert.throws(() => editCanvasImage(selected, { video_cli_account_id: 'other' }), /账号/)
  assert.throws(() => editCanvasImage(selected, { api_key: 'unsafe' }), /账号/)
  assert.deepEqual(projectModelOptions({ imageMode: 'reference', configId: libImage.id }).map(m => m.model), ['nebula-3'])
  await assert.rejects(generateImage({ configId: libImage.id, model: 'qwen-edit', prompt: '风景' }), /不在/)
  editCanvasImage(selected, { is_active: false })
  const refreshed = syncCanvasImage(lib, [...await listCanvasImageModels('libtv', 'default'), { id: 'new', name: '新增' }])!
  assert.equal(refreshed.isActive, false)
  assert.equal(refreshed.name, '我的生图')
  assert.equal(projectModelOptions({ imageMode: 'text', configId: libImage.id }).length, 0)
  const enabled = editCanvasImage(refreshed, { is_active: true })
  assert.deepEqual(JSON.parse(enabled.model!), ['nebula-3'])
  assert.equal(imagePreferences(enabled.settings).imageModelLabels.new, '新增')
  editCanvasImage(enabled, { model: ['nebula-3', 'qwen-edit'] })
  assert.equal(db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, lib.id)).get()!.isActive, true)
  assert.equal(syncCanvasImage({ ...lib, isActive: false })!.isActive, false)
  assert.equal(syncCanvasImage(lib)!.isActive, true)
  await assert.rejects(generateImage({ configId: libImage.id, model: 'qwen-edit', prompt: '风景' }), /参考图/)
  await assert.rejects(generateImage({ configId: image.id, model: 'unknown', prompt: '风景' }), /不在/)
  const id = await generateImage({ configId: image.id, model: 'seedream_5.5', prompt: '风景', size: '1024x1024' })
  async function completed() {
    for (let i = 0; i < 150 && lookup(id).status === 'processing'; i++) await delay(20)
    assert.equal(lookup(id).status, 'completed', lookup(id).errorMsg || '没有完成')
    assert.ok(lookup(id).localPath)
  }
  await completed()
  assert.equal(lookup(id).params?.includes('temporary'), false)
  assert.equal((await put(image.id, { is_active: false })).status, 200)
  assert.equal(projectModelOptions({ configId: image.id }).length, 0)
  db.update(schema.sysTask).set({ status: 'delivery_pending', localPath: null }).where(eq(schema.sysTask.id, id)).run()
  await recoverImageTask(id)
  await completed()
  assert.equal(calls.filter(a => a[1] === 'run').length, 1)
  assert.equal(calls.filter(a => a[1] === 'download').length, 2)
  const { createJimengImageDraft } = await import('../src/services/jimeng-cli.js')
  await createJimengImageDraft({
    projectId: 'project', model: 'jm_image_model_lib_26_s', ratio: '16:9', resolution: '2K',
    prompt: '参考图片'.repeat(200), references: ['ref1'],
  }, account.userId)
  const creations = calls.filter(a => a.slice(0, 3).join(' ') === 'node create image')
  assert.deepEqual(creations.map(args => args.find(a => a.startsWith('--mode='))), ['--mode=t2i', '--mode=i2i'])
  assert.equal(calls.filter(a => a[1] === 'run').length, 1)
  const request = { provider: 'libtv-image' as const, profileId: 'default', model: 'qwen-edit', prompt: '编辑 @图片1',
    size: '1:1', referenceImages: ['data:image/png;base64,' + png.toString('base64')] }
  const original = { provider: request.provider, profileId: 'default', projectId: process.env.LIBTV_PROJECT_ID!, taskId: 'result1' }
  const result = await submitCanvasImage(request, { canceled: () => false, remember: task => assert.deepEqual(task, original) })
  assert.equal(result?.imageUrl, 'https://image.liblib.cloud/test.png')
  assert.deepEqual(await pollCanvasImage(original, () => false), result)
  assert.ok(calls.some(a => a.includes('model=Qwen Edit') && a.includes('modeType=image2image') && a.includes('ref1')))
  assert.equal(calls.filter(a => a.includes('--run')).length, 1)
  const { ensureJimengReferencePlaceholders, ensureLibTVReferencePlaceholders } = await import('../src/services/canvas-image.js')
  assert.equal(
    ensureJimengReferencePlaceholders('换穿暗玄甲胄', ['res-1']),
    '严格参考{{res:res-1}}，完全锁定核心主体外貌、结构与画风一致：\n换穿暗玄甲胄',
  )
  assert.equal(
    ensureJimengReferencePlaceholders('保留 {{res:res-1}} 五官，换穿暗玄甲胄', ['res-1']),
    '保留 {{res:res-1}} 五官，换穿暗玄甲胄',
  )
  assert.equal(
    ensureJimengReferencePlaceholders('保留 {{res:res-1}} 五官', ['res-1', 'res-2']),
    '同时参考{{res:res-2}}。\n保留 {{res:res-1}} 五官',
  )
  assert.equal(
    ensureLibTVReferencePlaceholders('换穿暗玄甲胄', ['node-1']),
    '严格参考@图片1{{Node node-1}}，完全锁定核心主体外貌、结构与画风一致：\n换穿暗玄甲胄',
  )
  unlinkCanvasImage(lib)
  assert.equal(projectModelOptions({ configId: libImage.id }).length, 0)
})
