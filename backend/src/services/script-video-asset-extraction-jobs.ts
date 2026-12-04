import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { extractScriptVideoAssets, ScriptVideoAssetExtractionCheckpoint } from './script-video-asset-extraction.js'

export type AssetExtractionJobInput = Pick<Parameters<typeof extractScriptVideoAssets>[0],
  'sources' | 'existingAssets' | 'style' | 'configId' | 'model' | 'customTemplate'>

type ExtractionStage = { title: string; episodeNumber?: number; episodeId?: string }
export type AssetExtractionProgress = { completed: number; total: number; stage?: ExtractionStage }
export type AssetExtractionJob = AssetExtractionProgress & {
  id: string
  status: 'running' | 'completed' | 'failed' | 'canceled'
  episodeIds?: string[]
  added?: number
  reused?: number
  error?: string
  resumable?: boolean
}

type ClaimKey = { projectId: string; scopeKey: string; jobId: string; owner: string }
export type AssetExtractionClaim = ClaimKey & {
  input: AssetExtractionJobInput
  checkpoint?: ScriptVideoAssetExtractionCheckpoint
}

type JobResult = { job: AssetExtractionJob; run?: AssetExtractionClaim }
type ModelOptions = Pick<AssetExtractionJobInput, 'configId' | 'model'>
type JobRow = {
  scope_key: string
  id: string
  status: AssetExtractionJob['status']
  completed: number
  total: number
  stage: string | null
  added: number | null
  reused: number | null
  error: string | null
  episode_ids: string | null
  lease_until: number | null
  updated_at: number
  has_input: 0 | 1
}

const jobChanged = () => new ScriptVideoAssetExtractionJobError('资产提取任务已更新，请刷新后重试。', 409, 'ASSET_EXTRACTION_JOB_CHANGED')

export class ScriptVideoAssetExtractionJobError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message) }
}

export function scriptVideoExtractionScopeKey(
  sources: readonly { episodeId?: string }[],
  explicitScopeKey?: string,
): string {
  if (explicitScopeKey?.trim()) return explicitScopeKey.trim()
  if (sources.length === 1 && sources[0].episodeId) return `episode:${sources[0].episodeId}`
  return 'project'
}

function canResume(row: JobRow) {
  return row.status === 'failed' && row.has_input === 1
}

function visibleJob(row: JobRow): AssetExtractionJob {
  const { id, status, completed, total, stage, added, reused, error, episode_ids } = row
  const episodeIds = episode_ids ? JSON.parse(episode_ids) as string[] : undefined
  return {
    id, status, completed, total,
    ...(episodeIds?.length && { episodeIds }),
    ...(stage && { stage: JSON.parse(stage) as ExtractionStage }),
    ...(added !== null && { added }),
    ...(reused !== null && { reused }),
    ...(error && { error }),
    ...(canResume(row) && { resumable: true }),
  }
}

const createTablesSql = `
  CREATE TABLE IF NOT EXISTS asset_extraction_jobs (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL DEFAULT 'project',
    id TEXT NOT NULL,
    status TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    stage TEXT,
    added INTEGER,
    reused INTEGER,
    error TEXT,
    episode_ids TEXT,
    owner TEXT,
    lease_until INTEGER,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(project_id, scope_key)
  );
  CREATE INDEX IF NOT EXISTS asset_extraction_jobs_project_id ON asset_extraction_jobs(project_id, id);
  CREATE TABLE IF NOT EXISTS asset_extraction_payloads (
    project_id TEXT NOT NULL,
    scope_key TEXT NOT NULL DEFAULT 'project',
    kind TEXT NOT NULL CHECK(kind IN ('input', 'checkpoint')),
    document TEXT NOT NULL,
    PRIMARY KEY(project_id, scope_key, kind),
    FOREIGN KEY(project_id, scope_key) REFERENCES asset_extraction_jobs(project_id, scope_key) ON DELETE CASCADE
  );
`

