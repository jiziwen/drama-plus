import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { getJimengAccount, getJimengVideoModels, withJimengAccount } from '../src/services/jimeng-cli.js'
import { createVideoCliAccount } from '../src/services/video-cli-accounts.js'
import { defaultTestStorageDirectory } from '../src/utils/test-storage.js'

function mockCanvas(t: TestContext) {
  const calls: { command: string; options: ExecFileOptions }[] = []
  const state = { fail: false, legacy: false, loggedIn: true, name: 'Mini' }
  const previous = process.env.VIDEO_CLI_ACCOUNTS_DIR
  process.env.VIDEO_CLI_ACCOUNTS_DIR = path.join(defaultTestStorageDirectory(), 'accounts')
  t.after(() => {
    if (previous === undefined) delete process.env.VIDEO_CLI_ACCOUNTS_DIR
    else process.env.VIDEO_CLI_ACCOUNTS_DIR = previous
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  t.mock.method(childProcess, 'execFile', (
    _bin: string, args: string[], options: ExecFileOptions,
    done: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    const command = args.slice(3, 5).join(' ')
    calls.push({ command, options })
    const data = command === 'auth status' ? { loggedIn: state.loggedIn }
      : command === 'model ls' && state.legacy ? { query: 'ls', matches: [] }
        : { items: [{ model: 'seedance_2.0_mini', displayName: state.name }] }
    const result = state.fail ? { ok: false, error: { code: 3 } } : { ok: true, data }
    queueMicrotask(() => done(null, JSON.stringify(result), ''))
    return {}
  })
  syncBuiltinESMExports()
  const account = createVideoCliAccount('jimeng')
  const preview = (id = account.id) => withJimengAccount(id, () => getJimengVideoModels({ allowCached: true }))
  return { calls, state, account, preview }
}

test('即梦只在子进程限制 Windows 工具搜索目录，账号和模型查询都隐藏窗口', async t => {
  const { calls, account, preview } = mockCanvas(t)
  const original = process.env.PATH
  await preview()
  await withJimengAccount(account.id, getJimengAccount)
  assert.deepEqual(calls.map(call => call.command), ['model ls', 'auth status', 'auth account'])
  for (const { options } of calls) {
    assert.equal(options.windowsHide, true)
    assert.ok(!options.shell)
    const expected = process.platform === 'win32' ? path.join(process.env.SYSTEMROOT!, 'System32') : original
    assert.ok(options.env?.PATH === expected)
  }
  assert.ok(process.env.PATH === original)
})

test('即梦预览合并并发与连续查询，按账号隔离，五分钟后重新读取', async t => {
  const { calls, state, preview } = mockCanvas(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  state.legacy = true
  const [first, second] = await Promise.all([preview(), preview()])
  first[0]!.name = '改过的副本'
  assert.equal(second[0]!.name, 'Mini')
  assert.equal((await preview())[0]!.name, 'Mini')
  assert.deepEqual(calls.map(call => call.command), ['model ls', 'model list'])
  state.name = '另一个账号'
  assert.equal((await preview(createVideoCliAccount('jimeng').id))[0]!.name, state.name)
  assert.equal((await preview())[0]!.name, 'Mini')
  t.mock.timers.tick(300_001)
  state.name = '更新后的模型'
  assert.equal((await preview())[0]!.name, state.name)
  assert.equal(calls.length, 6)
})

test('即梦主动校验跳过预览缓存，查询失败和退出登录都清除旧结果', async t => {
  const { calls, state, account, preview } = mockCanvas(t)
  await preview()
  state.fail = true
  await assert.rejects(withJimengAccount(account.id, getJimengVideoModels), /请先授权/)
  state.fail = false
  state.name = '恢复授权'
  assert.equal((await preview())[0]!.name, state.name)
  state.loggedIn = false
  await withJimengAccount(account.id, getJimengAccount)
  state.name = '重新登录'
  assert.equal((await preview())[0]!.name, state.name)
  assert.equal(calls.filter(call => call.command === 'model ls').length, 4)
})
