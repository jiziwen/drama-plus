import { createCosMediaStore } from './media-cos.js'
import { isTestProcess } from '../utils/test-storage.js'

let store: Promise<ReturnType<typeof createCosMediaStore>> | undefined

async function configuredStore() {
  if (isTestProcess || process.env.HUOBAO_DESKTOP === '1') throw new Error('当前环境不允许访问线上媒体桶')
  const { createCosMediaRequest, loadCosMediaConfig } = await import('./media-cos-transport.js')
  return createCosMediaStore(createCosMediaRequest(await loadCosMediaConfig()))
}

/** 仅在首次实际访问时读取凭据。并发请求共享一次加载，加载失败允许下次重新读取。 */
export function getConfiguredCosMediaStore() {
  return store ??= configuredStore().catch(error => {
    store = undefined
    throw error
  })
}
