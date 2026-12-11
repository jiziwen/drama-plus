import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('LibTV creates and reuses a personal canvas per authorized account', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'drama-libtv-project-'))
  const previous = Object.fromEntries(['HUOBAO_DATA_DIR', 'SQLITE_PATH', 'MYSQL_AUTO_IMPORT', 'VIDEO_CLI_ACCOUNTS_DIR', 'LIBTV_PROJECT_ID']
    .map(key => [key, process.env[key]]))
  process.env.HUOBAO_DATA_DIR = root
  process.env.SQLITE_PATH = path.join(root, 'fixture.sqlite3')
  process.env.MYSQL_AUTO_IMPORT = 'false'
  process.env.VIDEO_CLI_ACCOUNTS_DIR = path.join(root, 'accounts')
  delete process.env.LIBTV_PROJECT_ID
  let closeDb: (() => void) | undefined
  t.after(async () => {
    closeDb?.()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  const { db, schema } = await import('../src/db/index.js')
  closeDb = () => db.$client.close()
  const { activeLibTVCanvas, ensureLibTVCanvas, withLibTVVideoCanvas } = await import('../src/services/libtv-project.js')
  const firstId = '070051fb-a9aa-4412-8c56-69a84e3858f5'
  const secondId = '17974d60-7973-4f68-945e-63f8342ea232'
  const requests: string[][] = []
  const create = async (args: string[]) => {
    requests.push(args)
    if (args[1] === 'list') return { projectMetaList: [] }
    return { projectUuid: firstId }
  }

  assert.equal(activeLibTVCanvas('account-a'), undefined)
  const first = await Promise.all(Array.from({ length: 8 }, () => ensureLibTVCanvas('account-a', create)))
  assert.ok(first.every(canvas => canvas.id === firstId))
  assert.deepEqual(requests, [
    ['project', 'list', '--name', '小李短剧 · 剧本转视频', '--team-id', '0', '--workspace', '0'],
    ['project', 'create', '小李短剧 · 剧本转视频', '--team-id', '0', '--workspace', '0'],
  ])
  assert.equal(activeLibTVCanvas('account-b'), undefined)
  const second = await ensureLibTVCanvas('account-b', async args => {
    assert.equal(args[1], 'list')
    return { projectMetaList: [
      { name: '无关画布', uuid: firstId },
      { name: '小李短剧 · 剧本转视频', uuid: secondId },
    ] }
  })
  assert.equal(second.id, secondId)
  assert.equal((await ensureLibTVCanvas('account-a', create)).id, firstId)
  assert.equal(requests.length, 2)
  const wrappedCalls: string[] = []
  const wrapped = await ensureLibTVCanvas('account-with-wrapped-response', async args => {
    wrappedCalls.push(args[1])
    if (args[1] === 'create') return { projectMeta: { uuid: secondId } }
    return { projectMetaList: wrappedCalls.length === 1 ? [] : [{ name: '小李短剧 · 剧本转视频', uuid: secondId }] }
  })
  assert.equal(wrapped.id, secondId)
  assert.deepEqual(wrappedCalls, ['list', 'create', 'list'])
  for (const file of await readdir(path.join(root, 'libtv'))) {
    if (process.platform !== 'win32') assert.equal((await stat(path.join(root, 'libtv', file))).mode & 0o777, 0o600)
  }

  process.env.LIBTV_PROJECT_ID = firstId
  assert.equal((await ensureLibTVCanvas('account-c', create)).id, firstId)
  assert.equal(requests.length, 2)

  await t.test('configured team canvas seeds the rotation and the next canvas stays in its workspace', async () => {
    const now = new Date().toISOString()
    db.insert(schema.sysTask).values(Array.from({ length: 199 }, (_, index) => ({
      provider: 'libtv', type: 'video', status: 'completed', createdAt: now, updatedAt: now,
      params: JSON.stringify({ libtv: { projectId: firstId, nodeKey: `prior-${index}` } }),
    }))).run()
    const commands: string[][] = []
    const thirdId = '2a62c286-5f80-4532-8260-d930b2d92331'
    let created = 0
    const invoke = async (args: string[]) => {
      commands.push(args)
      return args[1] === 'list' ? { projectMetaList: [] } : { uuid: ++created === 1 ? secondId : thirdId }
    }
    const locationReads: string[] = []
    const readLocation = async (id: string) => {
      locationReads.push(id)
      return { teamId: 42, workspaceId: 107 }
    }
    const work = async (id: string, markUsed: () => void) => { markUsed(); return id }
    assert.equal(await withLibTVVideoCanvas('account-c', invoke, readLocation, work), firstId)
    assert.deepEqual(locationReads, [])
    assert.equal(await withLibTVVideoCanvas('account-c', invoke, readLocation, work), secondId)
    assert.equal(activeLibTVCanvas('account-c')?.id, secondId)
    assert.equal((await ensureLibTVCanvas('account-c', invoke)).id, secondId)
    assert.equal(await withLibTVVideoCanvas('account-c', invoke, readLocation, work), secondId)
    assert.deepEqual(locationReads, [firstId])
    for (let used = 2; used < 200; used++) await withLibTVVideoCanvas('account-c', invoke, readLocation, work)
    assert.equal(await withLibTVVideoCanvas('account-c', invoke, readLocation, work), thirdId)
    assert.deepEqual(locationReads, [firstId, secondId], 'read the current canvas instead of relying on an old seed')
    assert.deepEqual(commands.map(args => args[1]), ['list', 'create', 'list', 'create'])
    assert.ok(commands.every(args => args.slice(-4).join(' ') === '--team-id 42 --workspace 107'))
  })
})

