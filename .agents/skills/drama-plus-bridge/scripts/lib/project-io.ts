import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { db } from '../../../../../backend/src/db/index.js'
import { siteSessions } from '../../../../../backend/src/db/schema.js'
import { commitDramaPackImport, parseDramaPackJsonInput } from '../../../../../backend/src/services/script-video-pack-import.js'
import { getDefaultScriptVideoStore, type ScriptVideoProject } from '../../../../../backend/src/services/script-video-store.js'
import { resolvePackStylePreset } from '../../../../../backend/src/services/script-video-pack-fields.js'
import { localSiteCredentials } from '../../../../../backend/src/utils/private-access.js'
import {
  extractAssetSpatialReferenceSummary,
  formatProjectAssetsBriefMarkdown,
  writePerEpisodeAssetBriefs,
} from './asset-spatial-brief.js'
import { assertPackPassesAllGatesBeforePush } from './pack-gates.js'
import { deriveStoryboardStyleProfile } from './packs.js'
import {
  filterDramaPackEpisodesInput,
  writeLiveProjectSnapshotFiles,
  type LivePatchTransport,
  type LiveProjectDoc,
} from './standalone-live-patch.js'

export const DEFAULT_ONLINE_URL = 'https://shuiqing.tech'
export const DEFAULT_LOCAL_URL = `http://127.0.0.1:${process.env.PORT || 5679}`
export const DEFAULT_CUSTODY_SESSION_FILE = path.join(os.homedir(), '.cache', 'drama-plus-custody', 'session.json')

function loadLocalEnvIfPresent(): void {
  if (typeof process.loadEnvFile !== 'function') return
  for (const name of ['.env', '.env.local']) {
    const envFile = path.resolve(process.cwd(), 'backend', name)
    if (fs.existsSync(envFile)) {
      try { process.loadEnvFile(envFile) } catch { /* ignore */ }
    }
  }
}

function mintLocalLoopbackCookie(): string | undefined {
  loadLocalEnvIfPresent()
  const creds = localSiteCredentials()
  if (!creds || creds.mode === 'invalid') return undefined
  const accounts = creds.mode === 'snapshot'
    ? [creds.administrator, creds.feedbackAdministrator, Object.entries(creds.hashes).sort()]
    : [creds.adminPassword, creds.memberPassword]
  const key = createHmac('sha256', creds.secret).update('drama-plus/local-site-session/v1').update(JSON.stringify(accounts)).digest()
  const rawId = randomBytes(32).toString('base64url')
  const sig = createHmac('sha256', key).update(rawId).digest('base64url')
  const sessionHash = createHash('sha256').update(rawId).digest('hex')
  const now = Date.now()
  db.insert(siteSessions).values({
    sessionHash,
    username: creds.administrator,
    createdAt: now,
    expiresAt: now + 3600_000,
  }).run()
  return `__Host-drama-plus-local-session=${rawId}.${sig}`
}

async function detectLiveLocalAuth(): Promise<RemoteAuth | null> {
  try {
    const ping = await fetch(`${DEFAULT_LOCAL_URL}/api/v1/health`, { signal: AbortSignal.timeout(800) })
    if (!ping.ok) return null
    const cookie = mintLocalLoopbackCookie()
    const auth: RemoteAuth = { baseUrl: DEFAULT_LOCAL_URL, cookie, sessionId: randomUUID() }
    await fetchRemoteJson(auth, '/script-video/style-presets')
    return auth
  } catch {
    return null
  }
}

interface RemoteAuth {
  baseUrl: string
  cookie?: string
  basicAuth?: string
  sessionId: string
}

export function resolveRemoteAuth(opts?: { baseUrl?: string; online?: boolean; cookieFile?: string }): RemoteAuth | null {
  const sessionPath = opts?.cookieFile || process.env.DRAMA_COOKIE_FILE || DEFAULT_CUSTODY_SESSION_FILE
  let stored: { baseUrl?: string; cookie?: string; basicAuth?: string; sessionId?: string } = {}
  if (fs.existsSync(sessionPath)) {
    const raw = fs.readFileSync(sessionPath, 'utf8').trim()
    if (raw.startsWith('{')) {
      try { stored = JSON.parse(raw) } catch { /* ignore */ }
    } else if (raw) {
      stored = { cookie: raw }
    }
  }
  const baseUrl = (opts?.baseUrl || (opts?.online ? (stored.baseUrl || DEFAULT_ONLINE_URL) : '')).replace(/\/+$/u, '')
  if (!baseUrl) return null
  return {
    baseUrl,
    cookie: process.env.DRAMA_COOKIE || stored.cookie,
    basicAuth: process.env.DRAMA_BASIC_AUTH || stored.basicAuth,
    sessionId: stored.sessionId || randomUUID(),
  }
}

