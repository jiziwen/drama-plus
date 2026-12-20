import { Hono } from 'hono'
import { and, eq, isNull, ne } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, notFound, created, badRequest, now } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { joinProviderUrl } from '../services/adapters/url.js'
import { isMidjourneyImageConfig, midjourneyBaseUrl } from '../services/adapters/midjourney-image.js'
import { getGlobalDefaultModel, isGlobalDefaultEligible, isOfficialProvider, parseConfigTemperature, setGlobalDefaultModel, type ServiceType } from '../services/ai.js'
import { claudeMessagesBaseUrl, claudeMessagesHeaders, isClaudeModel } from '../services/claude-messages.js'
import { normalizeTextModelJson } from '../services/text-model-structured-output.js'
import { redactUrl, logTaskError, logTaskProgress, logTaskSuccess } from '../utils/task-logger.js'
import { checkComfyWorkflow, parseComfySettings, validateComfySettings } from '../services/comfyui.js'
import { recordedFetch as fetch, withApiCallContext } from '../services/api-call-log.js'
import { jimengVideoModels } from '../services/jimeng-video.js'
import { denyJimengPrivateAccess, publicJimengAccount, requireJimengPrivateAccess } from './jimeng.js'
import { disconnectJimengAccount, JimengCliError, withJimengAccount } from '../services/jimeng-cli.js'
import { checkLibTVConnection, disconnectLibTVAccount, LibTVCliError, withLibTVAccount } from '../services/libtv-cli.js'
import { libtvVideoModels } from '../services/libtv-video-models.js'
import { createVideoCliAccount, listVideoCliAccounts, removeVideoCliAccount, resolveVideoCliAccountId, VideoCliAccountError, type VideoCliAccountProvider } from '../services/video-cli-accounts.js'
import { assertVideoCliNotDisconnecting } from '../services/video-cli-tasks.js'
import { hasLoopbackAccess, hasPrivateGatewayAccess } from '../utils/private-access.js'
import { readUpdreamApiKey, readUpdreamProjectId } from '../services/updream-config.js'
import { parseUpdreamProjectId } from '../services/updream-project-settings.js'
import { isUpdreamModelList } from '../services/updream-video-job.js'
import { denyUpdreamAccess, hasUpdreamAccess, testUpdreamConfig, updreamConfigRoutes } from './updream-config.js'
import { trustedSiteLoginScope } from './site-session.js'
import {
  AccessControlError,
  canAccessResource,
  canListResource,
  canManageSharedAiConfig,
  groupExists,
  groupHasMembers,
  resolveAccessContext,
  resolveCreateOwner,
  respondAccessError,
  type AccessContext,
} from '../services/user-access.js'
import { getAiConfigGroupIds, getAiConfigGroupIdsMap, setAiConfigGroupIds } from '../services/ai-config-groups.js'
import { editCanvasImage, imagePreferences, isCanvasImageProvider, listCanvasImageModels, syncCanvasImage, unlinkCanvasImage } from '../services/canvas-image-models.js'

const app = new Hono()
const libtvPrivateAccess = (c: Parameters<typeof hasLoopbackAccess>[0]) => hasLoopbackAccess(c) || hasPrivateGatewayAccess(c)
app.route('/updream', updreamConfigRoutes)
const denyLibTVAccess = (c: Parameters<typeof hasLoopbackAccess>[0]) => c.json({ code: 403, message: '请通过私有站点设置 LibTV 官方 CLI 服务' }, 403)
const isLibTVModelList = (models: unknown) =>
  Array.isArray(models) && models.length > 0 && models.every(model => libtvVideoModels.includes(model))
const JIMENG_AGENT_BASE_URL = 'https://jimeng.jianying.com'

function parseJimengAgentCredentials(value: unknown): { accessKey: string, secretKey: string } | null {
  if (typeof value !== 'string') return null
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        typeof parsed.accessKey !== 'string' || !parsed.accessKey.trim() ||
        typeof parsed.secretKey !== 'string' || !parsed.secretKey.trim()) return null
    return { accessKey: parsed.accessKey.trim(), secretKey: parsed.secretKey.trim() }
  } catch { return null }
}

function validJimengAgentBaseUrl(value: unknown): boolean {
  return value == null || value === '' || value === JIMENG_AGENT_BASE_URL || value === `${JIMENG_AGENT_BASE_URL}/`
}

function videoCliAccountId(value: unknown) {
  if (value == null) return undefined
  if (typeof value !== 'string' || !value) throw new VideoCliAccountError('视频账号 ID 无效', 400)
  return value
}

function bindVideoCliAccount<T>(provider: VideoCliAccountProvider, requestedId: string | undefined, write: (id: string) => T): T {
  let createdId: string | undefined
  try {
    return db.transaction(() => {
      const configs = schema.aiServiceConfigs
      const rows = db.select({ accountId: configs.videoCliAccountId }).from(configs).where(and(
        eq(configs.provider, provider), eq(configs.serviceType, 'video'),
      )).all()
      let accountId = requestedId
      if (accountId) {
        resolveVideoCliAccountId(provider, accountId)
        if (rows.some(row => row.accountId === accountId)) throw new VideoCliAccountError('此账号已关联其他视频服务配置', 409)
      } else if (!rows.length && listVideoCliAccounts(provider).some(account => account.id === 'default')) {
        accountId = 'default'
      } else {
        createdId = createVideoCliAccount(provider).id
        accountId = createdId
      }
      try { assertVideoCliNotDisconnecting(provider, accountId) } catch {
        throw new VideoCliAccountError('此账号正在断开或移除，请刷新后重试', 409)
      }
      return write(accountId)
    }, { behavior: 'immediate' })
  } catch (error) {
    if (createdId) removeVideoCliAccount(provider, createdId)
    throw error
  }
}

