import type { ScriptVideoPromptMode } from '../../../backend/src/services/video-prompt-mode'
import type { DownmarketDrama, DownmarketDramaListItem, DownmarketDramaProgress, DramaCommand, DramaModelOption } from '../../../backend/src/services/downmarket-drama-types'
import type { NovelChapter, NovelCommand, NovelPace, NovelProject, NovelProjectSummary } from '../../../backend/src/services/novel-storyboard-types'
import type { ChatModelOption, ChatModelSelection, ChatSession, ChatSessionSummary } from '../../../backend/src/services/ai-chat-types'
import type { ProjectModelOption } from '../../../backend/src/services/project-model-options'
import type { GalleryAsset, GalleryAssetKind, GalleryImageRequest } from '../../../backend/src/services/gallery-asset-types'
import { activeGroupHeaders } from '~/utils/activeGroup'

const BASE = '/api/v1'

export function apiErrorMessage(payload: unknown, status: number): string {
  if (!payload || typeof payload !== 'object') return `请求失败（HTTP ${status}）`
  const data = payload as Record<string, any>
  const candidates = [data.message, data.error?.message, data.error?.error_msg, data.error_msg,
    typeof data.error === 'string' ? data.error : undefined, data.detail?.message, typeof data.detail === 'string' ? data.detail : undefined]
  return candidates.find(value => typeof value === 'string' && value.trim())?.trim() || `请求失败（HTTP ${status}）`
}

