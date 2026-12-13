import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Readable, Transform } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import type { CosMediaRequest } from './media-cos-transport.js'

const errors = {
  NOT_FOUND: '媒体对象不存在',
  FORBIDDEN: '媒体对象访问被拒绝',
  CONFLICT: '媒体对象冲突，禁止覆盖',
  INVALID_RANGE: '媒体读取范围无效',
  ABORTED: '媒体传输已取消',
  INTEGRITY: '媒体对象大小或摘要不一致',
  INVALID_UPLOAD: '媒体上传参数无效',
  INVALID_RESPONSE: '媒体存储响应无效',
  REQUEST_FAILED: '媒体传输失败',
}

/** 不携带原始异常、响应正文、签名头或对象键。 */
export class CosMediaError extends Error {
  constructor(readonly code: keyof typeof errors, readonly statusCode?: number, readonly contentRange?: string) {
    super(errors[code])
    this.name = 'CosMediaError'
  }
}

type RequestOptions = { signal?: AbortSignal }
export type CosMediaUpload = RequestOptions & {
  body: Readable
  size: number
  sha256: string
  contentType: string
}

function failure(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return new CosMediaError('ABORTED')
  return error instanceof CosMediaError ? error : new CosMediaError('REQUEST_FAILED')
}

function responseError(response: IncomingMessage) {
  const status = response.statusCode
  if (status === 403) return new CosMediaError('FORBIDDEN', status)
  if (status === 404) return new CosMediaError('NOT_FOUND', status)
  if (status === 409) return new CosMediaError('CONFLICT', status)
  if (status === 416) {
    const range = response.headers['content-range']
    const size = /^bytes \*\/(\d{1,16})$/.exec(range ?? '')?.[1]
    return new CosMediaError('INVALID_RANGE', status, Number.isSafeInteger(Number(size)) ? range : undefined)
  }
  return new CosMediaError('REQUEST_FAILED', status)
}

function parseRange(range: string) {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(range)
  if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2])) ||
      (!match[1] ? Number(match[2]) === 0 : match[2] && Number(match[1]) > Number(match[2]))) {
    throw new CosMediaError('INVALID_RANGE', 416)
  }
  return { start: match[1] ? Number(match[1]) : undefined, end: match[2] ? Number(match[2]) : undefined }
}

function metadata(response: IncomingMessage, range?: ReturnType<typeof parseRange>) {
  const { headers, statusCode } = response
  const contentLength = Number(headers['content-length'])
  const rawRange = headers['content-range']
  if (!/^\d+$/.test(headers['content-length'] ?? '') || !Number.isSafeInteger(contentLength) ||
      (statusCode === 200 && rawRange !== undefined) || (statusCode === 206 && !range)) {
    throw new CosMediaError('INVALID_RESPONSE')
  }
  const base = { contentLength, contentType: headers['content-type'], etag: headers.etag }
  if (!range) return { ...base, statusCode: 200, size: contentLength, contentRange: undefined }

  // COS 可对覆盖整个对象的范围返回 200。仅当确实覆盖全量时才转换为 206。
  const actual = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(rawRange ?? '')
  const size = statusCode === 206 ? Number(actual?.[3]) : contentLength
  const start = range.start ?? Math.max(0, size - range.end!)
  const end = range.start === undefined ? size - 1 : Math.min(range.end ?? size - 1, size - 1)
  if (!Number.isSafeInteger(size) || start > end || end - start + 1 !== contentLength ||
      (statusCode === 206 && (Number(actual?.[1]) !== start || Number(actual?.[2]) !== end))) {
    throw new CosMediaError('INVALID_RESPONSE')
  }
  return { ...base, statusCode: 206, size, contentRange: `bytes ${start}-${end}/${size}` }
}

function readBody(response: IncomingMessage, remaining: number, signal?: AbortSignal): Readable {
  const body = new Transform({
    transform(chunk, _encoding, done) {
      remaining -= chunk.length
      if (remaining < 0) return done(new CosMediaError('INTEGRITY'))
      done(null, chunk)
    },
    flush(done) { done(remaining === 0 ? null : new CosMediaError('INTEGRITY')) },
  })
  const cancel = () => body.destroy(new CosMediaError('ABORTED'))
  signal?.addEventListener('abort', cancel, { once: true })
  // 下游只读取部分数据或直接取消时也必须关闭上游连接。
  body.on('error', () => response.destroy())
  body.once('close', () => {
    signal?.removeEventListener('abort', cancel)
    response.destroy()
  })
  response.on('error', () => body.destroy(failure(undefined, signal)))
  response.once('close', () => {
    if (!response.readableEnded) body.destroy(failure(undefined, signal))
  })
  response.pipe(body)
  return body
}

