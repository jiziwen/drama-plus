import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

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
