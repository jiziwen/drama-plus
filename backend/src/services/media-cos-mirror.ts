/** 迁移期仍以本地原件为准。仅在最终文件写入成功后调用，禁止借镜像失败重提生成任务。 */
import { createHash } from 'node:crypto'
import { constants, lstat, open, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { STORAGE_ROOT } from '../utils/paths.js'
import { isTestProcess } from '../utils/test-storage.js'
import { CosMediaError, type createCosMediaStore } from './media-cos.js'
import { getConfiguredCosMediaStore } from './media-cos-configured.js'
import { isSafeMediaPath, mediaObjectKey } from './media-object-key.js'
import { ConcurrencyLimiter } from './video-cli-resilience.js'

type Store = Pick<ReturnType<typeof createCosMediaStore>, 'read' | 'put'>
type Outcome = 'uploaded' | 'verified' | 'failed'
const mediaTypes: Record<string, string> = {
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.avif': 'image/avif', '.bmp': 'image/bmp', '.heic': 'image/heic',
  '.tiff': 'image/tiff', '.tif': 'image/tiff', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.m4v': 'video/x-m4v',
}

function identity(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/')
}

// 限定来源，拒绝软链接、硬链接、临时目录和非普通文件。重试不允许换源。
async function openSource(root: string, relative: string, expected?: string) {
  const base = await realpath(root)
  const filename = path.join(base, relative.slice('static/'.length))
  const stat = await lstat(filename, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || stat.size < 1n || stat.size > 5n * 1024n ** 3n ||
    await realpath(filename) !== filename || (expected && identity(stat) !== expected))
    throw new CosMediaError('INVALID_UPLOAD')
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (identity(await file.stat({ bigint: true })) !== identity(stat)) throw new CosMediaError('INTEGRITY')
    return { file, filename, stamp: identity(stat), size: Number(stat.size) }
  } catch (error) {
    await file.close()
    throw error
  }
}

async function fingerprint(root: string, relative: string) {
  const { file, filename, stamp, size } = await openSource(root, relative)
  try {
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
    if (identity(await file.stat({ bigint: true })) !== stamp) throw new CosMediaError('INTEGRITY')
    return { filename, stamp, size, sha256: hash.digest('hex') }
  } finally { await file.close() }
}

/** 冲突或写入响应丢失后，同名、同长度都不足以确认成功，必须读回对比完整摘要。 */
async function verifyExisting(store: Store, key: string, size: number, sha256: string, signal: AbortSignal) {
  const remote = await store.read(key, { signal })
  if (remote.size !== size) {
    remote.body.destroy()
    throw new CosMediaError('CONFLICT')
  }
  const hash = createHash('sha256')
  for await (const chunk of remote.body) hash.update(chunk)
  if (hash.digest('hex') !== sha256) throw new CosMediaError('CONFLICT')
  return 'verified' as const
}

function retryable(error: unknown) {
  return error instanceof CosMediaError && (error.code === 'ABORTED' ||
    (error.code === 'REQUEST_FAILED' && (!error.statusCode || error.statusCode === 408 ||
      error.statusCode === 429 || error.statusCode >= 500)))
}

async function mirror(root: string, relative: string, getStore: () => Promise<Store>, retryMs: number) {
  const contentType = mediaTypes[path.extname(relative).toLowerCase()]
  if (!isSafeMediaPath(relative) || !/^static\/(uploads|images|videos|posters|merged|reference-images|seedance-refs|system)\//u.test(relative) ||
    !contentType || /\.(?:tmp|part)\./iu.test(relative)) throw new CosMediaError('INVALID_UPLOAD')
  const key = mediaObjectKey(relative)
  const { filename, stamp, size, sha256 } = await fingerprint(root, relative)
  const store = await getStore()
  for (let attempt = 0; ; attempt++) {
    const signal = AbortSignal.timeout(10 * 60_000)
    try {
      // 传输中断可能发生在 COS 提交成功之后。重试先确认，只有确定不存在才重新 PUT。
      if (attempt > 0) {
        try { return await verifyExisting(store, key, size, sha256, signal) }
        catch (error) {
          if (!(error instanceof CosMediaError && error.code === 'NOT_FOUND')) throw error
        }
      }
      const { file } = await openSource(root, relative, stamp)
      try {
        const body = file.createReadStream({ autoClose: false })
        try {
          // put 强制禁止覆盖，并验证发送流和云端读回内容。
          await store.put(key, { body, contentType, size, sha256, signal })
        } catch (error) {
          if (!(error instanceof CosMediaError && error.code === 'CONFLICT')) throw error
          return await verifyExisting(store, key, size, sha256, signal)
        } finally { body.destroy() }
        return 'uploaded' as const
      } finally { await file.close() }
    } catch (error) {
      if (attempt >= 2 || !retryable(error)) throw error
      await delay(retryMs * 2 ** attempt)
    } finally {
      if (identity(await lstat(filename, { bigint: true })) !== stamp) throw new CosMediaError('INTEGRITY')
    }
  }
}

/** 队列只保留相对路径，失败时保留原件并通过下一轮全量核对补齐。 */
export function createMediaMirror(root: string, getStore: () => Promise<Store>, options: {
  warn?: (message: string) => void; retryMs?: number
} = {}) {
  const slots = new ConcurrencyLimiter(2)
  const pending = new Map<string, Promise<Outcome>>()
  function failed(relative: string, reason: string): Outcome {
    const id = createHash('sha256').update(relative).digest('hex').slice(0, 16)
    const warn = options.warn ?? console.warn
    warn('[媒体镜像] 转存未确认，请核对原件与对象。编号 ' + id + '，错误 ' + reason)
    return 'failed'
  }
  return (relative: string): Promise<Outcome> => {
    const existing = pending.get(relative)
    if (existing) return existing
    if (pending.size >= 512) return Promise.resolve(failed(relative, 'QUEUE_FULL'))
    const job = slots.run(() => mirror(root, relative, getStore, options.retryMs ?? 500))
      .catch(error => failed(relative, error instanceof CosMediaError ? error.code : 'LOCAL_OR_CONFIG'))
      .finally(() => { pending.delete(relative) })
    pending.set(relative, job)
    return job
  }
}

const schedule = createMediaMirror(STORAGE_ROOT, getConfiguredCosMediaStore)

/** 使用已成功写入的实际磁盘路径。测试环境、默认本地模式均不加载凭据或启动传输。 */
export function mirrorStoredMedia(filename: string) {
  if (isTestProcess || process.env.HUOBAO_DESKTOP === '1' || process.env.MEDIA_COS_MIRROR !== 'true') return
  const relative = path.relative(STORAGE_ROOT, filename).split(path.sep).join('/')
  void schedule('static/' + relative)
}
