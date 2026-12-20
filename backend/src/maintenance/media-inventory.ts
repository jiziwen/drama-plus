/**
 * 上云前的只读盘点。只依赖标准库和路径规则，禁止加载应用、任务恢复或清理逻辑。
 * 在 backend 目录执行 node --import tsx src/maintenance/media-inventory.ts --help
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { isSafeMediaPath, stableMediaPath } from '../services/media-object-key.js'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const workspaces = ['storyboards', 'projects'] as const
type Workspace = typeof workspaces[number]
type Source = 'main' | Workspace | 'snapshots'
type Options = { dataDir?: string; storagePath?: string; sqlitePath?: string; sha256?: boolean; report?: string }
type Reference = { source: Source; table: string; row: number; field: string; path: string; historicalInput: boolean }
type FileRecord = { path: string; bytes: number; modifiedMs: number; derived?: string; sha256?: string }

// 字段白名单兼容不同年代的库。不要遍历日志、账号、密钥、配置或聊天正文。
const assetFields = ['image_url', 'local_path', 'reference_images']
const mainFields = {
  dramas: ['thumbnail', 'metadata'], episodes: ['thumbnail', 'video_url'],
  characters: assetFields, scenes: assetFields, props: assetFields,
  storyboards: ['composed_image', 'first_frame_image', 'last_frame_image', 'reference_images',
    'video_url', 'subtitle_url', 'composed_video_url'],
  assets: ['url', 'thumbnail_url', 'local_path'], video_merges: ['scenes', 'merged_url'],
  sys_task: ['params', 'result_url', 'local_path'], downmarket_dramas: ['document'],
  novel_projects: ['document'], novel_chapters: ['assets', 'storyboard'],
}
const workspaceFields = {
  projects: ['assets', 'shared'], episodes: ['document', 'activity', 'summary'],
  jobs: ['document'], asset_extraction_payloads: ['document'],
  asset_extraction_jobs: [], preparing_uploads: [], retired_uploads: [], deleted_episodes: [], imported_files: [],
}

function inside(parent: string, child: string) {
  const relative = path.relative(parent, child)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

// 只接受明确指定的本机来源。阻止软链接和 Windows 目录联接跳出来源目录。
function checkedPath(input: string) {
  const full = path.resolve(input)
  if (full.startsWith('\\\\')) throw Error('不支持网络路径')
  let current = path.parse(full).root
  for (const part of full.slice(current.length).split(path.sep)) {
    current = path.join(current, part)
    const item = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!item) return undefined
    if (item.isSymbolicLink()) throw Error('来源或报告路径包含链接')
  }
  return fs.realpathSync.native(full)
}

function readDatabase(file: string, inspect: (db: DatabaseSync) => void) {
  const resolved = checkedPath(file)
  if (!resolved) {
    if (['-wal', '-shm', '-journal'].some(suffix => checkedPath(file + suffix)))
      throw Error('发现孤立的数据库辅助文件')
    return false
  }
  const signature = () => {
    const stat = fs.lstatSync(resolved, { bigint: true })
    if (!stat.isFile()) throw Error('数据库路径不是普通文件')
    return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
  }
  const before = signature()
  const sidecar = (suffix: string) => {
    const item = fs.lstatSync(resolved + suffix, { throwIfNoEntry: false })
    if (item && !item.isFile()) throw Error('数据库辅助文件异常')
    return !!item
  }
  const wal = sidecar('-wal')
  const shm = sidecar('-shm')
  if (sidecar('-journal') || (wal && !shm)) throw Error('数据库日志未就绪，请使用完整备份')
  // SQLite 即使以只读方式打开已关闭的 WAL 库，也可能创建辅助文件。
  // 仅对没有 WAL 的静态库使用 immutable，在线 WAL 库必须读取已提交的增量。
  const url = pathToFileURL(resolved).href + (wal ? '?mode=ro' : '?mode=ro&immutable=1')
  const db = new DatabaseSync(url, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
    inspect(db)
  } finally {
    db.close()
  }
  if (!wal && (signature() !== before || sidecar('-wal') || sidecar('-journal')))
    throw Error('数据库扫描时发生变化，请重新盘点')
  return true
}

function scanFiles(root: string, hash: boolean) {
  const files = new Map<string, FileRecord>()
  const folded = new Set<string>()
  const issues = { links: 0, hidden: 0, unusual: 0, zeroBytes: 0, caseConflicts: 0, changed: 0, unreadable: 0 }
  let bytes = 0
  const buffer = Buffer.alloc(1024 * 1024)
  function visit(dir: string, prefix: string) {
    for (const name of fs.readdirSync(dir).sort()) {
      const location = path.join(dir, name)
      const relative = prefix + '/' + name
      try {
        const before = fs.lstatSync(location)
        if (before.isSymbolicLink()) { issues.links++; continue }
        if (name.startsWith('.')) { issues.hidden++; continue }
        if (!isSafeMediaPath(relative)) { issues.unusual++; continue }
        if (before.isDirectory()) { visit(location, relative); continue }
        if (!before.isFile()) { issues.unusual++; continue }
        const derived = /_(thumb|poster|lighting|tail)\.[^.]+$/iu.exec(name)?.[1]?.toLowerCase()
        const file: FileRecord = { path: relative, bytes: before.size, modifiedMs: before.mtimeMs, derived }
        if (hash) {
          const digest = createHash('sha256')
          const fd = fs.openSync(location, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
          try {
            const opened = fs.fstatSync(fd)
            if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) { issues.changed++; continue }
            let length: number
            while ((length = fs.readSync(fd, buffer)) > 0) digest.update(buffer.subarray(0, length))
            file.sha256 = digest.digest('hex')
          } finally { fs.closeSync(fd) }
        }
        const after = fs.lstatSync(location)
        if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) { issues.changed++; continue }
        const key = relative.normalize('NFC').toLowerCase()
        if (folded.has(key)) issues.caseConflicts++
        folded.add(key)
        files.set(relative, file)
        bytes += file.bytes
        if (!file.bytes) issues.zeroBytes++
      } catch { issues.unreadable++ }
    }
  }
  const resolved = checkedPath(root)
  if (resolved) visit(resolved, 'static')
  return { files, summary: { present: !!resolved, files: files.size, bytes, issues } }
}

// 输出清单使用业务键名和数组下标。自定义键（例如角色名）只记录其在对象中的序号。
const safeKeys = new Set(('project assets episodes tasks jobs cards image url videoVersions videoUrl voiceAudio ' +
  'referenceFrameSettings tail lighting frames imageUrl referenceImageUrls referenceVideoUrls referenceAudioUrls ' +
  'firstFrameUrl lastFrameUrl referenceImages referenceLinkUrl referenceFileUrl sourceUploadUrls').split(' '))
const textFields = new Set(['sourcePath', 'script', 'confirmedScript', 'prompt', 'imagePrompt', 'videoPrompt', 'instruction',
  'description', 'title', 'name', 'text', 'ownerUsername', 'ownerGroupId', 'username', 'password', 'token', 'apiKey'])

function collectReferences() {
  const references = new Map<string, Reference[]>()
  const issues = { malformedJson: 0, unsafePaths: 0, externalUrls: 0, embeddedMedia: 0, absolutePaths: 0, tooDeep: 0 }
  const localResults = new Set<string>()
  function visit(input: unknown, ref: Omit<Reference, 'path'>, depth = 0) {
    if (depth > 96) { issues.tooDeep++; return }
    if (typeof input === 'string') {
      if (/^\s*[[{]/u.test(input)) {
        let value: unknown
        try { value = JSON.parse(input) } catch { if (depth === 0) issues.malformedJson++; return }
        visit(value, ref, depth + 1)
      } else if (/^\/?static\//u.test(input)) {
        const key = stableMediaPath(input)
        if (!key) { issues.unsafePaths++; return }
        const group = references.get(key) || []
        group.push({ ...ref, path: key })
        references.set(key, group)
        if (ref.table === 'sys_task' && ref.field === 'local_path') localResults.add(key)
      } else if (/^https?:\/\//iu.test(input)) issues.externalUrls++
      else if (/^data:(?:audio|image|video)\/[^;,]+;base64,/iu.test(input)) issues.embeddedMedia++
      else if (/^(?:file:\/\/|[a-z]:[\\/]|\\\\|\/)/iu.test(input)) issues.absolutePaths++
    } else if (Array.isArray(input)) {
      input.forEach((item, i) => visit(item, { ...ref, field: ref.field + '[' + i + ']' }, depth + 1))
    } else if (input && typeof input === 'object') {
      Object.entries(input).forEach(([key, value], i) => {
        if (textFields.has(key)) return
        const part = safeKeys.has(key) ? '.' + key : '[#' + i + ']'
        visit(value, { ...ref, field: ref.field + part }, depth + 1)
      })
    }
  }
  return { references, visit, issues, localResults }
}

function saveReport(destination: string, roots: string[], contents: unknown) {
  const filename = path.basename(destination)
  if (!/^[\w-]+\.json$/u.test(filename)) throw Error('报告文件名无效')
  const dir = checkedPath(path.dirname(destination))
  if (!dir || [repository, ...roots].some(root => inside(checkedPath(root) || path.resolve(root), dir)))
    throw Error('请指定仓库和全部数据来源之外的专用目录')
  const stat = fs.statSync(dir)
  if (process.platform === 'win32'
    ? !inside(fs.realpathSync.native(os.homedir()), dir)
    : (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid!()) throw Error('报告目录需限制为当前用户访问')
  const file = path.join(dir, filename)
  const fd = fs.openSync(file, 'wx', 0o600)
  try {
    if (process.platform === 'win32') {
      // Windows 忽略 0600。只调整本次新建的空文件，在授权成功前不写任何明细。
      const bin = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
      const sid = execFileSync(path.join(bin, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'],
        { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).match(/S-1-[\d-]+/)?.[0]
      if (!sid) throw Error('无法识别当前用户')
      execFileSync(path.join(bin, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', '*' + sid + ':F'],
        { windowsHide: true, stdio: 'pipe' })
    }
    fs.writeFileSync(fd, JSON.stringify(contents) + '\n')
  } finally { fs.closeSync(fd) }
}

export function inventoryMedia(options: Options = {}) {
  const root = path.resolve(options.dataDir || path.join(repository, 'data'))
  const storage = path.resolve(options.storagePath || path.join(root, 'static'))
  const webRoot = path.join(root, 'static')
  const main = path.resolve(options.sqlitePath || path.join(root, 'huobao.sqlite3'))
  const workspaceRoot = path.join(path.dirname(main), 'script-video')
  const { references, visit, issues, localResults } = collectReferences()
  const databases: Record<string, { present: boolean; rows: Record<string, number> }> = {}
  const projects = { storyboards: new Set<string>(), projects: new Set<string>() }
  const groupBreakdown: Partial<Record<Workspace, { grouped: boolean; projects: number; episodes: number }[]>> = {}
  const tasks = { completed: 0, unfinished: 0, unknown: 0, other: 0, localWithUpstream: 0 }
  const screenshots = { rows: 0, bytes: 0 }
  // 待回收记录不属于当前业务引用，分开对账，避免将其当成新增缺件。
  const retention = { preparing_uploads: new Set<string>(), retired_uploads: new Set<string>() }
  function inspect(file: string, source: Exclude<Source, 'snapshots'>, fields: Record<string, string[]>, name: string = source) {
    const rows: Record<string, number> = {}
    const present = readDatabase(file, db => {
      // 仅用程序内部定义的表名和列名构造 SQL。读取行号便于从同一份快照追溯。
      const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name))
      if (!Object.keys(fields).some(key => tables.has(key)))
        throw Error('未识别的数据库结构')
      for (const [table, candidates] of Object.entries(fields)) {
        if (!tables.has(table)) continue
        const columns = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(r => r.name))
        // 不记录分组标识或账号。旧表缺少归属字段时留空，不能直接归入未分组。
        if (source !== 'main' && table === 'projects' && columns.has('owner_group_id') && columns.has('id') &&
          tables.has('episodes') && db.prepare('PRAGMA table_info(episodes)').all().some(row => row.name === 'project_id')) {
          groupBreakdown[source] = db.prepare(`
            SELECT NULLIF(p.owner_group_id, '') IS NOT NULL AS grouped,
                   count(*) AS project_count, coalesce(sum(e.n),0) AS episode_count
            FROM projects p
            LEFT JOIN (SELECT project_id, count(*) AS n FROM episodes GROUP BY project_id) e ON e.project_id = p.id
            GROUP BY NULLIF(p.owner_group_id, '')
            ORDER BY grouped DESC, project_count DESC, episode_count DESC
          `).all().map(row => ({
            grouped: Boolean(row.grouped), projects: Number(row.project_count), episodes: Number(row.episode_count),
          }))
        }
        if ((table === 'preparing_uploads' || table === 'retired_uploads') && columns.has('name')) {
          for (const { name } of db.prepare('SELECT name FROM ' + table).iterate()) {
            if (typeof name === 'string' && !name.includes('/') && isSafeMediaPath('static/uploads/' + name))
              retention[table].add('static/uploads/' + name)
          }
        }
        const select = candidates.filter(column => columns.has(column))
        if (!select.length && !candidates.length) {
          rows[table] = Number(db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n)
          continue
        }
        const extra = table === 'sys_task' ? ['status', 'error_code'] : table === 'projects' ? ['id'] : []
        const names = ['rowid AS _row', ...select, ...extra.filter(key => columns.has(key))]
        rows[table] = 0
        for (const row of db.prepare('SELECT ' + names.join(',') + ' FROM ' + table).iterate()) {
          rows[table]++
          if (table === 'projects' && source !== 'main' && typeof row.id === 'string') projects[source].add(row.id)
          if (table === 'sys_task') {
            if (row.status === 'completed') tasks.completed++
            else if (['queued', 'running', 'processing'].includes(String(row.status))) tasks.unfinished++
            else if (['submission_unknown', 'poll_timeout', 'polling_timeout', 'recovery_failed'].includes(String(row.error_code))) tasks.unknown++
            else tasks.other++
            if (row.local_path && /^https?:\/\//iu.test(String(row.result_url))) tasks.localWithUpstream++
          }
          for (const field of select) visit(row[field], { source, table, row: Number(row._row), field,
            historicalInput: table === 'sys_task' && field === 'params' && row.status === 'completed' })
        }
      }
      if (source === 'main' && tables.has('feedback_screenshots')) {
        const stats = db.prepare('SELECT count(*) AS n, sum(length(content)) AS bytes FROM feedback_screenshots').get()!
        screenshots.rows = Number(stats.n)
        screenshots.bytes = Number(stats.bytes || 0)
      }
    })
    databases[name] = { present, rows }
  }
  inspect(main, 'main', mainFields)
  const snapshots = { files: 0, invalid: 0, skipped: 0 }
  function readSnapshots(dir: string, table: string) {
    if (!checkedPath(dir)) return
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue
      const file = path.join(dir, name)
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || name.startsWith('.') || stat.size > 128 * 1024 * 1024) { snapshots.skipped++; continue }
      snapshots.files++
      try {
        const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''))
        visit(data, { source: 'snapshots', table, row: snapshots.files, field: 'json', historicalInput: false })
      } catch { snapshots.invalid++ }
    }
  }
  for (const source of workspaces) {
    const dir = path.join(workspaceRoot, source)
    inspect(path.join(dir, 'workspace.sqlite3'), source, workspaceFields)
    inspect(path.join(dir, 'video-queue.sqlite3'), source, { video_queue: [] }, source + 'Queue')
    readSnapshots(dir, source)
  }
  readSnapshots(path.join(workspaceRoot, 'backups'), 'backups')
  const primary = scanFiles(storage, !!options.sha256)
  const alternate = path.relative(storage, webRoot) ? scanFiles(webRoot, !!options.sha256) : undefined
  const missing = [...references.keys()].filter(key => !primary.files.has(key))
  const historical = missing.filter(key => references.get(key)!.every(ref => ref.historicalInput))
  const unreferenced = [...primary.files.values()].filter(file => !references.has(file.path))
  const overlaps = alternate ? [...primary.files.values()].filter(file => alternate.files.has(file.path)) : []
  const conflicts = overlaps.filter(file => {
    const other = alternate!.files.get(file.path)!
    return file.bytes !== other.bytes || file.sha256 !== other.sha256
  })
  const sources = (['main', ...workspaces, 'snapshots'] as Source[]).map(source => {
    const paths = [...references.keys()].filter(key => references.get(key)!.some(ref => ref.source === source))
    return { source, paths: paths.length, missing: paths.filter(key => !primary.files.has(key)).length }
  })
  const summary = {
    databases, groupBreakdown, tasks, screenshots, snapshots, sources, issues,
    retention: {
      preparing: retention.preparing_uploads.size, retired: retention.retired_uploads.size,
      preparingMissing: [...retention.preparing_uploads].filter(key => !primary.files.has(key)).length,
      retiredStillReferenced: [...retention.retired_uploads].filter(key => references.has(key)).length,
    },
    sharedProjectIds: [...projects.projects].filter(id => projects.storyboards.has(id)).length,
    localResults: { paths: localResults.size, missing: [...localResults].filter(key => !primary.files.has(key)).length },
    storage: primary.summary, sha256: !!options.sha256,
    alternate: alternate && { ...alternate.summary, overlaps: overlaps.length, conflicts: conflicts.length,
      unverifiedOverlaps: options.sha256 ? 0 : overlaps.length - conflicts.length,
      missingFoundHere: missing.filter(key => alternate.files.has(key)).length },
    paths: references.size, matched: references.size - missing.length, missing: missing.length,
    historicalInputsOnly: historical.length, otherMissing: missing.length - historical.length,
    unreferenced: unreferenced.length, unreferencedThumbs: unreferenced.filter(file => file.derived === 'thumb').length,
  }
  if (options.report) saveReport(options.report, [root, storage, path.dirname(main)], {
    summary, files: [...primary.files.values()], webFiles: alternate && [...alternate.files.values()],
    preparing: [...retention.preparing_uploads], retired: [...retention.retired_uploads],
    references: [...references.values()].flat(), missing, historicalInputsOnly: historical,
    unreferenced: unreferenced.map(file => file.path), conflicts: conflicts.map(file => file.path),
  })
  return summary
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      'data-dir': { type: 'string' }, 'sqlite-path': { type: 'string' }, 'storage-path': { type: 'string' },
      report: { type: 'string' }, sha256: { type: 'boolean' }, help: { type: 'boolean' },
    } })
    if (values.help) {
      console.log('只读媒体盘点 [--data-dir 快照目录] [--sqlite-path 主库] [--storage-path 媒体根] [--sha256] [--report 受限目录/新文件.json]\n指定快照目录会忽略环境中的路径。缺失和异常需人工核对，未直接引用的文件不可据此删除。')
    } else {
      if (Object.values(values).some(value => typeof value === 'string' && !value.trim()))
        throw Error('路径不能为空')
      const data = values['data-dir']
      const storagePath = values['storage-path'] ?? (data ? undefined : process.env.STORAGE_PATH)
      const configuredDb = values['sqlite-path'] ?? (data ? undefined : process.env.SQLITE_PATH)
      const defaultRoot = path.join(repository, 'data')
      const dataDir = data || process.env.HUOBAO_DATA_DIR || (storagePath && path.dirname(path.resolve(storagePath))) || defaultRoot
      // 应用的主库不随 HUOBAO_DATA_DIR 移动。只有显式指定 --data-dir 时才按快照布局解析。
      if (!data && !configuredDb && path.relative(defaultRoot, dataDir)) {
        console.error('自定义媒体目录未指定主库，应用默认主库独立于数据目录。请用 --sqlite-path 指定实际主库，或用 --data-dir 指定独立快照。')
        process.exitCode = 2
        return
      }
      const sqlitePath = configuredDb || path.join(data || defaultRoot, 'huobao.sqlite3')
      const summary = inventoryMedia({ dataDir, sqlitePath, storagePath, report: values.report, sha256: values.sha256 })
      console.log(JSON.stringify(summary, null, 2))
      if (!summary.databases.main.present || !summary.storage.present) process.exitCode = 2
    }
  } catch {
    console.error('盘点未完成。请检查参数、来源路径、数据库及日志是否完整，或报告目录权限和文件重名。')
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