/** 归一化 temperature 入参：null=未设置；合法值 0~2；非法抛错 */
function normalizeTemperature(v: any): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 2) throw new Error('invalid temperature')
  return n
}

function parseRequestedGroupIds(ctx: AccessContext, raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new AccessControlError('共享分组参数须为数组', 400, 'INVALID_GROUPS')
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new AccessControlError('共享分组 ID 无效', 400, 'INVALID_GROUPS')
    const clean = item.trim()
    if (clean && !ids.includes(clean)) ids.push(clean)
  }
  for (const groupId of ids) {
    if (!groupExists(groupId)) {
      throw new AccessControlError('所选分组不存在', 400, 'GROUP_NOT_FOUND')
    }
    if (!ctx.isAdmin && ctx.enforce && !ctx.groupIds.has(groupId)) {
      throw new AccessControlError('你不在所选分组中，无法分享到该分组', 403, 'GROUP_FORBIDDEN')
    }
    if (ctx.isAdmin && !groupHasMembers(groupId)) {
      throw new AccessControlError('所选分组当前暂无成员，请先添加成员后再共享 AI 服务', 400, 'GROUP_EMPTY')
    }
  }
  return ids
}

/** 将常用设置透出为顶层字段，便于前端直接读写 */
function withParsedFields(r: any, ctx?: AccessContext, ownerGroupIds?: string[]) {
  const groupIds = ownerGroupIds ?? (r?.id != null ? getAiConfigGroupIds(r.id, r.ownerGroupId) : (r?.ownerGroupId ? [r.ownerGroupId] : []))
  const result: Record<string, any> = {
    ...toSnakeCase(r),
    owner_group_id: groupIds[0] ?? null,
    owner_group_ids: groupIds,
    can_manage: ctx ? canManageSharedAiConfig(ctx, { ownerUsername: r.ownerUsername, ownerGroupId: r.ownerGroupId, ownerGroupIds: groupIds }) : true,
    model: r.model ? JSON.parse(r.model) : [],
    temperature: parseConfigTemperature(r.settings),
    comfyui: parseComfySettings(r.settings) || null,
  }
  if (isCanvasImageProvider(r.provider)) {
    const prefs = imagePreferences(r.settings)
    result.image_model_labels = result.can_manage ? prefs.imageModelLabels
      : Object.fromEntries(result.model.map((id: string) => [id, prefs.imageModelLabels[id]]))
    result.image_source_active = prefs.imageSourceActive !== false
    delete result.settings
  }
  if (String(r.provider).toLowerCase() === 'jimeng-agent') {
    const credentials = parseJimengAgentCredentials(r.apiKey)
    delete result.api_key
    result.access_key = credentials?.accessKey || ''
    result.has_secret_key = !!credentials?.secretKey
  }
  if (String(r.provider).toLowerCase() === 'updream') {
    result.api_key = ''
    result.has_api_key = !!r.apiKey
    result.updream_project_id = parseUpdreamProjectId(r.settings) ?? null
  }
  return result
}

function bearerHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

function geminiHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) {
    headers['x-goog-api-key'] = apiKey
  }
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

function claudeProbeAnswer(text: string): string {
  try {
    const message = JSON.parse(text) as { type?: string; stop_reason?: string; content?: unknown } | null
    if (message?.type !== 'message' || message.stop_reason === 'refusal' || !Array.isArray(message.content)) return ''
    const content = message.content.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('')
    const payload = JSON.parse(normalizeTextModelJson(content))
    return typeof payload?.answer === 'string' && Object.keys(payload).length === 1 ? payload.answer.trim() : ''
  } catch {
    return ''
  }
}