async function req<T = any>(method: string, path: string, body?: any, logBody = true): Promise<T> {
  const groupHeaders = activeGroupHeaders()
  const opts: RequestInit = typeof FormData !== 'undefined' && body instanceof FormData
    ? { method, headers: groupHeaders, body }
    : { method, headers: { 'Content-Type': 'application/json', ...groupHeaders }, ...(body && { body: JSON.stringify(body) }) }

  const start = performance.now()
  console.log(`%c[API] %c${method} %c${path}`, 'color:#888', 'color:#4fc3f7;font-weight:bold', 'color:#ccc', logBody ? body || '' : '')

  try {
    const resp = await fetch(`${BASE}${path}`, opts)
    const json = await resp.json()
    const ms = Math.round(performance.now() - start)

    if (!resp.ok || (json.code && json.code >= 400)) {
      console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', logBody ? json.message || '' : '')
      throw Object.assign(new Error(apiErrorMessage(json, resp.status)), { status: resp.status, reason: json.reason })
    }

    console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#66bb6a', 'color:#66bb6a;font-weight:bold', 'color:#888')
    return json.data ?? json
  } catch (err: any) {
    if (!err.message?.match(/^\d{3}$/)) {
      const ms = Math.round(performance.now() - start)
      console.log(`%c[API] %c${method} ${path} %cERROR %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', logBody ? err.message : '')
    }
    throw err
  }
}

export const api = {
  get: <T = any>(p: string) => req<T>('GET', p),
  post: <T = any>(p: string, b?: any) => req<T>('POST', p, b),
  put: <T = any>(p: string, b?: any) => req<T>('PUT', p, b),
  del: <T = any>(p: string) => req<T>('DELETE', p),
}

export const downmarketDramaAPI = {
  list: () => api.get<DownmarketDramaListItem[]>('/downmarket-drama'),
  models: () => api.get<DramaModelOption[]>('/downmarket-drama/models'),
  get: (id: string) => api.get<DownmarketDrama>('/downmarket-drama/' + encodeURIComponent(id)),
  delete: (id: string) => api.del<{ id: string }>('/downmarket-drama/' + encodeURIComponent(id)),
  progress: (id: string, revision: number) =>
    req<DownmarketDramaProgress>('GET', '/downmarket-drama/' + encodeURIComponent(id) + '/progress?revision=' + revision, undefined, false),
  create: (title: string) => req<DownmarketDrama>('POST', '/downmarket-drama', { title }, false),
  importReference: (id: string, revision: number, file: File) => {
    const form = new FormData()
    form.set('file', file)
    form.set('revision', String(revision))
    return req<DownmarketDrama>('PUT', '/downmarket-drama/' + encodeURIComponent(id) + '/reference', form, false)
  },
  command: (id: string, revision: number, command: DramaCommand) =>
    req<DownmarketDrama>('POST', '/downmarket-drama/' + encodeURIComponent(id) + '/commands', { revision, command }, false),
}

export const novelStoryboardAPI = {
  list: () => api.get<NovelProjectSummary[]>('/novel-storyboard'),
  models: () => api.get<ProjectModelOption[]>('/novel-storyboard/models'),
  get: (id: string) => api.get<NovelProject>('/novel-storyboard/' + encodeURIComponent(id)),
  delete: (id: string) => api.del<{ id: string }>('/novel-storyboard/' + encodeURIComponent(id)),
  chapter: (id: string, number: number) =>
    api.get<NovelChapter>('/novel-storyboard/' + encodeURIComponent(id) + '/chapters/' + number),
  import: (file: File, pace: NovelPace, adaptationNotes: string) => {
    const form = new FormData()
    form.set('file', file)
    form.set('pace', pace)
    if (adaptationNotes.trim()) form.set('adaptationNotes', adaptationNotes.trim())
    return req<NovelProject>('POST', '/novel-storyboard', form, false)
  },
  command: (id: string, revision: number, command: NovelCommand) =>
    req<NovelProject>('POST', '/novel-storyboard/' + encodeURIComponent(id) + '/commands', { revision, command }, false),
}

export const aiChatAPI = {
  models: () => api.get<{ models: ChatModelOption[]; defaultModel: { configId?: number; model: string } | null }>('/ai-chat/models'),
  listSessions: () => api.get<ChatSessionSummary[]>('/ai-chat/sessions'),
  createSession: (data: { title?: string; model?: ChatModelSelection | null } = {}) =>
    req<ChatSession>('POST', '/ai-chat/sessions', data, false),
  getSession: (id: string) => api.get<ChatSession>('/ai-chat/sessions/' + encodeURIComponent(id)),
  updateSession: (id: string, data: { title?: string; model?: ChatModelSelection | null }) =>
    req<ChatSession>('PATCH', '/ai-chat/sessions/' + encodeURIComponent(id), data, false),
  deleteSession: (id: string) => api.del<{ id: string }>('/ai-chat/sessions/' + encodeURIComponent(id)),
  compressSession: (id: string) =>
    req<{ session: ChatSession; compression: unknown }>('POST', '/ai-chat/sessions/' + encodeURIComponent(id) + '/compress', {}, false),
  async streamMessage(
    id: string,
    payload: { content?: string; regenerate?: boolean; model?: ChatModelSelection | null },
    handlers: {
      signal?: AbortSignal
      onEvent: (event: string, data: any) => void
    },
    files: File[] = [],
  ): Promise<void> {
    const headers: Record<string, string> = { Accept: 'text/event-stream', ...activeGroupHeaders() }
    let body: string | FormData = JSON.stringify(payload)
    if (files.length) {
      body = new FormData()
      body.set('message', JSON.stringify(payload))
      for (const file of files) body.append('files', file)
    } else {
      headers['Content-Type'] = 'application/json'
    }
    const resp = await fetch(`${BASE}/ai-chat/sessions/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      headers,
      body,
      signal: handlers.signal,
    })
    if (!resp.ok) {
      const json = await resp.json().catch(() => null)
      throw Object.assign(new Error(apiErrorMessage(json, resp.status)), { status: resp.status })
    }
    const reader = resp.body?.getReader()
    if (!reader) throw new Error('浏览器不支持流式读取响应')
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const blocks = buffer.split(/\r?\n\r?\n/)
        buffer = blocks.pop() ?? ''
        for (const block of blocks) {
          if (!block.trim()) continue
          let eventName = 'message'
          const dataLines: string[] = []
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
          }
          if (!dataLines.length) continue
          const raw = dataLines.join('\n')
          let parsed: any = raw
          try { parsed = JSON.parse(raw) } catch { /* raw string */ }
          handlers.onEvent(eventName, parsed)
        }
      }
      if (buffer.trim()) {
        let eventName = 'message'
        const dataLines: string[] = []
        for (const line of buffer.split(/\r?\n/)) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
        }
        if (dataLines.length) {
          const raw = dataLines.join('\n')
          let parsed: any = raw
          try { parsed = JSON.parse(raw) } catch { /* raw string */ }
          handlers.onEvent(eventName, parsed)
        }
      }
    } finally {
      reader.releaseLock()
    }
  },
}

