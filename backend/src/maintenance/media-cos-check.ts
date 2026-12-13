import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buffer } from 'node:stream/consumers'
import { createCosMediaRequest, loadCosMediaConfig } from '../services/media-cos-transport.js'
import { CosMediaError, createCosMediaStore } from '../services/media-cos.js'

/** 仅复测控制台 preflight/ 下已写入的 10 字节标记，不创建、覆盖或删除对象。 */
export async function verifyCosProbe(store: ReturnType<typeof createCosMediaStore>, key: string) {
  if (!/^preflight\/[a-f0-9]{32}\.txt$/.test(key)) throw new Error('请指定测试对象')
  const signal = AbortSignal.timeout(30_000)
  const expected = Buffer.from('drama-test')
  const meta = await store.head(key, { signal })
  if (meta.size !== expected.length) throw new Error('测试对象大小不符')
  for (const range of ['bytes=1-3', undefined]) {
    const want = range ? expected.subarray(1, 4) : expected
    const result = await store.read(key, { range, signal })
    if (result.size !== expected.length || result.contentLength !== want.length ||
        result.statusCode !== (range ? 206 : 200)) {
      result.body.destroy()
      throw new Error('测试对象响应不符')
    }
    if (!(await buffer(result.body)).equals(want)) throw new Error('测试对象内容不符')
  }
}

async function main() {
  const { values } = parseArgs({ options: { object: { type: 'string' }, help: { type: 'boolean' } } })
  if (values.help || !values.object) {
    console.log('只读验证成都轻量对象存储。参数 --object preflight/<已有的32位测试编号>.txt')
    if (!values.help) process.exitCode = 2
    return
  }
  const config = await loadCosMediaConfig()
  const store = createCosMediaStore(createCosMediaRequest(config))
  await verifyCosProbe(store, values.object)
  console.log('成都内网测试通过，已核对元数据、范围和完整内容。未写入对象。')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('内网检查未通过，保持当前存储模式。', error instanceof CosMediaError ? error.code : '请核对测试对象、凭据文件和网络。')
    process.exitCode = 1
  })
}
