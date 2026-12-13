import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { inventoryMedia } from '../src/maintenance/media-inventory.js'

function fixture(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'media-inventory-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const dataDir = path.join(folder, 'data')
  const report = path.join(folder, 'inventory.json')
  const file = (name: string, contents: string) => {
    const location = path.join(dataDir, name)
    fs.mkdirSync(path.dirname(location), { recursive: true })
    fs.writeFileSync(location, contents)
  }
  const db = (name: string, sql: string) => {
    const location = path.join(dataDir, name)
    fs.mkdirSync(path.dirname(location), { recursive: true })
    const database = new DatabaseSync(location)
    try { database.exec('PRAGMA journal_mode=WAL; ' + sql) } finally { database.close() }
  }
  return { dataDir, folder, file, db, report }
}

test('合并当前、历史工作区、队列、旧文件和主库，保留不同引用点且不泄漏正文与签名', t => {
  const { dataDir, file, db, report } = fixture(t)
  db('huobao.sqlite3', `
    CREATE TABLE sys_task (status, params, local_path, result_url, error_code);
    INSERT INTO sys_task VALUES ('completed','{"referenceImageUrls":["/static/img.png?token=SECRET","static/lost.png","static/shared.png"]}',
      'static/img.png','https://invalid.test/?token=SECRET',NULL),
      ('failed','{"referenceAudioUrls":["/static/shared.png#SECRET"]}',NULL,NULL,'submission_unknown'),
      ('processing','{"a":"data:image/png;base64,SECRET","b":"file:///SECRET.png"}',NULL,NULL,NULL);
    CREATE TABLE scenes(image_url, deleted_at);
    INSERT INTO scenes VALUES ('/static/%E5%9B%BE.png','yesterday');
    CREATE TABLE feedback_screenshots(content BLOB);
    INSERT INTO feedback_screenshots VALUES (x'000102');
    CREATE TABLE api_call_logs(request);
    INSERT INTO api_call_logs VALUES ('/static/SECRET.log');
  `)
  db('script-video/storyboards/workspace.sqlite3', `
    CREATE TABLE projects(id, assets);
    INSERT INTO projects VALUES ('SECRET','[{"image":"/static/img.png","voiceAudio":{"url":"/static/song.mp3"}}]');
    CREATE TABLE episodes (document, activity);
    INSERT INTO episodes VALUES ('{"cards":[{"videoVersions":[{"url":"/static/old.mp4"}]}],"script":"static/SECRET"}',
      '[{"videoUrl":"/static/old.mp4"}]');
  `)
  db('script-video/projects/workspace.sqlite3', `
    CREATE TABLE projects(id, assets);
    INSERT INTO projects VALUES ('SECRET','[{"image":"static/img.png","sourcePath":"static/SECRET"}]');
    CREATE TABLE asset_extraction_payloads(document);
    INSERT INTO asset_extraction_payloads VALUES ('{"SECRET":["static/candidate.png"]}');
    CREATE TABLE preparing_uploads(name);
    INSERT INTO preparing_uploads VALUES ('reserved.jpg');
    CREATE TABLE retired_uploads(name);
    INSERT INTO retired_uploads VALUES ('retired.jpg');
  `)
  for (const dir of ['storyboards', 'projects'])
    db('script-video/' + dir + '/video-queue.sqlite3', "CREATE TABLE video_queue(session); INSERT INTO video_queue VALUES ('SECRET');")
  file('script-video/backups/SECRET.json', '{"assets":[{"image":"/static/img.png"}]}')
  file('script-video/projects/legacy.json', '{"project":{"assets":[{"image":"/static/older.png"}]}}')
  file('static/img.png', 'abc')
  file('static/图.png', 'abc')
  file('static/img_thumb.webp', 'd')
  file('static/song.mp3', 'e')
  const before = fs.readdirSync(dataDir, { recursive: true })
  const summary = inventoryMedia({ dataDir, report, sha256: true })
  assert.deepEqual(fs.readdirSync(dataDir, { recursive: true }), before)
  assert.equal(summary.databases.storyboardsQueue.rows.video_queue, 1)
  assert.equal(summary.databases.projectsQueue.rows.video_queue, 1)
  assert.deepEqual(summary.screenshots, { rows: 1, bytes: 3 })
  assert.equal(summary.issues.externalUrls, 1)
  assert.equal(summary.issues.absolutePaths, 1)
  assert.equal(summary.issues.embeddedMedia, 1)
  assert.equal(summary.sharedProjectIds, 1)
  assert.equal(summary.paths, 8)
  assert.equal(summary.matched, 3)
  assert.equal(summary.missing, 5)
  assert.equal(summary.historicalInputsOnly, 1)
  assert.equal(summary.unreferencedThumbs, 1)
  assert.equal(summary.unreferenced, 1)
  assert.equal(summary.snapshots.files, 2)
  assert.deepEqual(summary.retention, { preparing: 1, retired: 1, preparingMissing: 1, retiredStillReferenced: 0 })
  assert.deepEqual(summary.tasks, { completed: 1, unknown: 1, unfinished: 1, other: 0, localWithUpstream: 1 })
  const raw = fs.readFileSync(report, 'utf8')
  assert.doesNotMatch(raw, /SECRET|https?:|token=|file:\/\/|base64/u)
  const detail = JSON.parse(raw)
  assert.equal(detail.files.find((item: any) => item.path === 'static/img.png').sha256, createHash('sha256').update('abc').digest('hex'))
  assert.equal(detail.references.filter((item: any) => item.path === 'static/img.png').length, 5)
  assert.deepEqual(detail.historicalInputsOnly, ['static/lost.png'])
  if (process.platform !== 'win32') assert.equal(fs.statSync(report).mode & 0o777, 0o600)
  assert.throws(() => inventoryMedia({ dataDir, report }), { code: 'EEXIST' })
  assert.equal(fs.readFileSync(report, 'utf8'), raw)
})