async function fetchRemoteJson<T>(auth: RemoteAuth, apiPath: string, init?: RequestInit): Promise<T> {
  const url = `${auth.baseUrl}/api/v1${apiPath}`
  const isForm = typeof FormData !== 'undefined' && init?.body instanceof FormData
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: auth.baseUrl,
    'X-Script-Video-Session': auth.sessionId,
    ...(!isForm && init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init?.headers as Record<string, string> ?? {}),
  }
  if (auth.cookie) headers.Cookie = auth.cookie
  if (auth.basicAuth) {
    headers.Authorization = auth.basicAuth.startsWith('Basic ')
      ? auth.basicAuth
      : `Basic ${Buffer.from(auth.basicAuth, 'utf8').toString('base64')}`
  }
  const res = await fetch(url, { ...init, headers })
  const payload = await res.json().catch(() => null) as { data?: T; message?: string } | null
  if (!res.ok) {
    const err = new Error(payload?.message || `HTTP ${res.status} (${url})`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return (payload && 'data' in payload ? payload.data : payload) as T
}

export async function listRemoteStylePresets(auth: RemoteAuth) {
  return await fetchRemoteJson<Array<{ id: string; name: string; prefix: string }>>(auth, '/script-video/style-presets')
}

export async function listDramaProjects(opts?: { baseUrl?: string; online?: boolean; cookieFile?: string }) {
  const auth = resolveRemoteAuth(opts) ?? await detectLiveLocalAuth()
  if (auth) {
    const raw = await fetchRemoteJson<Array<Record<string, any>>>(auth, '/script-video/projects')
    return raw.map(p => ({
      id: String(p.id),
      title: String(p.title ?? ''),
      episodeCount: p.episodeCount ?? (Array.isArray(p.episodes) ? p.episodes.length : undefined),
      assetCount: Array.isArray(p.assets) ? p.assets.length : undefined,
      stylePreset: p.stylePreset?.name ?? p.settings?.stylePreset?.name,
      updatedAt: p.updatedAt,
    }))
  }
  const store = getDefaultScriptVideoStore()
  const list = await store.list()
  return list.map(p => ({
    id: p.id,
    title: p.title,
    episodeCount: p.episodeCount,
    stylePreset: p.stylePreset?.name,
    updatedAt: p.updatedAt,
  }))
}

export async function resolveLivePatchTransport(opts?: {
  baseUrl?: string
  online?: boolean
  cookieFile?: string
}): Promise<LivePatchTransport> {
  const auth = resolveRemoteAuth(opts) ?? await detectLiveLocalAuth()
  if (auth) {
    return {
      getJson: <T>(apiPath: string) => fetchRemoteJson<T>(auth, apiPath),
      patchChanges: <T>(projectId: string, payload: Record<string, unknown>) =>
        fetchRemoteJson<T>(auth, `/script-video/projects/${encodeURIComponent(projectId)}/changes`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }),
    }
  }
  const store = getDefaultScriptVideoStore()
  return {
    getJson: async <T>(apiPath: string): Promise<T> => {
      const clean = apiPath.split('?')[0]!
      if (clean === '/script-video/projects') {
        return (await store.list()) as unknown as T
      }
      const epMatch = /^\/script-video\/projects\/([^/]+)\/episodes\/([^/]+)$/u.exec(clean)
      if (epMatch) {
        return (await store.episode(decodeURIComponent(epMatch[1]!), decodeURIComponent(epMatch[2]!))) as unknown as T
      }
      const projMatch = /^\/script-video\/projects\/([^/]+)$/u.exec(clean)
      if (projMatch) {
        return (await store.get(decodeURIComponent(projMatch[1]!))) as unknown as T
      }
      throw new Error(`Unsupported offline path: ${apiPath}`)
    },
    patchChanges: async <T>(projectId: string, payload: {
      clientId: string
      sequence: number
      changes: Array<Record<string, unknown>>
      loadedEpisodeIds?: string[]
    }): Promise<T> => {
      return (await store.applyChanges(projectId, payload as any)) as unknown as T
    },
  }
}

