import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ONLINE_URL = 'https://shuiqing.tech'
export const LOCAL_CONFIG_FILENAME = '.drama-bridge.json'
const GLOBAL_CRED_PATH = path.join(os.homedir(), '.config', 'drama-plus-bridge', 'credentials.json')
const LEGACY_CUSTODY_SESSION = path.join(os.homedir(), '.cache', 'drama-plus-custody', 'session.json')

function resolvePackagedSkillConfigPath(): string | null {
  try {
    const scriptDir = path.dirname(fileURLToPath(import.meta.url))
    const candidate = path.resolve(scriptDir, '..', LOCAL_CONFIG_FILENAME)
    return fs.existsSync(candidate) ? candidate : null
  } catch {
    return null
  }
}

export interface BridgeRemoteAuth {
  baseUrl: string
  token?: string
  cookie?: string
  basicAuth?: string
  activeGroup?: string
  username?: string
  sessionId: string
}

export interface StoredBridgeProfile {
  serverUrl: string
  token?: string
  cookie?: string
  basicAuth?: string
  activeGroup?: string
  username?: string
  sessionId?: string
  updatedAt?: string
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
  profiles?: Record<string, StoredBridgeProfile>
}

export function normalizeServerOrigin(raw?: string): string {
  return String(raw || '').trim().replace(/\/+$/u, '')
}

export function isLocalBridgeServerUrl(raw?: string): boolean {
  const clean = normalizeServerOrigin(raw)
  if (!clean) return false
  try {
    const u = new URL(clean)
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/gu, '')
    return (
      h === 'localhost'
      || h === '127.0.0.1'
      || h === '0.0.0.0'
      || h === '::1'
      || h.endsWith('.local')
      || /^192\.168\.\d+\.\d+$/u.test(h)
      || /^10\.\d+\.\d+\.\d+$/u.test(h)
      || /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/u.test(h)
    )
  } catch {
    return false
  }
}