function buildProbe(serviceType: string, provider: string, baseUrl: string, model?: string, apiKey?: string) {
  const p = provider.toLowerCase()
  const m = model || ''

  if (serviceType === 'text' && typeof model === 'string' && isClaudeModel(model)) {
    const messagesBase = claudeMessagesBaseUrl(baseUrl)
    return {
      kind: 'claude' as const,
      method: 'POST',
      url: joinProviderUrl(messagesBase, '/v1', '/messages'),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...claudeMessagesHeaders(messagesBase, apiKey) },
      body: {
        model,
        messages: [{ role: 'user', content: 'Return only {"answer":"OK"}.' }],
        max_tokens: 128,
        stream: false,
        output_config: { format: {
          type: 'json_schema',
          schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false },
        } },
      },
    }
  }

  if (p === 'gemini') {
    // 探针统一走 generateContent:文本运行时(AI SDK)走的就是它,官方与中转站都支持;
    // interactions 端点很多中转站未配置,探它会误报 500。
    // 用最小合法请求体而非空体——空体在部分中转站会触发上游认证失败的误报
    const modelName = m || 'gemini-3.1-pro-preview'
    const url = new URL(joinProviderUrl(baseUrl, '/v1beta', `/models/${modelName}:generateContent`))
    if (apiKey) url.searchParams.set('key', apiKey)
    return {
      method: 'POST',
      url: url.toString(),
      headers: geminiHeaders(apiKey, true),
      body: {
        contents: [{ parts: [{ text: 'hi' }] }],
        ...(serviceType === 'text' && { generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT', properties: { answer: { type: 'STRING' } }, required: ['answer'],
          },
        } }),
      },
    }
  }

  if (serviceType === 'image' && isMidjourneyImageConfig({ provider: p, baseUrl, model: m })) {
    return {
      method: 'GET',
      url: joinProviderUrl(midjourneyBaseUrl(baseUrl), '/v1', '/models'),
      headers: bearerHeaders(apiKey),
      body: undefined,
    }
  }

  if (p === '302ai') {
    const url = new URL(joinProviderUrl(baseUrl, '/v1', '/models'))
    if (serviceType === 'text') url.searchParams.set('llm', '1')
    url.searchParams.set('include_custom_models', '1')
    return { method: 'GET', url: url.toString(), headers: bearerHeaders(apiKey), body: undefined }
  }

  if (p === 'openai' || p === 'aicost') {
    return {
      method: 'GET',
      url: joinProviderUrl(baseUrl, '/v1', '/models'),
      headers: bearerHeaders(apiKey),
      body: undefined,
    }
  }

  if (p === 'volcengine') {
    if (serviceType === 'video') {
      // 只读验证路径和 API Key，不提交生成任务，也不消耗生成额度。
      const url = new URL(joinProviderUrl(baseUrl, '/api/v3', '/contents/generations/tasks'))
      url.searchParams.set('page_size', '1')
      return {
        method: 'GET',
        url: url.toString(),
        headers: bearerHeaders(apiKey),
        body: undefined,
      }
    }
    const path = serviceType === 'video'
      ? '/contents/generations/tasks'
      : serviceType === 'text'
        ? '/chat/completions'
        : '/images/generations'
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/api/v3', path),
      headers: bearerHeaders(apiKey, true),
      body: {},
    }
  }

  if (p === 'minimax') {
    // MiniMax 仅提供视频服务，空请求体探测鉴权/端点连通性
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/v2', '/video_generation'),
      headers: bearerHeaders(apiKey, true),
      body: {},
    }
  }

  if (p === 'aliyun') {
    // Wan 3.0 仅支持异步提交；空请求体不会创建计费任务，仅用于验证地域端点与鉴权是否可达。
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/api/v1', '/services/aigc/video-generation/video-synthesis'),
      headers: {
        ...bearerHeaders(apiKey, true),
        'X-DashScope-Async': 'enable',
      },
      body: {},
    }
  }

  return {
    method: 'GET',
    url: joinProviderUrl(baseUrl, '', m ? `/${m}` : '/'),
    headers: bearerHeaders(apiKey),
    body: undefined,
  }
}

app.post('/canvas-image-models', async c => {
  if (!libtvPrivateAccess(c) || c.req.header('Sec-Fetch-Site') === 'cross-site') return denyJimengPrivateAccess(c)
  const ctx = resolveAccessContext(c)
  const configs = schema.aiServiceConfigs
  function allowed(row: typeof configs.$inferSelect) {
    const owner = { ...row, ownerGroupIds: getAiConfigGroupIds(row.id, row.ownerGroupId) }
    return row.serviceType === 'video' && row.isActive && canListResource(ctx, owner) && canManageSharedAiConfig(ctx, owner)
  }
  const synced: { provider: string; count: number }[] = []
  const errors: string[] = []
  for (const source of db.select().from(configs).where(eq(configs.serviceType, 'video')).all()) {
    const { provider, videoCliAccountId } = source
    if ((provider !== 'jimeng' && provider !== 'libtv') || !videoCliAccountId || !allowed(source)) continue
    try {
      const models = await listCanvasImageModels(provider, videoCliAccountId)
      db.transaction(() => {
        const current = db.select().from(configs).where(eq(configs.id, source.id)).get()
        if (!current || current.provider !== provider || current.videoCliAccountId !== videoCliAccountId || !allowed(current))
          throw new Error('账号已变更')
        syncCanvasImage(current, models)
      })
      synced.push({ provider, count: models.length })
    } catch {
      errors.push((source.name || provider) + ' 同步失败，请检查视频服务账号和网络。已保留原目录。')
    }
  }
  if (!synced.length && !errors.length) return badRequest(c, '请先在视频服务中登录并启用即梦或 LibTV 账号')
  return success(c, { synced, errors })
})

