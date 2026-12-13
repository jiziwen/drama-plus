/**
 * 独立进程执行，禁止导入应用入口、数据库初始化和项目存储代码。
 * 用法见 --help。SQLite 的备份接口保证单库快照，跨库一致性依赖外部停写。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import Database from 'better-sqlite3'
import { z } from 'zod'

const help = `在 backend 目录执行 node --import tsx src/maintenance/media-db-backup.ts
  [--sqlite-path 主库 | --data-dir 数据目录] [--out 新批次目录 --reserve-mib 保留空间]
  --backup --writes-paused --out 新批次目录 --reserve-mib 保留空间 [来源参数]
  --verify 批次目录 [--manifest-sha256 独立保存的清单摘要]
默认仅检查文件头与空间。来源优先级为显式参数、SQLITE_PATH、仓库 data。
仅设置 HUOBAO_DATA_DIR 指向其他目录时，须显式指定 --sqlite-path 或 --data-dir。
备份前须停止所有写入和回收，指定已存在的可信父目录及正整数 MiB 余量。
本工具仅备份 SQLite。副本含私密业务数据，另行保管配置、旧 JSON 和外置媒体。`

const files = [
  'huobao.sqlite3',
  'script-video/storyboards/workspace.sqlite3',
  'script-video/storyboards/video-queue.sqlite3',
  'script-video/projects/workspace.sqlite3',
  'script-video/projects/video-queue.sqlite3',
]
const manifestName = 'manifest.json'
const mib = 1024 * 1024
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const manifestSchema = z.strictObject({
  format: z.literal('media-db-backup-v1'),
  createdAt: z.iso.datetime(),
  restoreRoot: z.literal('SQLITE_PATH'),
  databases: z.array(z.strictObject({
    file: z.string(),
    bytes: z.int().positive(),
    sha256: digest,
    userVersion: z.int(),
    schemaVersion: z.int(),
    rows: z.record(z.string(), z.int().nonnegative()),
  }).nullable()).length(files.length),
})

class Stop extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Stop(message)
}

function stat(file: string) {
  const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!info) return null
  check(info.isFile(), '数据库或清单并非常规文件，拒绝跟随链接。')
  return { bytes: Number(info.size), modified: info.mtimeNs, inode: info.ino, device: info.dev }
}

function checkHeader(file: string, standalone = false) {
  const fd = fs.openSync(file, 'r')
  try {
    const header = Buffer.alloc(100)
    check(fs.readSync(fd, header) === 100 && header.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')),
      '数据库文件头无效或文件不完整。')
    if (standalone) check(header[18] === 1 && header[19] === 1, '副本必须是无需 WAL 的独立数据库。')
  } finally { fs.closeSync(fd) }
}

function databasePath(main: string, file: string) {
  if (file === files[0]) return main
  const root = path.dirname(main)
  for (const directory of [path.join(root, 'script-video'), path.join(root, path.dirname(file))]) {
    const info = fs.lstatSync(directory, { throwIfNoEntry: false })
    check(!info || info.isDirectory(), '工作区目录异常，拒绝跟随链接。')
  }
  return path.join(root, file)
}

// 预检不使用 SQLite 打开源库，避免 WAL 模式创建共享内存等辅助文件。
function inventory(main: string) {
  return files.map(file => {
    const source = databasePath(main, file)
    const db = stat(source)
    const wal = stat(source + '-wal')
    const journal = stat(source + '-journal')
    const shm = stat(source + '-shm')
    if (!db) {
      check(source !== main, '未找到主库，请核对 --sqlite-path。')
      check(!wal && !journal && !shm, '发现缺少数据库原件的辅助文件，请先核查。')
      return null
    }
    check(!journal?.bytes, '发现回滚日志，请先核实事务状态并完成停写。')
    check(!wal?.bytes || shm, '发现非空 WAL 但缺少共享内存文件，请在隔离副本核查。')
    checkHeader(source)
    return { file, source, db, wal, journal }
  })
}

function inside(root: string, target: string) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function checkDestination(out: string, roots: string[]) {
  const dir = path.resolve(out)
  const parent = fs.realpathSync(path.dirname(dir))
  const target = path.join(parent, path.basename(dir))
  check(!fs.lstatSync(target, { throwIfNoEntry: false }), '目标已存在，请选择全新的备份目录。')
  for (const root of roots) {
    const resolved = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root)
    check(!inside(resolved, target), '禁止将私密备份写入媒体或项目目录。')
  }
  return target
}

function freeBytes(target: string) {
  const disk = fs.statfsSync(path.dirname(target), { bigint: true })
  return Number(disk.bavail * disk.bsize)
}

function createPrivateDirectory(target: string) {
  fs.mkdirSync(target, { mode: 0o700 })
  if (process.platform === 'win32') {
    // Windows 忽略 mkdir 的权限位。在写入任何内容之前仅授权当前账号。
    const bin = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
    const sid = execFileSync(path.join(bin, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).match(/S-1-[\d-]+/)?.[0]
    check(sid, '无法判断备份目录所属账号。')
    execFileSync(path.join(bin, 'icacls.exe'), [target, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'],
      { windowsHide: true, stdio: 'pipe' })
  } else check((fs.statSync(target).mode & 0o077) === 0, '备份目录权限不满足私有存储要求。')
}

async function hashFile(file: string) {
  const hash = createHash('sha256')
  for await (const block of fs.createReadStream(file)) hash.update(block)
  return hash.digest('hex')
}

// 只记录明确允许的表的总数，禁止将用户、密钥、地址、正文等行内容写到清单。
const tables = ['dramas', 'episodes', 'characters', 'scenes', 'props', 'storyboards', 'assets',
  'video_merges', 'sys_task', 'feedback_screenshots', 'projects', 'jobs', 'video_queue',
  'retired_uploads', 'preparing_uploads', 'deleted_episodes', 'imported_files', 'client_writes']

function describe(db: Database.Database) {
  const rows: Record<string, number> = {}
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  for (const table of tables) {
    if (exists.get(table)) rows[table] = db.prepare('SELECT COUNT(*) FROM "' + table + '"').pluck().get() as number
  }
  return {
    userVersion: db.pragma('user_version', { simple: true }) as number,
    schemaVersion: db.pragma('schema_version', { simple: true }) as number,
    rows,
  }
}

function openReader(file: string, hasWal = false) {
  // immutable 仅用于不需要 WAL 的静止文件。活跃 WAL 必须由正常的 SQLite 读事务合并。
  const location = hasWal ? file : pathToFileURL(file).href + '?immutable=1'
  const db = new Database(location, { fileMustExist: true, readonly: true })
  db.pragma('trusted_schema = OFF')
  db.pragma('query_only = ON')
  return db
}

async function inspectCopy(target: string, file: string) {
  const copy = databasePath(path.join(target, files[0]), file)
  const info = stat(copy)
  check(info && !stat(copy + '-wal') && !stat(copy + '-shm') && !stat(copy + '-journal'),
    '副本缺失或存在额外日志，拒绝验证。')
  checkHeader(copy, true)
  const sha256 = await hashFile(copy)
  const db = openReader(copy)
  try {
    check(db.pragma('integrity_check', { simple: true }) === 'ok', '数据库完整性检查失败。')
    const facts = describe(db)
    check(isDeepStrictEqual(stat(copy), info), '校验期间备份发生了变化。')
    return { file, bytes: info.bytes, sha256, ...facts }
  } finally { db.close() }
}

async function verify(dir: string, expected?: string) {
  const target = path.resolve(dir)
  check(fs.lstatSync(target).isDirectory(), '拒绝跟随备份目录链接。')
  const filename = path.join(target, manifestName)
  const info = stat(filename)
  check(info && info.bytes <= 64 * 1024, '缺少完整的恢复清单。')
  const raw = fs.readFileSync(filename)
  const manifestSha256 = createHash('sha256').update(raw).digest('hex')
  check(!expected || expected === manifestSha256, '恢复清单摘要不符。')
  const manifest = manifestSchema.safeParse(JSON.parse(raw.toString('utf8')))
  check(manifest.success && manifest.data.databases[0], '恢复清单格式错误或缺少主库。')
  for (const [i, file] of files.entries()) {
    const entry = manifest.data.databases[i]
    if (!entry) {
      check(!stat(databasePath(path.join(target, files[0]), file)), '批次含有清单以外的数据库。')
      continue
    }
    // 只按本工具固定的相对路径打开，永远不将清单提供的路径传给文件系统。
    check(entry.file === file, '恢复清单中的数据库位置异常。')
    check(isDeepStrictEqual(entry, await inspectCopy(target, file)), '数据库摘要或业务统计不符。')
  }
  return { mode: 'verified', count: manifest.data.databases.filter(Boolean).length, manifestSha256 }
}

async function backup(main: string, entries: ReturnType<typeof inventory>, out: string, reserve: number) {
  createPrivateDirectory(out)
  const databases = []
  for (const item of entries) {
    if (!item) { databases.push(null); continue }
    const { source, file } = item
    const copy = path.join(out, file)
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 })
    const db = openReader(source, Boolean(item.wal?.bytes))
    let original
    try {
      original = describe(db)
      const bytes = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }))
      check(freeBytes(out) >= reserve + bytes + mib, '备份可用空间不足。')
      fs.closeSync(fs.openSync(copy, 'wx', 0o600))
      await db.backup(copy)
    } finally { db.close() }
    // 只修改刚生成的副本，使后续验证无需在目录里创建 -wal 或 -shm。
    const standalone = new Database(copy, { fileMustExist: true })
    try { standalone.pragma('journal_mode = DELETE') } finally { standalone.close() }
    const result = await inspectCopy(out, file)
    check(original.userVersion === result.userVersion && isDeepStrictEqual(original.rows, result.rows),
      '源库与备份业务统计不一致。')
    databases.push(result)
  }
  check(isDeepStrictEqual(entries, inventory(main)), '备份期间数据库或日志发生变化，批次无效，请重新停写。')
  check(freeBytes(out) >= reserve + mib, '备份后剩余空间不足。')
  const manifest = manifestSchema.parse({
    format: 'media-db-backup-v1', createdAt: new Date().toISOString(), restoreRoot: 'SQLITE_PATH', databases,
  })
  const raw = JSON.stringify(manifest, null, 2) + '\n'
  fs.writeFileSync(path.join(out, manifestName), raw, { mode: 0o600, flag: 'wx', flush: true })
  return { mode: 'backed-up', count: databases.filter(Boolean).length,
    manifestSha256: createHash('sha256').update(raw).digest('hex') }
}

async function main() {
  const { values: options } = parseArgs({ options: {
    'sqlite-path': { type: 'string' }, 'data-dir': { type: 'string' },
    out: { type: 'string' }, 'reserve-mib': { type: 'string' },
    backup: { type: 'boolean' }, 'writes-paused': { type: 'boolean' },
    verify: { type: 'string' }, 'manifest-sha256': { type: 'string' }, help: { type: 'boolean' },
  } })
  if (options.help) { console.log(help); return }
  // better-sqlite3 在独立进程首次打开数据库时读取此设置。
  process.env.SQLITE_USE_URI = '1'
  if (options.verify !== undefined) {
    check(options.verify && Object.keys(options).every(key => ['verify', 'manifest-sha256'].includes(key)),
      '只读验证不能和来源或备份参数混用。')
    if (options['manifest-sha256'] !== undefined)
      check(digest.safeParse(options['manifest-sha256']).success, '恢复清单摘要格式不正确。')
    return verify(options.verify, options['manifest-sha256'])
  }
  check(!options['manifest-sha256'] && !(options['sqlite-path'] && options['data-dir']), '参数冲突，请查看 --help。')
  check(Object.values(options).every(value => typeof value !== 'string' || value.trim()), '参数不能为空。')
  const reserve = Number(options['reserve-mib'] ?? 0) * mib
  if (options['reserve-mib'] !== undefined)
    check(/^[1-9]\d*$/.test(options['reserve-mib']) && Number.isSafeInteger(reserve), '剩余空间须为正整数 MiB。')
  if (options.backup)
    check(options['writes-paused'] && options.out && reserve, '备份须指定 --writes-paused、--out 和 --reserve-mib。')
  else check(!options['writes-paused'], '请明确选择 --backup，默认仅预检。')

  const fallback = fileURLToPath(new URL('../../../data/', import.meta.url))
  const data = path.resolve(options['data-dir'] || process.env.HUOBAO_DATA_DIR || fallback)
  check(options['sqlite-path'] || options['data-dir'] || process.env.SQLITE_PATH || !path.relative(data, fallback),
    '应用主库不会自动跟随 HUOBAO_DATA_DIR，请显式指定 --sqlite-path 或 --data-dir。')
  const main = path.resolve(options['sqlite-path'] || (!options['data-dir'] && process.env.SQLITE_PATH) ||
    path.join(data, files[0]))
  const entries = inventory(main)
  const estimate = entries.reduce((n, item) => n + (item ? item.db.bytes + (item.wal?.bytes ?? 0) : 0), mib)
  const target = options.out && checkDestination(options.out, [
    path.join(data, 'static'), path.join(path.dirname(main), 'static'), path.join(path.dirname(main), 'script-video'),
    ...(process.env.STORAGE_PATH ? [process.env.STORAGE_PATH] : []),
  ])
  const available = target ? freeBytes(target) : undefined
  if (options.backup && target) {
    check(available !== undefined && available >= reserve + estimate, '预计备份后剩余空间不足。')
    return backup(main, entries, target, reserve)
  }
  return {
    mode: 'preflight', estimatedBytes: estimate, reserveBytes: reserve, availableBytes: available,
    fits: available === undefined ? undefined : available >= reserve + estimate,
    databases: entries.map((entry, i) => ({ file: files[i], present: !!entry,
      bytes: entry?.db.bytes ?? 0, walBytes: entry?.wal?.bytes ?? 0 })),
  }
}

main().then(result => { if (result) console.log(JSON.stringify(result)) }).catch(error => {
  console.error(error instanceof Stop ? error.message : '操作失败，请核对参数、目录权限、数据库及恢复清单。')
  process.exitCode = 1
})
