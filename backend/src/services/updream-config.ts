import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getAiConfigGroupIds } from './ai-config-groups.js'
import { isUpdreamProjectId, parseUpdreamProjectId } from './updream-project-settings.js'
import { AccessControlError, canAccessResource, canManageSharedAiConfig, type AccessContext } from './user-access.js'

export function readUpdreamApiKey(value: unknown): string | undefined {
  if (value == null || typeof value === 'string' && !value.trim()) return
  if (typeof value !== 'string' || !/^sk-[\x21-\x7e]{1,512}$/u.test(value.trim())) {
    throw new AccessControlError('请填写以 sk- 开头的 Updream API Key', 400, 'INVALID_API_KEY')
  }
  return value.trim()
}

export function readUpdreamProjectId(value: unknown): string | undefined {
  if (value == null || typeof value === 'string' && !value.trim()) return
  const id = typeof value === 'string' ? value.trim() : value
  if (!isUpdreamProjectId(id)) {
    throw new AccessControlError('Updream 项目 ID 无效', 400, 'INVALID_PROJECT_ID')
  }
  return id
}

export function updreamConfigForRequest(ctx: AccessContext, input: {
  api_key?: unknown
  config_id?: unknown
  updream_project_id?: unknown
}): { apiKey?: string; projectId?: string } {
  const apiKey = readUpdreamApiKey(input.api_key)
  const projectId = readUpdreamProjectId(input.updream_project_id)
  const id = input.config_id
  if (id == null) return { apiKey, projectId }
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new AccessControlError('Updream 服务配置 ID 无效', 400, 'INVALID_CONFIG_ID')
  }
  const configs = schema.aiServiceConfigs
  const row = db.select().from(configs).where(eq(configs.id, id)).get()
  if (!row || row.provider !== 'updream' || row.serviceType !== 'video') {
    throw new AccessControlError('Updream 服务配置不存在', 404, 'NOT_FOUND')
  }
  const owner = { ...row, ownerGroupIds: getAiConfigGroupIds(row.id, row.ownerGroupId) }
  if (!canAccessResource(ctx, owner)) throw new AccessControlError('Updream 服务配置不存在', 404, 'NOT_FOUND')
  if (!canManageSharedAiConfig(ctx, owner)) throw new AccessControlError('无权管理此 Updream 服务', 403)
  return {
    apiKey: apiKey ?? (row.apiKey || undefined),
    projectId: 'updream_project_id' in input ? projectId : parseUpdreamProjectId(row.settings),
  }
}