export async function pullProjectForStoryboard(params: {
  projectQuery: string
  workDir: string
  baseUrl?: string
  online?: boolean
  cookieFile?: string
  syncLocalEpisodeFiles?: boolean
}) {
  let project: ScriptVideoProject
  const auth = resolveRemoteAuth(params) ?? await detectLiveLocalAuth()
  if (auth) {
    const list = await listDramaProjects(params)
    const hit = list.find(p => p.id === params.projectQuery || p.title === params.projectQuery)
    const targetId = hit?.id || params.projectQuery
    project = await fetchRemoteJson<ScriptVideoProject>(auth, `/script-video/projects/${encodeURIComponent(targetId)}`)
  } else {
    const store = getDefaultScriptVideoStore()
    const list = await store.list()
    const hit = list.find(p => p.id === params.projectQuery || p.title === params.projectQuery)
    project = await store.get(hit?.id || params.projectQuery)
  }

  fs.mkdirSync(params.workDir, { recursive: true })
  const outDir = path.join(params.workDir, 'storyboard-out')
  const pipelineDir = path.join(outDir, '_pipeline')
  fs.mkdirSync(pipelineDir, { recursive: true })

  // 1) Export latest confirmed episodes script
  const scriptChunks = project.episodes
    .filter(ep => Boolean(ep.script?.trim() || ep.confirmedScript?.trim()))
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
    .map((ep, idx) => {
      const num = ep.number ?? idx + 1
      const text = ep.script?.trim() || ep.confirmedScript?.trim() || ''
      const cleanTitle = (ep.title || `第${num}集`).replace(/^第\d+集[·：:\s]*/u, '')
      return /^第\d+集[：:]/u.test(text) ? text : `第${num}集：${cleanTitle}\n${text}`
    })
  const episodesInputPath = path.join(params.workDir, 'episodes-input.md')
  fs.writeFileSync(episodesInputPath, `${scriptChunks.join('\n\n')}\n`, 'utf8')

  // 2) Export real project asset whitelist + style profile for 12-Gate storyboard QC
  const styleProfile = deriveStoryboardStyleProfile(project.settings?.stylePreset)
  const items = project.assets
    .filter(a => a.kind !== 'audio' && a.name?.trim())
    .map(a => {
      const isCrowd = Boolean(a.isCrowd)
      const kind = isCrowd ? 'crowd' : a.kind
      return {
        name: a.name.trim(),
        kind,
        isCrowd,
        hasImage: Boolean(a.image?.trim() || (a.images && a.images.length > 0)),
        hasVoice: a.kind === 'character' ? (isCrowd || Boolean(a.voiceAudio?.url?.trim()) || a.voiceMode === 'model') : true,
        visualCue: (a.imagePrompt || '').replace(/\s+/gu, ' ').trim().slice(0, 72),
        spatialRef: extractAssetSpatialReferenceSummary(kind, a.imagePrompt),
        ...(Array.isArray((a as { sourceEpisodes?: number[] }).sourceEpisodes) ? { sourceEpisodes: (a as { sourceEpisodes?: number[] }).sourceEpisodes } : {}),
      }
    })

  const whitelistJsonPath = path.join(pipelineDir, 'project_assets_whitelist.json')
  const briefMdPath = path.join(pipelineDir, 'project_assets_brief.md')
  fs.writeFileSync(whitelistJsonPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    total: items.length,
    styleProfile,
    assets: items,
  }, null, 2), 'utf8')

  const epBriefFiles = writePerEpisodeAssetBriefs({
    pipelineDir,
    projectTitle: project.title,
    styleProfile,
    items,
    episodes: project.episodes,
  })
  fs.writeFileSync(
    briefMdPath,
    formatProjectAssetsBriefMarkdown({
      projectTitle: project.title,
      styleProfile,
      items,
      hasPerEpisodeBriefs: epBriefFiles.length > 0,
    }),
    'utf8',
  )
  const liveSnap = writeLiveProjectSnapshotFiles({
    project: project as unknown as LiveProjectDoc,
    workDir: params.workDir,
    syncLocalEpisodeFiles: params.syncLocalEpisodeFiles,
  })

  return {
    projectId: project.id,
    projectTitle: project.title,
    styleName: styleProfile.name,
    episodeCount: scriptChunks.length,
    assetCount: items.length,
    totalCards: liveSnap.totalCards,
    videoCards: liveSnap.videoCards,
    missingImages: items.filter(i => !i.hasImage).length,
    missingVoices: items.filter(i => i.kind === 'character' && !i.hasVoice).length,
    episodesInputPath,
    whitelistJsonPath,
    briefMdPath,
    liveSnapshotPath: liveSnap.liveSnapshotPath,
    ...(liveSnap.syncedLocalEpisodes.length ? { syncedLocalEpisodes: liveSnap.syncedLocalEpisodes } : {}),
  }
}

