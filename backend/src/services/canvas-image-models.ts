import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getAiConfigGroupIds, setAiConfigGroupIds } from './ai-config-groups.js'
import { canAccessAiConfigRow, configModels } from './ai.js'
import { readJimengImageModels, withJimengAccount } from './jimeng-cli.js'
import { runLibTVCli, withLibTVAccount } from './libtv-cli.js'
import type { VideoCliAccountProvider } from './video-cli-accounts.js'
import { getCurrentAccessContext } from './user-access.js'

export type CanvasImageProvider = 'jimeng-image' | 'libtv-image'
export function isCanvasImageProvider(value: unknown): value is CanvasImageProvider {
  return value === 'jimeng-image' || value === 'libtv-image'
}
export const canvasAccountProvider = (provider: CanvasImageProvider) => provider === 'jimeng-image' ? 'jimeng' : 'libtv'

export interface ImageModel { id: string; name: string }
type Config = typeof schema.aiServiceConfigs.$inferSelect
const configs = schema.aiServiceConfigs

export async function listCanvasImageModels(provider: VideoCliAccountProvider, accountId: string) {
  const found = provider === 'jimeng'
    ? await withJimengAccount(accountId, readJimengImageModels)
    : await withLibTVAccount(accountId, async () => {
      const output = await runLibTVCli(['model', 'search', '--type', 'image', '--all'], false, 25_000)
      if (output.nodeType !== 'image' || !Array.isArray(output.matches)) return []
      return output.matches.map(entry => ({ id: entry?.modelKey, name: entry?.modelName }))
    })
  const models = new Map<string, string>()
  for (const { id, name } of found) {
    if (typeof id === 'string' && /^[\w][\w.-]{0,127}$/.test(id) && typeof name === 'string' && name.trim())
      models.set(id, name.trim())
  }
  if (!models.size) throw new Error('图片模型列表为空，请检查账号授权后重试')
  return [...models].map(([id, name]) => ({ id, name }))
}

export function sourceForCanvasImage(provider: CanvasImageProvider, accountId: string) {
  const ctx = getCurrentAccessContext()
  if (ctx && !ctx.isLoopback && !(ctx.isPrivateGateway && ctx.username)) throw new Error('画布生图仅限本机或已登录的私有网关使用')
  const source = db.select().from(configs).where(and(eq(configs.serviceType, 'video'),
    eq(configs.provider, canvasAccountProvider(provider)), eq(configs.videoCliAccountId, accountId))).get()
  if (!source?.isActive || !canAccessAiConfigRow(source)) throw new Error('关联的画布账号已停用或无权使用，请重新同步图片模型')
  return source
}

// 准备期间如果服务被关闭或模型被隐藏，停止新扣费。已提交的原图仍允许同一账号取回。
export function checkCanvasImageTask(provider: CanvasImageProvider, accountId: string, configId: number, model?: string) {
  sourceForCanvasImage(provider, accountId)
  const image = db.select().from(configs).where(eq(configs.id, configId)).get()
  if (!image || image.provider !== provider || image.videoCliAccountId !== accountId || !canAccessAiConfigRow(image))
    throw new Error('原生图配置或账号不可用')
  if (model !== undefined && (!image.isActive || !configModels(image.model).includes(model)))
    throw new Error('该生图服务已关闭或模型已隐藏，请重新选择')
}

type ImagePreferences = {
  imageModelLabels: Record<string, string>
  selectedImageModels?: string[]
  imageEnabled?: boolean
  imageSourceActive?: boolean
  customName?: string
}

export function imagePreferences(settings: string | null): ImagePreferences {
  try {
    const parsed = JSON.parse(settings || '{}')
    if (parsed?.imageModelLabels && typeof parsed.imageModelLabels === 'object') return parsed
  } catch { /* 缺少目录的配置可通过同步修复 */ }
  return { imageModelLabels: {} }
}