export class ScriptVideoAssetExtractionJobs {
  private readonly now: () => number
  private readonly leaseMs: number

  constructor(private readonly db: Database.Database, options: { now?: () => number; leaseMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.leaseMs = options.leaseMs ?? 90_000
    const existing = db.prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='asset_extraction_jobs'",
    ).get()
    if (!existing) {
      db.exec(createTablesSql)
      return
    }
    const columns = db.prepare<[], { name: string }>('PRAGMA table_info(asset_extraction_jobs)').all()
    if (!columns.some(column => column.name === 'scope_key')) {
      const hasEpisodeIds = columns.some(column => column.name === 'episode_ids')
      db.pragma('foreign_keys = OFF')
      try {
        db.transaction(() => {
          const check = db.prepare<[], { name: string }>('PRAGMA table_info(asset_extraction_jobs)').all()
          if (check.some(column => column.name === 'scope_key')) return
          db.exec(`
            ALTER TABLE asset_extraction_jobs RENAME TO asset_extraction_jobs_legacy;
            ALTER TABLE asset_extraction_payloads RENAME TO asset_extraction_payloads_legacy;
            ${createTablesSql}
            INSERT INTO asset_extraction_jobs(project_id,scope_key,id,status,completed,total,stage,added,reused,error,episode_ids,owner,lease_until,updated_at)
            SELECT project_id,'project',id,status,completed,total,stage,added,reused,error,${hasEpisodeIds ? 'episode_ids' : 'NULL'},owner,lease_until,0
            FROM asset_extraction_jobs_legacy;
            INSERT INTO asset_extraction_payloads(project_id,scope_key,kind,document)
            SELECT project_id,'project',kind,document FROM asset_extraction_payloads_legacy;
            DROP TABLE asset_extraction_payloads_legacy;
            DROP TABLE asset_extraction_jobs_legacy;
          `)
        }).immediate()
      } finally {
        db.pragma('foreign_keys = ON')
      }
    } else {
      if (!columns.some(column => column.name === 'episode_ids')) {
        db.exec('ALTER TABLE asset_extraction_jobs ADD COLUMN episode_ids TEXT')
      }
      if (!columns.some(column => column.name === 'updated_at')) {
        db.exec('ALTER TABLE asset_extraction_jobs ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0')
      }
      db.exec('CREATE INDEX IF NOT EXISTS asset_extraction_jobs_project_id ON asset_extraction_jobs(project_id, id)')
    }
  }

  private expireStale(projectId: string, now: number, scopeKey?: string) {
    if (scopeKey !== undefined) {
      this.db.prepare(`UPDATE asset_extraction_jobs SET status='failed', error=?, owner=NULL, lease_until=NULL, updated_at=?
        WHERE project_id=? AND scope_key=? AND status='running' AND lease_until IS NOT NULL AND lease_until<=?`)
        .run('提取中断，已保存完成的分段。请继续提取。', now, projectId, scopeKey, now)
      return
    }
    this.db.prepare(`UPDATE asset_extraction_jobs SET status='failed', error=?, owner=NULL, lease_until=NULL, updated_at=?
      WHERE project_id=? AND status='running' AND lease_until IS NOT NULL AND lease_until<=?`)
      .run('提取中断，已保存完成的分段。请继续提取。', now, projectId, now)
  }

  private readScope(projectId: string, scopeKey: string): JobRow | undefined {
    return this.db.prepare<[string, string], JobRow>(`SELECT job.*, EXISTS (
      SELECT 1 FROM asset_extraction_payloads
      WHERE project_id=job.project_id AND scope_key=job.scope_key AND kind='input'
    ) AS has_input FROM asset_extraction_jobs job WHERE job.project_id=? AND job.scope_key=?`).get(projectId, scopeKey)
  }