// GET /ai-configs?service_type=text
app.get('/', async (c) => {
  const ctx = resolveAccessContext(c)
  const serviceType = c.req.query('service_type')
  const groupMap = getAiConfigGroupIdsMap()
  let rows = (await db.select().from(schema.aiServiceConfigs))
    .map(row => ({ row, groupIds: groupMap.get(row.id) ?? (row.ownerGroupId ? [row.ownerGroupId] : []) }))
    .filter(({ row, groupIds }) => canListResource(ctx, { ...row, ownerGroupIds: groupIds }))
  if (serviceType) rows = rows.filter(({ row }) => row.serviceType === serviceType)

  const defaults = Object.fromEntries((['text', 'image', 'video'] as const).map(type => [type, getGlobalDefaultModel(type, ctx)]))
  const parsed = rows.map(({ row, groupIds }) => {
    const type = row.serviceType as ServiceType
    const selected = defaults[type]
    return { ...withParsedFields(row, ctx, groupIds),
      global_default_eligible: ['text', 'image', 'video'].includes(type) && isGlobalDefaultEligible(row, type),
      global_default_model: selected?.configId === row.id ? selected.model : null }
  })
  return success(c, parsed)
})

// PUT /ai-configs/default/:serviceType — set the exact global model independently of service priority.
app.put('/default/:serviceType', async c => {
  const ctx = resolveAccessContext(c)
  const type = c.req.param('serviceType') as ServiceType
  if (!['text', 'image', 'video'].includes(type)) return badRequest(c, '模型服务类型无效')
  const body = await c.req.json().catch(() => null)
  if (!body || !Number.isSafeInteger(body.configId) || body.configId <= 0 ||
      typeof body.model !== 'string' || !body.model.trim() || body.model.length > 500) {
    return badRequest(c, '需要有效的配置 ID 和模型名称')
  }
  try {
    return success(c, setGlobalDefaultModel(type, { configId: body.configId, model: body.model }, ctx))
  } catch (error) {
    if (error instanceof AccessControlError) return respondAccessError(c, error)!
    return badRequest(c, error instanceof Error ? error.message : '无法设置全局默认模型')
  }
})

// POST /ai-configs
app.post('/', async (c) => {
  const ctx = resolveAccessContext(c)
  const body = await c.req.json()
  if (isCanvasImageProvider(String(body.provider).trim().toLowerCase())) return badRequest(c, '请通过同步图片模型关联画布账号')
  let owner: { ownerUsername: string | null; ownerGroupId: string | null }
  let ownerGroupIds: string[] = []
  try {
    const hasExplicitGroupIds = body && typeof body === 'object' && ('owner_group_ids' in body || 'ownerGroupIds' in body)
    if (hasExplicitGroupIds) {
      ownerGroupIds = parseRequestedGroupIds(ctx, body.owner_group_ids ?? body.ownerGroupIds)
      owner = { ownerUsername: ctx.username || null, ownerGroupId: ownerGroupIds[0] ?? null }
    } else {
      owner = resolveCreateOwner(ctx, body?.ownerGroupId ?? body?.owner_group_id)
      ownerGroupIds = owner.ownerGroupId ? [owner.ownerGroupId] : []
    }
  } catch (error) {
    const handled = respondAccessError(c, error)
    if (handled) return handled
    throw error
  }
  const ts = now()

  // 验证必填字段
  if (!body.service_type || !body.provider) {
    return badRequest(c, '需要 service_type 与 provider')
  }
  if (!isOfficialProvider(body.service_type, body.provider)) {
    return badRequest(c, '不支持的 service_type/provider')
  }
  const jimeng = String(body.provider).toLowerCase() === 'jimeng'
  const jimengAgent = String(body.provider).toLowerCase() === 'jimeng-agent'
  const libtv = String(body.provider).toLowerCase() === 'libtv'
  const updream = String(body.provider).toLowerCase() === 'updream'
  let updreamKey: string | undefined
  let updreamProjectId: string | undefined
  if (updream) {
    if (!hasUpdreamAccess(c)) return denyUpdreamAccess(c)
    if (!isUpdreamModelList(body.model ?? [])) return badRequest(c, '请填写有效的 Updream 模型 ID')
    try {
      updreamKey = readUpdreamApiKey(ctx, body.api_key)
      updreamProjectId = readUpdreamProjectId(body.updream_project_id)
    } catch (error) {
      const handled = respondAccessError(c, error)
      if (handled) return handled
      throw error
    }
  }
  const agentCredentials = jimengAgent ? parseJimengAgentCredentials(body.api_key) : null
  if (jimengAgent && (!agentCredentials || !validJimengAgentBaseUrl(body.base_url))) {
    return badRequest(c, '即梦 API 需要有效的 Access Key、Secret Key 和官方地址')
  }
  if (jimeng) {
    try { requireJimengPrivateAccess(c) } catch { return denyJimengPrivateAccess(c) }
    if (!isJimengModelList(body.model)) return badRequest(c, '请选择已支持的即梦 Seedance 模型')
  }
  if (libtv) {
    if (!libtvPrivateAccess(c)) return denyLibTVAccess(c)
    if (!isLibTVModelList(body.model)) return badRequest(c, '请选择 LibTV 支持的 Seedance 模型')
  }

  let temperature: number | null = null
  let comfyui
  try {
    if (body.comfyui != null) comfyui = validateComfySettings(body.comfyui)
  } catch (error: any) { return badRequest(c, error.message) }
  if ('temperature' in body) {
    try {
      temperature = normalizeTemperature(body.temperature)
    } catch {
      return badRequest(c, 'temperature 须为 0 到 2 之间的数字')
    }
  }
  const settings = {
    ...(temperature !== null && { temperature }),
    ...(comfyui && { comfyui }),
    ...(updreamProjectId && { updreamProjectId }),
  }

  const rowValues = {
    serviceType: body.service_type,
    provider: jimeng ? 'jimeng' : jimengAgent ? 'jimeng-agent' : libtv ? 'libtv' : updream ? 'updream' : body.provider,
    name: body.name || `${body.provider}-${body.service_type}`,
    ownerUsername: owner.ownerUsername,
    ownerGroupId: owner.ownerGroupId,
    baseUrl: jimengAgent ? JIMENG_AGENT_BASE_URL : jimeng || libtv || updream ? '' : body.base_url || '',
    apiKey: jimengAgent ? JSON.stringify(agentCredentials) : updream ? updreamKey || '' : jimeng || libtv ? '' : body.api_key || '',
    model: JSON.stringify(body.model || []),
    priority: body.priority || 0,
    isActive: true,
    settings: Object.keys(settings).length ? JSON.stringify(settings) : null,
    createdAt: ts,
    updatedAt: ts,
  }
  const insert = (accountId?: string) => db.insert(schema.aiServiceConfigs)
    .values({ ...rowValues, videoCliAccountId: accountId }).returning().get()
  try {
    const accountId = videoCliAccountId(body.video_cli_account_id)
    const provider = jimeng ? 'jimeng' : libtv ? 'libtv' : undefined
    if (accountId && !provider) return badRequest(c, '此视频服务不支持关联官方账号')
    const row = provider ? bindVideoCliAccount(provider, accountId, insert) : insert()
    const savedGroupIds = setAiConfigGroupIds(row.id, ownerGroupIds)
    return created(c, withParsedFields(row, ctx, savedGroupIds))
  } catch (error) {
    if (!(error instanceof VideoCliAccountError)) throw error
    return c.json({ code: error.status, message: error.message }, error.status)
  }
})