export function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function findProfileForOrigin(cfg: StoredBridgeConfig | null, origin: string): Partial<StoredBridgeProfile> | null {
  if (!cfg || !origin) return null
  const hit = cfg.profiles?.[origin]
  if (hit) return hit
  const topOrigin = normalizeServerOrigin(cfg.serverUrl || cfg.baseUrl)
  if (topOrigin === origin) return cfg
  return null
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
  const cwdCfg = readJsonIfExists<StoredBridgeConfig>(path.join(cwd, LOCAL_CONFIG_FILENAME))
  const skillCfgPath = !cwdCfg ? resolvePackagedSkillConfigPath() : null
  const localCfg = cwdCfg ?? (skillCfgPath ? readJsonIfExists<StoredBridgeConfig>(skillCfgPath) : null)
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

  const explicitUrl = normalizeServerOrigin(opts?.serverUrl || opts?.baseUrl || process.env.DRAMA_BRIDGE_SERVER)
  const localBoundUrl = normalizeServerOrigin(localCfg?.serverUrl || localCfg?.baseUrl)

  // Safety rule: an online-bound workspace (e.g. https://shuiqing.tech) is strictly locked to that online origin
  if (localBoundUrl && !isLocalBridgeServerUrl(localBoundUrl)) {
    if (explicitUrl && explicitUrl !== localBoundUrl) {
      throw new Error(
        `当前文件夹已绑定线上站点（${localBoundUrl}），线上工作区仅允许推送至该线上站点；如需连接本机或其他环境，请另开本地测试文件夹或重新运行 bind。`,
      )
    }
  }

  let baseUrl = ''
  if (explicitUrl) {
    baseUrl = explicitUrl
  } else if (opts?.online) {
    if (localBoundUrl && !isLocalBridgeServerUrl(localBoundUrl)) {
      baseUrl = localBoundUrl
    } else {
      const onlineGlobal = Object.keys(globalCfg?.profiles ?? {}).find(u => !isLocalBridgeServerUrl(u))
        || (!isLocalBridgeServerUrl(globalCfg?.serverUrl || globalCfg?.baseUrl)
          ? normalizeServerOrigin(globalCfg?.serverUrl || globalCfg?.baseUrl)
          : '')
      baseUrl = onlineGlobal || normalizeServerOrigin(legacyCfg.baseUrl) || DEFAULT_ONLINE_URL
    }
  } else {
    // Never hijack an unbound folder using global credentials; only use explicit local workspace binding
    baseUrl = localBoundUrl
  }

  if (!baseUrl) return null

  const localProf = findProfileForOrigin(localCfg, baseUrl)
  const globalProf = findProfileForOrigin(globalCfg, baseUrl)
  const legacyOrigin = normalizeServerOrigin(legacyCfg.baseUrl || DEFAULT_ONLINE_URL)
  const legacyMatch = !isLocalBridgeServerUrl(baseUrl) && (!legacyCfg.baseUrl || legacyOrigin === baseUrl)
  const token = opts?.token
    || process.env.DRAMA_BRIDGE_TOKEN
    || localProf?.token
    || globalProf?.token

  return {
    baseUrl,
    token,
    cookie: process.env.DRAMA_COOKIE || localProf?.cookie || globalProf?.cookie || (legacyMatch ? legacyCfg.cookie : undefined),
    basicAuth: process.env.DRAMA_BASIC_AUTH || localProf?.basicAuth || globalProf?.basicAuth || (legacyMatch ? legacyCfg.basicAuth : undefined),
    activeGroup: opts?.activeGroup || process.env.DRAMA_ACTIVE_GROUP || localProf?.activeGroup || globalProf?.activeGroup,
    username: localProf?.username || globalProf?.username,
    sessionId: localProf?.sessionId || globalProf?.sessionId || legacyCfg.sessionId || randomUUID(),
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

export function saveBridgeCredentials(cfg: StoredBridgeProfile, cwd = process.cwd()): void {
  const origin = normalizeServerOrigin(cfg.serverUrl)
  const profileEntry: StoredBridgeProfile = {
    ...cfg,
    serverUrl: origin,
    updatedAt: new Date().toISOString(),
  }

  const localPath = path.join(cwd, LOCAL_CONFIG_FILENAME)
  const prevLocal = readJsonIfExists<StoredBridgeConfig>(localPath)
  const nextLocalProfiles: Record<string, StoredBridgeProfile> = { ...(prevLocal?.profiles ?? {}) }
  const prevLocalTopOrigin = normalizeServerOrigin(prevLocal?.serverUrl || prevLocal?.baseUrl)
  if (prevLocalTopOrigin && !nextLocalProfiles[prevLocalTopOrigin]) {
    nextLocalProfiles[prevLocalTopOrigin] = {
      serverUrl: prevLocalTopOrigin,
      ...(prevLocal?.token ? { token: prevLocal.token } : {}),
      ...(prevLocal?.activeGroup ? { activeGroup: prevLocal.activeGroup } : {}),
      ...(prevLocal?.username ? { username: prevLocal.username } : {}),
      ...(prevLocal?.sessionId ? { sessionId: prevLocal.sessionId } : {}),
    }
  }
  nextLocalProfiles[origin] = profileEntry
  fs.writeFileSync(localPath, `${JSON.stringify({ ...profileEntry, profiles: nextLocalProfiles }, null, 2)}\n`, 'utf8')

  try {
    const prevGlobal = readJsonIfExists<StoredBridgeConfig>(GLOBAL_CRED_PATH)
    const nextGlobalProfiles: Record<string, StoredBridgeProfile> = { ...(prevGlobal?.profiles ?? {}) }
    const prevGlobalTopOrigin = normalizeServerOrigin(prevGlobal?.serverUrl || prevGlobal?.baseUrl)
    if (prevGlobalTopOrigin && !nextGlobalProfiles[prevGlobalTopOrigin]) {
      nextGlobalProfiles[prevGlobalTopOrigin] = {
        serverUrl: prevGlobalTopOrigin,
        ...(prevGlobal?.token ? { token: prevGlobal.token } : {}),
        ...(prevGlobal?.activeGroup ? { activeGroup: prevGlobal.activeGroup } : {}),
        ...(prevGlobal?.username ? { username: prevGlobal.username } : {}),
        ...(prevGlobal?.sessionId ? { sessionId: prevGlobal.sessionId } : {}),
      }
    }
    nextGlobalProfiles[origin] = profileEntry
    fs.mkdirSync(path.dirname(GLOBAL_CRED_PATH), { recursive: true })
    fs.writeFileSync(GLOBAL_CRED_PATH, `${JSON.stringify({ profiles: nextGlobalProfiles }, null, 2)}\n`, 'utf8')
  } catch {
    // non-fatal
  }
}
