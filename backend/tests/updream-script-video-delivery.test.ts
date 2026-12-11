import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('Updream sed2 preview uses actual model limits and numbers multiple image references', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'updream-delivery-preview-'))
  const env = {
    NODE_ENV: 'test', SQLITE_PATH: path.join(root, 'db.sqlite3'), HUOBAO_DATA_DIR: root,
    STORAGE_PATH: path.join(root, 'static'), VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'accounts'),
    MYSQL_AUTO_IMPORT: 'false', PUBLIC_BASE_URL: '', UPDREAM_API_KEY: '', UPDREAM_PROJECT: '',
    UPDREAM_CLI_PATH: path.join(root, 'not-a-real-cli'),
  }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  let closeDb: (() => void) | undefined
  Object.assign(process.env, env)
  t.after(async () => {
    closeDb?.()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  const uploads = path.join(root, 'static', 'uploads')
  await mkdir(uploads, { recursive: true })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64')
  await Promise.all(Array.from({ length: 10 }, (_, index) => writeFile(path.join(uploads, `ref-${index + 1}.png`), png)))

  // Import runtime services only after all database and storage locations are isolated.
  const { db, dbPath, schema } = await import('../src/db/index.js')
  closeDb = () => db.$client.close()
  assert.equal(dbPath, env.SQLITE_PATH)
  const { updreamVideoModel, formatUpdreamReferenceTags } = await import('../src/services/updream-video-models.js')
  const { scriptVideoCapabilities, scriptVideoModelDuration } = await import('../src/services/script-video-capabilities.js')
  const { previewScriptVideoPrompt, startScriptVideoGeneration } = await import('../src/services/script-video-generation.js')
  const spec = updreamVideoModel('sed2')
  assert.ok(spec)
  assert.equal(spec.maxImages, 9)
  assert.equal(spec.minDuration, 4)
  assert.equal(spec.maxDuration, 15)
  assert.deepEqual(spec.resolutions, ['480p', '720p', '1080p', '4k'])
  const caps = scriptVideoCapabilities('updream', 'sed2')
  assert.ok(caps)
  assert.equal(caps.maxReferences, 9)
  assert.equal(caps.minDuration, 4)
  assert.equal(caps.maxDuration, 15)
  assert.equal(scriptVideoModelDuration(19.1, caps.wholeSeconds), 20)
  for (const [model, maxImages, maxDuration] of [
    ['sed2-fast', 9, 15], ['sed2-mini', 12, 15], ['sed2-5', 30, 30],
  ] as const) {
    assert.equal(updreamVideoModel(model)?.maxImages, maxImages)
    assert.equal(scriptVideoCapabilities('updream', model)?.maxReferences, maxImages)
    assert.equal(scriptVideoCapabilities('updream', model)?.maxDuration, maxDuration)
  }
  assert.equal(formatUpdreamReferenceTags('[@图片1] 和 @图片2'), '[@图片1] 和 [@图片2]')

  const now = new Date().toISOString()
  const configId = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video', provider: 'updream', name: 'Synthetic sed2', baseUrl: '', apiKey: 'sk-fixture',
    model: JSON.stringify(['sed2']), isActive: true, createdAt: now, updatedAt: now,
  }).returning().get().id
  const assets = Array.from({ length: 10 }, (_, index) => ({
    id: `ref-${index + 1}`, name: `素材${index + 1}`, kind: index === 0 ? 'character' : 'prop',
    image: `/static/uploads/ref-${index + 1}.png`,
  }))
  const selection = { configId, model: 'sed2', aspectRatio: '16:9', resolution: '720p' }
  const makeInput = (count: number, duration: number, promptMode: 'inline' | 'reference-guide') => {
    const chosen = assets.slice(0, count)
    const card = {
      id: `card-${count}`, duration, assetIds: chosen.map(asset => asset.id),
      prompt: `总时长：${duration}秒\n画面与动作：${chosen.map(asset => `@${asset.name}`).join('、')}依次入画。`,
      shots: [{ duration, action: chosen.map(asset => `@${asset.name}`).join('、'), dialogue: '' }],
    }
    return { projectId: 'fixture-project', episodeId: 'fixture-episode', card, assets: chosen, selection, promptMode }
  }
  const originalTasks = db.select().from(schema.sysTask).all().length
  for (const mode of ['inline', 'reference-guide'] as const) {
    await t.test(`two references in ${mode}`, async () => {
      const preview = await previewScriptVideoPrompt(makeInput(2, 8, mode))
      assert.equal(preview.images.length, 2)
      assert.match(preview.prompt, /\[@图片1\]/u)
      assert.match(preview.prompt, /\[@图片2\]/u)
      assert.ok(!preview.warnings?.some(message => /最多支持\s*1\s*张参考图/u.test(message)))
    })
  }
  await t.test('excess images and elapsed duration expose the actual caps', async () => {
    const overloaded = await previewScriptVideoPrompt(makeInput(10, 19.1, 'reference-guide'))
    assert.equal(overloaded.images.length, 10)
    assert.ok(overloaded.warnings?.some(message => /9\s*张参考图/u.test(message)), JSON.stringify(overloaded.warnings))
    assert.ok(overloaded.warnings?.some(message => /15\s*秒/u.test(message)), JSON.stringify(overloaded.warnings))
  })
  await t.test('unsupported explicit and implicit lengths and 10 images cannot be submitted', async () => {
    const basic = makeInput(2, 8, 'reference-guide')
    await assert.rejects(() => previewScriptVideoPrompt({ ...basic, duration: 19.1 }), /15\s*秒/u)
    const long = makeInput(2, 19.1, 'reference-guide')
    await assert.rejects(() => startScriptVideoGeneration({ ...long, ...selection, allowUpdream: true }), /15\s*秒/u)
    const tooMany = makeInput(10, 8, 'reference-guide')
    await assert.rejects(() => startScriptVideoGeneration({ ...tooMany, ...selection, allowUpdream: true }), /9\s*张参考图/u)
  })
  assert.equal(db.select().from(schema.sysTask).all().length, originalTasks, 'preview must not create generation tasks')
})