export const promptModeAPI = {
  get: () => api.get<{ mode: ScriptVideoPromptMode }>('/settings/video-prompt-mode'),
  save: (mode: ScriptVideoPromptMode) => api.put<{ mode: ScriptVideoPromptMode }>('/settings/video-prompt-mode', { mode }),
}

export const blackVideoOver10sAPI = {
  get: () => api.get<{ enabled: boolean }>('/settings/black-video-over-10s'),
  save: (enabled: boolean) => api.put<{ enabled: boolean }>('/settings/black-video-over-10s', { enabled }),
}

export const libtvPhoneAPI = {
  send: (phone: string, accountId?: string) => req<{ challenge_id: string; expires_at: number }>(
    'POST', `/libtv/auth/phone/send${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''}`, { phone }, false,
  ),
  verify: <T>(challengeId: string, code: string, accountId?: string) => req<T>(
    'POST', `/libtv/auth/phone/verify${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''}`, { challenge_id: challengeId, code }, false,
  ),
}

export const apiCallLogAPI = {
  list: (query: URLSearchParams) => api.get(`/api-call-logs?${query}`),
  detail: (id: number, grouped = false) => api.get(`/api-call-logs/${id}?grouped=${grouped ? '1' : '0'}`),
}

export const activeTasksBoardAPI = {
  get: (query?: URLSearchParams) => {
    const qs = query?.toString()
    return api.get(qs ? `/active-tasks-board?${qs}` : '/active-tasks-board')
  },
}

export type FeedbackStatus = 'open' | 'in_progress' | 'resolved'

export interface FeedbackEntry {
  id: number
  title?: string
  description: string
  contact: string
  pagePath: string
  submittedBy: string
  status: FeedbackStatus
  operatorNote: string
  revision: number
  createdAt: string
  screenshotCount: number
}

export const feedbackAPI = {
  access: () => api.get<{ canManage: boolean }>('/settings/feedback/access'),
  submit: (body: Pick<FeedbackEntry, 'description' | 'contact' | 'pagePath'>, screenshots: readonly File[] = []) => {
    if (!screenshots.length) return req<{ id: number }>('POST', '/settings/feedback', body, false)
    const form = new FormData()
    for (const [name, value] of Object.entries(body)) form.set(name, value)
    for (const screenshot of screenshots) form.append('screenshots', screenshot)
    return req<{ id: number }>('POST', '/settings/feedback', form, false)
  },
  screenshotUrl: (id: number, position: number, thumbnail = false) =>
    `${BASE}/settings/feedback/${id}/screenshots/${position}${thumbnail ? '?thumbnail=1' : ''}`,
  list: (params: URLSearchParams) => api.get<{ items: FeedbackEntry[]; total: number; pageSize: number }>(`/settings/feedback/manage?${params}`),
  save: (id: number, body: Pick<FeedbackEntry, 'status' | 'operatorNote' | 'revision'>) => req<FeedbackEntry>('PUT', `/settings/feedback/manage/${id}`, body, false),
}

export interface ReleaseNote {
  id: number
  title: string
  changes: string[]
  publishedAt: string
}