export async function pushDramaPackToProject(params: {
  packPath: string
  projectId?: string
  createNew?: boolean
  projectTitle?: string
  baseUrl?: string
  online?: boolean
  cookieFile?: string
  episodesFilter?: string
}) {
  const absPack = path.resolve(params.packPath)
  const rawText = fs.readFileSync(absPack, 'utf8')
  const rawObj = filterDramaPackEpisodesInput(JSON.parse(rawText) as Record<string, unknown>, params.episodesFilter) as {
    project?: { title?: string; stylePreset?: { id?: string; name?: string; prefix?: string } | string }
    assets?: unknown[]
    episodes?: Array<Record<string, unknown>>
  }
  const effectiveRawText = JSON.stringify(rawObj)
  // Hard pre-flight gate: validate full DramaPack schema + stage semantic gates BEFORE creating or mutating any local/online project!
  const preflightParsed = parseDramaPackJsonInput(rawObj)
  assertPackPassesAllGatesBeforePush(preflightParsed.pack)

  const auth = resolveRemoteAuth(params) ?? await detectLiveLocalAuth()

  if (auth) {
    let targetId = params.projectId
    // Support matching existing project by title as well as ID
    if (targetId && !targetId.startsWith('project-')) {
      const list = await listDramaProjects(params)
      const hit = list.find(p => p.id === targetId || p.title === targetId)
      if (hit) targetId = hit.id
    }

    // 1) Create brand-new project (with backward-compatible fallback if online server hasn't deployed /import-pack/create-project yet)
    if (params.createNew || !targetId) {
      try {
        return await fetchRemoteJson(auth, '/script-video/import-pack/create-project', {
          method: 'POST',
          body: JSON.stringify({ pack: rawObj, ...(params.projectTitle ? { projectTitle: params.projectTitle } : {}) }),
        })
      } catch (err) {
        if ((err as { status?: number })?.status !== 404) throw err
        const title = params.projectTitle || rawObj.project?.title?.trim() || '新建导入短剧项目'
        const remoteStyles = await listRemoteStylePresets(auth).catch(() => [])
        const desiredStyle = rawObj.project?.stylePreset
        const wantName = typeof desiredStyle === 'string' ? desiredStyle : desiredStyle?.name
        const matchedRemoteStyle = wantName ? remoteStyles.find(s => s.name === wantName || s.id === wantName) : undefined
        const stylePayload = matchedRemoteStyle
          ?? (typeof desiredStyle === 'object' && desiredStyle?.name
            ? { id: `custom-${randomUUID()}`, name: desiredStyle.name, prefix: desiredStyle.prefix || '' }
            : undefined)
        const created = await fetchRemoteJson<{ id: string; title: string }>(auth, '/script-video/projects', {
          method: 'POST',
          body: JSON.stringify({ title, ...(stylePayload ? { stylePreset: stylePayload } : {}) }),
        })
        targetId = created.id
      }
    }

    const eps = Array.isArray(rawObj.episodes) ? rawObj.episodes : []
    const assets = Array.isArray(rawObj.assets) ? rawObj.assets : []

    // 2) Pure Stage-2 Asset Pack -> use universal `/import-asset-pack` with restoreLinks=true (100% compatible with deployed online server!)
    if (assets.length > 0 && eps.length === 0) {
      const form = new FormData()
      form.append('file', new Blob([effectiveRawText], { type: 'application/json' }), path.basename(absPack))
      form.append('conflictPolicy', 'skip')
      form.append('overwriteExistingMedia', 'false')
      form.append('restoreLinks', 'true')
      const summary = await fetchRemoteJson(auth, `/script-video/projects/${encodeURIComponent(targetId!)}/import-asset-pack`, {
        method: 'POST',
        body: form,
      })
      return { projectId: targetId, mode: 'stage2-asset-pack', summary }
    }

    // 3) Stage-3 Storyboard Pack -> hydrate any empty `ep.script` from remote project before upload so even older online servers keep Stage-1 script!
    if (eps.some(ep => !String(ep.script ?? '').trim())) {
      const remoteProj = await fetchRemoteJson<ScriptVideoProject>(auth, `/script-video/projects/${encodeURIComponent(targetId!)}`)
      const scriptByNum = new Map<number, string>()
      for (const rEp of remoteProj.episodes ?? []) {
        const s = rEp.script?.trim() || rEp.confirmedScript?.trim() || ''
        if (rEp.number && s) scriptByNum.set(rEp.number, s)
      }
      for (const ep of eps) {
        const num = Number(ep.number)
        if (!String(ep.script ?? '').trim() && scriptByNum.has(num)) {
          ep.script = scriptByNum.get(num)!
        }
      }
    }

    const res = await fetchRemoteJson<{ summary?: unknown }>(auth, `/script-video/projects/${encodeURIComponent(targetId!)}/import-pack`, {
      method: 'POST',
      body: JSON.stringify({ pack: rawObj, conflictPolicy: 'update', overwriteExistingMedia: false }),
    })
    return { projectId: targetId, summary: res.summary ?? res }
  }

  // Direct local SQLite write (works even if Web dev server isn't running)
  const store = getDefaultScriptVideoStore()
  const parsed = parseDramaPackJsonInput(rawObj)
  let targetProjectId = params.projectId
  if (params.createNew || !targetProjectId) {
    const title = params.projectTitle || parsed.pack.project?.title?.trim() || '新建导入短剧项目'
    const style = resolvePackStylePreset(parsed.pack.project?.stylePreset)
    const created = await store.create(title, style)
    targetProjectId = created.id
  }
  const committed = await commitDramaPackImport(store, targetProjectId, parsed, {
    conflictPolicy: 'update',
    overwriteExistingMedia: false,
  })
  return {
    projectId: committed.project.id,
    projectTitle: committed.project.title,
    summary: committed.summary,
  }
}