  private readById(projectId: string, jobId: string): JobRow | undefined {
    return this.db.prepare<[string, string], JobRow>(`SELECT job.*, EXISTS (
      SELECT 1 FROM asset_extraction_payloads
      WHERE project_id=job.project_id AND scope_key=job.scope_key AND kind='input'
    ) AS has_input FROM asset_extraction_jobs job WHERE job.project_id=? AND job.id=?`).get(projectId, jobId)
  }

  private readAll(projectId: string): JobRow[] {
    return this.db.prepare<[string], JobRow>(`SELECT job.*, EXISTS (
      SELECT 1 FROM asset_extraction_payloads
      WHERE project_id=job.project_id AND scope_key=job.scope_key AND kind='input'
    ) AS has_input FROM asset_extraction_jobs job WHERE job.project_id=?
      ORDER BY CASE job.status WHEN 'running' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END, job.updated_at DESC, job.rowid DESC`).all(projectId)
  }

  private setPayload(projectId: string, scopeKey: string, kind: 'input' | 'checkpoint', value: unknown) {
    this.db.prepare(`INSERT INTO asset_extraction_payloads(project_id,scope_key,kind,document) VALUES(?,?,?,?)
      ON CONFLICT(project_id,scope_key,kind) DO UPDATE SET document=excluded.document`)
      .run(projectId, scopeKey, kind, JSON.stringify(value))
  }

  list(projectId: string): AssetExtractionJob[] {
    const now = this.now()
    this.expireStale(projectId, now)
    return this.readAll(projectId).map(visibleJob)
  }

  get(projectId: string, scopeKey?: string): AssetExtractionJob | undefined {
    const now = this.now()
    if (scopeKey !== undefined) {
      this.expireStale(projectId, now, scopeKey)
      const row = this.readScope(projectId, scopeKey)
      return row && visibleJob(row)
    }
    this.expireStale(projectId, now)
    const rows = this.readAll(projectId)
    return rows[0] && visibleJob(rows[0])
  }

  hasRunning(projectId: string, episodeIds?: readonly string[]): boolean {
    const now = this.now()
    this.expireStale(projectId, now)
    const running = this.db.prepare<[string], { scope_key: string; episode_ids: string | null }>(
      "SELECT scope_key, episode_ids FROM asset_extraction_jobs WHERE project_id=? AND status='running'",
    ).all(projectId)
    if (!running.length) return false
    if (!episodeIds?.length) return true
    const targets = new Set(episodeIds)
    return running.some(row => {
      if (row.scope_key === 'project' || !row.episode_ids) return true
      const ids = JSON.parse(row.episode_ids) as string[]
      return !ids.length || ids.some(id => targets.has(id))
    })
  }