function linked(source: Config) {
  if (!source.videoCliAccountId || source.serviceType !== 'video' || !['jimeng', 'libtv'].includes(source.provider ?? '')) return
  return db.select().from(configs).where(and(eq(configs.serviceType, 'image'), eq(configs.provider, source.provider + '-image'),
    eq(configs.videoCliAccountId, source.videoCliAccountId))).get()
}

export function unlinkCanvasImage(source: Config) {
  const row = linked(source)
  if (!row) return
  db.delete(schema.aiServiceConfigGroups).where(eq(schema.aiServiceConfigGroups.configId, row.id)).run()
  db.delete(configs).where(eq(configs.id, row.id)).run()
}

// 完整目录单独保留。所有下游选择器和提交校验都只读取 model 内的可见集合。
export function syncCanvasImage(source: Config, models?: ImageModel[], changes?: Partial<ImagePreferences>) {
  if (!source.videoCliAccountId || source.serviceType !== 'video' || !['jimeng', 'libtv'].includes(source.provider ?? '')) return
  const current = linked(source)
  if (!current && !models?.length) return
  const preferences = { ...imagePreferences(current?.settings ?? null), ...changes, imageSourceActive: !!source.isActive }
  if (models?.length) preferences.imageModelLabels = Object.fromEntries(models.map(m => [m.id, m.name]))
  const visible = Object.keys(preferences.imageModelLabels).filter(id => !preferences.selectedImageModels || preferences.selectedImageModels.includes(id))
  const label = source.provider === 'jimeng' ? '即梦' : 'LibTV'
  const now = new Date().toISOString()
  const fields = {
    name: preferences.customName || label + '生图' + (source.name && source.name !== label ? ' · ' + source.name : ''),
    ownerUsername: source.ownerUsername, ownerGroupId: source.ownerGroupId,
    isActive: !!source.isActive && preferences.imageEnabled !== false && visible.length > 0, updatedAt: now,
    model: JSON.stringify(visible), settings: JSON.stringify(preferences),
  }
  const row = current ? db.update(configs).set(fields).where(eq(configs.id, current.id)).returning().get()
    : db.insert(configs).values({ ...fields, provider: source.provider + '-image', serviceType: 'image',
      videoCliAccountId: source.videoCliAccountId, baseUrl: '', apiKey: '', priority: -1, createdAt: now }).returning().get()
  setAiConfigGroupIds(row.id, getAiConfigGroupIds(source.id, source.ownerGroupId))
  return row
}

export function editCanvasImage(row: Config, body: Record<string, unknown>) {
  if (!isCanvasImageProvider(row.provider) || !row.videoCliAccountId ||
      Object.keys(body).some(key => !['name', 'is_active', 'model'].includes(key)))
    throw new Error('只可修改生图名称、开关和显示模型，账号请在视频服务中管理')
  const source = db.select().from(configs).where(and(eq(configs.serviceType, 'video'),
    eq(configs.provider, canvasAccountProvider(row.provider)), eq(configs.videoCliAccountId, row.videoCliAccountId))).get()
  if (!source || !canAccessAiConfigRow(source)) throw new Error('关联账号已移除或无权访问')
  const changes: Partial<ImagePreferences> = {}
  if ('is_active' in body) {
    if (typeof body.is_active !== 'boolean') throw new Error('开关参数无效')
    if (body.is_active && !source.isActive) throw new Error('请先启用对应的视频账号')
    changes.imageEnabled = body.is_active
  }
  if ('name' in body) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80) throw new Error('请输入 1–80 个字的服务名称')
    if (body.name.trim() !== row.name) changes.customName = body.name.trim()
  }
  if ('model' in body) {
    const catalog = imagePreferences(row.settings).imageModelLabels
    if (!Array.isArray(body.model) || !body.model.length) throw new Error('请至少选择一个模型，或关闭该生图服务')
    if (body.model.some(id => typeof id !== 'string' || !Object.hasOwn(catalog, id))) throw new Error('可选模型已变更，请刷新后重试')
    const ids = [...new Set<string>(body.model)]
    changes.selectedImageModels = ids.length === Object.keys(catalog).length ? undefined : ids
  }
  return syncCanvasImage(source, undefined, changes)!
}