test('项目按工作区和分组分别汇总，保留空项目与未分组记录且不泄露账号或分组标识', t => {
  const { dataDir, db } = fixture(t)
  db('script-video/storyboards/workspace.sqlite3', `
    CREATE TABLE projects(id TEXT PRIMARY KEY, owner_group_id TEXT, owner_username TEXT);
    INSERT INTO projects VALUES ('p1','SECRET-A','SECRET-1'),('p2','SECRET-A','SECRET-2'),
      ('p3','SECRET-B','SECRET-1'), ('p4',NULL,'SECRET-1');
    CREATE TABLE episodes(project_id TEXT, document TEXT);
    INSERT INTO episodes VALUES ('p1','{}'), ('p2','{}'), ('p2','{}'), ('p4','{}');
  `)
  db('script-video/projects/workspace.sqlite3', "CREATE TABLE projects(id); INSERT INTO projects VALUES ('p5')")
  const summary = inventoryMedia({ dataDir })
  assert.deepEqual(summary.groupBreakdown.storyboards, [
    { grouped: true, projects: 2, episodes: 3 },
    { grouped: true, projects: 1, episodes: 0 },
    { grouped: false, projects: 1, episodes: 1 },
  ])
  assert.equal(summary.groupBreakdown.projects, undefined)
  assert.equal(summary.databases.projects.rows.projects, 1)
  assert.doesNotMatch(JSON.stringify(summary), /SECRET/)
})

