import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { protectLiveConfigs } from '../src/db/protect-live-configs.js'

test('应用库拒绝旧测试配置写入和覆盖，同时允许用户自建的同名配置', () => {
  const sqlite = new Database(':memory:')
  try {
    sqlite.exec('CREATE TABLE ai_service_configs (service_type, api_key, model, name)')
    protectLiveConfigs(sqlite)
    protectLiveConfigs(sqlite)
    const insert = sqlite.prepare('INSERT INTO ai_service_configs VALUES (?, ?, ?, ?)')
    for (const name of ['AICost fixture', 'Other fixture', '302.AI fixture', '302.AI alias fixture', '302.AI compatible fixture']) {
      assert.throws(() => insert.run('text', 'fixture', '["model-a"]', name), /测试配置禁止/)
    }
    insert.run('text', 'user', '["model-a"]', 'Other fixture')
    assert.throws(() => sqlite.prepare("UPDATE ai_service_configs SET api_key = 'fixture'").run(), /测试配置禁止/)
    assert.equal(sqlite.prepare('SELECT count(*) FROM ai_service_configs').pluck().get(), 1)
  } finally { sqlite.close() }
})

test('a test worker cannot open an inherited application database or workspace', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'drama-test-storage-'))
  const appDirectory = path.join(root, 'real-app')
  const testDirectory = path.join(root, 'temp')
  mkdirSync(testDirectory)
  const sqlitePath = path.join(appDirectory, 'app.sqlite3')
  const env = {
    SQLITE_PATH: sqlitePath,
    HUOBAO_DATA_DIR: appDirectory,
    STORAGE_PATH: path.join(appDirectory, 'static'),
    TMPDIR: testDirectory, TMP: testDirectory, TEMP: testDirectory,
  }
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  })
  Object.assign(process.env, env)

  const { db, dbPath } = await import('../src/db/index.js')
  try {
    const { DATA_ROOT, STORAGE_ROOT } = await import('../src/utils/paths.js')
    const { defaultScriptVideoStoreDirectory } = await import('../src/services/script-video-store.js')
    assert.equal(dbPath, ':memory:')
    assert.ok(DATA_ROOT.startsWith(testDirectory + path.sep))
    assert.ok(STORAGE_ROOT.startsWith(DATA_ROOT + path.sep))
    assert.ok(defaultScriptVideoStoreDirectory().startsWith(DATA_ROOT + path.sep))
    assert.equal(existsSync(appDirectory), false)
  } finally {
    db.$client.close()
  }
})
