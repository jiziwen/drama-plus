import { Hono, type Context } from 'hono'
import { hasLoopbackAccess } from '../utils/private-access.js'
import { badRequest, success } from '../utils/response.js'
import { resolveAccessContext, respondAccessError } from '../services/user-access.js'
import { updreamConfigForRequest } from '../services/updream-config.js'
import { checkUpdreamConnection, listUpdreamProjects, listUpdreamVideoModels, UpdreamCliError } from '../services/updream-cli.js'
import { isUpdreamModelList } from '../services/updream-video-job.js'
import { trustedSiteLoginScope } from './site-session.js'

export const updreamConfigRoutes = new Hono()
export const hasUpdreamAccess = (c: Context) => hasLoopbackAccess(c) || !!trustedSiteLoginScope(c)
export const denyUpdreamAccess = (c: Context) => c.json({ code: 403, message: '请从本机访问或登录私有站点使用 Updream' }, 403)

updreamConfigRoutes.use('*', async (c, next) => {
  if (!hasUpdreamAccess(c)) return denyUpdreamAccess(c)
  await next()
})

async function readUpdreamCatalog<T>(c: Context, loader: (apiKey?: string) => Promise<T>, message: string) {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest(c)
  try {
    const { apiKey } = updreamConfigForRequest(resolveAccessContext(c), body)
    return success(c, await loader(apiKey))
  } catch (error) {
    return respondAccessError(c, error) ?? badRequest(c, error instanceof UpdreamCliError ? error.message : message)
  }
}

updreamConfigRoutes.post('/models', c => readUpdreamCatalog(c,
  async apiKey => ({ models: await listUpdreamVideoModels(apiKey) }), 'Updream 视频模型列表读取失败'))
updreamConfigRoutes.post('/projects', c => readUpdreamCatalog(c,
  async apiKey => ({ projects: await listUpdreamProjects(apiKey) }), 'Updream 项目列表读取失败'))

export async function testUpdreamConfig(c: Context, body: Parameters<typeof updreamConfigForRequest>[1] & { model?: unknown }) {
  if (!hasUpdreamAccess(c)) return denyUpdreamAccess(c)
  const models = body.model == null || body.model === '' ? [] : typeof body.model === 'string' ? [body.model] : body.model
  if (!isUpdreamModelList(models)) return badRequest(c, '请填写有效的 Updream 模型 ID')
  const result = { method: 'CLI', url: '', response_preview: '' }
  try {
    const { apiKey, projectId } = updreamConfigForRequest(resolveAccessContext(c), body)
    await checkUpdreamConnection(models[0], apiKey, projectId)
    return success(c, { ...result, ok: true, reachable: true, message: 'Updream CLI 已连接' })
  } catch (error) {
    return respondAccessError(c, error) ?? success(c, { ...result, ok: false, reachable: false,
      message: error instanceof UpdreamCliError ? error.message : 'Updream CLI 连接检查失败' })
  }
}