function checkedUpload({ size, sha256 }: CosMediaUpload) {
  const hash = createHash('sha256')
  let bytes = 0
  let lastByte: Buffer | undefined
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      if (bytes > size) return done(new CosMediaError('INTEGRITY'))
      hash.update(chunk)
      // 在确认流结束且摘要匹配前不发最后一字节，避免服务端提前收齐 Content-Length。
      if (bytes === size && chunk.length) {
        lastByte = Buffer.from(chunk.subarray(-1))
        return done(null, chunk.subarray(0, -1))
      }
      done(null, chunk)
    },
    flush(done) {
      if (bytes !== size || hash.digest('hex') !== sha256) return done(new CosMediaError('INTEGRITY'))
      done(null, lastByte)
    },
  })
}

/** 只用于经确认支持防覆盖、未开启版本控制的私有桶。调用方提供已映射的对象键。 */
export function createCosMediaStore(request: CosMediaRequest) {
  async function send(input: Parameters<CosMediaRequest>[0]) {
    const { signal, method } = input
    let response: IncomingMessage | undefined
    try {
      signal?.throwIfAborted()
      response = await request(input)
      signal?.throwIfAborted()
      if (response.statusCode !== 200 && !(method === 'GET' && response.statusCode === 206)) {
        throw responseError(response)
      }
      // 接入读取监听前已断开的响应不会再次触发 close。
      if (response.destroyed && !response.readableEnded) throw new CosMediaError('REQUEST_FAILED')
      if (method !== 'GET') {
        response.resume()
        await finished(response, { cleanup: true, signal })
      }
      return response
    } catch (error) {
      response?.destroy()
      throw failure(error, signal)
    }
  }

  async function head(key: string, { signal }: RequestOptions = {}) {
    return metadata(await send({ method: 'HEAD', key, signal }))
  }

  async function read(key: string, { range, signal }: RequestOptions & { range?: string } = {}) {
    const parsed = range === undefined ? undefined : parseRange(range)
    const response = await send({ method: 'GET', key, headers: range ? { range } : undefined, signal })
    try {
      signal?.throwIfAborted()
      const info = metadata(response, parsed)
      return { ...info, body: readBody(response, info.contentLength, signal) }
    } catch (error) {
      response.destroy()
      throw failure(error, signal)
    }
  }

  async function put(key: string, input: CosMediaUpload) {
    const { body, size, contentType, sha256, signal } = input
    if (!Number.isSafeInteger(size) || size < 1 || size > 5 * 1024 ** 3 ||
        !/^[a-f0-9]{64}$/.test(sha256) || !/^[\w.+-]{1,127}\/[\w.+-]{1,127}$/.test(contentType)) {
      throw new CosMediaError('INVALID_UPLOAD')
    }
    const cancel = new AbortController()
    const uploadSignal = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal
    const upload = checkedUpload(input)
    try {
      const headers = { 'content-length': String(size), 'content-type': contentType, 'x-cos-forbid-overwrite': 'true' }
      await Promise.all([
        send({ method: 'PUT', key, headers, body: upload, signal: uploadSignal }),
        pipeline(body, upload, { signal: uploadSignal }),
      ])
    } catch (error) {
      cancel.abort()
      // 校验流报错会同步中止 HTTPS 请求，传输层有可能先报告断连。
      throw failure(upload.errored instanceof CosMediaError ? upload.errored : error, signal)
    }

    // 对象已提交后再经同一受限连接读回。校验失败的对象留给迁移清单复核。
    const { body: stored, ...info } = await read(key, { signal })
    if (info.size !== size) {
      stored.destroy()
      throw new CosMediaError('INTEGRITY')
    }
    const hash = createHash('sha256')
    for await (const chunk of stored) hash.update(chunk)
    if (hash.digest('hex') !== sha256) throw new CosMediaError('INTEGRITY')
    return { ...info, sha256 }
  }

  return { head, read, put }
}
