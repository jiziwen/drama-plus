import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('Jimeng reuses its legacy canvas through the 200th video draft and rotates before the next draft', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jimeng-canvas-fixture-'))
  const storage = path.join(root, 'static')
  const env = {
    SQLITE_PATH: path.join(root, 'fixture.sqlite3'), HUOBAO_DATA_DIR: root, STORAGE_PATH: storage,
    MYSQL_AUTO_IMPORT: 'false', VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'profiles'),
    JIMENG_CLI_BIN: process.execPath, JIMENG_CLI_PROFILE: 'drama-plus',
  }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  let close: (() => void) | undefined
  t.after(async () => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    close?.()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { recursive: true, force: true })
  })

  const legacyCanvas = '00000000-0000-4000-8000-000000000001'
  const otherCanvas = '00000000-0000-4000-8000-000000000002'
  const accountId = 'jimeng-personal-fixture'
  const calls: { command: string; projectId?: string }[] = []
  const drafts = new Map<string, unknown>()
  let uploadRejected = false
  let modelMissing = false
  let loseCanvasReply = false
  t.mock.method(childProcess, 'execFile', (binary: string, args: string[], _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    assert.equal(binary, process.execPath)
    const command = args.slice(3, 5).join(' ')
    const flag = (name: string) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
    calls.push({ command, projectId: flag('project-id') })
    const respond = (data: unknown) => queueMicrotask(() => callback(null, JSON.stringify({ ok: true, data }), ''))
    if (command === 'space current') respond({ userId: accountId, kind: 'personal' })
    else if (command === 'canvas create' && loseCanvasReply) {
      queueMicrotask(() => callback(new Error('fixture reply lost'), '', ''))
    } else if (command === 'canvas create') respond({ project: { projectId: flag('project-id') } })
    else if (command === 'resource upload' && uploadRejected) {
      queueMicrotask(() => callback(new Error('fixture'), '', JSON.stringify({ ok: false, error: { code: 2 } })))
    } else if (command === 'resource upload') respond({ resourceId: flag('resource-id'), mediaType: 'image' })
    else if (command === 'model ls') respond({ items: modelMissing ? [] : [{ model: 'seedance_2.5', displayName: 'Seedance 2.5' }] })
    else if (command === 'node create') {
      const nodeId = flag('node-id')!
      drafts.set(nodeId, { nodeId, type: 'video', generation: {
        prompt: flag('prompt'), model: flag('model'), mode: flag('mode'), durationSeconds: Number(flag('duration')),
        ratio: flag('ratio'), resolution: flag('resolution'), outputCount: 1,
        references: args.filter(arg => arg.startsWith('--ref=res:')).map(arg => ({ kind: 'resource', type: 'image', id: arg.slice('--ref=res:'.length) })),
      } })
      respond({ node: { nodeId } })
    } else if (command === 'node show') respond({ nodes: [{ result: 'FOUND', node: drafts.get(flag('node-id')!) }] })
    else assert.fail(`Unexpected external command: ${command}`)
    return Object.assign(new EventEmitter(), { stdin: { end() {} }, kill() { return true } })
  })
  syncBuiltinESMExports()

  const { db, schema } = await import('../src/db/index.js')
  close = () => db.$client.close()
  const { prepareJimengVideo } = await import('../src/services/jimeng-video.js')
  const { withRotatingVideoCanvas } = await import('../src/services/video-canvas-rotation.js')
  const createdAt = new Date().toISOString()
  for (const [projectId, owner] of [[legacyCanvas, accountId], [otherCanvas, 'other-account']]) {
    db.insert(schema.sysTask).values({ type: 'video', provider: 'jimeng', status: 'completed', createdAt, updatedAt: createdAt,
      params: JSON.stringify({ jimeng: { projectId, nodeId: 'legacy-draft', accountId: owner, profileId: 'default' } }) }).run()
  }
  await fs.mkdir(path.join(storage, 'uploads'), { recursive: true })
  await fs.writeFile(path.join(storage, 'uploads', 'first.png'), 'fixture upload')
  await fs.writeFile(path.join(storage, 'uploads', 'second.png'), 'fixture upload 2')
  const config = { provider: 'jimeng', model: 'jimeng-seedance-2.5', baseUrl: '', apiKey: '' }
  const input = { prompt: '@图片1 入镜', videoCliAccountId: 'default', referenceImageUrls: ['/static/uploads/first.png'] }
  await assert.rejects(prepareJimengVideo({ ...input, referenceImageUrls: ['/static/uploads/absent.png'] }, config), /参考素材无法读取/u)
  assert.deepEqual(calls, [])

  const first = await prepareJimengVideo(input, config)
  assert.equal(first.projectId, legacyCanvas)
  assert.ok(!calls.some(call => call.command === 'canvas create'))
  const scope = JSON.stringify(['drama-plus', 'default', accountId])
  // One historical node and one prepared draft count toward the same canvas limit.
  for (let i = 2; i < 199; i++) {
    await withRotatingVideoCanvas({ provider: 'jimeng', scope, create: async () => assert.fail('Rotated before reaching 200') },
      async (id, markUsed) => { assert.equal(id, legacyCanvas); markUsed() })
  }
  uploadRejected = true
  await assert.rejects(prepareJimengVideo({ ...input, referenceImageUrls: ['/static/uploads/second.png'] }, config))
  uploadRejected = false
  modelMissing = true
  await assert.rejects(prepareJimengVideo(input, config), /未返回唯一可用/u)
  modelMissing = false

  assert.equal((await prepareJimengVideo(input, config)).projectId, legacyCanvas)
  loseCanvasReply = true
  await assert.rejects(prepareJimengVideo(input, config), /未返回可识别的结果/u)
  loseCanvasReply = false
  const next = await prepareJimengVideo(input, config)
  assert.notEqual(next.projectId, legacyCanvas)
  assert.deepEqual(calls.filter(call => call.command === 'canvas create').map(call => call.projectId), [next.projectId, next.projectId])
  assert.deepEqual(calls.filter(call => call.command === 'node create').map(call => call.projectId), [legacyCanvas, legacyCanvas, next.projectId])
  assert.equal(first.projectId, legacyCanvas)
})
