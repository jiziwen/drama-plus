import { Hono } from 'hono'
import { success } from '../utils/response.js'
import { resolveAccessContext } from '../services/user-access.js'
import { buildActiveTasksBoard } from '../services/active-tasks-board.js'
import { normalizeBoardRangePreset } from '../services/active-tasks-board-types.js'
import type { ScriptVideoStore } from '../services/script-video-store.js'

export function createActiveTasksBoardRoutes(store: ScriptVideoStore) {
  const app = new Hono()

  app.get('/', async c => {
    const ctx = resolveAccessContext(c)
    const range = normalizeBoardRangePreset(c.req.query('range'))
    const from = c.req.query('from')?.trim() || undefined
    const to = c.req.query('to')?.trim() || undefined
    const snapshot = await buildActiveTasksBoard(ctx, store, { range, from, to })
    return success(c, snapshot)
  })

  return app
}
