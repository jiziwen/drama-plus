import { createHash, createHmac, randomUUID } from 'node:crypto'

const DEFAULT_BASE_URL = 'https://jimeng.jianying.com'
const CONTENT_TYPE = 'application/json'

export interface JimengOpenApiCredentials {
  accessKey: string
  secretKey: string
}

export interface JimengOpenApiResponse<T> {
  code: string
  message: string
  request_id?: string
  data: T
}

/** Includes the upstream request ID and business code for troubleshooting. */
export class JimengOpenApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly requestId?: string,
    public readonly response?: unknown,
  ) {
    super(message)
    this.name = 'JimengOpenApiError'
  }
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** Sort decoded query keys and values before encoding, as in the provider's signing examples. */
export function canonicalJimengQuery(query: URLSearchParams): string {
  const entries = Array.from(query.entries()).sort(([keyA, valueA], [keyB, valueB]) => {
    if (keyA !== keyB) return keyA < keyB ? -1 : 1
    return valueA === valueB ? 0 : valueA < valueB ? -1 : 1
  })
  return entries.map(([key, value]) => `${rfc3986Encode(key)}=${rfc3986Encode(value)}`).join('&')
}

export function signJimengOpenApiRequest(options: {
  method: string
  url: URL
  body: string
  credentials: JimengOpenApiCredentials
  timestamp: string
  nonce: string
}): Record<string, string> {
  const { method, url, body, credentials, timestamp, nonce } = options
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex')
  const stringToSign = [method.toUpperCase(), url.pathname, canonicalJimengQuery(url.searchParams), CONTENT_TYPE,
    bodyHash, timestamp, nonce, credentials.accessKey].join('\n')
  const signature = createHmac('sha256', credentials.secretKey).update(stringToSign, 'utf8').digest('base64url')
  return {
    'Content-Type': CONTENT_TYPE,
    'X-Agent-Access-Key': credentials.accessKey,
    'X-Agent-Timestamp': timestamp,
    'X-Agent-Nonce': nonce,
    'X-Agent-Body-SHA256': bodyHash,
    'X-Agent-Signature-Method': 'HMAC-SHA256',
    'X-Agent-Version': 'v1',
    'X-Agent-Signature': signature,
  }
}

export class JimengOpenApiClient {
  private readonly baseUrl: URL

  constructor(
    private readonly credentials: JimengOpenApiCredentials,
    options: { baseUrl?: string, fetch?: typeof fetch } = {},
  ) {
    if (!credentials.accessKey.trim() || !credentials.secretKey.trim()) throw new Error('即梦 OpenAPI 需要 Access Key 和 Secret Key')
    this.baseUrl = new URL(options.baseUrl ?? DEFAULT_BASE_URL)
    if (this.baseUrl.protocol !== 'https:' && this.baseUrl.protocol !== 'http:') throw new Error('无效的即梦 OpenAPI 地址')
    this.fetch = options.fetch ?? globalThis.fetch
  }

  private readonly fetch: typeof fetch

  async post<T>(path: string, input: unknown, options: { signal?: AbortSignal } = {}): Promise<JimengOpenApiResponse<T>> {
    // Paths are relative to the configured origin and must never redirect credentials to another host.
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('无效的即梦 OpenAPI 路径')
    const url = new URL(path, this.baseUrl)
    if (url.origin !== this.baseUrl.origin) throw new Error('无效的即梦 OpenAPI 路径')
    const body = JSON.stringify(input)
    if (body === undefined) throw new Error('无效的即梦 OpenAPI 请求内容')
    const headers = signJimengOpenApiRequest({
      method: 'POST', url, body, credentials: this.credentials,
      timestamp: String(Math.floor(Date.now() / 1000)), nonce: randomUUID(),
    })
    const response = await this.fetch(url, { method: 'POST', headers, body, signal: options.signal, redirect: 'error' })
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new JimengOpenApiError(`即梦 OpenAPI 返回了无效响应（HTTP ${response.status}）`, response.status)
    }
    const envelope = payload && typeof payload === 'object' ? payload as Partial<JimengOpenApiResponse<T>> : undefined
    const code = envelope?.code == null ? undefined : String(envelope.code)
    const message = typeof envelope?.message === 'string' ? envelope.message : '未知错误'
    const requestId = typeof envelope?.request_id === 'string' ? envelope.request_id : undefined
    if (!response.ok || code !== '0') {
      throw new JimengOpenApiError(`即梦 OpenAPI 请求失败：${message}`, response.status, code, requestId, payload)
    }
    return envelope as JimengOpenApiResponse<T>
  }
}
