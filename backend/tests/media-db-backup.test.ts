import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const backend = fileURLToPath(new URL('../', import.meta.url))
const tool = 'src/maintenance/media-db-backup.ts'
const secret = '仅供私密字段脱敏测试'

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-db-test-'))
  const data = path.join(root, '演练数据 #1')
  const main = path.join(data, 'huobao.sqlite3')
  const out = path.join(root, '独立恢复点')
  fs.mkdirSync(data)
  const opened: Database.Database[] = []
  t.after(() => {
    for (const db of opened) if (db.open) db.close()
    fs.rmSync(root, { force: true, recursive: true })
  })
  function seed(file = main, table = 'sys_task') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const db = new Database(file)
    opened.push(db)
    db.pragma('journal_mode = WAL')
    db.pragma('wal_autocheckpoint = 0')
    db.exec('CREATE TABLE ' + table + ' (payload TEXT)')
    db.prepare('INSERT INTO ' + table + ' VALUES (?)').run(secret)
    return db
  }
  function run(args: string[], env: NodeJS.ProcessEnv = {}, ok = true) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', tool, ...args], {
      cwd: backend, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, STORAGE_PATH: '', SQLITE_PATH: main, HUOBAO_DATA_DIR: data, ...env },
    })
    assert.ifError(result.error)
    assert.doesNotMatch(result.stdout + result.stderr, /仅供私密字段脱敏测试|演练数据|drama-db-test-/)
    assert.equal(result.status, ok ? 0 : 1, result.stderr + result.stdout)
    return ok ? JSON.parse(result.stdout) : result.stderr
  }
  const dest = ['--out', out, '--reserve-mib', '1']
  const write = [...dest, '--backup', '--writes-paused']
  return { data, main, out, dest, write, seed, run }
}

test('预检不启动业务、不创建目录或 SQLite 辅助文件，拒绝缺库和来源歧义', t => {
  const { data, main, out, dest, run, seed } = fixture(t)
  assert.match(run([], {}, false), /主库/)
  assert.deepEqual(fs.readdirSync(data), [])
  seed().close()
  const original = fs.readFileSync(main)
  const plan = run(dest)
  assert.equal(plan.mode, 'preflight')
  assert.equal(plan.fits, true)
  assert.equal(plan.databases.filter((e: any) => e.present).length, 1)
  assert.match(run([], { SQLITE_PATH: '' }, false), /HUOBAO_DATA_DIR/)
  assert.equal(run(['--data-dir', data], { SQLITE_PATH: '错误路径' }).mode, 'preflight')
  assert.equal(run(['--sqlite-path', main], { SQLITE_PATH: '' }).mode, 'preflight')
  assert.deepEqual(fs.readdirSync(data), ['huobao.sqlite3'])
  assert.deepEqual(fs.readFileSync(main), original)
  assert.equal(fs.existsSync(out), false)
})

test('停写、空间、输出隔离和防覆盖须全部通过', t => {
  const { data, out, dest, write, run, seed } = fixture(t)
  seed().close()
  assert.match(run([...dest, '--backup'], {}, false), /writes-paused/)
  assert.match(run(['--backup', '--writes-paused', '--out', out], {}, false), /reserve-mib/)
  assert.match(run(['--backup', '--writes-paused', '--out', out, '--reserve-mib', '8000000000'], {}, false), /空间/)
  assert.equal(fs.existsSync(out), false)
  const media = path.join(data, 'static')
  fs.mkdirSync(media)
  const alias = path.join(data, '媒体链接')
  fs.symlinkSync(media, alias, 'junction')
  assert.match(run(['--out', path.join(alias, '新批次'), ...write.slice(2)], {}, false), /媒体/)
  assert.deepEqual(fs.readdirSync(media), [])
  fs.mkdirSync(out)
  fs.writeFileSync(path.join(out, '已有文件'), '保留')
  assert.match(run(write, {}, false), /已存在/)
  assert.deepEqual(fs.readdirSync(out), ['已有文件'])
})