  start(
    projectId: string,
    input: AssetExtractionJobInput,
    restartJobId?: string,
    options?: { scopeKey?: string },
  ): JobResult {
    return this.db.transaction((): JobResult => {
      const now = this.now()
      const scopeKey = scriptVideoExtractionScopeKey(input.sources, options?.scopeKey)
      this.expireStale(projectId, now)
      const row = this.readScope(projectId, scopeKey)
      if (row?.status === 'running') return { job: visibleJob(row) }
      if (restartJobId !== undefined) {
        const restartRow = this.readById(projectId, restartJobId)
        if (!restartRow || (restartRow.scope_key !== scopeKey && scopeKey !== 'project')) throw jobChanged()
        if (restartRow.scope_key !== scopeKey) {
          this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?')
            .run(projectId, restartRow.scope_key)
          this.db.prepare('DELETE FROM asset_extraction_jobs WHERE project_id=? AND scope_key=?')
            .run(projectId, restartRow.scope_key)
        }
      }
      if (row && canResume(row) && restartJobId !== row.id)
        throw new ScriptVideoAssetExtractionJobError('上次提取仍可继续，请继续或确认重新开始。', 409, 'ASSET_EXTRACTION_RESUME_REQUIRED')
      if (!this.db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId))
        throw new ScriptVideoAssetExtractionJobError('项目不存在。', 404, 'NOT_FOUND')
      const jobId = randomUUID(), owner = randomUUID()
      const episodeIds = [...new Set(input.sources.flatMap(source => source.episodeId ? [source.episodeId] : []))]
      this.db.prepare(`INSERT INTO asset_extraction_jobs(project_id,scope_key,id,status,episode_ids,owner,lease_until,updated_at) VALUES(?,?,?,'running',?,?,?,?)
        ON CONFLICT(project_id,scope_key) DO UPDATE SET id=excluded.id,status='running',completed=0,total=0,stage=NULL,
          added=NULL,reused=NULL,error=NULL,episode_ids=excluded.episode_ids,owner=excluded.owner,lease_until=excluded.lease_until,updated_at=excluded.updated_at`)
        .run(projectId, scopeKey, jobId, episodeIds.length ? JSON.stringify(episodeIds) : null, owner, now + this.leaseMs, now)
      this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?').run(projectId, scopeKey)
      this.setPayload(projectId, scopeKey, 'input', input)
      return {
        job: { id: jobId, status: 'running', completed: 0, total: 0, ...(episodeIds.length && { episodeIds }) },
        run: { projectId, scopeKey, jobId, owner, input },
      }
    }).immediate()
  }

  updateInput(claim: ClaimKey, input: AssetExtractionJobInput): boolean {
    return this.db.transaction(() => {
      const now = this.now()
      const owned = this.db.prepare(`SELECT 1 FROM asset_extraction_jobs
        WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
        .get(claim.projectId, claim.scopeKey, claim.jobId, claim.owner, now)
      if (!owned) return false
      this.setPayload(claim.projectId, claim.scopeKey, 'input', input)
      return true
    }).immediate()
  }

  resume(projectId: string, jobId: string, options?: ModelOptions): JobResult {
    return this.db.transaction((): JobResult => {
      const now = this.now()
      this.expireStale(projectId, now)
      const row = this.readById(projectId, jobId)
      if (!row) throw jobChanged()
      if (!canResume(row)) return { job: visibleJob(row) }
      const read = this.db.prepare<[string, string, string], { document: string }>(
        'SELECT document FROM asset_extraction_payloads WHERE project_id=? AND scope_key=? AND kind=?')
      const saved = read.get(projectId, row.scope_key, 'input')
      if (!saved) throw jobChanged()
      let input = JSON.parse(saved.document) as AssetExtractionJobInput
      const state = read.get(projectId, row.scope_key, 'checkpoint')
      const checkpoint = state ? JSON.parse(state.document) as ScriptVideoAssetExtractionCheckpoint : undefined
      const configId = options?.configId ?? input.configId
      const model = options?.model ?? (configId === input.configId ? input.model : undefined)
      if (configId !== input.configId || model !== input.model) {
        input = { ...input, configId, model }
        this.setPayload(projectId, row.scope_key, 'input', input)
      }
      const owner = randomUUID()
      this.db.prepare("UPDATE asset_extraction_jobs SET status='running', error=NULL, owner=?, lease_until=?, updated_at=? WHERE project_id=? AND scope_key=?")
        .run(owner, now + this.leaseMs, now, projectId, row.scope_key)
      return {
        job: visibleJob({ ...row, status: 'running', error: null }),
        run: { projectId, scopeKey: row.scope_key, jobId, owner, input, checkpoint },
      }
    }).immediate()
  }

  cancel(projectId: string, jobId: string): AssetExtractionJob {
    return this.db.transaction(() => {
      const now = this.now()
      this.expireStale(projectId, now)
      const row = this.readById(projectId, jobId)
      if (!row) throw jobChanged()
      if (row.status !== 'running' && !canResume(row)) return visibleJob(row)
      this.db.prepare(`UPDATE asset_extraction_jobs SET status='canceled', stage=NULL, error=NULL, owner=NULL, lease_until=NULL, updated_at=?
        WHERE project_id=? AND scope_key=? AND id=? AND status IN ('running', 'failed')`).run(now, projectId, row.scope_key, jobId)
      this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?').run(projectId, row.scope_key)
      return visibleJob({ ...row, status: 'canceled', stage: null, error: null, lease_until: null })
    }).immediate()
  }

  cancelAllRunning(projectId: string): AssetExtractionJob[] {
    return this.db.transaction(() => {
      const now = this.now()
      this.expireStale(projectId, now)
      const running = this.readAll(projectId).filter(row => row.status === 'running')
      const canceled: AssetExtractionJob[] = []
      for (const row of running) {
        this.db.prepare(`UPDATE asset_extraction_jobs SET status='canceled', stage=NULL, error=NULL, owner=NULL, lease_until=NULL, updated_at=?
          WHERE project_id=? AND scope_key=? AND id=? AND status='running'`).run(now, projectId, row.scope_key, row.id)
        this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?').run(projectId, row.scope_key)
        canceled.push(visibleJob({ ...row, status: 'canceled', stage: null, error: null, lease_until: null }))
      }
      return canceled
    }).immediate()
  }

  checkpoint(claim: ClaimKey, checkpoint: ScriptVideoAssetExtractionCheckpoint | undefined, progress: AssetExtractionProgress): boolean {
    return this.db.transaction(() => {
      const now = this.now()
      const result = this.db.prepare(`UPDATE asset_extraction_jobs SET completed=?, total=?, stage=?, lease_until=?, updated_at=?
        WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
        .run(progress.completed, progress.total, progress.stage ? JSON.stringify(progress.stage) : null, now + this.leaseMs, now,
          claim.projectId, claim.scopeKey, claim.jobId, claim.owner, now)
      if (!result.changes) return false
      if (checkpoint) this.setPayload(claim.projectId, claim.scopeKey, 'checkpoint', checkpoint)
      return true
    }).immediate()
  }

  renew(claim: ClaimKey): boolean {
    const now = this.now()
    return this.db.prepare(`UPDATE asset_extraction_jobs SET lease_until=?
      WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
      .run(now + this.leaseMs, claim.projectId, claim.scopeKey, claim.jobId, claim.owner, now).changes > 0
  }

  fail(claim: ClaimKey, error: string): boolean {
    const now = this.now()
    return this.db.prepare(`UPDATE asset_extraction_jobs SET status='failed', error=?, owner=NULL, lease_until=NULL, updated_at=?
      WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
      .run(error, now, claim.projectId, claim.scopeKey, claim.jobId, claim.owner, now).changes > 0
  }

  complete(claim: ClaimKey, counts: { added: number; reused: number }): boolean {
    return this.db.transaction(() => {
      const now = this.now()
      const result = this.db.prepare(`UPDATE asset_extraction_jobs SET status='completed', completed=total, stage=NULL,
        added=?, reused=?, owner=NULL, lease_until=NULL, updated_at=?
        WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
        .run(counts.added, counts.reused, now, claim.projectId, claim.scopeKey, claim.jobId, claim.owner, now)
      if (!result.changes) return false
      this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?').run(claim.projectId, claim.scopeKey)
      return true
    }).immediate()
  }

  owns(claim: ClaimKey): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM asset_extraction_jobs
      WHERE project_id=? AND scope_key=? AND id=? AND owner=? AND status='running' AND lease_until>?`)
      .get(claim.projectId, claim.scopeKey, claim.jobId, claim.owner, this.now()))
  }

  deleteForEpisodes(projectId: string, episodeIds: readonly string[]): void {
    if (!episodeIds.length) return
    const removePayload = this.db.prepare('DELETE FROM asset_extraction_payloads WHERE project_id=? AND scope_key=?')
    const removeJob = this.db.prepare('DELETE FROM asset_extraction_jobs WHERE project_id=? AND scope_key=?')
    for (const episodeId of episodeIds) {
      const scopeKey = `episode:${episodeId}`
      removePayload.run(projectId, scopeKey)
      removeJob.run(projectId, scopeKey)
    }
  }
}
