import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  saveCachedStylePresets,
  type StandaloneStylePreset,
} from './standalone-style-and-schema.js'

export const DEFAULT_ONLINE_URL = 'https://shuiqing.tech'
const LOCAL_CONFIG_FILENAME = '.drama-bridge.json'
const SYNC_MANIFEST_FILENAME = '.drama-bridge-sync-manifest.json'
const GLOBAL_CRED_PATH = path.join(os.homedir(), '.config', 'drama-plus-bridge', 'credentials.json')
const LEGACY_CUSTODY_SESSION = path.join(os.homedir(), '.cache', 'drama-plus-custody', 'session.json')

export interface BridgeRemoteAuth {
  baseUrl: string
  token?: string
  cookie?: string
  basicAuth?: string
  activeGroup?: string
  username?: string
  sessionId: string
}

interface StoredBridgeConfig {
  serverUrl?: string
  baseUrl?: string
  token?: string
  cookie?: string
  basicAuth?: string
  activeGroup?: string
  username?: string
  sessionId?: string
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

export function resolveStandaloneRemoteAuth(opts?: {
  serverUrl?: string
  baseUrl?: string
  token?: string
  activeGroup?: string
  online?: boolean
  cookieFile?: string
  cwd?: string
}): BridgeRemoteAuth | null {
  const cwd = opts?.cwd ?? process.cwd()
  const localCfg = readJsonIfExists<StoredBridgeConfig>(path.join(cwd, LOCAL_CONFIG_FILENAME))
  const globalCfg = readJsonIfExists<StoredBridgeConfig>(GLOBAL_CRED_PATH)
  const custodyPath = opts?.cookieFile || process.env.DRAMA_COOKIE_FILE || LEGACY_CUSTODY_SESSION
  let legacyCfg: StoredBridgeConfig = {}
  if (fs.existsSync(custodyPath)) {
    const raw = fs.readFileSync(custodyPath, 'utf8').trim()
    if (raw.startsWith('{')) {
      try { legacyCfg = JSON.parse(raw) as StoredBridgeConfig } catch { /* ignore */ }
    } else if (raw) {
      legacyCfg = { cookie: raw }
    }
  }

  const explicitUrl = opts?.serverUrl || opts?.baseUrl || process.env.DRAMA_BRIDGE_SERVER
  const configuredUrl = localCfg?.serverUrl || localCfg?.baseUrl || globalCfg?.serverUrl || globalCfg?.baseUrl
  const rawBaseUrl = explicitUrl
    || (opts?.online ? (configuredUrl || legacyCfg.baseUrl || DEFAULT_ONLINE_URL) : configuredUrl)
    || ''

  const baseUrl = rawBaseUrl.trim().replace(/\/+$/u, '')
  if (!baseUrl) return null

  const sameHost = (cfgUrl?: string) => !cfgUrl || cfgUrl.replace(/\/+$/u, '') === baseUrl
  const token = opts?.token
    || process.env.DRAMA_BRIDGE_TOKEN
    || (sameHost(localCfg?.serverUrl || localCfg?.baseUrl) ? localCfg?.token : undefined)
    || (sameHost(globalCfg?.serverUrl || globalCfg?.baseUrl) ? globalCfg?.token : undefined)

  return {
    baseUrl,
    token,
    cookie: process.env.DRAMA_COOKIE || localCfg?.cookie || legacyCfg.cookie,
    basicAuth: process.env.DRAMA_BASIC_AUTH || localCfg?.basicAuth || legacyCfg.basicAuth,
    activeGroup: opts?.activeGroup || process.env.DRAMA_ACTIVE_GROUP || localCfg?.activeGroup || globalCfg?.activeGroup,
    username: localCfg?.username || globalCfg?.username,
    sessionId: localCfg?.sessionId || globalCfg?.sessionId || legacyCfg.sessionId || randomUUID(),
  }
}

export async function detectAutoLocalServerAuth(): Promise<BridgeRemoteAuth | null> {
  const ports = [...new Set([process.env.PORT, '3013', '5679'].filter(Boolean))]
  for (const p of ports) {
    const baseUrl = `http://127.0.0.1:${p}`
    try {
      const ping = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(700) })
      if (!ping.ok) continue
      const auth: BridgeRemoteAuth = { baseUrl, sessionId: randomUUID() }
      // Verify unauthenticated dev access works; if local login is enabled without token, skip
      const probe = await fetch(`${baseUrl}/api/v1/script-video/style-presets`, {
        headers: { Origin: baseUrl },
        signal: AbortSignal.timeout(800),
      })
      if (probe.ok) return auth
    } catch {
      // try next port
    }
  }
  return null
}

