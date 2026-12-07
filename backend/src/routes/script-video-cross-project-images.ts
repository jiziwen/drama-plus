import type { Hono } from 'hono'
import { listCrossProjectAssetImages } from '../services/script-video-cross-project-images.js'
import type { ScriptVideoStore } from '../services/script-video-store.js'
import { resolveAccessContext } from '../services/user-access.js'
import { success } from '../utils/response.js'

export function registerScriptVideoCrossProjectImageRoutes(
  app: Hono,
  store: ScriptVideoStore,
  respondError: (c: any, error: unknown) => Response,
) {
  app.get('/asset-image-library', async (c) => {
    try {
      c.header('Cache-Control', 'no-store')
      const ctx = resolveAccessContext(c)
      const library = await listCrossProjectAssetImages(store, ctx)
      return success(c, library)
    } catch (error) {
      return respondError(c, error)
    }
  })
}
