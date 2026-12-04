import Database from 'better-sqlite3'
import path from 'node:path'
import type { ScriptVideoJob, ScriptVideoProject } from './script-video-store.js'
import { scriptVideoEpisodeProgress } from './script-video-episode-progress.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import { scriptVideoEpisodeAssetsReady } from './script-video-episode-assets.js'
import type { ScriptVideoStoryboardTemplate } from './script-video-storyboard-mode.js'
import type { ScriptVideoCombatTemplate } from './script-video-combat-mode.js'
import type { ScriptVideoAssetExtractionTemplate } from './script-video-asset-extraction-mode.js'

type StoryboardTemplateRow = {
  id: string
  name: string
  description: string
  content: string
  created_at: string
  updated_at: string
}

export const SCRIPT_VIDEO_WORKSPACE_SUBDIRECTORY = 'script-video/storyboards'

export type ScriptVideoRecord = {
  project: ScriptVideoProject
  jobs: ScriptVideoJob[]
  storageVersion?: number
  episodeRevision?: number
  scope?: string
  originalEpisodes?: Map<string, string>
}
export type ProjectRow = {
  id: string
  title: string
  revision: number
  version: number
  shared: string
  assets: string
  episode_order: string
}
type EpisodeRow = { id: string; document: string; revision: number }
type JobRow = { document: string }

function episodeSummary(episode: ScriptVideoProject['episodes'][number]) {
  const cards = episode.cards || []
  return {
    id: episode.id,
    title: episode.title,
    number: episode.number,
    stage: episode.stage,
    confirmed: !!episode.confirmed,
    outlineConfirmed: !!episode.outlineConfirmed,
    ...(episode.assetSourceDigest && { assetExtractionReady: scriptVideoEpisodeAssetsReady(episode) }),
    progress: scriptVideoEpisodeProgress({ ...episode, cards }),
    progressOverride: episode.progressOverride ?? null,
    cardCount: cards.length,
  }
}