test('两个工作区和队列按原层级备份，含已提交 WAL，能够脱离源库和原媒体只读验证', t => {
  const { data, main, out, dest, write, run, seed } = fixture(t)
  const open = [seed()]
  for (const area of ['storyboards', 'projects']) {
    const dir = path.join(data, 'script-video', area)
    open.push(seed(path.join(dir, 'workspace.sqlite3'), 'projects'))
    open.push(seed(path.join(dir, 'video-queue.sqlite3'), 'video_queue'))
    fs.writeFileSync(path.join(dir, '旧项目.json'), secret)
  }
  fs.mkdirSync(path.join(data, 'static'))
  fs.writeFileSync(path.join(data, 'static', '忽略.mp4'), secret)
  assert.ok(run(dest).databases.every((e: any) => e.walBytes > 0))
  const result = run(write)
  assert.equal(result.count, 5)
  assert.equal(result.mode, 'backed-up')
  assert.match(result.manifestSha256, /^[\da-f]{64}$/)
  assert.match(run(write, {}, false), /已存在/)
  for (const db of open) db.close()
  assert.equal(fs.existsSync(main), true)
  const content = fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')
  assert.ok(!content.includes(secret))
  const manifest = JSON.parse(content)
  assert.equal(manifest.databases[0].rows.sys_task, 1)
  for (const entry of manifest.databases) {
    const copy = path.join(out, entry.file)
    assert.match(entry.sha256, /^[\da-f]{64}$/)
    const db = new Database(copy, { readonly: true, fileMustExist: true })
    try {
      assert.equal(db.pragma('journal_mode', { simple: true }), 'delete')
      const table = Object.keys(entry.rows)[0]
      assert.equal(db.prepare('SELECT payload FROM ' + table).pluck().get(), secret)
    } finally { db.close() }
    if (process.platform !== 'win32') assert.equal(fs.statSync(copy).mode & 0o077, 0)
  }
  if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o077, 0)
  const names = () => fs.readdirSync(out, { recursive: true }).sort()
  const before = names()
  assert.ok(!before.some(name => /-wal|-shm|\.json$|static/.test(String(name)) && name !== 'manifest.json'))
  const verified = run(['--verify', out, '--manifest-sha256', result.manifestSha256],
    { SQLITE_PATH: '无此文件', HUOBAO_DATA_DIR: '无此目录' })
  assert.deepEqual(verified, { ...result, mode: 'verified' })
  assert.deepEqual(names(), before)
})

test('验证拒绝篡改的副本、清单、越界路径和额外日志', t => {
  const { main, out, write, seed, run } = fixture(t)
  seed().close()
  const source = fs.readFileSync(main)
  const { manifestSha256 } = run(write)
  assert.deepEqual(fs.readFileSync(main), source)
  const args = ['--verify', out]
  const copy = path.join(out, 'huobao.sqlite3')
  const file = path.join(out, 'manifest.json')
  const text = fs.readFileSync(file, 'utf8')
  const manifest = JSON.parse(text)
  manifest.databases[0].file = '../huobao.sqlite3'
  fs.writeFileSync(file, JSON.stringify(manifest))
  assert.match(run([...args, '--manifest-sha256', manifestSha256], {}, false), /清单摘要/)
  assert.match(run(args, {}, false), /位置异常/)
  fs.writeFileSync(file, text)
  const db = new Database(copy)
  try { db.prepare('UPDATE sys_task SET payload = ?').run('修改内容') } finally { db.close() }
  assert.match(run(args, {}, false), /摘要/)
  fs.writeFileSync(copy + '-wal', '额外文件')
  assert.match(run(args, {}, false), /额外日志/)
  assert.equal(fs.readFileSync(copy + '-wal', 'utf8'), '额外文件')
})
