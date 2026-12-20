import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, max } from 'drizzle-orm'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { db, schema } from '../db/index.js'
import { checkFfmpegSuite } from '../utils/ffmpeg.js'
import { created, success } from '../utils/response.js'
import { assertVoiceCapacity, cancelVoiceGenerationTask, generateVideo, voiceChannelCapacity } from '../services/generation.js'
import { getJimengAccount, getJimengVideoModels, withJimengAccount } from '../services/jimeng-cli.js'
import { JIMENG_SEEDANCE_20_MINI_MODEL } from '../services/jimeng-video-models.js'
import { getLibTVAccount, libtvHasSeedance20Mini, withLibTVAccount } from '../services/libtv-cli.js'
import { LIBTV_SEEDANCE_20_MINI_MODEL } from '../services/libtv-video-models.js'
import { scriptVideoVoiceMembers, type ScriptVideoVoiceProfile } from '../services/script-video-project-voices.js'
import { ScriptVideoStoreError, type ScriptVideoStore } from '../services/script-video-store.js'
import { ScriptVideoVoiceWork } from '../services/script-video-voice-work.js'
import { generateScriptVideoVoiceDescription } from '../services/script-video-voice-description.js'
import { isScriptVideoVoiceAssetKind, scriptVideoVoiceAgeStageSchema } from '../services/script-video-voice-profile.js'
import { generatedVoiceAudio, generatedVoiceVideoUrl, isScriptVideoVoiceModel, scriptVideoVoiceParam, scriptVideoVoicePrompt, scriptVideoVoiceRequest } from '../services/script-video-voice-generation.js'
import { safeTaskError } from '../services/video-download.js'
import { filterAccessibleVideoCliAccounts } from '../services/video-cli-account-access.js'
import { voiceChannelsForProvider } from '../services/script-video-voice-channels.js'
import { listVideoCliAccounts, resolveVideoCliAccountId } from '../services/video-cli-accounts.js'
import { hasLoopbackAccess, hasPrivateGatewayAccess } from '../utils/private-access.js'
import { resolveAccessContext } from '../services/user-access.js'
import { canAccessAiConfigRow, canListAiConfigRow } from '../services/ai.js'
import { getAiConfigGroupIdsMap } from '../services/ai-config-groups.js'

const voiceDuration = 5
const voiceResolution = '720p'
const voiceDescriptionSchema = z.object({
  batchToken: z.uuid().optional(),
  episodeId: z.string().trim().min(1).max(100).optional(),
  force: z.boolean().optional(),
})
const voiceGenerationSchema = z.object({
  configId: z.number().int().positive(),
  model: z.enum([JIMENG_SEEDANCE_20_MINI_MODEL, LIBTV_SEEDANCE_20_MINI_MODEL]),
  description: z.string().trim().min(1).max(500),
  dialogue: z.string().trim().max(80).optional(),
  accountId: z.string().trim().min(1).max(80).optional(),
  batchMissingOnly: z.boolean().optional(),
  batchToken: z.uuid().optional(),
  expectedAudio: z.string().nullable().optional(),
  confirmVoiceConflict: z.boolean().optional(),
})
const voiceAgeSchema = z.object({ ageStage: scriptVideoVoiceAgeStageSchema.exclude(['unknown']) })

const configs = schema.aiServiceConfigs
const enabledVideoCli = and(eq(configs.serviceType, 'video'), eq(configs.isActive, true), inArray(configs.provider, ['jimeng', 'libtv']))
const configFields = {
  id: configs.id,
  provider: configs.provider,
  name: configs.name,
  accountId: configs.videoCliAccountId,
  ownerUsername: configs.ownerUsername,
  ownerGroupId: configs.ownerGroupId,
}
type VoiceConfig = Pick<typeof configs.$inferSelect, 'id' | 'provider' | 'name' | 'ownerUsername' | 'ownerGroupId'> & { accountId: string | null }

