import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Context } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { STORAGE_ROOT } from '../utils/paths.js'
import { CosMediaError } from './media-cos.js'
import { getConfiguredCosMediaStore } from './media-cos-configured.js'
import { mediaObjectKey, stableMediaPath } from './media-object-key.js'

type MediaReader = Pick<Awaited<ReturnType<typeof getConfiguredCosMediaStore>>, 'head' | 'read'>
export type MediaReadAccess = (c: Context, stable: string, mode: 'site' | 'signed') => Promise<boolean>
export type MissingCosMediaReader = ReturnType<typeof createMissingCosMediaReader>
const referenceMimeTypes: Record<string, string> = {
  '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.mov': 'video/quicktime', '.m4v': 'video/x-m4v',
  '.heic': 'image/heic', '.heif': 'image/heif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.md': 'text/markdown; charset=utf-8',
}

export function mediaContentType(file: string) {
  return referenceMimeTypes[path.extname(file).toLowerCase()] || getMimeType(file) || 'application/octet-stream'
}

// 本地静态服务会把目录、无权限和缺失都视作未命中。仅允许真实缺失的文件回源。
async function missingFile(stable: string) {
  let current = STORAGE_ROOT
  try {
    for (const part of stable.slice('static/'.length).split('/')) {
      current = path.join(current, part)
      if (!(await lstat(current)).isDirectory()) return false
    }
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

async function serveObject(c: Context, stable: string, store: MediaReader) {
  const key = mediaObjectKey(stable)
  const signal = c.req.raw.signal
  const range = c.req.method === 'GET' ? c.req.header('Range') : undefined
  const headers = {
    'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff',
  }
  try {
    const result = c.req.method === 'HEAD'
      ? { ...await store.head(key, { signal }), body: undefined }
      : await store.read(key, { range, signal })
    // 按字节限制转换层队列。默认按块计数会使长视频在慢速连接上大量预读。
    const body = result.body ? Readable.toWeb(result.body, {
      strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength },
    }) as ReadableStream<Uint8Array> : null
    return new Response(body, {
      status: result.statusCode,
      headers: {
        ...headers, 'Content-Type': mediaContentType(stable), 'Content-Length': String(result.contentLength),
        ...(result.contentRange && { 'Content-Range': result.contentRange }),
      },
    })
  } catch (error) {
    if (!(error instanceof CosMediaError) || error.code !== 'INVALID_RANGE') throw error
    // COS 的 416 不一定包含总长度，本站响应保持原有 Content-Range 格式。
    const total = error.contentRange ?? `bytes */${(await store.head(key, { signal })).size}`
    return c.body(null, 416, { ...headers, 'Content-Range': total })
  }
}

/** 只能从已校验站点身份或参考签名的入口调用，不接受客户端传入桶、对象键或 URL。 */
export function createMissingCosMediaReader(allowed: MediaReadAccess, load: () => Promise<MediaReader> = getConfiguredCosMediaStore) {
  return async (c: Context, input: string, mode: 'site' | 'signed') => {
    if (process.env.MEDIA_COS_READ_FALLBACK !== 'true' || !['GET', 'HEAD'].includes(c.req.method)) return
    const stable = stableMediaPath(input)
    if (!stable || /\.(?:part|tmp)(?:\.|$)/iu.test(stable) || !await missingFile(stable)) return
    try {
      if (!await allowed(c, stable, mode)) return
      return await serveObject(c, stable, await load())
    } catch (error) {
      if (error instanceof CosMediaError && error.code === 'NOT_FOUND') return
      // 不泄露密钥、桶域名或请求详情，也不把权限及线路故障当作文件缺失。
      return c.text('媒体暂不可用', 503, { 'Cache-Control': 'private, no-store' })
    }
  }
}