export class ScriptVideoDatabase {
  readonly db: Database.Database
  private assetPackageCache = new Map<string, { assetsJson: string; value: ReturnType<typeof buildScriptVideoAssetPackage> }>()
  constructor(directory: string) {
    this.db = new Database(path.join(directory, 'workspace.sqlite3'))
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, revision INTEGER NOT NULL, version INTEGER NOT NULL,
        shared TEXT NOT NULL, assets TEXT NOT NULL, episode_order TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS episodes (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL, revision INTEGER NOT NULL,
        document TEXT NOT NULL, summary TEXT NOT NULL, activity TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS deleted_episodes (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS jobs (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL, episode_id TEXT NOT NULL,
        action TEXT NOT NULL, status TEXT NOT NULL, task_id INTEGER, document TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE INDEX IF NOT EXISTS jobs_episode ON jobs(project_id,episode_id);
      CREATE INDEX IF NOT EXISTS jobs_active ON jobs(status,project_id);
      CREATE INDEX IF NOT EXISTS jobs_task ON jobs(project_id,task_id) WHERE task_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS client_writes (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, client_id TEXT NOT NULL, sequence INTEGER NOT NULL,
        PRIMARY KEY(project_id,client_id)
      );
      CREATE TABLE IF NOT EXISTS imported_files (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS storyboard_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS combat_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS asset_extraction_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
  }

  project(id: string) {
    return this.db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE id=?').get(id)
  }

  directory() {
    return this.db.prepare<[], Pick<ProjectRow, 'id' | 'title' | 'revision'>>('SELECT id,title,revision FROM projects ORDER BY id').all()
  }

  private cachedAssetPackage(row: ProjectRow, assets: ScriptVideoProject['assets']) {
    const key = `${row.id}:${row.version}`
    const cached = this.assetPackageCache.get(key)
    if (cached && cached.assetsJson === row.assets) {
      this.assetPackageCache.delete(key)
      this.assetPackageCache.set(key, cached)
      return cached.value
    }
    const built = buildScriptVideoAssetPackage(assets)
    this.assetPackageCache.set(key, { assetsJson: row.assets, value: built })
    if (this.assetPackageCache.size > 64) {
      const oldest = this.assetPackageCache.keys().next().value
      if (oldest !== undefined) this.assetPackageCache.delete(oldest)
    }
    return built
  }

  shared(row: ProjectRow): ScriptVideoProject {
    const assets = JSON.parse(row.assets)
    return { ...JSON.parse(row.shared), assets, assetPackage: this.cachedAssetPackage(row, assets), revision: row.revision, episodes: [] }
  }

  summary(row: ProjectRow) {
    const rows = this.db.prepare<[string], { id: string; summary: string; revision: number }>(
      'SELECT id,summary,revision FROM episodes WHERE project_id=?',
    ).all(row.id)
    const byId = new Map(rows.map(item => [item.id, { ...JSON.parse(item.summary), revision: item.revision }]))
    const project = this.shared(row)
    project.episodes = JSON.parse(row.episode_order).map((id: string) => byId.get(id))
    return project
  }

  episode(id: string, episodeId: string) {
    const row = this.episodeRaw(id, episodeId)
    return row && { episode: JSON.parse(row.document), episodeRevision: row.episodeRevision, revision: row.revision }
  }

  episodeRaw(id: string, episodeId: string) {
    return this.db.prepare<[string, string], { document: string; revision: number; episodeRevision: number }>(`
      SELECT e.document,e.revision AS episodeRevision,p.revision FROM episodes e JOIN projects p ON p.id=e.project_id
      WHERE e.project_id=? AND e.id=?`).get(id, episodeId)
  }

  allEpisodes(row: ProjectRow) {
    const entries = this.db.prepare<[string], EpisodeRow>('SELECT id,document FROM episodes WHERE project_id=?').all(row.id)
    const byId = new Map(entries.map(entry => [entry.id, JSON.parse(entry.document)]))
    return (JSON.parse(row.episode_order) as string[]).map(id => byId.get(id))
  }

  jobs(id: string, episodeId?: string): ScriptVideoJob[] {
    const query = 'SELECT document FROM jobs WHERE project_id=?'
    const entries = episodeId
      ? this.db.prepare<[string, string], JobRow>(query + ' AND episode_id=? ORDER BY rowid').all(id, episodeId)
      : this.db.prepare<[string], JobRow>(query + ' ORDER BY rowid').all(id)
    return entries.map(entry => JSON.parse(entry.document))
  }

  restoreJobs(projectId: string, episodeId: string): ScriptVideoJob[] {
    const rows = this.db.prepare<[string, string], JobRow>(`
      WITH recent AS (
        SELECT rowid AS sequence,action,status FROM jobs WHERE project_id=? AND episode_id=? AND action<>'video'
      )
      SELECT CASE
        WHEN action='review' AND status='completed' THEN document
        WHEN json_extract(document,'$.staleResult')=1 AND json_type(document,'$.result.cards')='array'
          THEN json_set(json_remove(document,'$.result'), '$.staleCardCount', json_array_length(document,'$.result.cards'))
        ELSE json_remove(document,'$.result')
      END AS document
      FROM jobs WHERE rowid IN (
      SELECT MAX(sequence) FROM recent UNION
        SELECT MAX(sequence) FROM recent WHERE action='review' AND status='completed' UNION
        SELECT MAX(sequence) FROM recent WHERE status IN ('queued','running')
      ) ORDER BY rowid`).all(projectId, episodeId)
    return rows.map(row => JSON.parse(row.document))
  }

  activity(id: string, episodeId: string) {
    const episode = this.db.prepare<[string, string], { activity: string; revision: number; episodeRevision: number }>(`
      SELECT e.activity,e.revision AS episodeRevision,p.revision FROM episodes e JOIN projects p ON p.id=e.project_id
      WHERE e.project_id=? AND e.id=?
    `).get(id, episodeId)
    if (!episode) return
    const jobs = this.db.prepare<[string, string], { document: string }>(`
      SELECT json_remove(document,'$.checkpoint','$.assetExtractionCheckpoint','$.resumeKey','$.resumeParts','$.lightingChecks','$.videoReferenceNames','$.result','$.ownerSession','$.requestId') AS document
      FROM jobs WHERE project_id=? AND episode_id=? AND status IN ('queued','running') ORDER BY rowid
    `).all(id, episodeId).map(row => JSON.parse(row.document) as ScriptVideoJob)
    const activeCardIds = jobs.flatMap(job => job.action === 'video' && job.cardId ? [job.cardId] : [])
    return {
      revision: episode.revision,
      episodeRevision: episode.episodeRevision,
      tasks: JSON.parse(episode.activity),
      jobs,
      activeCardIds: [...new Set(activeCardIds)],
    }
  }

  putEpisode(projectId: string, episode: ScriptVideoProject['episodes'][number]) {
    const document = JSON.stringify(episode)
    this.db.prepare(`INSERT INTO episodes(project_id,id,revision,document,summary,activity) VALUES(?,?,1,?,?,?)
      ON CONFLICT(project_id,id) DO UPDATE SET revision=episodes.revision+1,document=excluded.document,
      summary=excluded.summary,activity=excluded.activity WHERE episodes.document<>excluded.document`)
      .run(projectId, episode.id, document, JSON.stringify(episodeSummary(episode)), JSON.stringify(episode.tasks || []))
  }

  deleteEpisode(projectId: string, episodeId: string) {
    this.db.prepare('INSERT OR IGNORE INTO deleted_episodes(project_id,id) VALUES(?,?)').run(projectId, episodeId)
    this.db.prepare('DELETE FROM jobs WHERE project_id=? AND episode_id=?').run(projectId, episodeId)
    this.db.prepare('DELETE FROM episodes WHERE project_id=? AND id=?').run(projectId, episodeId)
  }

  episodeWasDeleted(projectId: string, episodeId: string) {
    return !!this.db.prepare('SELECT 1 FROM deleted_episodes WHERE project_id=? AND id=?').get(projectId, episodeId)
  }

  clearEpisodeDeletion(projectId: string, episodeId: string) {
    this.db.prepare('DELETE FROM deleted_episodes WHERE project_id=? AND id=?').run(projectId, episodeId)
  }

  putProject(project: ScriptVideoProject, order: string[], prior?: ProjectRow) {
    const { episodes: _episodes, assetPackage: _assetPackage, revision, assets, ...shared } = project
    const sharedJson = JSON.stringify(shared), assetJson = JSON.stringify(assets), orderJson = JSON.stringify(order)
    if (prior && prior.shared === sharedJson && prior.assets === assetJson && prior.episode_order === orderJson) {
      this.db.prepare('UPDATE projects SET revision=?,version=version+1 WHERE id=?').run(revision, project.id)
      return
    }
    this.db.prepare(`INSERT INTO projects(id,title,revision,version,shared,assets,episode_order) VALUES(?,?,?,1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, revision=excluded.revision, version=projects.version+1,
      shared=excluded.shared,assets=excluded.assets,episode_order=excluded.episode_order`)
      .run(project.id, project.title, revision, sharedJson, assetJson, orderJson)
  }

  putJobs(projectId: string, jobs: ScriptVideoJob[], scope?: string) {
    const expected = new Set(jobs.map(job => job.id))
    const rows = scope ? this.db.prepare<[string, string], { id: string }>('SELECT id FROM jobs WHERE project_id=? AND episode_id=?').all(projectId, scope)
      : this.db.prepare<[string], { id: string }>('SELECT id FROM jobs WHERE project_id=?').all(projectId)
    const remove = this.db.prepare('DELETE FROM jobs WHERE project_id=? AND id=?')
    for (const row of rows) if (!expected.has(row.id)) remove.run(projectId, row.id)
    const insert = this.db.prepare(`INSERT INTO jobs(project_id,id,episode_id,action,status,task_id,document) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(project_id,id) DO UPDATE SET episode_id=excluded.episode_id,action=excluded.action,status=excluded.status,
      task_id=excluded.task_id,document=excluded.document WHERE jobs.document<>excluded.document`)
    for (const job of jobs) insert.run(projectId, job.id, job.episodeId, job.action, job.status, job.taskId ?? null, JSON.stringify(job))
  }

  private mapStoryboardTemplate(row: StoryboardTemplateRow): ScriptVideoStoryboardTemplate {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      content: row.content,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  listStoryboardTemplates(): ScriptVideoStoryboardTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM storyboard_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getStoryboardTemplate(id: string): ScriptVideoStoryboardTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM storyboard_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countStoryboardTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM storyboard_templates').get()
    return row?.total ?? 0
  }

  putStoryboardTemplate(template: ScriptVideoStoryboardTemplate) {
    this.db.prepare(`INSERT INTO storyboard_templates(id,name,description,content,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt)
  }

  deleteStoryboardTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM storyboard_templates WHERE id=?').run(id)
    return result.changes > 0
  }

  listCombatTemplates(): ScriptVideoCombatTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM combat_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getCombatTemplate(id: string): ScriptVideoCombatTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM combat_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countCombatTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM combat_templates').get()
    return row?.total ?? 0
  }

  putCombatTemplate(template: ScriptVideoCombatTemplate) {
    this.db.prepare(`INSERT INTO combat_templates(id,name,description,content,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt)
  }

  deleteCombatTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM combat_templates WHERE id=?').run(id)
    return result.changes > 0
  }

  listAssetExtractionTemplates(): ScriptVideoAssetExtractionTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM asset_extraction_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getAssetExtractionTemplate(id: string): ScriptVideoAssetExtractionTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at FROM asset_extraction_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countAssetExtractionTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM asset_extraction_templates').get()
    return row?.total ?? 0
  }

  putAssetExtractionTemplate(template: ScriptVideoAssetExtractionTemplate) {
    this.db.prepare(`INSERT INTO asset_extraction_templates(id,name,description,content,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt)
  }

  deleteAssetExtractionTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM asset_extraction_templates WHERE id=?').run(id)
    return result.changes > 0
  }
}