// POST /ai-configs/test
app.post('/test', async (c) => {
  const body = await c.req.json()
  if (isCanvasImageProvider(String(body.provider).trim().toLowerCase())) return badRequest(c, '请通过同步图片模型检查账号')
  if (body.service_type === 'video' && String(body.provider).toLowerCase() === 'updream') {
    return testUpdreamConfig(c, body)
  }
  if (String(body.provider).toLowerCase() === 'jimeng-agent') {
    return badRequest(c, '即梦 API 暂不支持连接测试')
  }
  if (body.service_type === 'video' && String(body.provider).toLowerCase() === 'libtv') {
    if (!libtvPrivateAccess(c)) return denyLibTVAccess(c)
    const result = { method: 'CLI', url: '', response_preview: '' }
    try {
      const accountId = videoCliAccountId(body.video_cli_account_id)
      await (accountId ? withLibTVAccount(accountId, checkLibTVConnection) : checkLibTVConnection())
      return success(c, { ...result, ok: true, reachable: true, message: 'LibTV 官方 CLI 已登录，画布可访问' })
    } catch (error) {
      return success(c, { ...result, ok: false, reachable: false,
        message: error instanceof LibTVCliError || error instanceof VideoCliAccountError ? error.message : 'LibTV 官方 CLI 连接检查失败' })
    }
  }
  if (body.service_type === 'video' && String(body.provider).toLowerCase() === 'jimeng') {
    try { requireJimengPrivateAccess(c) } catch { return denyJimengPrivateAccess(c) }
    try {
      const account = await withJimengAccount(videoCliAccountId(body.video_cli_account_id), publicJimengAccount)
      return success(c, { ok: account.authenticated, reachable: account.available, method: 'CLI', url: '',
        message: account.authenticated ? '已连接即梦账号' : account.message || '请先授权即梦账号', response_preview: '' })
    } catch (error) {
      if (!(error instanceof VideoCliAccountError)) throw error
      return success(c, { ok: false, reachable: false, method: 'CLI', url: '', message: error.message, response_preview: '' })
    }
  }
  if (!body.service_type || !body.provider || !body.base_url) {
    return badRequest(c, '需要 service_type、provider 与 base_url')
  }
  if (!isOfficialProvider(body.service_type, body.provider)) {
    return badRequest(c, '不支持的 service_type/provider')
  }

  const model = Array.isArray(body.model) ? body.model[0] : body.model
  if (body.provider === 'comfyui') {
    try {
      const comfyui = body.comfyui ? validateComfySettings(body.comfyui) : undefined
      const message = await checkComfyWorkflow({ baseUrl: body.base_url, apiKey: body.api_key || '', model, comfyui }, body.service_type)
      return success(c, { ok: true, reachable: true, status: 200, method: 'GET', url: `${body.base_url}/object_info`, message, response_preview: '' })
    } catch (error: any) {
      return success(c, { ok: false, reachable: false, method: 'GET', url: body.base_url, message: error.message, response_preview: '' })
    }
  }
  if (body.service_type === 'text' && isClaudeModel(model) && !URL.canParse(body.base_url)) {
    return success(c, { ok: false, reachable: false, method: 'POST', url: '',
      message: 'Base URL 无效，请填写完整的 Claude 接口地址', response_preview: '' })
  }
  const probe = buildProbe(body.service_type, body.provider, body.base_url, model, body.api_key)
  const probeUrl = redactUrl(probe.url)

  logTaskProgress('AIConfig', 'probe-start', {
    serviceType: body.service_type,
    provider: body.provider,
    method: probe.method,
    url: probeUrl,
  })

  try {
    const resp = await withApiCallContext({ provider: body.provider.toLowerCase(), category: body.service_type, model }, () =>
      fetch(probe.url, {
        method: probe.method,
        headers: probe.headers,
        body: probe.body ? JSON.stringify(probe.body) : undefined,
      }),
    )
    const text = await resp.text()
    const reachable = [200, 204, 400, 401, 403].includes(resp.status)
    const isVideoListProbe = ['volcengine', 'aicost'].includes(body.provider.toLowerCase()) && body.service_type === 'video'
    const isMidjourneyProbe = body.service_type === 'image'
      && isMidjourneyImageConfig({ provider: body.provider, baseUrl: body.base_url, model })
    const is302Probe = body.provider.toLowerCase() === '302ai'
    const isClaudeProbe = probe.kind === 'claude'
    const claudeAnswer = isClaudeProbe && resp.ok ? claudeProbeAnswer(text) : ''
    const ok = resp.ok && (!isClaudeProbe || !!claudeAnswer)
    const successMessage = isClaudeProbe ? '连接与 API Key 验证通过，Claude 已返回可用正文'
      : is302Probe ? '连接与 API Key 验证通过（只读查询；模型生成权限尚未验证）'
      : isMidjourneyProbe ? '连接与 API Key 验证通过（只读查询，未提交绘图）'
      : isVideoListProbe ? '连接与 API Key 验证通过（只读查询，未生成视频；模型生成权限尚未验证）'
        : '端点可访问，认证与路径基本正常'
    const payload = {
      ok,
      reachable,
      status: resp.status,
      status_text: resp.statusText,
      method: probe.method,
      url: probeUrl,
      message: ok
        ? successMessage
        : isClaudeProbe && resp.ok
          ? 'Claude 接口可访问，但未返回符合格式的有效正文'
          : resp.status === 401
            ? '认证失败，请检查 API Key；Agent Plan 需使用专属 API Key'
            : resp.status === 403
              ? '访问被拒绝，请检查 API Key 权限和套餐权限'
              : resp.status === 400
                ? '请求被拒绝，请查看接口返回的具体错误'
                : '测试未通过，请检查 Base URL、代理、额度或接口返回的错误',
      // 查询结果可能包含历史任务和媒体地址，连接成功时无需展示。
      response_preview: isClaudeProbe && resp.ok ? claudeAnswer.slice(0, 240)
        : resp.ok && (isVideoListProbe || isMidjourneyProbe || is302Probe) ? '' : text.slice(0, 240),
    }
    if (ok) {
      logTaskSuccess('AIConfig', 'probe-done', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    } else {
      logTaskError('AIConfig', 'probe-unexpected', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    }
    return success(c, payload)
  } catch (error: any) {
    logTaskError('AIConfig', 'probe-failed', {
      provider: body.provider,
      url: probeUrl,
      error: error.message,
    })
    return success(c, {
      ok: false,
      reachable: false,
      method: probe.method,
      url: probeUrl,
      message: error.message || '请求失败',
      response_preview: '',
    })
  }
})

// GET /ai-configs/:id
app.get('/:id', async (c) => {
  const ctx = resolveAccessContext(c)
  const id = Number(c.req.param('id'))
  const [row] = await db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id))
  if (!row) return notFound(c)
  const groupIds = getAiConfigGroupIds(row.id, row.ownerGroupId)
  if (!canAccessResource(ctx, { ...row, ownerGroupIds: groupIds })) return notFound(c)
  return success(c, withParsedFields(row, ctx, groupIds))
})

