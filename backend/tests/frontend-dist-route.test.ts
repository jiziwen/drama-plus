import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { Hono } from 'hono'
import { registerFrontendDistRoutes } from '../src/routes/frontend-dist.js'

const distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'frontend-dist-route-'))
await fs.mkdir(path.join(distDir, '_nuxt'), { recursive: true })
await fs.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>')
await fs.writeFile(path.join(distDir, '_nuxt', 'script-to-video.abc123.css'), '.sv-editor{display:flex}')

after(async () => {
  await fs.rm(distDir, { recursive: true, force: true })
})

test('registerFrontendDistRoutes caches /_nuxt chunks, returns 404 for stale hashes, and disables caching on index.html', async () => {
  const app = new Hono()
  registerFrontendDistRoutes(app, distDir)

  const okCss = await app.request('/_nuxt/script-to-video.abc123.css')
  assert.equal(okCss.status, 200)
  assert.match(okCss.headers.get('content-type') || '', /text\/css/i)
  assert.equal(okCss.headers.get('cache-control'), 'public, max-age=31536000, immutable')

  const staleCss = await app.request('/_nuxt/script-to-video.oldhash.css')
  assert.equal(staleCss.status, 404)
  assert.equal(staleCss.headers.get('cache-control'), 'no-store')

  const staleJs = await app.request('/_nuxt/entry.oldhash.js')
  assert.equal(staleJs.status, 404)
  assert.equal(staleJs.headers.get('cache-control'), 'no-store')

  const rootHtml = await app.request('/')
  assert.equal(rootHtml.status, 200)
  assert.match(await rootHtml.text(), /SPA/)
  assert.equal(rootHtml.headers.get('cache-control'), 'no-cache, no-store, must-revalidate')

  const spaRoute = await app.request('/script-to-video?interface=cinematic')
  assert.equal(spaRoute.status, 200)
  assert.match(await spaRoute.text(), /SPA/)
  assert.equal(spaRoute.headers.get('cache-control'), 'no-cache, no-store, must-revalidate')
})
