import { Hono } from 'hono'
import { success } from '../utils/response.js'
import { resolveAccessContext } from '../services/user-access.js'
import {
  AGY_CLI_CONFIG_NAME,
  AGY_CLI_PROVIDER,
  AGY_CLI_VIRTUAL_CONFIG_ID,
  getAgyCliMaxConcurrency,
  isAgyCliAllowed,
  isAgyCliBinaryAvailable,
} from '../services/agy-cli-access.js'
import { listAgyCliModels } from '../services/agy-cli.js'

const app = new Hono()

app.get('/status', async (c) => {
  const ctx = resolveAccessContext(c)
  if (!isAgyCliAllowed(ctx) || !isAgyCliBinaryAvailable()) {
    return success(c, { enabled: false, models: [] })
  }
  const models = await listAgyCliModels(false)
  return success(c, {
    enabled: true,
    provider: AGY_CLI_PROVIDER,
    configId: AGY_CLI_VIRTUAL_CONFIG_ID,
    configName: AGY_CLI_CONFIG_NAME,
    maxConcurrency: getAgyCliMaxConcurrency(),
    models,
  })
})

app.post('/refresh-models', async (c) => {
  const ctx = resolveAccessContext(c)
  if (!isAgyCliAllowed(ctx)) {
    return c.json({ code: 403, message: 'Antigravity CLI 仅限授权本机单人账号使用', errorCode: 'AGY_CLI_FORBIDDEN' }, 403)
  }
  if (!isAgyCliBinaryAvailable()) {
    return success(c, { enabled: false, models: [] })
  }
  const models = await listAgyCliModels(true)
  return success(c, {
    enabled: true,
    provider: AGY_CLI_PROVIDER,
    configId: AGY_CLI_VIRTUAL_CONFIG_ID,
    configName: AGY_CLI_CONFIG_NAME,
    maxConcurrency: getAgyCliMaxConcurrency(),
    models,
  })
})

export default app
