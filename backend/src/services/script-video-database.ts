import Database from 'better-sqlite3'
import path from 'node:path'
import type { ScriptVideoJob, ScriptVideoProject } from './script-video-store.js'
import { isScriptVideoCustomStyleId, isScriptVideoStylePreset, type ScriptVideoStylePreset } from './script-video-style.js'
import { hasScriptVideoStoryboard, scriptVideoEpisodeProgress } from './script-video-episode-progress.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import { scriptVideoEpisodeAssetScript, scriptVideoEpisodeAssetsReady } from './script-video-episode-assets.js'
import { officialScriptVideoUrl } from './script-video-versions.js'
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
  owner_username?: string | null
  owner_group_id?: string | null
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
  owner_username: string | null
  owner_group_id: string | null
}
export type ScriptVideoHomeProject = {
  id: string
  title: string
  revision: number
  style: string
  stylePreset: NonNullable<ScriptVideoProject['settings']>['stylePreset'] | null
  createdAt: string
  updatedAt: string
  episodes: { id: string; number: number; title: string }[]
  characters: { id: string; name: string; imageUrl: string }[]
  scenes: { id: string; location: string; name: string; imageUrl: string }[]
  propsCount: number
  ownerUsername: string | null
  ownerGroupId: string | null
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
    hasScript: Boolean(scriptVideoEpisodeAssetScript(episode)),
    hasStoryboard: hasScriptVideoStoryboard({ cards, production: episode.production }),
    ...(episode.assetSourceDigest && { assetExtractionReady: scriptVideoEpisodeAssetsReady(episode) }),
    progress: scriptVideoEpisodeProgress({ ...episode, cards }),
    progressOverride: episode.progressOverride ?? null,
    cardCount: cards.length,
  }
}

export class ScriptVideoDatabase {
  readonly db: Database.Database
  private playbackCache = new Map<string, { revision: number; urls: string[]; estimatedSeconds: number }>()
  private assetPackageCache = new Map<string, { signature: string; value: ReturnType<typeof buildScriptVideoAssetPackage> }>()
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
    for (const table of ['projects', 'storyboard_templates', 'combat_templates', 'asset_extraction_templates']) {
      const cols = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
      if (!cols.has('owner_username')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN owner_username TEXT`)
      if (!cols.has('owner_group_id')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN owner_group_id TEXT`)
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_projects_owner_group ON projects(owner_group_id)')
    const needsEpisodeSummaryFlags = this.db.prepare(
      "SELECT 1 FROM episodes WHERE json_valid(summary) = 1 AND json_type(summary, '$.hasScript') IS NULL AND json_valid(document) = 1 LIMIT 1",
    ).get()
    if (needsEpisodeSummaryFlags) {
      this.db.exec(`
        UPDATE episodes
        SET summary = json_set(
          summary,
          '$.hasScript',
          json(CASE
            WHEN length(trim(coalesce(json_extract(document, '$.script'), ''))) > 0
              OR length(trim(coalesce(json_extract(document, '$.confirmedScript'), ''))) > 0
            THEN 'true' ELSE 'false'
          END)
        )
        WHERE json_valid(summary) = 1
          AND json_type(summary, '$.hasScript') IS NULL
          AND json_valid(document) = 1
      `)
    }
  }

  project(id: string) {
    return this.db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE id=?').get(id)
  }

  projectOwner(id: string) {
    const row = this.db.prepare<[string], { id: string; title: string; owner_username: string | null; owner_group_id: string | null }>(
      'SELECT id,title,owner_username,owner_group_id FROM projects WHERE id=?',
    ).get(id)
    return row ? { id: row.id, title: row.title, ownerUsername: row.owner_username ?? null, ownerGroupId: row.owner_group_id ?? null } : null
  }

  setProjectOwner(id: string, ownerGroupId: string | null, ownerUsername?: string | null) {
    if (ownerUsername !== undefined) {
      return this.db.prepare('UPDATE projects SET owner_group_id=?, owner_username=? WHERE id=?').run(ownerGroupId, ownerUsername, id).changes > 0
    }
    return this.db.prepare('UPDATE projects SET owner_group_id=? WHERE id=?').run(ownerGroupId, id).changes > 0
  }

  setTemplateOwner(
    kind: 'storyboard_templates' | 'combat_templates' | 'asset_extraction_templates',
    id: string,
    ownerGroupId: string | null,
    ownerUsername?: string | null,
  ) {
    if (ownerUsername !== undefined) {
      return this.db.prepare(`UPDATE ${kind} SET owner_group_id=?, owner_username=? WHERE id=?`).run(ownerGroupId, ownerUsername, id).changes > 0
    }
    return this.db.prepare(`UPDATE ${kind} SET owner_group_id=? WHERE id=?`).run(ownerGroupId, id).changes > 0
  }

