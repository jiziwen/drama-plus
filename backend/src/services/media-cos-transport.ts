import { lookup } from 'node:dns/promises'
import { constants, open } from 'node:fs/promises'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { Agent, request, type RequestOptions } from 'node:https'
import { isIPv4 } from 'node:net'
import type { Readable } from 'node:stream'
import COS from 'cos-nodejs-sdk-v5'
import { z } from 'zod'
import { isSafeMediaPath } from './media-object-key.js'

type Destination = { bucket: string; region: string }
type Resolver = (host: string) => Promise<string[]>
type Transport = (options: RequestOptions, receive: (response: IncomingMessage) => void) => ClientRequest
export type CosMediaConfig = Destination & { secretId: string; secretKey: string }

// 宿主机独立文件或同路径只读挂载。没有凭据时拒绝运行，不借用桌面安装包发布密钥。
export async function loadCosMediaConfig(): Promise<CosMediaConfig> {
  if (process.platform !== 'linux') throw new Error('请在受限的 Linux 环境中验证')
  const file = await open('/etc/drama-plus/media-cos.json', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== 0 || (info.mode & 0o077) !== 0 || info.size > 4096 || info.nlink !== 1)
      throw new Error('媒体配置文件权限或大小异常')
    const parsed = z.strictObject({
      region: z.literal('ap-chengdu'),
      bucket: z.string().regex(/^drama-plus-media-\d+$/),
      secretId: z.string().regex(/^[a-zA-Z0-9]{20,80}$/),
      secretKey: z.string().regex(/^[a-zA-Z0-9_+/=-]{20,128}$/),
    }).safeParse(JSON.parse(await file.readFile('utf8')))
    if (!parsed.success) throw new Error()
    return parsed.data
  } catch {
    throw new Error('无法安全读取媒体配置')
  } finally { await file.close() }
}
export type CosMediaRequest = (input: {
  method: 'HEAD' | 'GET' | 'PUT'
  key: string
  headers?: Record<string, string>
  body?: Readable
  signal?: AbortSignal
}) => Promise<IncomingMessage>

// 只接受本次成都轻量实例验证过的内网段。地址段变化须先在应用容器重新实测。
export async function resolveCosRoute({ bucket, region }: Destination, resolve: Resolver = async host =>
  (await lookup(host, { all: true, family: 4 })).map(row => row.address)) {
  if (region !== 'ap-chengdu' || !/^[a-z0-9][a-z0-9-]*-[0-9]+$/.test(bucket) || bucket.length > 60) {
    throw new Error('轻量对象存储配置无效')
  }
  const host = bucket + '.cos.' + region + '.myqcloud.com'
  const addresses = await resolve(host)
  if (!addresses.length || addresses.some(address => !isIPv4(address) || !address.startsWith('169.254.0.') ||
    address.endsWith('.0') || address.endsWith('.255'))) throw new Error('未确认成都 COS 内网线路，停止连接')
  return { host, address: addresses[0] }
}

function validateRequest({ method, key, headers = {}, body }: Parameters<CosMediaRequest>[0]) {
  const production = key.startsWith('prod/server/') && isSafeMediaPath(key.slice('prod/server/'.length))
  if (!production && !/^preflight\/[a-f0-9]{32}\.txt$/.test(key)) throw new Error('对象键越界')
  if (method === 'PUT') {
    if (headers['x-cos-forbid-overwrite'] !== 'true' || !body || !/^[1-9]\d*$/.test(headers['content-length'])) {
      throw new Error('拒绝未防覆盖或缺少长度的上传')
    }
  } else if (body || (method !== 'HEAD' && method !== 'GET')) throw new Error('操作未授权')
  const allowed = method === 'PUT' ? ['x-cos-forbid-overwrite', 'content-type', 'content-length']
    : method === 'GET' ? ['range'] : []
  if (Object.keys(headers).some(name => !allowed.includes(name))) throw new Error('拒绝额外请求头')
}

export function createCosMediaRequest(config: CosMediaConfig, network: {
  resolve?: Resolver; send?: Transport
} = {}): CosMediaRequest {
  const agent = new Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 2, timeout: 60_000 })
  return async input => {
    validateRequest(input)
    const { method, key, body, signal } = input
    const headers = { ...input.headers }
    signal?.throwIfAborted()
    const { host, address } = await resolveCosRoute(config, network.resolve)
    signal?.throwIfAborted()
    // SDK 的 Method 类型漏列 HEAD。签名使用未编码的键，线上传输只编码一次。
    const authorization = COS.getAuthorization({
      SecretId: config.secretId, SecretKey: config.secretKey, Method: method as COS.Method,
      Key: key, Headers: { host, ...headers }, Expires: 300,
    })
    const urlPath = '/' + key.split('/').map(encodeURIComponent).join('/')
    // 连接已核验的 IP，TLS 校验及签名仍使用真实域名。独立 Agent 不继承模型出口代理，不跟随重定向。
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = (network.send ?? request)({
        method, agent, hostname: address, servername: host, rejectUnauthorized: true, port: 443,
        path: urlPath, headers: { host, ...headers, authorization }, signal, timeout: 60_000,
      }, resolve)
      req.once('timeout', () => req.destroy(new Error('COS 请求超时')))
      req.once('error', reject)
      if (!body) { req.end(); return }
      const fail = () => req.destroy(new Error('COS 上传流中断'))
      body.once('error', fail)
      req.once('close', () => {
        body.removeListener('error', fail)
        if (!body.readableEnded) body.destroy()
      })
      body.pipe(req)
    })
  }
}