// PUT /ai-configs/:id
app.put('/:id', async (c) => {
  const ctx = resolveAccessContext(c)
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const existing = db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, id)).get()
  if (!existing) return notFound(c)
  if (isCanvasImageProvider(String(body.provider).trim().toLowerCase()))
    return badRequest(c, '图片模型关联原账号，请通过视频服务管理')
  const existingGroupIds = getAiConfigGroupIds(existing.id, existing.ownerGroupId)
  const existingOwner = { ownerUsername: existing.ownerUsername, ownerGroupId: existing.ownerGroupId, ownerGroupIds: existingGroupIds }
  if (!canAccessResource(ctx, existingOwner)) return notFound(c)
  if (!canManageSharedAiConfig(ctx, existingOwner)) {
    return c.json({ code: 403, message: '该 AI 服务配置已跨分组共享，仅管理员可修改' }, 403)
  }
  if (isCanvasImageProvider(existing.provider)) {
    if (!libtvPrivateAccess(c) || c.req.header('Sec-Fetch-Site') === 'cross-site') return denyJimengPrivateAccess(c)
    try {
      const row = db.transaction(() => editCanvasImage(existing, body))
      return success(c, withParsedFields(row, ctx))
    } catch (error) {
      return badRequest(c, error instanceof Error ? error.message : '生图配置保存失败')
    }
  }
  const hasGroupIdsUpdate = body && typeof body === 'object' && ('owner_group_ids' in body || 'ownerGroupIds' in body)
  let nextGroupIds: string[] | undefined
  if (hasGroupIdsUpdate) {
    try {
      nextGroupIds = parseRequestedGroupIds(ctx, body.owner_group_ids ?? body.ownerGroupIds)
    } catch (error) {
      const handled = respondAccessError(c, error)
      if (handled) return handled
      throw error
    }
  }

  const serviceType = 'service_type' in body ? body.service_type : existing.serviceType
  const provider = 'provider' in body ? body.provider : existing.provider
  if (!isOfficialProvider(serviceType, provider)) {
    return badRequest(c, '不支持的 service_type/provider')
  }

  const updates: Record<string, any> = { updatedAt: now() }

  if ('service_type' in body) updates.serviceType = body.service_type
  if ('provider' in body) updates.provider = body.provider
  if ('name' in body) updates.name = body.name
  if ('base_url' in body) updates.baseUrl = body.base_url
  if ('api_key' in body) updates.apiKey = body.api_key
  if ('model' in body) updates.model = JSON.stringify(body.model)
  const jimeng = String(provider).toLowerCase() === 'jimeng'
  const jimengAgent = String(provider).toLowerCase() === 'jimeng-agent'
  if (jimengAgent) {
    if (!validJimengAgentBaseUrl(body.base_url)) return badRequest(c, '即梦 API 仅支持官方地址')
    const credentialsInput = body.api_key == null || body.api_key === ''
      ? (String(existing.provider).toLowerCase() === 'jimeng-agent' ? existing.apiKey : '')
      : body.api_key
    const credentials = parseJimengAgentCredentials(credentialsInput)
    if (!credentials) return badRequest(c, '即梦 API 需要有效的 Access Key 和 Secret Key')
    updates.provider = 'jimeng-agent'
    updates.baseUrl = JIMENG_AGENT_BASE_URL
    updates.apiKey = JSON.stringify(credentials)
  } else if (String(existing.provider).toLowerCase() === 'jimeng-agent' && (!('api_key' in body) || !body.api_key)) {
    // Never carry the structured AK/SK into an unrelated provider configuration.
    updates.apiKey = ''
  }
  if (jimeng || existing.provider === 'jimeng') {
    try { requireJimengPrivateAccess(c) } catch { return denyJimengPrivateAccess(c) }
  }
  if (jimeng) {
    const models = 'model' in body ? body.model : JSON.parse(existing.model || '[]')
    if (!isJimengModelList(models)) return badRequest(c, '请选择已支持的即梦 Seedance 模型')
    updates.provider = 'jimeng'
    updates.baseUrl = ''
    updates.apiKey = ''
  }
  const libtv = String(provider).toLowerCase() === 'libtv'
  const updream = String(provider).toLowerCase() === 'updream'
  const updateUpdreamProject = updream ? 'updream_project_id' in body : existing.provider === 'updream'
  let updreamProjectId: string | undefined
  if ((updream || existing.provider === 'updream') && !hasUpdreamAccess(c)) return denyUpdreamAccess(c)
  if (updream) {
    const models = 'model' in body ? body.model : JSON.parse(existing.model || '[]')
    if (!isUpdreamModelList(models)) return badRequest(c, '请填写有效的 Updream 模型 ID')
    try {
      const key = readUpdreamApiKey(ctx, body.api_key, existing.provider === 'updream' ? existing.apiKey : undefined) ?? ''
      if (updateUpdreamProject) updreamProjectId = readUpdreamProjectId(body.updream_project_id)
      Object.assign(updates, { provider: 'updream', baseUrl: '', apiKey: key })
    } catch (error) {
      const handled = respondAccessError(c, error)
      if (handled) return handled
      throw error
    }
  } else if (existing.provider === 'updream' && !body.api_key) {
    updates.apiKey = ''
  }
  if ((libtv || existing.provider === 'libtv') && !libtvPrivateAccess(c)) return denyLibTVAccess(c)
  if (libtv) {
    const models = 'model' in body ? body.model : JSON.parse(existing.model || '[]')
    if (!isLibTVModelList(models)) return badRequest(c, '请选择 LibTV 支持的 Seedance 模型')
    updates.provider = 'libtv'
    updates.baseUrl = ''
    updates.apiKey = ''
  }
  if ('priority' in body) updates.priority = body.priority
  if ('is_active' in body) updates.isActive = body.is_active
  if ('temperature' in body || 'comfyui' in body || updateUpdreamProject) {
    let settings: Record<string, unknown> = {}
    try {
      const saved = JSON.parse(existing.settings || '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) settings = saved
    } catch { /* unreadable settings can be replaced */ }
    if ('temperature' in body) {
      try {
        const temperature = normalizeTemperature(body.temperature)
        if (temperature === null) delete settings.temperature
        else settings.temperature = temperature
      } catch { return badRequest(c, 'temperature 须为 0 到 2 之间的数字') }
    }
    if ('comfyui' in body) {
      try {
        if (body.comfyui == null) delete settings.comfyui
        else settings.comfyui = validateComfySettings(body.comfyui)
      } catch (error: any) { return badRequest(c, error.message) }
    }
    if (updateUpdreamProject) {
      if (updreamProjectId) settings.updreamProjectId = updreamProjectId
      else delete settings.updreamProjectId
    }
    updates.settings = Object.keys(settings).length ? JSON.stringify(settings) : null
  }

  try {
    const accountId = videoCliAccountId(body.video_cli_account_id)
    const cliProvider = jimeng ? 'jimeng' : libtv ? 'libtv' : undefined
    if (!cliProvider && accountId) return badRequest(c, '此视频服务不支持关联官方账号')
    const write = (currentAccountId: string | null) => {
      const row = db.update(schema.aiServiceConfigs).set({ ...updates, videoCliAccountId: currentAccountId })
        .where(eq(schema.aiServiceConfigs.id, id)).returning().get()
      if (!row) throw new VideoCliAccountError('视频服务配置不存在', 404)
      return row
    }
    if (!cliProvider) {
      const row = write(null)
      unlinkCanvasImage(existing)
      const finalGroupIds = nextGroupIds !== undefined ? setAiConfigGroupIds(id, nextGroupIds) : existingGroupIds
      return success(c, withParsedFields(row, ctx, finalGroupIds))
    }
    const retained = cliProvider === existing.provider ? existing.videoCliAccountId : null
    if (retained && accountId && accountId !== retained) return badRequest(c, '请在独立的视频服务配置中添加其他账号')
    const row = retained ? write(retained) : bindVideoCliAccount(cliProvider, accountId, write)
    const finalGroupIds = nextGroupIds !== undefined ? setAiConfigGroupIds(id, nextGroupIds) : existingGroupIds
    if (!retained) unlinkCanvasImage(existing)
    syncCanvasImage(row)
    return success(c, withParsedFields(row, ctx, finalGroupIds))
  } catch (error) {
    if (!(error instanceof VideoCliAccountError)) throw error
    return c.json({ code: error.status, message: error.message }, error.status)
  }
})