  clearDeletedGroup(groupId: string) {
    let changes = 0
    this.db.transaction(() => {
      for (const table of ['projects', 'storyboard_templates', 'combat_templates', 'asset_extraction_templates']) {
        changes += this.db.prepare(`UPDATE ${table} SET owner_group_id=NULL, owner_username=NULL WHERE owner_group_id=?`).run(groupId).changes
      }
    })()
    return changes
  }

  releaseGroupsNotIn(populatedGroupIds: string[]) {
    let changes = 0
    const tables = ['projects', 'storyboard_templates', 'combat_templates', 'asset_extraction_templates']
    this.db.transaction(() => {
      if (!populatedGroupIds.length) {
        for (const table of tables) {
          changes += this.db.prepare(`UPDATE ${table} SET owner_group_id=NULL, owner_username=NULL WHERE owner_group_id IS NOT NULL`).run().changes
        }
        return
      }
      const placeholders = populatedGroupIds.map(() => '?').join(',')
      for (const table of tables) {
        changes += this.db
          .prepare(`UPDATE ${table} SET owner_group_id=NULL, owner_username=NULL WHERE owner_group_id IS NOT NULL AND owner_group_id NOT IN (${placeholders})`)
          .run(...populatedGroupIds).changes
      }
    })()
    return changes
  }

  releasePersonalUngroupedResources(username: string) {
    let changes = 0
    const tables = ['projects', 'storyboard_templates', 'combat_templates', 'asset_extraction_templates']
    this.db.transaction(() => {
      for (const table of tables) {
        changes += this.db
          .prepare(`UPDATE ${table} SET owner_username=NULL WHERE owner_group_id IS NULL AND owner_username=?`)
          .run(username).changes
      }
    })()
    return changes
  }