test('LibTV rotation recovers a delayed canvas by its exact title without creating twice', async () => {
  const { createLibTVRotationCanvas, libtvCanvasRotationScope, parseLibTVCanvasLocation } = await import('../src/services/libtv-project.js')
  const title = '小李短剧 · 轮换测试 7e15a761'
  const id = '17974d60-7973-4f68-945e-63f8342ea232'
  let visible = false
  let ambiguous = false
  let marked = false
  const createError = new Error('创建响应超时')
  const requests: string[][] = []
  const invoke = async (args: string[]) => {
    requests.push(args)
    if (args[1] === 'create') {
      assert.equal(marked, true, 'creation is persisted as dispatched before invoking the CLI')
      throw createError
    }
    return { projectMetaList: [
      { name: `${title} 不同画布`, uuid: '070051fb-a9aa-4412-8c56-69a84e3858f5' },
      ...(visible ? [{ name: title, uuid: id }] : []),
      ...(ambiguous ? [{ name: title, uuid: '2a62c286-5f80-4532-8260-d930b2d92331' }] : []),
    ] }
  }
  const location = parseLibTVCanvasLocation({ data: { projectMeta: { teamId: 42, projectSpaceId: 107 } } })
  assert.deepEqual(location, { teamId: 42, workspaceId: 107 })
  assert.deepEqual(parseLibTVCanvasLocation({ data: { projectMeta: {} } }), { teamId: 0, workspaceId: 0 })
  assert.throws(() => parseLibTVCanvasLocation({ projectUuid: id }), /未返回原画布所属空间/u)
  assert.throws(() => parseLibTVCanvasLocation({ data: { projectMeta: { teamId: -1 } } }), /无效的团队编号/u)
  assert.throws(() => parseLibTVCanvasLocation({ data: { projectMeta: { projectSpaceId: '107' } } }), /无效的工作区编号/u)
  await assert.rejects(createLibTVRotationCanvas({ title, markDispatched() {
    assert.deepEqual(requests.map(args => args[1]), ['list'])
    marked = true
  } }, invoke, location), error => error === createError)
  await assert.rejects(createLibTVRotationCanvas({ title, recoverOnly: true }, invoke, location), /原画布创建结果仍待确认/u)
  visible = true
  assert.equal(await createLibTVRotationCanvas({ title, recoverOnly: true }, invoke, location), id)
  ambiguous = true
  await assert.rejects(createLibTVRotationCanvas({ title, recoverOnly: true }, invoke, location), /多个同名画布/u)
  assert.deepEqual(requests.filter(args => args[1] === 'create'), [['project', 'create', title, '--team-id', '42', '--workspace', '107']])
  assert.ok(requests.every(args => args.includes(title)))
  assert.equal(libtvCanvasRotationScope('stable-remote-account', id),
    libtvCanvasRotationScope('stable-remote-account', id.replace(/-/gu, '').toUpperCase()))
  assert.notEqual(libtvCanvasRotationScope('stable-remote-account', id), libtvCanvasRotationScope('other-account', id))
})
