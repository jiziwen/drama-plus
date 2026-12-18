import { getAgyCliMaxConcurrency } from './agy-cli-access.js'

export interface AgyCliModelOption {
  id: string
  label: string
}

export interface AgyCliUsage {
  inputTokens?: number
  outputTokens?: number
  thinkingTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
  contextTokens?: number
  contextRatio?: number
}

export interface AgyCliStreamResult {
  conversationId: string
  status: string
  text: string
  finishedReason?: string
  usage: AgyCliUsage
  durationSeconds?: number
}

export class AgyCliError extends Error {
  constructor(
    message: string,
    readonly code: 'UNAVAILABLE' | 'AUTH' | 'RATE_LIMIT' | 'FORBIDDEN' | 'TRANSIENT' | 'ABORTED' | 'FAILED' = 'FAILED',
    readonly statusCode = 502,
  ) {
    super(message)
    this.name = 'AgyCliError'
  }
}

export const FALLBACK_AGY_MODELS: readonly AgyCliModelOption[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
]

export const AGY_PROCESS_ENV_KEYS = [
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME',
  'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'USER', 'LOGNAME', 'PATH', 'SYSTEMROOT', 'LANG', 'LC_ALL',
  'TMPDIR', 'TEMP', 'TMP', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
] as const

export function parseMacScutilProxyOutput(output: string): string | null {
  const httpsEnabled = /\bHTTPSEnable\s*:\s*1\b/u.test(output)
  const httpsHost = /\bHTTPSProxy\s*:\s*(\S+)/u.exec(output)?.[1]
  const httpsPort = /\bHTTPSPort\s*:\s*(\d+)/u.exec(output)?.[1]
  if (httpsEnabled && httpsHost && httpsPort) {
    return `http://${httpsHost}:${httpsPort}`
  }
  const httpEnabled = /\bHTTPEnable\s*:\s*1\b/u.test(output)
  const httpHost = /\bHTTPProxy\s*:\s*(\S+)/u.exec(output)?.[1]
  const httpPort = /\bHTTPPort\s*:\s*(\d+)/u.exec(output)?.[1]
  if (httpEnabled && httpHost && httpPort) {
    return `http://${httpHost}:${httpPort}`
  }
  const socksEnabled = /\bSOCKSEnable\s*:\s*1\b/u.test(output)
  const socksHost = /\bSOCKSProxy\s*:\s*(\S+)/u.exec(output)?.[1]
  const socksPort = /\bSOCKSPort\s*:\s*(\d+)/u.exec(output)?.[1]
  if (socksEnabled && socksHost && socksPort) {
    return `socks5://${socksHost}:${socksPort}`
  }
  return null
}

const DIRECT_PROXY_RE = /^(?:direct|none|off)$/iu

export function applyAgyProxyEnv(
  targetEnv: NodeJS.ProcessEnv,
  sourceEnv: NodeJS.ProcessEnv,
  macSystemProxy: string | null,
): string | null {
  const explicit = sourceEnv.AGY_HTTPS_PROXY?.trim()
  if (explicit) {
    if (DIRECT_PROXY_RE.test(explicit)) {
      delete targetEnv.HTTP_PROXY
      delete targetEnv.HTTPS_PROXY
      delete targetEnv.ALL_PROXY
      delete targetEnv.http_proxy
      delete targetEnv.https_proxy
      delete targetEnv.all_proxy
      return null
    }
    targetEnv.HTTPS_PROXY = explicit
    targetEnv.HTTP_PROXY = explicit
    targetEnv.https_proxy = explicit
    targetEnv.http_proxy = explicit
    delete targetEnv.ALL_PROXY
    delete targetEnv.all_proxy
    if (!targetEnv.NO_PROXY && !targetEnv.no_proxy) {
      targetEnv.NO_PROXY = 'localhost,127.0.0.1,::1'
      targetEnv.no_proxy = 'localhost,127.0.0.1,::1'
    }
    return explicit
  }

  // On macOS, prefer the live system proxy over inherited shell HTTPS_PROXY
  // (long-lived terminals often carry stale ports like 7890 after proxy switches).
  const resolvedProxy = macSystemProxy
    || sourceEnv.HTTPS_PROXY?.trim()
    || sourceEnv.https_proxy?.trim()
    || sourceEnv.HTTP_PROXY?.trim()
    || sourceEnv.http_proxy?.trim()
    || null

  if (resolvedProxy) {
    targetEnv.HTTPS_PROXY = resolvedProxy
    targetEnv.HTTP_PROXY = resolvedProxy
    targetEnv.https_proxy = resolvedProxy
    targetEnv.http_proxy = resolvedProxy
    delete targetEnv.ALL_PROXY
    delete targetEnv.all_proxy
    if (!targetEnv.NO_PROXY && !targetEnv.no_proxy) {
      targetEnv.NO_PROXY = 'localhost,127.0.0.1,::1'
      targetEnv.no_proxy = 'localhost,127.0.0.1,::1'
    }
  }
  return resolvedProxy
}

