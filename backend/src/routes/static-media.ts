import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'
import type { MissingCosMediaReader } from '../services/media-cos-read.js'
import { DATA_ROOT } from '../utils/paths.js'
import { trustedSiteUser } from '../utils/private-access.js'

/** 站点登录中间件先执行。本地素材继续使用原静态服务和缓存策略。 */
export function registerStaticMediaRoutes(app: Hono, localSiteLogin: boolean, fallback: MissingCosMediaReader) {
  app.use('/static/*', async (c, next) => {
    await next()
    if (c.res.ok && !c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', localSiteLogin ? 'private, no-store' : 'public, max-age=31536000, immutable')
    }
  })
  app.use('/static/*', serveStatic({ root: DATA_ROOT }))
  app.get('/static/*', async c => {
    // 禁止仅凭可猜测的对象名或客户端自行设置的用户名访问私有桶。
    if (trustedSiteUser(c)) {
      const response = await fallback(c, new URL(c.req.url).pathname, 'site')
      if (response) return response
    }
    return c.text('素材不存在', 404, { 'Cache-Control': 'no-store' })
  })
}