  customStylePresets(): { ownerUsername: string | null; ownerGroupId: string | null; preset: ScriptVideoStylePreset; updatedAt: string }[] {
    const rows = this.db.prepare<[], { id: string; shared: string; owner_username: string | null; owner_group_id: string | null }>(
      'SELECT id, shared, owner_username, owner_group_id FROM projects ORDER BY id ASC',
    ).all()
    const items: { ownerUsername: string | null; ownerGroupId: string | null; preset: ScriptVideoStylePreset; updatedAt: string }[] = []
    for (const row of rows) {
      let shared: Record<string, any> = {}
      try { shared = JSON.parse(row.shared) || {} } catch { continue }
      const settings = shared.settings
      if (!settings || typeof settings !== 'object') continue
      const updatedAt = typeof shared.updatedAt === 'string' ? shared.updatedAt : (typeof shared.createdAt === 'string' ? shared.createdAt : '')
      const candidates: unknown[] = []
      if (settings.customStylePresets && typeof settings.customStylePresets === 'object') {
        candidates.push(...Object.values(settings.customStylePresets))
      }
      if (settings.stylePreset) candidates.push(settings.stylePreset)
      const seenInProject = new Set<string>()
      for (const candidate of candidates) {
        if (!isScriptVideoStylePreset(candidate) || !isScriptVideoCustomStyleId(candidate.id)) continue
        if (seenInProject.has(candidate.id)) continue
        seenInProject.add(candidate.id)
        items.push({
          ownerUsername: row.owner_username ?? null,
          ownerGroupId: row.owner_group_id ?? null,
          preset: { id: candidate.id, name: candidate.name.trim(), prefix: candidate.prefix },
          updatedAt,
        })
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  directory() {
    return this.db.prepare<[], { id: string; title: string; revision: number; owner_username: string | null; owner_group_id: string | null }>(
      'SELECT id,title,revision,owner_username,owner_group_id FROM projects ORDER BY id',
    ).all().map(row => ({
      id: row.id,
      title: row.title,
      revision: row.revision,
      ownerUsername: row.owner_username ?? null,
      ownerGroupId: row.owner_group_id ?? null,
    }))
  }

  homeProjects(): ScriptVideoHomeProject[] {
    const projects = this.db.prepare<[], ProjectRow>('SELECT * FROM projects ORDER BY id').all()
    if (!projects.length) return []
    const epRows = this.db.prepare<[], { project_id: string; id: string; summary: string }>(
      'SELECT project_id, id, summary FROM episodes',
    ).all()
    const epMap = new Map<string, Map<string, { id: string; number: number; title: string }>>()
    for (const row of epRows) {
      let byId = epMap.get(row.project_id)
      if (!byId) {
        byId = new Map()
        epMap.set(row.project_id, byId)
      }
      try {
        const parsed = JSON.parse(row.summary)
        byId.set(row.id, {
          id: row.id,
          number: Number(parsed?.number) || 0,
          title: typeof parsed?.title === 'string' ? parsed.title : '',
        })
      } catch {
        byId.set(row.id, { id: row.id, number: 0, title: '' })
      }
    }
    return projects.map(row => {
      let shared: Record<string, any> = {}
      let assets: ScriptVideoProject['assets'] = []
      let order: string[] = []
      try { shared = JSON.parse(row.shared) || {} } catch {}
      try { assets = JSON.parse(row.assets) || [] } catch {}
      try { order = JSON.parse(row.episode_order) || [] } catch {}
      const byId = epMap.get(row.id)
      const episodes = order
        .map((id, index) => byId?.get(id) ?? { id, number: index + 1, title: '' })
        .filter(Boolean)
      const characters: ScriptVideoHomeProject['characters'] = []
      const scenes: ScriptVideoHomeProject['scenes'] = []
      let propsCount = 0
      for (const asset of assets) {
        if (!asset) continue
        const imageUrl = asset.kind === 'image' && typeof asset.url === 'string' ? asset.url : ''
        if (asset.category === 'scene') {
          scenes.push({ id: asset.id, location: asset.name, name: asset.name, imageUrl })
        } else if (asset.category === 'prop') {
          propsCount++
        } else if (asset.category === 'character' || asset.category === 'creature') {
          characters.push({ id: asset.id, name: asset.name, imageUrl })
        }
      }
      const stylePreset = shared.settings?.stylePreset ?? null
      return {
        id: row.id,
        title: row.title,
        revision: row.revision,
        style: stylePreset?.name || stylePreset?.id || '',
        stylePreset,
        createdAt: typeof shared.createdAt === 'string' ? shared.createdAt : '',
        updatedAt: typeof shared.updatedAt === 'string' ? shared.updatedAt : (typeof shared.createdAt === 'string' ? shared.createdAt : ''),
        episodes,
        characters,
        scenes,
        propsCount,
        ownerUsername: row.owner_username ?? null,
        ownerGroupId: row.owner_group_id ?? null,
      }
    }).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id))
  }

  private cachedAssetPackage(row: ProjectRow, assets: ScriptVideoProject['assets']) {
    // 每个项目仅缓存一份分组信息，批量生图的每次进度写入都不应缓存整份提示词和原文。
    const key = row.id
    const signature = JSON.stringify(assets.map(a => [a.id, a.kind, a.name, a.assetIdentity,
      a.originalName, a.versionLabel, a.sourcePath, a.aliases, a.subjectId]))
    const cached = this.assetPackageCache.get(key)
    if (cached && cached.signature === signature) {
      this.assetPackageCache.delete(key)
      this.assetPackageCache.set(key, cached)
      return cached.value
    }
    const built = buildScriptVideoAssetPackage(assets)
    this.assetPackageCache.set(key, { signature, value: built })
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
    const byId = new Map(rows.map(item => {
      const parsed = JSON.parse(item.summary)
      return [item.id, {
        ...parsed,
        hasScript: typeof parsed.hasScript === 'boolean'
          ? parsed.hasScript
          : Boolean(parsed.confirmed || parsed.assetExtractionReady || (parsed.cardCount ?? 0) > 0 || parsed.progress),
        hasStoryboard: typeof parsed.hasStoryboard === 'boolean'
          ? parsed.hasStoryboard
          : Boolean((parsed.cardCount ?? 0) > 0 && (parsed.progress === '制作中-视频制作' || parsed.progress === '已完成' || parsed.stage === 'production')),
        revision: item.revision,
      }]
    }))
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

  // 只解析发生变化的分集，避免每次统计都加载全项目的剧本、分镜和历史任务。
  playbackInputs(projectId: string) {
    const episodes = this.db.prepare<[string], Pick<EpisodeRow, 'id' | 'revision'>>(
      'SELECT id,revision FROM episodes WHERE project_id=? ORDER BY id',
    ).all(projectId)
    const read = this.db.prepare<[string, string], { document: string }>(
      'SELECT document FROM episodes WHERE project_id=? AND id=?',
    )
    const urls: string[] = []
    let estimatedSeconds = 0
    for (const { id, revision } of episodes) {
      const key = JSON.stringify([projectId, id])
      let cached = this.playbackCache.get(key)
      if (cached?.revision !== revision) {
        const row = read.get(projectId, id)
        const cards: (Parameters<typeof officialScriptVideoUrl>[0] & { duration: number })[] =
          row ? JSON.parse(row.document).cards ?? [] : []
        cached = {
          revision, urls: cards.flatMap(card => officialScriptVideoUrl(card) ?? []),
          estimatedSeconds: cards.reduce((sum, card) =>
            sum + (Number.isFinite(card.duration) && card.duration > 0 ? card.duration : 0), 0),
        }
        if (this.playbackCache.size >= 10_000) this.playbackCache.delete(this.playbackCache.keys().next().value!)
        this.playbackCache.set(key, cached)
      }
      estimatedSeconds += cached.estimatedSeconds
      urls.push(...cached.urls)
    }
    return { urls, estimatedSeconds: Number(estimatedSeconds.toFixed(3)) }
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

  putProject(
    project: ScriptVideoProject,
    order: string[],
    prior?: ProjectRow,
    owner?: { ownerUsername?: string | null; ownerGroupId?: string | null },
  ) {
    const { episodes: _episodes, assetPackage: _assetPackage, revision, assets, ...shared } = project
    const sharedJson = JSON.stringify(shared), assetJson = JSON.stringify(assets), orderJson = JSON.stringify(order)
    if (prior && prior.shared === sharedJson && prior.assets === assetJson && prior.episode_order === orderJson) {
      this.db.prepare('UPDATE projects SET revision=?,version=version+1 WHERE id=?').run(revision, project.id)
      return
    }
    const ownerUsername = owner?.ownerUsername ?? prior?.owner_username ?? null
    const ownerGroupId = owner !== undefined && owner.ownerGroupId !== undefined
      ? owner.ownerGroupId
      : (prior?.owner_group_id ?? null)
    this.db.prepare(`INSERT INTO projects(id,title,revision,version,shared,assets,episode_order,owner_username,owner_group_id) VALUES(?,?,?,1,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, revision=excluded.revision, version=projects.version+1,
      shared=excluded.shared,assets=excluded.assets,episode_order=excluded.episode_order`)
      .run(project.id, project.title, revision, sharedJson, assetJson, orderJson, ownerUsername, ownerGroupId)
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
      ownerUsername: row.owner_username ?? null,
      ownerGroupId: row.owner_group_id ?? null,
    }
  }

  listStoryboardTemplates(): ScriptVideoStoryboardTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM storyboard_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getStoryboardTemplate(id: string): ScriptVideoStoryboardTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM storyboard_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countStoryboardTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM storyboard_templates').get()
    return row?.total ?? 0
  }

  putStoryboardTemplate(template: ScriptVideoStoryboardTemplate) {
    this.db.prepare(`INSERT INTO storyboard_templates(id,name,description,content,created_at,updated_at,owner_username,owner_group_id) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(
        template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt,
        template.ownerUsername ?? null, template.ownerGroupId ?? null,
      )
  }

  deleteStoryboardTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM storyboard_templates WHERE id=?').run(id)
    return result.changes > 0
  }

  listCombatTemplates(): ScriptVideoCombatTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM combat_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getCombatTemplate(id: string): ScriptVideoCombatTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM combat_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countCombatTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM combat_templates').get()
    return row?.total ?? 0
  }

  putCombatTemplate(template: ScriptVideoCombatTemplate) {
    this.db.prepare(`INSERT INTO combat_templates(id,name,description,content,created_at,updated_at,owner_username,owner_group_id) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(
        template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt,
        template.ownerUsername ?? null, template.ownerGroupId ?? null,
      )
  }

  deleteCombatTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM combat_templates WHERE id=?').run(id)
    return result.changes > 0
  }

  listAssetExtractionTemplates(): ScriptVideoAssetExtractionTemplate[] {
    const rows = this.db.prepare<[], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM asset_extraction_templates ORDER BY created_at ASC, id ASC',
    ).all()
    return rows.map(row => this.mapStoryboardTemplate(row))
  }

  getAssetExtractionTemplate(id: string): ScriptVideoAssetExtractionTemplate | undefined {
    const row = this.db.prepare<[string], StoryboardTemplateRow>(
      'SELECT id,name,description,content,created_at,updated_at,owner_username,owner_group_id FROM asset_extraction_templates WHERE id=?',
    ).get(id)
    return row ? this.mapStoryboardTemplate(row) : undefined
  }

  countAssetExtractionTemplates(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM asset_extraction_templates').get()
    return row?.total ?? 0
  }

  putAssetExtractionTemplate(template: ScriptVideoAssetExtractionTemplate) {
    this.db.prepare(`INSERT INTO asset_extraction_templates(id,name,description,content,created_at,updated_at,owner_username,owner_group_id) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,content=excluded.content,updated_at=excluded.updated_at`)
      .run(
        template.id, template.name, template.description, template.content, template.createdAt, template.updatedAt,
        template.ownerUsername ?? null, template.ownerGroupId ?? null,
      )
  }

  deleteAssetExtractionTemplate(id: string): boolean {
    const result = this.db.prepare('DELETE FROM asset_extraction_templates WHERE id=?').run(id)
    return result.changes > 0
  }
}