function stripAnsiAndControl(value: string): string {
  return value
    .replace(/\u001b\[[0-9;]*[A-Za-z]/gu, '')
    .replace(/\r/gu, '\n')
}

export function parseAgyModelsOutput(raw: string): AgyCliModelOption[] {
  const cleaned = stripAnsiAndControl(raw)
  const models: AgyCliModelOption[] = []
  const seen = new Set<string>()
  for (const line of cleaned.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (/^(fetching|error:|warning:|usage:|⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏)/iu.test(trimmed)) continue
    const match = /^([a-z0-9][a-z0-9._-]{2,80})\s{2,}(.+)$/iu.exec(trimmed)
    if (!match) continue
    const id = match[1]!.trim()
    const label = match[2]!.trim()
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    models.push({ id, label })
  }
  return models
}

export function classifyAgyError(message: string): AgyCliError {
  const lower = message.toLowerCase()
  if (/403|permission_denied|tos_violation|suspended|disabled in this account/u.test(lower)) {
    return new AgyCliError(`Antigravity 账号权限受限，已停止重试：${message}`, 'FORBIDDEN', 403)
  }
  if (/429|rate[_\s-]?limit|quota|exhausted|too many requests|resource_exhausted/u.test(lower)) {
    return new AgyCliError(`Antigravity 配额不足或触发限流，请稍后再试：${message}`, 'RATE_LIMIT', 429)
  }
  if (/not logged in|unauthenticated|401|login required|token source/u.test(lower)) {
    return new AgyCliError('本机 Antigravity CLI 尚未登录，请先在终端运行 `agy` 完成登录。', 'AUTH', 401)
  }
  if (/timed?\s*out|deadline exceeded|print-timeout/u.test(lower)) {
    return new AgyCliError(`Antigravity CLI 响应超时：${message}`, 'FAILED', 504)
  }
  if (/eof|econnreset|tls|ssl_error|connection reset|unexpected eof|eligibility check failed/u.test(lower)) {
    return new AgyCliError(`Antigravity CLI 网络握手失败（请检查本机代理节点稳定性）：${message}`, 'TRANSIENT', 502)
  }
  return new AgyCliError(message || 'Antigravity CLI 执行失败', 'FAILED', 502)
}

export function isRetryablePreTurnError(error: unknown): boolean {
  return error instanceof AgyCliError && error.code === 'TRANSIENT'
}

export function createAgyConcurrencyLimiter(getLimit: () => number = getAgyCliMaxConcurrency) {
  let active = 0
  const waiters: Array<{
    grant: () => void
    signal?: AbortSignal
    onAbort?: () => void
  }> = []

  const release = () => {
    active = Math.max(0, active - 1)
    while (waiters.length > 0 && active < getLimit()) {
      const next = waiters.shift()!
      if (next.signal && next.onAbort) next.signal.removeEventListener('abort', next.onAbort)
      if (next.signal?.aborted) continue
      active++
      next.grant()
    }
  }

  return {
    acquire(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) {
        return Promise.reject(new AgyCliError('任务已取消', 'ABORTED', 499))
      }
      if (active < getLimit()) {
        active++
        return Promise.resolve(release)
      }
      return new Promise<() => void>((resolve, reject) => {
        const waiter: (typeof waiters)[number] = {
          grant: () => resolve(release),
          signal,
        }
        if (signal) {
          waiter.onAbort = () => {
            const idx = waiters.indexOf(waiter)
            if (idx >= 0) waiters.splice(idx, 1)
            reject(new AgyCliError('任务已取消', 'ABORTED', 499))
          }
          signal.addEventListener('abort', waiter.onAbort, { once: true })
        }
        waiters.push(waiter)
      })
    },
    get activeCount() { return active },
    get queuedCount() { return waiters.length },
  }
}