export async function requireActiveBridgeAuth(opts?: {
  serverUrl?: string
  baseUrl?: string
  token?: string
  activeGroup?: string
  online?: boolean
  cookieFile?: string
  cwd?: string
}): Promise<BridgeRemoteAuth> {
  const auth = resolveStandaloneRemoteAuth(opts) ?? await detectAutoLocalServerAuth()
  if (!auth) {
    throw new Error(
      '尚未连接小李短剧服务器。请先运行：node drama-bridge.mjs bind --server <站点地址> --code <网页绑定码>（或在网页复制带绑定码的开工指令）',
    )
  }
  return auth
}

export async function fetchBridgeJson<T>(auth: BridgeRemoteAuth, apiPath: string, init?: RequestInit): Promise<T> {
  const url = `${auth.baseUrl}/api/v1${apiPath}`
  const isForm = typeof FormData !== 'undefined' && init?.body instanceof FormData
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: auth.baseUrl,
    'X-Script-Video-Session': auth.sessionId,
    ...(!isForm && init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  }
  if (auth.token) headers['X-Drama-Bridge-Token'] = auth.token
  if (auth.activeGroup) headers['X-Drama-Active-Group'] = auth.activeGroup
  if (auth.cookie) headers.Cookie = auth.cookie
  if (auth.basicAuth) {
    headers.Authorization = auth.basicAuth.startsWith('Basic ')
      ? auth.basicAuth
      : `Basic ${Buffer.from(auth.basicAuth, 'utf8').toString('base64')}`
  }
  const res = await fetch(url, { ...init, headers })
  const payload = await res.json().catch(() => null) as { data?: T; message?: string } | null
  if (!res.ok) {
    const hint = res.status === 401
      ? '（登录凭证无效或已过期，请在网页重新复制指令或运行 node drama-bridge.mjs bind 更新接入码）'
      : ''
    const err = new Error(`${payload?.message || `HTTP ${res.status} (${url})`}${hint}`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return (payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload) as T
}

function saveBridgeCredentials(cfg: StoredBridgeConfig, cwd = process.cwd()): void {
  const localPath = path.join(cwd, LOCAL_CONFIG_FILENAME)
  fs.writeFileSync(localPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
  try {
    fs.mkdirSync(path.dirname(GLOBAL_CRED_PATH), { recursive: true })
    fs.writeFileSync(GLOBAL_CRED_PATH, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
  } catch {
    // non-fatal
  }
}

export async function bindBridgeServer(params: {
  serverUrl: string
  code?: string
  token?: string
  activeGroup?: string
  cwd?: string
}) {
  const baseUrl = params.serverUrl.trim().replace(/\/+$/u, '')
  if (!baseUrl) throw new Error('请通过 --server 指定小李短剧站点地址（如 https://shuiqing.tech）')
  const cwd = params.cwd ?? process.cwd()

  let finalToken = params.token?.trim() || ''
  let username = ''
  let defaultGroupId = params.activeGroup?.trim() || ''

  if (params.code?.trim()) {
    const tempAuth: BridgeRemoteAuth = { baseUrl, token: params.code.trim(), sessionId: randomUUID() }
    const exchanged = await fetchBridgeJson<{
      token: string
      tokenPrefix: string
      username: string
      defaultGroupId: string | null
    }>(tempAuth, '/drama-skills/bridge/exchange', {
      method: 'POST',
      body: JSON.stringify({ code: params.code.trim() }),
    })
    finalToken = exchanged.token
    username = exchanged.username || ''
    if (!defaultGroupId && exchanged.defaultGroupId) defaultGroupId = exchanged.defaultGroupId
  } else if (finalToken) {
    const verifyAuth: BridgeRemoteAuth = { baseUrl, token: finalToken, sessionId: randomUUID() }
    const status = await fetchBridgeJson<{ username?: string; defaultGroupId?: string | null }>(
      verifyAuth,
      '/drama-skills/bridge/token-status',
    )
    username = status.username || ''
    if (!defaultGroupId && status.defaultGroupId) defaultGroupId = status.defaultGroupId
  } else {
    // Unauthenticated local dev server bind check
    const probeAuth: BridgeRemoteAuth = { baseUrl, sessionId: randomUUID() }
    await fetchBridgeJson(probeAuth, '/script-video/style-presets')
  }

  saveBridgeCredentials({
    serverUrl: baseUrl,
    ...(finalToken ? { token: finalToken } : {}),
    ...(defaultGroupId ? { activeGroup: defaultGroupId } : {}),
    ...(username ? { username } : {}),
    sessionId: randomUUID(),
  }, cwd)

  return { serverUrl: baseUrl, username: username || 'local', activeGroup: defaultGroupId || null, bound: true }
}

interface RemoteBundleResponse {
  generatedAt: string
  files: Array<{ relPath: string; content: string; encoding?: 'utf8' | 'base64' }>
  stylePresets: StandaloneStylePreset[]
}

export async function syncSkillsBundleFromServer(params: {
  auth: BridgeRemoteAuth
  cwd?: string
  force?: boolean
}) {
  const cwd = params.cwd ?? process.cwd()
  const bundle = await fetchBridgeJson<RemoteBundleResponse>(params.auth, '/drama-skills/bridge/bundle')
  if (Array.isArray(bundle.stylePresets) && bundle.stylePresets.length > 0) {
    saveCachedStylePresets(bundle.stylePresets, cwd)
  }

  const manifestPath = path.join(cwd, SYNC_MANIFEST_FILENAME)
  const prevManifest = readJsonIfExists<{ hashes?: Record<string, string> }>(manifestPath)?.hashes ?? {}
  const nextManifest: Record<string, string> = { ...prevManifest }
  const updatedFiles: string[] = []
  const preservedLocalEdits: string[] = []

  for (const file of bundle.files) {
    const cleanRel = file.relPath.replace(/\\/gu, '/').replace(/^\/+/u, '')
    if (!cleanRel || cleanRel.includes('..') || !cleanRel.startsWith('.agents/')) continue
    const absTarget = path.resolve(cwd, cleanRel)
    if (!absTarget.startsWith(path.resolve(cwd, '.agents'))) continue

    const remoteBuf = file.encoding === 'base64'
      ? Buffer.from(file.content, 'base64')
      : Buffer.from(file.content, 'utf8')
    const remoteHash = sha256Hex(remoteBuf)

    if (fs.existsSync(absTarget) && !params.force) {
      const localHash = sha256Hex(fs.readFileSync(absTarget))
      if (localHash === remoteHash) {
        nextManifest[cleanRel] = remoteHash
        continue
      }
      const prevSyncedHash = prevManifest[cleanRel]
      if (prevSyncedHash && localHash !== prevSyncedHash) {
        preservedLocalEdits.push(cleanRel)
        continue
      }
    }

    fs.mkdirSync(path.dirname(absTarget), { recursive: true })
    fs.writeFileSync(absTarget, remoteBuf)
    nextManifest[cleanRel] = remoteHash
    updatedFiles.push(cleanRel)
  }

  fs.writeFileSync(manifestPath, JSON.stringify({ syncedAt: bundle.generatedAt, hashes: nextManifest }, null, 2), 'utf8')

  // If the user runs from a standalone workspace with root ./drama-bridge.mjs, self-update it too
  const syncedBridgeDist = path.join(cwd, '.agents', 'skills', 'drama-plus-bridge', 'runtime', 'drama-bridge.mjs')
  const rootBridgeMjs = path.join(cwd, 'drama-bridge.mjs')
  if (fs.existsSync(syncedBridgeDist) && fs.existsSync(rootBridgeMjs)) {
    try {
      fs.copyFileSync(syncedBridgeDist, rootBridgeMjs)
      fs.chmodSync(rootBridgeMjs, 0o755)
    } catch {
      // ignore if locked on Windows
    }
  }

  return {
    serverUrl: params.auth.baseUrl,
    syncedFiles: updatedFiles.length,
    totalServerFiles: bundle.files.length,
    stylePresetCount: bundle.stylePresets?.length ?? 0,
    preservedLocalEdits,
  }
}

const STAGE_TO_DIR: Record<'novel' | 'assets' | 'storyboard', string> = {
  novel: '01-script',
  assets: '02-assets',
  storyboard: '03-storyboard',
}

export async function pushLocalSkillToServer(params: {
  auth: BridgeRemoteAuth
  stage: 'novel' | 'assets' | 'storyboard'
  skillId: string
  asCopy?: boolean
  copyName?: string
  cwd?: string
}) {
  const cwd = params.cwd ?? process.cwd()
  const stageDir = STAGE_TO_DIR[params.stage]
  if (!stageDir) throw new Error(`无效阶段 ${String(params.stage)}（可选：novel / assets / storyboard）`)
  const localDir = path.resolve(cwd, '.agents', 'skills', stageDir, params.skillId)
  if (!fs.existsSync(localDir) || !fs.existsSync(path.join(localDir, 'SKILL.md'))) {
    throw new Error(`本地未找到 Skill 目录或缺少 SKILL.md：${localDir}`)
  }

  const overview = await fetchBridgeJson<{ skills: Array<{ id: string; stage: string; displayName: string }> }>(
    params.auth,
    '/drama-skills',
  )
  const existing = overview.skills.find(s => s.stage === params.stage && s.id === params.skillId)

  let targetId = params.skillId
  let createdNew = false

  if (params.asCopy || !existing) {
    const skillMd = fs.readFileSync(path.join(localDir, 'SKILL.md'), 'utf8')
    const titleMatch = /^(?:title|name)\s*:\s*(.+)$/mu.exec(skillMd)
    const displayName = params.copyName?.trim()
      || (params.asCopy ? `${existing?.displayName || params.skillId}（副本）` : (titleMatch?.[1]?.trim() || params.skillId))
    const created = await fetchBridgeJson<{ id: string }>(params.auth, '/drama-skills', {
      method: 'POST',
      body: JSON.stringify(
        params.asCopy && existing
          ? { mode: 'copy', stage: params.stage, displayName, sourceId: params.skillId }
          : { mode: 'blank', stage: params.stage, displayName },
      ),
    })
    targetId = created.id
    createdNew = true
  }

  const pushedFiles: string[] = []
  const manifestPath = path.join(cwd, SYNC_MANIFEST_FILENAME)
  const manifest = readJsonIfExists<{ syncedAt?: string; hashes?: Record<string, string> }>(manifestPath) ?? { hashes: {} }
  const hashes = manifest.hashes ?? {}

  const walkPush = async (dir: string, relPrefix: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.backup.json' || ent.name === '.DS_Store' || ent.name === '__pycache__') continue
      const abs = path.join(dir, ent.name)
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        await walkPush(abs, rel)
      } else if (ent.isFile() && /\.(?:md|txt|json|yaml|yml)$/iu.test(ent.name)) {
        const content = fs.readFileSync(abs, 'utf8')
        const fullRel = `.agents/skills/${stageDir}/${params.skillId}/${rel}`
        const curHash = sha256Hex(content)
        if (!createdNew && hashes[fullRel] === curHash && rel !== 'TUNING.md') continue
        await fetchBridgeJson(
          params.auth,
          `/drama-skills/${encodeURIComponent(params.stage)}/${encodeURIComponent(targetId)}/file`,
          { method: 'PUT', body: JSON.stringify({ path: rel, content }) },
        )
        if (targetId === params.skillId) hashes[fullRel] = curHash
        pushedFiles.push(rel)
      }
    }
  }

  await walkPush(localDir, '')
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, hashes }, null, 2), 'utf8')
  return { stage: params.stage, targetId, createdNew, pushedFiles }
}