function requireVoiceGenerationAccess(c: Context) {
  if (!hasLoopbackAccess(c) && !hasPrivateGatewayAccess(c))
    throw new ScriptVideoStoreError('角色声音生成需通过本机或已配置的 HTTPS 私有网关使用', 403, 'FORBIDDEN')
}

const libtvModelChecks = new Map<string, Promise<boolean>>()
function supportsVoiceModel(provider: 'jimeng' | 'libtv', accountId: string, allowCached = false) {
  if (provider === 'jimeng') {
    return withJimengAccount(accountId, async () => {
      const models = await getJimengVideoModels({ allowCached })
      return models.some(item => item.id === JIMENG_SEEDANCE_20_MINI_MODEL)
    })
  }
  const pending = libtvModelChecks.get(accountId)
  if (pending) return pending
  const check = withLibTVAccount(accountId, () => libtvHasSeedance20Mini(voiceDuration, voiceResolution))
    .finally(() => libtvModelChecks.delete(accountId))
  libtvModelChecks.set(accountId, check)
  return check
}

async function voiceGenerationOption(config: VoiceConfig, allowCached = false) {
  const jimeng = config.provider === 'jimeng'
  const provider = jimeng ? 'jimeng' : 'libtv'
  const providerName = jimeng ? '即梦积分' : 'LibTV'
  const resolution = voiceResolution
  const accountId = resolveVideoCliAccountId(provider, config.accountId ?? undefined)
  const model = jimeng ? JIMENG_SEEDANCE_20_MINI_MODEL : LIBTV_SEEDANCE_20_MINI_MODEL
  const available = await supportsVoiceModel(provider, accountId, allowCached)
  if (!available) return
  return { configId: config.id, model, label: config.name && config.name !== providerName ? `${providerName} · ${config.name}` : providerName, accountId, resolution }
}

function listVoiceChannels(ctx: ReturnType<typeof resolveAccessContext>) {
  const groups = getAiConfigGroupIdsMap()
  const rows = db.select({ ...configFields, isActive: configs.isActive }).from(configs)
    .where(and(eq(configs.serviceType, 'video'), inArray(configs.provider, ['jimeng', 'libtv'])))
    .orderBy(desc(configs.priority), configs.id).all()
  return (['jimeng', 'libtv'] as const).flatMap(provider => {
    const accounts = filterAccessibleVideoCliAccounts(ctx, provider, listVideoCliAccounts(provider))
    const configs = rows.filter(row => row.provider === provider).map(row => ({
      ...row, visible: canListAiConfigRow({ ...row, ownerGroupIds: groups.get(row.id) ?? (row.ownerGroupId ? [row.ownerGroupId] : []) }, ctx),
    }))
    return voiceChannelsForProvider(provider, accounts, configs).map(channel => ({
      ...channel,
      model: provider === 'jimeng' ? JIMENG_SEEDANCE_20_MINI_MODEL : LIBTV_SEEDANCE_20_MINI_MODEL,
      resolution: voiceResolution,
    }))
  })
}

type VoiceChannel = ReturnType<typeof listVoiceChannels>[number]
type ChannelProbe = { reason: string; identity?: string }
const channelProbes = new Map<string, Promise<ChannelProbe>>()
function probeVoiceChannel(channel: VoiceChannel) {
  const { provider, accountId } = channel
  const key = provider + '/' + accountId
  const pending = channelProbes.get(key)
  if (pending) return pending
  const check = (async (): Promise<ChannelProbe> => {
    if (!await supportsVoiceModel(provider, accountId)) return { reason: '不支持 Mini 720p' }
    const status = provider === 'jimeng'
      ? await withJimengAccount(accountId, getJimengAccount)
      : await withLibTVAccount(accountId, () => getLibTVAccount())
    if (!status.available) return { reason: '服务不可用' }
    if ('status' in status && status.status === 'failed') return { reason: '登录检查失败' }
    if (!status.authenticated) return { reason: '未登录或授权失效' }
    if ('canvas_ready' in status && !status.canvas_ready) return { reason: '画布未就绪' }
    if (status.credits !== undefined && status.credits <= 0) return { reason: '积分不足' }
    return { reason: '', identity: status.accountId && provider + '/' + status.accountId }
  })().catch(() => ({ reason: '渠道检查失败' })).finally(() => channelProbes.delete(key))
  channelProbes.set(key, check)
  return check
}

