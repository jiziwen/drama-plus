import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ScriptVideoChange } from '../../../../../backend/src/services/script-video-sync.js'
import type { CustodyAuthConfig, EpisodeDocument, EpisodeTask, ProjectSummary } from './types.js'

const DEFAULT_BASE_URL = 'https://shuiqing.tech'
const DEFAULT_SESSION_FILE = path.join(os.homedir(), '.cache', 'drama-plus-custody', 'session.json')

type StoredSession = {
  baseUrl?: string
  cookie?: string
  basicAuth?: string
  sessionId?: string
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export function resolveAuthConfig(opts: { baseUrl?: string; cookieFile?: string } = {}): CustodyAuthConfig {
  const filePath = opts.cookieFile || process.env.DRAMA_COOKIE_FILE || DEFAULT_SESSION_FILE
  let stored: StoredSession = {}
  if (filePath && existsSync(filePath)) {
    try {
      stored = JSON.parse(readFileSync(filePath, 'utf8')) as StoredSession
    } catch {
      // Fall through to env vars if session file is unreadable.
    }
  }
  const baseUrl = (opts.baseUrl || process.env.DRAMA_BASE_URL || stored.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/u, '')
  const cookie = process.env.DRAMA_COOKIE || stored.cookie
  const basicAuth = process.env.DRAMA_BASIC_AUTH || stored.basicAuth
  const sessionId = stored.sessionId && UUID_V4_RE.test(stored.sessionId) ? stored.sessionId : randomUUID()
  return { baseUrl, cookie, basicAuth, sessionId }
}

export function saveAuthConfig(config: StoredSession, filePath = DEFAULT_SESSION_FILE): string {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
  return filePath
}

export async function loginWithBasicCredentials(params: {
  baseUrl?: string
  username: string
  password: string
  cookieFile?: string
}): Promise<{ username: string; savedPath: string; cookieName: string }> {
  const baseUrl = (params.baseUrl || process.env.DRAMA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/u, '')
  const basic = 'Basic ' + Buffer.from(`${params.username}:${params.password}`, 'utf8').toString('base64')
  const res = await fetch(`${baseUrl}/api/v1/site-session/login`, {
    method: 'POST',
    headers: { Accept: 'application/json', Origin: baseUrl, Authorization: basic },
    redirect: 'manual',
  })
  const text = await res.text()
  if (!res.ok) {
    throw new DramaApiError(`登录失败 (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status)
  }
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : [])
  const pairs = setCookies
    .map(raw => raw.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair && pair.includes('=')))
  if (!pairs.length) {
    throw new DramaApiError('登录响应未返回会话 Cookie', 500)
  }
  const cookie = pairs.join('; ')
  const cookieName = pairs[0]!.split('=')[0]!
  const savedPath = saveAuthConfig(
    { baseUrl, cookie, sessionId: randomUUID() },
    params.cookieFile,
  )
  let username = params.username
  try {
    const parsed = JSON.parse(text) as { data?: { username?: string } }
    if (parsed.data?.username) username = parsed.data.username
  } catch { /* ignore */ }
  return { username, savedPath, cookieName }
}

export class DramaApiError extends Error {
  status: number
  code?: string
  payload?: unknown

  constructor(message: string, status: number, code?: string, payload?: unknown) {
    super(message)
    this.name = 'DramaApiError'
    this.status = status
    this.code = code
    this.payload = payload
  }
}

export class DramaClient {
  readonly auth: CustodyAuthConfig

  constructor(auth: CustodyAuthConfig) {
    this.auth = auth
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {
      Accept: 'application/json',
      Origin: this.auth.baseUrl,
      'X-Script-Video-Session': this.auth.sessionId,
      ...extra,
    }
    if (this.auth.cookie) out.Cookie = this.auth.cookie
    if (this.auth.basicAuth) {
      out.Authorization = this.auth.basicAuth.startsWith('Basic ')
        ? this.auth.basicAuth
        : 'Basic ' + Buffer.from(this.auth.basicAuth, 'utf8').toString('base64')
    }
    return out
  }

  async request<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
    const url = apiPath.startsWith('http://') || apiPath.startsWith('https://')
      ? apiPath
      : `${this.auth.baseUrl}${apiPath.startsWith('/') ? '' : '/'}${apiPath}`
    const res = await fetch(url, {
      method,
      headers: this.headers(body !== undefined ? { 'Content-Type': 'application/json' } : undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location') || ''
      throw new DramaApiError(`鉴权未通过或登录态已过期（被重定向至 ${location || 'login'}），请更新本地 session.json`, res.status, 'AUTH_REDIRECT')
    }
    const text = await res.text()
    let parsed: Record<string, unknown> | null = null
    if (text) {
      try { parsed = JSON.parse(text) as Record<string, unknown> } catch { parsed = null }
    }
    if (!res.ok) {
      const msg = (parsed && typeof parsed.message === 'string' && parsed.message) || `HTTP ${res.status} ${res.statusText}`
      const code = parsed && typeof parsed.code === 'string' ? parsed.code : undefined
      throw new DramaApiError(msg, res.status, code, parsed ?? text.slice(0, 400))
    }
    if (parsed && Object.hasOwn(parsed, 'data')) return parsed.data as T
    return parsed as T
  }

  async whoAmI(): Promise<{ username: string; administrator?: boolean }> {
    return this.request('GET', '/api/v1/site-session/me')
  }

  async getProjectSummary(projectId: string): Promise<ProjectSummary> {
    return this.request('GET', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}?view=summary&includeAssetsDigest=1`)
  }

  async getEpisode(projectId: string, episodeId: string, opts: { snapshot?: boolean; background?: boolean } = {}): Promise<{
    episode: EpisodeDocument
    episodeRevision: number
    revision: number
  }> {
    const params = new URLSearchParams()
    if (opts.snapshot) params.set('view', 'snapshot')
    if (opts.background) params.set('refresh', 'background')
    const suffix = params.toString() ? `?${params.toString()}` : ''
    return this.request('GET', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}${suffix}`)
  }

  async getEpisodeActivity(projectId: string, episodeId: string): Promise<{
    activeCardIds: string[]
    queuedCardIds: string[]
    voiceWork?: unknown
  }> {
    return this.request('GET', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/activity`)
  }

  async getEpisodeVideoStatus(projectId: string, episodeId: string): Promise<{ tasks: EpisodeTask[] }> {
    return this.request('GET', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/video-status`)
  }

  async applyChanges(
    projectId: string,
    payload: { clientId: string; sequence: number; changes: ScriptVideoChange[]; loadedEpisodeIds?: string[] },
  ): Promise<{ project: ProjectSummary; episodes: EpisodeDocument[]; revision: number; sequence: number }> {
    return this.request('PATCH', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/changes`, payload)
  }

  async previewFinalPrompt(
    projectId: string,
    episodeId: string,
    payload: {
      cardId: string
      cardVersion: number
      configId?: number
      model?: string
      aspectRatio?: string
      resolution?: string
      duration?: number
      promptMode?: string
    },
  ): Promise<{
    prompt?: string
    images?: unknown[]
    voices?: unknown[]
    videos?: unknown[]
    warnings?: string[]
  }> {
    return this.request('POST', `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/final-prompt`, payload)
  }

  async submitCardVideo(
    projectId: string,
    episodeId: string,
    cardId: string,
    payload: {
      expectedCardVersion: number
      configId: number
      model: string
      aspectRatio: string
      resolution?: string
      duration?: number
      promptMode?: string
      requestId?: string
    },
  ): Promise<Record<string, unknown>> {
    return this.request(
      'POST',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/cards/${encodeURIComponent(cardId)}/video`,
      payload,
    )
  }

  async getReferenceFrames(
    projectId: string,
    episodeId: string,
    cardId: string,
    body: Record<string, unknown> = { scope: 'selected' },
  ): Promise<Record<string, unknown>> {
    return this.request(
      'POST',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/cards/${encodeURIComponent(cardId)}/reference-frames`,
      body,
    )
  }

  async updateCharacterVoiceMode(
    projectId: string,
    episodeId: string,
    assetId: string,
    expected: unknown,
    value: 'model' | null,
  ): Promise<unknown> {
    return this.request(
      'PATCH',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/assets/${encodeURIComponent(assetId)}/voice`,
      { field: 'voiceMode', expected, value },
    )
  }

  async getAiConfigs(): Promise<Array<Record<string, unknown>>> {
    const data = await this.request<unknown>('GET', '/api/v1/ai-configs')
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>
    if (data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)) {
      return (data as { items: Array<Record<string, unknown>> }).items
    }
    return []
  }

  async getActiveTasksBoard(): Promise<Record<string, unknown>> {
    return this.request('GET', '/api/v1/active-tasks-board?range=today')
  }

  async downloadFile(relativeOrFullUrl: string, destPath: string): Promise<string> {
    const url = relativeOrFullUrl.startsWith('http://') || relativeOrFullUrl.startsWith('https://')
      ? relativeOrFullUrl
      : `${this.auth.baseUrl}${relativeOrFullUrl.startsWith('/') ? '' : '/'}${relativeOrFullUrl}`
    const res = await fetch(url, { method: 'GET', headers: this.headers(), redirect: 'follow' })
    if (!res.ok) throw new DramaApiError(`下载文件失败 (${res.status}): ${url}`, res.status)
    const buf = Buffer.from(await res.arrayBuffer())
    mkdirSync(path.dirname(destPath), { recursive: true })
    writeFileSync(destPath, buf)
    return destPath
  }
}