function isJimengModelList(models: unknown) {
  return Array.isArray(models) && models.length > 0 && models.every(model => jimengVideoModels.includes(model))
}

// DELETE /ai-configs/:id
app.delete('/:id', async (c) => {
  const ctx = resolveAccessContext(c)
  const id = Number(c.req.param('id'))
  const configs = schema.aiServiceConfigs
  const existing = db.select().from(configs).where(eq(configs.id, id)).get()
  if (!existing) return success(c)
  const existingGroupIds = getAiConfigGroupIds(id, existing.ownerGroupId)
  const existingOwner = { ownerUsername: existing.ownerUsername, ownerGroupId: existing.ownerGroupId, ownerGroupIds: existingGroupIds }
  if (!canAccessResource(ctx, existingOwner)) return notFound(c)
  if (!canManageSharedAiConfig(ctx, existingOwner)) {
    return c.json({ code: 403, message: '该 AI 服务配置已跨分组共享，仅管理员可删除' }, 403)
  }
  const { provider, serviceType } = existing
  if (provider === 'jimeng') {
    try { requireJimengPrivateAccess(c) } catch { return denyJimengPrivateAccess(c) }
  }
  if (provider === 'libtv' && !hasLoopbackAccess(c) && !trustedSiteLoginScope(c)) return denyLibTVAccess(c)
  if (provider === 'updream' && !hasUpdreamAccess(c)) return denyUpdreamAccess(c)
  if (!existing.videoCliAccountId && serviceType === 'video' && (provider === 'jimeng' || provider === 'libtv')) {
    const other = db.select({ id: configs.id }).from(configs).where(and(
      eq(configs.provider, provider), eq(configs.serviceType, serviceType), ne(configs.id, id),
    )).get()
    if (!other) {
      const fetchSite = c.req.header('Sec-Fetch-Site')
      if (fetchSite && fetchSite !== 'same-origin') return c.json({ code: 403, message: '请在站内删除视频服务' }, 403)
      try {
        await (provider === 'libtv' ? disconnectLibTVAccount() : disconnectJimengAccount())
      } catch (error) {
        if (!(error instanceof JimengCliError || error instanceof LibTVCliError)) throw error
        const status = error.reason === 'account_busy' ? 409 : 502
        return c.json({ code: status, message: error.message }, status)
      }
    }
  }
  unlinkCanvasImage(existing)
  db.delete(schema.aiServiceConfigGroups).where(eq(schema.aiServiceConfigGroups.configId, id)).run()
  db.delete(configs).where(and(eq(configs.id, id), eq(configs.serviceType, serviceType),
    provider === null ? isNull(configs.provider) : eq(configs.provider, provider),
  )).run()
  return success(c)
})

// GET /ai-providers
export const aiProviders = new Hono()
aiProviders.get('/', async (c) => {
  const rows = await db.select().from(schema.aiServiceProviders)
  const parsed = rows.map(r => ({
    ...toSnakeCase(r),
    preset_models: r.presetModels ? JSON.parse(r.presetModels) : [],
  }))
  return success(c, parsed)
})

export default app