async function checkVoiceChannels(channels: VoiceChannel[]) {
  const pending = channels.filter(channel => !channel.disabledReason)
  const identities = new Map<VoiceChannel, string>()
  const worker = async () => {
    while (pending.length) {
      const channel = pending.shift()!
      const result: ChannelProbe = await probeVoiceChannel(channel)
      channel.disabledReason = result.reason
      if (result.identity) identities.set(channel, result.identity)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker))
  const seen = new Set<string>()
  for (const channel of channels) {
    const identity = identities.get(channel)
    if (!identity) continue
    if (seen.has(identity)) channel.disabledReason = '同一账号已列出'
    seen.add(identity)
  }
}

export function registerScriptVideoVoiceGenerationRoutes(
  routes: Hono, store: ScriptVideoStore, respondError: (c: Context, error: unknown) => Response,
) {
  const work = new ScriptVideoVoiceWork()
  const queueSchema = z.object({ token: z.uuid().optional(), assetIds: z.array(z.string().min(1).max(200)).max(10000) })
  routes.get('/projects/:id/assets/voice-work', c => {
    c.header('Cache-Control', 'no-store')
    return success(c, work.snapshot(c.req.param('id')))
  })
  routes.post('/projects/:id/assets/voice-batch', async c => {
    try {
      requireVoiceGenerationAccess(c)
      const parsed = queueSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) throw new ScriptVideoStoreError('配音队列参数无效')
      const { token, assetIds } = parsed.data
      const projectId = c.req.param('id')
      const { username } = resolveAccessContext(c)
      if (token) {
        work.renew(projectId, username, token, assetIds)
        return success(c, { ok: true })
      }
      const { assets } = await store.imageAssetSnapshot(projectId)
      return success(c, work.reserve(projectId, username, assets, assetIds))
    } catch (error) { return respondError(c, error) }
  })
  let ffmpegCheck: ReturnType<typeof checkFfmpegSuite> | undefined

  async function voiceTarget(projectId: string, assetId: string) {
    const project = await store.imageAssetSnapshot(projectId)
    const asset = project.assets.find(item => item.id === assetId && !item.isCrowd && isScriptVideoVoiceAssetKind(item.kind))
    if (!asset) throw new ScriptVideoStoreError('角色或生物资产不存在', 404, 'NOT_FOUND')
    const rawProfile: ScriptVideoVoiceProfile | undefined = asset.voiceProfile
    const members = scriptVideoVoiceMembers(project.assets, asset)
    const canShareProfile = Boolean(rawProfile && !rawProfile.ageConflict?.length && !rawProfile.audioConflict)
    const profile = canShareProfile ? rawProfile : undefined
    return { asset, profile, members: canShareProfile ? members : [asset] }
  }

  routes.post('/projects/:id/assets/:assetId/voice-description', async c => {
    try {
      requireVoiceGenerationAccess(c)
      const parsed = voiceDescriptionSchema.safeParse(await c.req.json().catch(() => ({})))
      if (!parsed.success) throw new ScriptVideoStoreError('声音描述请求无效')
      const projectId = c.req.param('id')
      const assetId = c.req.param('assetId')
      const force = parsed.data.force === true
      const { asset, members } = await voiceTarget(projectId, assetId)
      if (!force && asset.voiceDescription?.text) return success(c, asset.voiceDescription)
      const release = work.begin(projectId, resolveAccessContext(c).username, parsed.data.batchToken, asset, members)
      try {
        const fullProject = await store.get(projectId)
        const current = fullProject.assets.find(item => item.id === assetId && !item.isCrowd && isScriptVideoVoiceAssetKind(item.kind))
        if (!current) throw new ScriptVideoStoreError('角色或生物资产不存在', 404, 'NOT_FOUND')
        if (!force && current.voiceDescription?.text) return success(c, current.voiceDescription)
        const generated = await generateScriptVideoVoiceDescription(fullProject, current, { episodeId: parsed.data.episodeId })
        return success(c, await store.saveCharacterVoiceDescription(projectId, assetId, generated))
      } finally { release() }
    } catch (error) { return respondError(c, error) }
  })

  routes.patch('/projects/:id/assets/:assetId/voice-age', async c => {
    try {
      const parsed = voiceAgeSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) throw new ScriptVideoStoreError('请选择此角色造型的年龄阶段')
      return success(c, await store.confirmCharacterVoiceAge(c.req.param('id'), c.req.param('assetId'), parsed.data.ageStage))
    } catch (error) { return respondError(c, error) }
  })

  routes.get('/projects/:id/assets/voice-generation-models', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      requireVoiceGenerationAccess(c)
      await store.summary(c.req.param('id'))
      const ctx = resolveAccessContext(c)
      if (c.req.query('channels') === 'check') {
        const channels = listVoiceChannels(ctx)
        await checkVoiceChannels(channels)
        const options = channels.filter(channel => !channel.disabledReason || ['未登录或授权失效', '画布未就绪', '登录检查失败', '服务不可用', '积分不足', '同一账号已列出'].includes(channel.disabledReason))
        const unavailable = channels.filter(channel => !options.includes(channel))
        const reasons = [...new Set(unavailable.map(channel => channel.disabledReason))]
        const message = unavailable.length ? `已隐藏 ${unavailable.length} 条无法确认支持 Mini 720p 的渠道（${reasons.join('、')}）` : undefined
        return success(c, { options: options.map(channel => ({
          ...channel, ...voiceChannelCapacity(channel.provider, channel.accountId),
        })), message })
      }
      const groupMap = getAiConfigGroupIdsMap()
      const rows = db.select(configFields).from(configs).where(enabledVideoCli)
        .orderBy(desc(eq(configs.provider, 'jimeng')), desc(configs.priority), configs.id).all()
        .filter(row => canListAiConfigRow({ ...row, ownerGroupIds: groupMap.get(row.id) ?? (row.ownerGroupId ? [row.ownerGroupId] : []) }, ctx))
      const checks = await Promise.allSettled(rows.map(row => voiceGenerationOption(row, true)))
      const options = checks.flatMap(check => {
        if (check.status !== 'fulfilled' || !check.value) return []
        const { configId, model, label, resolution } = check.value
        return [{ configId, model, label, resolution }]
      })
      const message = !rows.length ? '请在模型设置中启用即梦积分或 LibTV 视频服务。' :
        checks.some(check => check.status === 'rejected') ? '部分账号的模型目录暂时无法读取，请在模型设置中检查授权后刷新。' :
          options.length ? undefined : '当前账号的模型目录未提供 Seedance 2.0 Mini。'
      return success(c, { options, message })
    } catch (error) { return respondError(c, error) }
  })

  routes.post('/projects/:id/assets/:assetId/voice-generation', async c => {
    let release: (() => void) | undefined
    try {
      requireVoiceGenerationAccess(c)
      const parsed = voiceGenerationSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        throw new ScriptVideoStoreError('请选择 Seedance 2.0 Mini，并填写声音描述（最多 500 字）')
      const projectId = c.req.param('id')
      const assetId = c.req.param('assetId')
      const { configId, model, description, dialogue } = parsed.data
      const initial = await voiceTarget(projectId, assetId)
      const ctx = resolveAccessContext(c)
      release = work.begin(projectId, ctx.username, parsed.data.batchToken, initial.asset, initial.members)
      const config = db.select(configFields).from(configs).where(and(eq(configs.id, configId), enabledVideoCli)).get()
      if (!config || !canAccessAiConfigRow(config, ctx) || !isScriptVideoVoiceModel(config.provider ?? '', model)) {
        if (parsed.data.batchMissingOnly && parsed.data.accountId)
          throw new ScriptVideoStoreError('所选渠道已变更或不可用，请重新选择', 409, 'VOICE_CHANNEL_CHANGED')
        throw new ScriptVideoStoreError('请选择已启用的即梦积分或 LibTV Seedance 2.0 Mini 服务')
      }
      const selectedId = parsed.data.accountId
      if (selectedId) {
        const channel = listVoiceChannels(ctx).find(item => item.configId === configId && item.model === model && item.accountId === selectedId)
        if (!parsed.data.batchMissingOnly || !channel || channel.disabledReason)
          throw new ScriptVideoStoreError('所选渠道已变更或不可用，请重新选择', 409, 'VOICE_CHANNEL_CHANGED')
        assertVoiceCapacity(channel.provider, channel.accountId)
        config.accountId = channel.accountId
      }
      ffmpegCheck ??= checkFfmpegSuite().finally(() => { ffmpegCheck = undefined })
      if (!(await ffmpegCheck).ffmpeg)
        throw new ScriptVideoStoreError('服务端 FFmpeg 不可用，无法提取角色声音', 503, 'FFMPEG_UNAVAILABLE')
      const option = await voiceGenerationOption(config).catch(error => {
        throw new ScriptVideoStoreError(safeTaskError(error), 502, 'VOICE_MODEL_LOOKUP_FAILED')
      })
      if (!option) {
        const message = '所选账号当前未提供 Seedance 2.0 Mini'
        if (selectedId) throw new ScriptVideoStoreError(message, 409, 'VOICE_CHANNEL_CHANGED')
        throw new ScriptVideoStoreError(message)
      }
      const { asset, profile, members } = await voiceTarget(projectId, assetId)
      if (initial.asset.voiceProfile?.id !== asset.voiceProfile?.id ||
          (parsed.data.expectedAudio !== undefined && parsed.data.expectedAudio !== (asset.voiceAudio?.url ?? null)))
        throw new ScriptVideoStoreError('角色声音已更新，请刷新后确认', 409, 'VOICE_CHANGED')
      if (parsed.data.batchMissingOnly && (asset.kind !== 'character' || members.some(item =>
        item.kind !== 'character' || item.isCrowd || item.voiceAudio?.url || item.voiceProfile?.ageConflict?.length || item.voiceProfile?.audioConflict))) {
        throw new ScriptVideoStoreError('仅可批量补生成没有音频且音色无冲突的角色', 409, 'VOICE_BATCH_SKIPPED')
      }
      const savedDescription = asset.voiceDescription?.text === description
        ? asset.voiceDescription : { text: description, sourceLabel: '手动编辑' }
      if (!profile) await store.saveCharacterVoiceDescription(projectId, assetId, savedDescription)
      const id = await generateVideo({
        configId, model, prompt: scriptVideoVoicePrompt(description, dialogue), referenceMode: 'text',
        duration: voiceDuration, aspectRatio: '16:9', resolution: option.resolution, generateAudio: true,
        videoCliAccountId: option.accountId, allowJimeng: config.provider === 'jimeng', allowLibTV: config.provider === 'libtv',
        scriptVideoVoice: {
          projectId, assetId, outputId: randomUUID(),
          ...(parsed.data.batchMissingOnly && { batchMissingOnly: true }),
          name: `${Array.from(asset.name).slice(0, 100).join('')}试音.mp3`,
          expectedUrl: asset.voiceAudio?.url ?? null,
          expectedOutputId: profile?.generatedOutputId ?? null,
          ...(profile && { profileId: profile.id, memberAssetIds: members.map(member => member.id), description: savedDescription }),
        },
      }).catch(error => {
        if (error instanceof ScriptVideoStoreError) throw error
        throw new ScriptVideoStoreError(safeTaskError(error))
      })
      return created(c, { id, assetId, status: 'processing' })
    } catch (error) { return respondError(c, error) }
    finally { release?.() }
  })

  routes.post('/projects/:id/assets/:assetId/voice-generation/cancel', async c => {
    try {
      requireVoiceGenerationAccess(c)
      const projectId = c.req.param('id')
      const assetId = c.req.param('assetId')
      const project = await store.summary(projectId)
      const asset = project.assets.find(item => item.id === assetId && !item.isCrowd && isScriptVideoVoiceAssetKind(item.kind))
      if (!asset) throw new ScriptVideoStoreError('角色或生物资产不存在', 404, 'NOT_FOUND')
      const profileId = asset.voiceProfile?.id
      const task = schema.sysTask
      const rows = db.select({ id: task.id, status: task.status, params: task.params })
        .from(task)
        .where(and(eq(task.type, 'video'), eq(task.status, 'processing'), eq(scriptVideoVoiceParam('projectId'), project.id)))
        .orderBy(desc(task.id))
        .all()
      const matching = rows.filter(row => {
        const owner = scriptVideoVoiceRequest(row.params)
        if (!owner) return false
        return owner.assetId === assetId || (profileId && owner.profileId === profileId)
      })
      const canceledIds: number[] = []
      for (const row of matching) {
        if (await cancelVoiceGenerationTask(row.id)) canceledIds.push(row.id)
      }
      return success(c, { canceled: canceledIds.length > 0, canceledIds })
    } catch (error) { return respondError(c, error) }
  })

  routes.get('/projects/:id/assets/voice-generations', async c => {
    try {
      c.header('Cache-Control', 'no-store')
      const projectId = c.req.param('id')
      const project = await store.imageAssetSnapshot(projectId)
      const task = schema.sysTask
      const assetIds = new Set<string>()
      const memberIds = new Map<string, string[]>()
      for (const asset of project.assets) {
        if (asset.isCrowd || !isScriptVideoVoiceAssetKind(asset.kind)) continue
        assetIds.add(asset.id)
        if (!asset.voiceProfile?.id || asset.voiceProfile.ageConflict?.length) continue
        const members = memberIds.get(asset.voiceProfile.id) ?? []
        members.push(asset.id)
        memberIds.set(asset.voiceProfile.id, members)
      }
      const latest = db.select({ id: max(task.id) }).from(task)
        .where(and(eq(task.type, 'video'), eq(scriptVideoVoiceParam('projectId'), projectId)))
        .groupBy(scriptVideoVoiceParam('assetId'), scriptVideoVoiceParam('profileId'))
      const records = db.select({ id: task.id, status: task.status, params: task.params, localPath: task.localPath, error: task.errorMsg, errorCode: task.errorCode })
        .from(task).where(inArray(task.id, latest)).orderBy(desc(task.id)).all()
      const seen = new Set<string>()
      return success(c, records.flatMap(record => {
        const owner = scriptVideoVoiceRequest(record.params)
        if (!owner) return []
        const ids = owner.profileId ? memberIds.get(owner.profileId) ?? [] : assetIds.has(owner.assetId) ? [owner.assetId] : []
        return ids.flatMap(assetId => {
          if (seen.has(assetId)) return []
          seen.add(assetId)
          const job = { id: record.id, assetId, videoUrl: generatedVoiceVideoUrl(record.localPath) }
          if (record.status === 'canceled') return []
          if (record.status === 'completed') return [{ ...job, status: 'completed', voiceAudio: generatedVoiceAudio(owner) }]
          if (record.status === 'processing') return [{ ...job, status: 'processing' }]
          const insufficient = /积分不足|算力余额不足|insufficient_credits/i.test(record.error ?? '')
          const rejected = record.errorCode === 'submission_not_sent' || record.errorCode === 'submission_rejected'
          return [{ ...job, status: 'failed', error: record.error || '角色声音生成失败',
            ...(owner.batchMissingOnly && insufficient && { creditFailure: rejected ? 'rejected' : 'unknown' }) }]
        })
      }))
    } catch (error) { return respondError(c, error) }
  })
  return work
}