export const releaseNotesAPI = {
  list: () => api.get<{ items: ReleaseNote[] }>('/settings/release-notes'),
  access: () => api.get<{ canPublish: boolean }>('/settings/release-notes/access'),
  publish: (body: Pick<ReleaseNote, 'title' | 'changes'> & { requestId: string }) =>
    req<ReleaseNote>('POST', '/settings/release-notes', body, false),
}

export interface UserGroupSummary {
  id: string
  name: string
  memberCount?: number
}

export interface AdminUserGroup extends UserGroupSummary {
  description: string
  createdAt: string
  updatedAt: string
  members: string[]
  resourceCount: number
}

export interface AdminKnownUser {
  username: string
  lastSeenAt: string
  groupIds: string[]
  disabled: boolean
  hasPassword: boolean
  source: 'managed' | 'static'
}

export type AdminResourceKind =
  | 'script_project'
  | 'ai_config'
  | 'legacy_drama'
  | 'novel_project'
  | 'downmarket_drama'
  | 'ai_chat'
  | 'storyboard_template'
  | 'combat_template'
  | 'asset_extraction_template'

export interface AdminResourceItem {
  kind: AdminResourceKind
  id: string
  title: string
  ownerGroupId: string | null
  ownerGroupIds?: string[]
  ownerUsername: string | null
  updatedAt: string
}

export const userGroupAPI = {
  mine: () => api.get<{
    enforce: boolean
    username: string
    administrator: boolean
    groups: UserGroupSummary[]
    allGroups: UserGroupSummary[]
  }>('/user-groups/mine'),
  overview: () => api.get<{
    groups: AdminUserGroup[]
    users: AdminKnownUser[]
    ungroupedResourceCount: number
    totalResourceCount: number
  }>('/user-groups/admin/overview'),
  createGroup: (body: { name: string; description?: string }) =>
    api.post<AdminUserGroup>('/user-groups/admin/groups', body),
  updateGroup: (id: string, body: { name: string; description?: string }) =>
    api.put<AdminUserGroup>(`/user-groups/admin/groups/${encodeURIComponent(id)}`, body),
  deleteGroup: (id: string) =>
    api.del<{ id: string }>(`/user-groups/admin/groups/${encodeURIComponent(id)}`),
  addMembers: (groupId: string, usernames: string[]) =>
    api.post<{ groupId: string; members: string[] }>(`/user-groups/admin/groups/${encodeURIComponent(groupId)}/members`, { usernames }),
  removeMember: (groupId: string, username: string) =>
    api.del<{ groupId: string; members: string[]; releasedResourceCount: number }>(`/user-groups/admin/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(username)}`),
  setUserGroups: (username: string, groupIds: string[]) =>
    api.put<{ username: string; groupIds: string[]; releasedResourceCount: number }>(`/user-groups/admin/users/${encodeURIComponent(username)}/groups`, { groupIds }),
  createUser: (body: { username: string; password: string; groupIds?: string[] }) =>
    api.post<AdminKnownUser>('/user-groups/admin/users', body),
  resetUserPassword: (username: string, password: string) =>
    api.put<{ username: string }>(`/user-groups/admin/users/${encodeURIComponent(username)}/password`, { password }),
  setUserDisabled: (username: string, disabled: boolean) =>
    api.patch<{ username: string; disabled: boolean }>(`/user-groups/admin/users/${encodeURIComponent(username)}/status`, { disabled }),
  deleteUser: (username: string) =>
    api.del<{ username: string; releasedResourceCount: number }>(`/user-groups/admin/users/${encodeURIComponent(username)}`),
  listResources: (params?: { group?: string; kind?: string }) => {
    const query = new URLSearchParams()
    if (params?.group) query.set('group', params.group)
    if (params?.kind) query.set('kind', params.kind)
    return api.get<AdminResourceItem[]>(`/user-groups/admin/resources${query.size ? `?${query.toString()}` : ''}`)
  },
  assignResources: (
    targetGroupId: string | null,
    items: { kind: AdminResourceKind; id: string }[],
    mode: 'replace' | 'add' = 'replace',
  ) =>
    api.post<{ updated: number; targetGroupId: string | null; mode?: 'replace' | 'add' }>('/user-groups/admin/assign', { targetGroupId, items, mode }),
  setAiConfigGroups: (configId: number, groupIds: string[]) =>
    api.put<{ id: number; groupIds: string[] }>(`/user-groups/admin/ai-configs/${encodeURIComponent(String(configId))}/groups`, { groupIds }),
}