export async function listServerNovels(auth: BridgeRemoteAuth) {
  const overview = await fetchBridgeJson<{ novels: Array<{ fileName: string; title: string; charCount: number; relPath: string }> }>(
    auth,
    '/drama-skills',
  )
  return overview.novels ?? []
}

export async function pullNovelFromServer(params: { auth: BridgeRemoteAuth; novelQuery: string; cwd?: string }) {
  const novels = await listServerNovels(params.auth)
  const q = params.novelQuery.trim()
  const baseName = path.basename(q)
  const hit = novels.find(n => n.fileName === q || n.fileName === baseName || n.title === q || n.relPath === q)
    ?? novels.find(n => n.title.includes(q) || n.fileName.includes(q))
  if (!hit) {
    throw new Error(`线上小说库未找到「${q}」。当前已有小说：${novels.map(n => n.fileName).join('、') || '无'}`)
  }
  const res = await fetchBridgeJson<{ fileName: string; content: string }>(
    params.auth,
    `/drama-skills/novels/${encodeURIComponent(hit.fileName)}/content`,
  )
  const outDir = path.resolve(params.cwd ?? process.cwd(), 'data', 'agy-studio', 'novels')
  fs.mkdirSync(outDir, { recursive: true })
  const localPath = path.join(outDir, res.fileName)
  fs.writeFileSync(localPath, res.content, 'utf8')
  return { fileName: res.fileName, localPath, charCount: hit.charCount }
}

export async function pushNovelToServer(params: { auth: BridgeRemoteAuth; filePath: string; title?: string }) {
  const abs = path.resolve(params.filePath)
  const content = fs.readFileSync(abs)
  const form = new FormData()
  form.append('file', new Blob([content], { type: 'text/plain;charset=utf-8' }), path.basename(abs))
  if (params.title?.trim()) form.append('title', params.title.trim())
  return await fetchBridgeJson(params.auth, '/drama-skills/novels', { method: 'POST', body: form })
}
