import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'

const NO_CACHE_HTML = 'no-cache, no-store, must-revalidate'
const IMMUTABLE_CHUNK = 'public, max-age=31536000, immutable'
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|map|wasm|json|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|mp4|webm|mp3|wav)$/iu

/**
 * Serves the built Nuxt SPA bundle with deploy-safe caching:
 * - Content-hashed `/_nuxt/*` assets get long-term immutable caching and return
 *   404 (never `index.html`) when a stale hash is missing after a redeploy.
 * - `index.html` and SPA fallback routes always send `no-cache, no-store` so
 *   browsers never keep a stale HTML entry pointing at deleted chunk hashes.
 */
export function registerFrontendDistRoutes(app: Hono, distPath: string) {
  app.use('/_nuxt/*', async (c, next) => {
    await next()
    if (c.res.ok && !c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', IMMUTABLE_CHUNK)
    }
  })
  app.use('/_nuxt/*', serveStatic({ root: distPath }))
  app.all('/_nuxt/*', c => c.text('Asset not found', 404, { 'Cache-Control': 'no-store' }))

  app.use('*', async (c, next) => {
    await next()
    const pathname = new URL(c.req.url).pathname
    if (c.res.ok && (pathname === '/' || pathname.endsWith('.html'))) {
      c.header('Cache-Control', NO_CACHE_HTML)
      c.header('Pragma', 'no-cache')
    }
  })
  app.use('*', serveStatic({ root: distPath }))

  app.get('*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname
    if (STATIC_ASSET_EXT_RE.test(pathname)) {
      return c.text('Asset not found', 404, { 'Cache-Control': 'no-store' })
    }
    await next()
    if (c.res.ok) {
      c.header('Cache-Control', NO_CACHE_HTML)
      c.header('Pragma', 'no-cache')
    }
  }, serveStatic({ root: distPath, path: 'index.html' }))
}