export const localRuntimeAPI = {
  status: () => api.get('/local-runtime'),
  configure: (enabled: boolean) => api.put('/local-runtime', { enabled }),
  ensureComfyui: () => api.post('/local-runtime/ensure-comfyui', {}),
}

export interface ScriptVideoHomeProject {
  id: string
  title: string
  revision: number
  style: string
  stylePreset: { id: string; name: string; prompt: string; description?: string } | null
  createdAt: string
  updatedAt: string
  episodes: { id: string; number: number; title: string }[]
  characters: { id: string; name: string; imageUrl: string }[]
  scenes: { id: string; location: string; name: string; imageUrl: string }[]
  propsCount: number
  ownerGroupId?: string | null
  ownerUsername?: string | null
}

export interface GalleryProjectOption {
  id: string
  title: string
  revision: number
  updatedAt?: string
  legacy?: boolean
  ownerGroupId?: string | null
  ownerUsername?: string | null
}

export const scriptVideoProjectAPI = {
  listHome: () => api.get<ScriptVideoHomeProject[]>('/script-video/projects?view=home'),
  listSummaries: () => api.get<{ id: string; title: string; revision: number }[]>('/script-video/projects?view=summary'),
  stylePresets: () => api.get<{ id: string; name: string; prefix: string; prompt?: string; description?: string }[]>('/script-video/style-presets'),
  customStylePresets: () => api.get<{ id: string; name: string; prefix: string }[]>('/script-video/custom-style-presets'),
  create: (title: string, stylePreset?: { id: string; name: string; prefix?: string; prompt?: string; description?: string }, ownerGroupId?: string | null) =>
    api.post<{ id: string; title: string; revision: number }>('/script-video/projects', {
      title,
      ...(stylePreset ? { stylePreset } : {}),
      ...(ownerGroupId !== undefined ? { ownerGroupId } : {}),
    }),
  del: (id: string) => api.del<{ id: string }>(`/script-video/projects/${encodeURIComponent(id)}`),
}

export const galleryAssetAPI = {
  projects: () => api.get<GalleryProjectOption[]>('/asset-gallery/projects'),
  models: () => api.get<ProjectModelOption[]>('/asset-gallery/models'),
  list: (projectId: string) => api.get<GalleryAsset[]>(`/asset-gallery/${encodeURIComponent(projectId)}`),
  create: (projectId: string, data: GalleryImageRequest & { kind: GalleryAssetKind; name?: string }) =>
    req<{ id: number; name: string; taskId: number | null; error?: string }>('POST', `/asset-gallery/${encodeURIComponent(projectId)}`, data, false),
  generate: (projectId: string, kind: GalleryAssetKind, id: number | string, data: GalleryImageRequest) =>
    req<{ id: number | string; taskId: number }>('POST', `/asset-gallery/${encodeURIComponent(projectId)}/${kind}/${encodeURIComponent(String(id))}/generate`, data, false),
  delete: (projectId: string, kind: GalleryAssetKind, id: number | string) =>
    api.del(`/asset-gallery/${encodeURIComponent(projectId)}/${kind}/${encodeURIComponent(String(id))}`),
}

