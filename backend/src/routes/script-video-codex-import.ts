import type { Context, Hono } from 'hono'
import type { ScriptVideoStore } from '../services/script-video-store.js'
import { importScriptVideoCodex } from '../services/script-video-codex-import.js'
import { ScriptVideoCodexPackageError } from '../services/script-video-codex-package.js'
import { success } from '../utils/response.js'

export function registerCodexImportRoutes(app: Hono, store: ScriptVideoStore, respondError: (c: Context, error: unknown) => Response) {
  for (const action of ['preview', 'commit'] as const) {
    app.post('/codex-import/' + action, async c => {
      try {
        const body = await c.req.json().catch(() => null)
        return success(c, await importScriptVideoCodex(store, body, action === 'commit'))
      } catch (error) {
        if (error instanceof ScriptVideoCodexPackageError)
          return c.json({ code: 422, errorCode: 'CODEX_PACKAGE_INVALID', message: error.message, issues: error.issues }, 422)
        return respondError(c, error)
      }
    })
  }
}
