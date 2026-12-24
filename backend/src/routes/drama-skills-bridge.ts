import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  BRIDGE_TOKEN_HEADER,
  exchangeBridgeBindCode,
  getBridgeTokenStatus,
  issueBridgeBindCode,
  issuePersonalBridgeToken,
  LOCAL_DEV_BRIDGE_USER,
} from '../services/bridge-token-auth.js'
import {
  buildDramaSkillsSyncBundle,
  readStandaloneBridgeMjs,
  readStoredNovelTextContent,
} from '../services/drama-skill-bridge-bundle.js'
import {
  buildPushSkillBundleFiles,
  buildPushSkillZipBuffer,
  PUSH_SKILL_NAME,
} from '../services/drama-push-skill-package.js'
import { DramaSkillError } from '../services/drama-skill-tuning.js'
import { ACTIVE_GROUP_HEADER, AccessControlError, resolveAccessContext } from '../services/user-access.js'
import { badRequest, notFound, serverError, success } from '../utils/response.js'

const rotateBodySchema = z.object({
  revokeExisting: z.boolean().optional().default(false),
})

const exchangeBodySchema = z.object({
  code: z.string().trim().min(8).max(200).optional(),
})

function rejectBootstrapOnly(c: Context): Response | null {
  const bridge = c.get('bridgeIdentity')
  if (bridge?.bootstrapOnly) {
    return c.json({ code: 401, message: '请先调用 /bridge/exchange 兑换正式接入令牌' }, 401)
  }
  return null
}

function requireAuthenticatedCaller(c: Context): { username: string; activeGroup: string | null } {
  const ctx = resolveAccessContext(c)
  if (ctx.enforce && !ctx.username) {
    throw new AccessControlError('请先登录站点后再操作远程桥接凭证', 401, 'UNAUTHORIZED')
  }
  const rawGroup = c.req.header(ACTIVE_GROUP_HEADER)?.trim() || ctx.activeGroupHeader || null
  const activeGroup = rawGroup && rawGroup !== 'all' ? rawGroup : null
  return {
    username: ctx.username || LOCAL_DEV_BRIDGE_USER,
    activeGroup,
  }
}

function respondBridgeRouteError(c: Context, err: unknown) {
  if (err instanceof DramaSkillError || err instanceof AccessControlError) {
    if (err.status === 404) return notFound(c, err.message)
    if (err.status >= 400 && err.status < 500) {
      return c.json({ code: err.status, message: err.message }, err.status as 400)
    }
  }
  return serverError(c, err instanceof Error ? err.message : '处理桥接请求失败')
}

export function createDramaSkillsBridgeRoutes(opts: { rootDir: string; dataRoot: string }) {
  const app = new Hono()

  app.get('/bridge.mjs', async (c) => {
    try {
      const script = await readStandaloneBridgeMjs(opts.rootDir)
      return new Response(script, {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.get('/bridge/token-status', (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      const caller = requireAuthenticatedCaller(c)
      const status = getBridgeTokenStatus(caller.username)
      return success(c, {
        username: caller.username === LOCAL_DEV_BRIDGE_USER ? '' : caller.username,
        activeGroup: caller.activeGroup,
        ...status,
      })
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.post('/bridge/token-rotate', async (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      const caller = requireAuthenticatedCaller(c)
      const raw = await c.req.json().catch(() => ({}))
      const parsed = rotateBodySchema.safeParse(raw ?? {})
      if (!parsed.success) return badRequest(c, '请求参数无效')
      const issued = issuePersonalBridgeToken({
        username: caller.username,
        defaultGroupId: caller.activeGroup,
        revokeExisting: parsed.data.revokeExisting,
      })
      return success(c, {
        ...issued,
        username: caller.username === LOCAL_DEV_BRIDGE_USER ? '' : caller.username,
        defaultGroupId: caller.activeGroup,
      })
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.post('/bridge/bind-code', (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      const caller = requireAuthenticatedCaller(c)
      const bind = issueBridgeBindCode({
        username: caller.username,
        defaultGroupId: caller.activeGroup,
      })
      return success(c, bind)
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.post('/bridge/exchange', async (c) => {
    try {
      const raw = await c.req.json().catch(() => ({}))
      const parsed = exchangeBodySchema.safeParse(raw ?? {})
      if (!parsed.success) return badRequest(c, '绑定码格式无效')
      const headerCode = c.req.header(BRIDGE_TOKEN_HEADER)?.replace(/^Bearer\s+/iu, '').trim()
      const code = parsed.data.code || headerCode || c.req.query('code')?.trim() || ''
      if (!code) return badRequest(c, '请提供一次性绑定码 code')

      const exchanged = exchangeBridgeBindCode(code)
      if (!exchanged) {
        return c.json({ code: 401, message: '一次性绑定码无效、已过期或已被使用，请在网页重新复制指令' }, 401)
      }
      return success(c, exchanged)
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.get('/bridge/bundle', async (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      requireAuthenticatedCaller(c)
      const bundle = await buildDramaSkillsSyncBundle(opts.rootDir)
      return success(c, bundle)
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.get('/push-skill/bundle', async (c) => {
    try {
      const files = await buildPushSkillBundleFiles(opts.rootDir)
      return success(c, { name: PUSH_SKILL_NAME, files })
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.get('/push-skill/download', async (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      const caller = requireAuthenticatedCaller(c)
      const embedToken = c.req.query('embedToken') === '1' || c.req.query('embedToken') === 'true'
      let embeddedConfig
      if (embedToken) {
        const fwdProto = c.req.header('X-Forwarded-Proto')?.split(',')[0]?.trim()
        const fwdHost = c.req.header('X-Forwarded-Host')?.split(',')[0]?.trim()
        const reqUrl = new URL(c.req.url)
        const origin = fwdHost
          ? `${fwdProto || (reqUrl.protocol === 'https:' ? 'https' : 'https')}://${fwdHost}`
          : reqUrl.origin
        const issued = issuePersonalBridgeToken({
          username: caller.username,
          defaultGroupId: caller.activeGroup,
          revokeExisting: false,
        })
        embeddedConfig = {
          serverUrl: origin,
          token: issued.token,
          username: caller.username === LOCAL_DEV_BRIDGE_USER ? '' : caller.username,
          activeGroup: caller.activeGroup,
        }
      }
      const { filename, buffer } = await buildPushSkillZipBuffer({
        rootDir: opts.rootDir,
        embeddedConfig,
      })
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'no-store',
        },
      })
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  app.get('/novels/:fileName/content', async (c) => {
    const blocked = rejectBootstrapOnly(c)
    if (blocked) return blocked
    try {
      requireAuthenticatedCaller(c)
      const fileName = decodeURIComponent(c.req.param('fileName'))
      const data = await readStoredNovelTextContent(opts.dataRoot, fileName)
      return success(c, data)
    } catch (err) {
      return respondBridgeRouteError(c, err)
    }
  })

  return app
}