// 统一生成任务（图片/视频）：POST 带 type 字段，列表按 type 过滤
export const taskAPI = {
  generate: (d: any) => api.post('/tasks', d),
  recover: (id: number) => api.post(`/tasks/${id}/recover`),
  diagnostics: (id: number) => api.get(`/tasks/${id}/diagnostics`),
  get: (id: number) => api.get(`/tasks/${id}`),
  del: (id: number) => api.del(`/tasks/${id}`),
  list: (params?: { type?: 'image' | 'video'; drama_id?: number; storyboard_id?: number; character_id?: number; scene_id?: number; prop_id?: number }) => {
    const query = new URLSearchParams()
    if (params?.type) query.set('type', params.type)
    if (params?.drama_id) query.set('drama_id', String(params.drama_id))
    if (params?.storyboard_id) query.set('storyboard_id', String(params.storyboard_id))
    for (const key of ['character_id', 'scene_id', 'prop_id'] as const) if (params?.[key]) query.set(key, String(params[key]))
    return api.get(`/tasks${query.size ? `?${query.toString()}` : ''}`)
  },
}

async function uploadReq<T = any>(path: string, file: File): Promise<T> {
  const fd = new FormData()
  fd.append('file', file)
  console.log(`%c[API] %cPOST %c${path} %c${file.name}`, 'color:#888', 'color:#4fc3f7;font-weight:bold', 'color:#ccc', 'color:#888')
  const resp = await fetch(`${BASE}${path}`, { method: 'POST', headers: activeGroupHeaders(), body: fd })
  const json = await resp.json()
  if (!resp.ok || (json.code && json.code >= 400)) {
    console.log(`%c[API] %cPOST ${path} %c${resp.status}`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold')
    throw new Error(json.message || `${resp.status}`)
  }
  return json.data ?? json
}

export const uploadAPI = {
  image: (f: File) => uploadReq<{ url: string; path: string }>('/upload/image', f),
  video: (f: File) => uploadReq<{ url: string; path: string }>('/upload/video', f),
  audio: (f: File) => uploadReq<{ url: string; path: string }>('/upload/audio', f),
}
export const aiConfigAPI = {
  syncCanvasImages: () => req<{ synced: { provider: string; count: number }[]; errors: string[] }>('POST', '/ai-configs/canvas-image-models', {}, false),
  list: (t?: string) => api.get(`/ai-configs${t ? `?service_type=${t}` : ''}`),
  create: (d: any) => req('POST', '/ai-configs', d, false),
  update: (id: number, d: any) => req('PUT', `/ai-configs/${id}`, d, false),
  setDefault: (serviceType: 'text' | 'image' | 'video', selection: { configId: number; model: string }) => api.put(`/ai-configs/default/${serviceType}`, selection),
  del: (id: number) => api.del(`/ai-configs/${id}`),
  test: (d: any) => req('POST', '/ai-configs/test', d, false),
  updreamModels: (d: { api_key?: string; config_id?: number }) =>
    req<{ models: { id: string; name: string }[] }>('POST', '/ai-configs/updream/models', d, false),
  updreamProjects: (d: { api_key?: string; config_id?: number }) =>
    req<{ projects: { id: string; name: string }[] }>('POST', '/ai-configs/updream/projects', d, false),
}

export const promptAPI = {
  list: () => api.get('/prompts'),
  get: (type: string) => api.get(`/prompts/${type}`),
  update: (type: string, d: any) => api.put(`/prompts/${type}`, d),
  reset: (type: string) => api.post(`/prompts/${type}/reset`),
}

export const skillsAPI = {
  list: () => api.get(`/skills`),
  get: (id: string) => api.get(`/skills/${id}`),
  create: (data: { id: string; name: string; description?: string }) => api.post('/skills', data),
  update: (id: string, content: string) => api.put(`/skills/${id}`, { content }),
  del: (id: string) => api.del(`/skills/${id}`),
}

export const stylePresetAPI = {
  list: (all = false) => api.get(`/style-presets${all ? '?all=1' : ''}`),
  create: (d: any) => api.post('/style-presets', d),
  update: (id: number, d: any) => api.put(`/style-presets/${id}`, d),
  del: (id: number) => api.del(`/style-presets/${id}`),
}

export const storageAPI = {
  info: () => api.get('/storage'),
}