test('只读扫描能读到 WAL 已提交增量，不创建空库、辅助文件或备份', t => {
  const { dataDir, file } = fixture(t)
  file('static/x.png', 'x')
  const main = path.join(dataDir, 'huobao.sqlite3')
  const writer = new DatabaseSync(main)
  try {
    writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE assets(url); INSERT INTO assets VALUES ('static/x.png')")
    const before = fs.readdirSync(dataDir)
    assert.equal(inventoryMedia({ dataDir }).matched, 1)
    assert.deepEqual(fs.readdirSync(dataDir), before)
  } finally { writer.close() }
  const before = fs.readdirSync(dataDir)
  const summary = inventoryMedia({ dataDir })
  assert.equal(summary.databases.projects.present, false)
  assert.equal(summary.databases.storyboards.present, false)
  assert.deepEqual(fs.readdirSync(dataDir), before)
  file('huobao.sqlite3-wal', 'incomplete')
  assert.throws(() => inventoryMedia({ dataDir }), /日志/u)
  assert.equal(fs.existsSync(main + '-shm'), false)
})

test('异常地址、目录链接、隐藏文件、无效快照及两个媒体根的内容冲突单列', t => {
  const { dataDir, folder, file, db } = fixture(t)
  db('huobao.sqlite3', `
    CREATE TABLE assets(url);
    INSERT INTO assets VALUES ('/static/a.png'),('static/b.png'),('static/%2E%2E/x'),('static/%252e%252e/x'),
      ('/static/x%2fy'),('/static/../x'),('/static/.env'),('static/%ff');
  `)
  file('static/a.png', '1')
  file('static/b.png', 'x')
  file('script-video/projects/invalid.json', '{')
  file('custom/a.png', '2')
  file('custom/.secret', 'DONOTREAD')
  file('custom/empty.webm', '')
  const storagePath = path.join(dataDir, 'custom')
  const link = path.join(storagePath, 'linked')
  fs.symlinkSync(path.join(dataDir, 'static'), link, process.platform === 'win32' ? 'junction' : 'dir')
  const fast = inventoryMedia({ dataDir, storagePath })
  assert.equal(fast.issues.unsafePaths, 6)
  assert.equal(fast.paths, 2)
  assert.equal(fast.storage.files, 2)
  assert.equal(fast.storage.issues.links, 1)
  assert.equal(fast.storage.issues.hidden, 1)
  assert.equal(fast.storage.issues.zeroBytes, 1)
  assert.equal(fast.snapshots.invalid, 1)
  assert.equal(fast.alternate?.unverifiedOverlaps, 1)
  assert.equal(fast.alternate?.missingFoundHere, 1)
  assert.equal(inventoryMedia({ dataDir, storagePath, sha256: true }).alternate?.conflicts, 1)
  assert.throws(() => inventoryMedia({ dataDir, storagePath: link }), /链接/u)
  assert.throws(() => inventoryMedia({ dataDir, report: path.join(dataDir, 'unsafe.json') }), /专用目录/u)
  assert.throws(() => inventoryMedia({ dataDir, report: path.join(folder, 'unsafe.txt') }), /文件名/u)
})

test('命令行指定快照时隔离生产环境变量，单独设置数据根时避免误扫默认主库', t => {
  const { dataDir, file, db } = fixture(t)
  file('static/p.png', 'x')
  db('huobao.sqlite3', "CREATE TABLE assets(url); INSERT INTO assets VALUES ('static/p.png')")
  const invoke = (args: string[], dbPath: string) => spawnSync(process.execPath,
    ['--import', 'tsx', 'src/maintenance/media-inventory.ts', ...args], {
      cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
      env: { ...process.env, HUOBAO_DATA_DIR: dataDir, SQLITE_PATH: dbPath, STORAGE_PATH: path.join(dataDir, 'SECRET') },
    })
  const pass = invoke(['--data-dir', dataDir], path.join(dataDir, 'SECRET'))
  assert.equal(pass.status, 0, pass.stderr)
  assert.equal(JSON.parse(pass.stdout).matched, 1)
  assert.doesNotMatch(pass.stdout, /SECRET|p\.png/u)
  const refused = invoke([], '')
  assert.equal(refused.status, 2)
  assert.equal(refused.stdout, '')
  assert.match(refused.stderr, /--sqlite-path/u)
})