export function inspectStudioProgress(workDir: string) {
  if (!fs.existsSync(workDir)) return { exists: false, workDir }
  const files = fs.readdirSync(workDir)
  const idxPath = path.join(workDir, 'novel_index.json')
  const totalWindows = fs.existsSync(idxPath)
    ? ((JSON.parse(fs.readFileSync(idxPath, 'utf8')) as { windows?: unknown[] }).windows?.length ?? 0)
    : 0
  const doneWindows = files.filter(f => /^win_\d+_plan\.json$/u.test(f)).sort()
  const planPath = path.join(workDir, 'episode_plan.json')
  const plannedEpisodes = fs.existsSync(planPath)
    ? ((JSON.parse(fs.readFileSync(planPath, 'utf8')) as { episodes?: unknown[] }).episodes?.length ?? 0)
    : 0
  const writtenScripts = files.filter(f => /^ep\d{3,4}\.md$/u.test(f)).sort()
  const stage1Packs = files.filter(f => f.endsWith('_01_剧本包.drama-pack.json'))
  const stage2Packs = files.filter(f => f.endsWith('_02_资产包.drama-pack.json'))
  const stage3Packs = files.filter(f => f.endsWith('_03_分镜包.drama-pack.json'))
  const sbDir = path.join(workDir, 'storyboard-out')
  const doneStoryboards = fs.existsSync(sbDir)
    ? fs.readdirSync(sbDir).filter(f => f.endsWith('_分镜导入包.json') || /^ep\d+_pack\.json$/u.test(f)).sort()
    : []

  return {
    exists: true,
    workDir,
    stage1_script: { totalWindows, doneWindows, plannedEpisodes, writtenScriptsCount: writtenScripts.length, writtenScripts, stage1Packs },
    stage2_assets: { stage2Packs },
    stage3_storyboard: { doneStoryboardsCount: doneStoryboards.length, doneStoryboards, stage3Packs },
  }
}
