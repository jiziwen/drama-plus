import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgyEvent, AgyRunOptions, AgyRunResult, AgyUsage } from './types.js'

const AGY_ENV_KEYS = [
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME',
  'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'USER', 'LOGNAME', 'PATH', 'SYSTEMROOT', 'LANG', 'LC_ALL',
  'TMPDIR', 'TEMP', 'TMP', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
] as const

function parseMacScutilProxyOutput(output: string): string | null {
  const httpsEnabled = /\bHTTPSEnable\s*:\s*1\b/u.test(output)
  const httpsHost = /\bHTTPSProxy\s*:\s*(\S+)/u.exec(output)?.[1]
  const httpsPort = /\bHTTPSPort\s*:\s*(\d+)/u.exec(output)?.[1]
  if (httpsEnabled && httpsHost && httpsPort) return `http://${httpsHost}:${httpsPort}`
  const httpEnabled = /\bHTTPEnable\s*:\s*1\b/u.test(output)
  const httpHost = /\bHTTPProxy\s*:\s*(\S+)/u.exec(output)?.[1]
  const httpPort = /\bHTTPPort\s*:\s*(\d+)/u.exec(output)?.[1]
  if (httpEnabled && httpHost && httpPort) return `http://${httpHost}:${httpPort}`
  return null
}

function applyProxyEnv(targetEnv: NodeJS.ProcessEnv, sourceEnv: NodeJS.ProcessEnv, macProxy: string | null): void {
  const explicit = sourceEnv.AGY_HTTPS_PROXY?.trim()
  const resolved = explicit && /^(?:direct|none|off)$/iu.test(explicit)
    ? null
    : (explicit || macProxy || sourceEnv.HTTPS_PROXY?.trim() || sourceEnv.https_proxy?.trim() || null)
  if (resolved) {
    targetEnv.HTTPS_PROXY = resolved
    targetEnv.HTTP_PROXY = resolved
    targetEnv.https_proxy = resolved
    targetEnv.http_proxy = resolved
    delete targetEnv.ALL_PROXY
    delete targetEnv.all_proxy
    if (!targetEnv.NO_PROXY && !targetEnv.no_proxy) {
      targetEnv.NO_PROXY = 'localhost,127.0.0.1,::1'
      targetEnv.no_proxy = 'localhost,127.0.0.1,::1'
    }
  }
}

export const DEFAULT_ORCHESTRATOR_MODEL = 'gemini-4-neon-high'
export const DEFAULT_AGY_CONCURRENCY = 5
export const MAX_SAFE_AGY_CONCURRENCY = 8

const RATE_LIMIT_RE = /429|rate[_\s-]?limit|quota|exhausted|too many requests|resource_exhausted|individual quota reached/iu
const TRANSIENT_RE = /eof|econnreset|tls|ssl_error|connection reset|unexpected eof|network issue|timed?\s*out|unauthenticated|code\s+401/iu
const FORBIDDEN_RE = /403|permission_denied|tos_violation|suspended|disabled in this account/iu

let cachedMacProxy: { expiresAt: number; value: string | null } | null = null

export function resolveLocalAgyBinary(): string {
  const configured = process.env.AGY_CLI_BIN?.trim()
  const candidate = configured || path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy')
  fs.accessSync(candidate, fs.constants.X_OK)
  return candidate
}

/**
 * Parse strings like "Resets in 3m26s", "Resets in 45s", "retry after 90 seconds"
 * into milliseconds (capped cleanly between 15s and 10m).
 */
export function parseRateLimitCooldownMs(message: string, attempt: number): number {
  const hmMatch = /resets?\s+in\s+(?:(\d+)\s*h\s*)?(?:(\d+)\s*m\s*)?(?:(\d+)\s*s)?/iu.exec(message)
  if (hmMatch && (hmMatch[1] || hmMatch[2] || hmMatch[3])) {
    const hours = Number.parseInt(hmMatch[1] || '0', 10)
    const mins = Number.parseInt(hmMatch[2] || '0', 10)
    const secs = Number.parseInt(hmMatch[3] || '0', 10)
    const totalSec = hours * 3600 + mins * 60 + secs
    if (totalSec > 0) {
      return Math.min(10 * 60_000, Math.max(15_000, (totalSec + 8) * 1000))
    }
  }
  const secMatch = /retry[\s-]*after[:\s]+(\d+)/iu.exec(message)
  if (secMatch) {
    const secs = Number.parseInt(secMatch[1]!, 10)
    if (secs > 0) return Math.min(10 * 60_000, Math.max(15_000, (secs + 5) * 1000))
  }
  const backoffSec = Math.min(300, 30 * (2 ** Math.min(attempt, 3)))
  return backoffSec * 1000
}

async function detectMacProxy(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const now = Date.now()
  if (cachedMacProxy && cachedMacProxy.expiresAt > now) return cachedMacProxy.value
  const value = await new Promise<string | null>((resolve) => {
    execFile('/usr/sbin/scutil', ['--proxy'], { timeout: 2_000 }, (err, stdout) => {
      if (err || !stdout) return resolve(null)
      resolve(parseMacScutilProxyOutput(stdout))
    })
  })
  cachedMacProxy = { expiresAt: now + 60_000, value }
  return value
}

async function buildCleanEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {}
  for (const key of AGY_ENV_KEYS) {
    const val = process.env[key]
    if (val !== undefined) env[key] = val
  }
  const macProxy = process.env.AGY_HTTPS_PROXY?.trim() ? null : await detectMacProxy()
  applyProxyEnv(env, process.env, macProxy)
  return env
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('任务已取消'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('任务已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function toNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

export class LocalAgyPool {
  readonly maxConcurrent: number
  private active = 0
  private waiters: Array<() => void> = []
  private cooldownUntilMs = 0
  private onPoolChange?: (active: number, cooldownUntil?: string, reason?: string) => void

  constructor(
    maxConcurrent = DEFAULT_AGY_CONCURRENCY,
    onPoolChange?: (active: number, cooldownUntil?: string, reason?: string) => void,
  ) {
    this.maxConcurrent = Math.min(MAX_SAFE_AGY_CONCURRENCY, Math.max(1, Math.floor(maxConcurrent)))
    this.onPoolChange = onPoolChange
  }

  get activeCount(): number {
    return this.active
  }

  private notifyPool(reason?: string): void {
    const cd = this.cooldownUntilMs > Date.now() ? new Date(this.cooldownUntilMs).toISOString() : undefined
    this.onPoolChange?.(this.active, cd, reason)
  }

  private async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error('任务已取消')
    while (true) {
      const waitCd = this.cooldownUntilMs - Date.now()
      if (waitCd > 0) {
        await sleepAbortable(Math.min(waitCd, 5_000), signal)
        continue
      }
      if (this.active < this.maxConcurrent) {
        this.active++
        this.notifyPool()
        return () => {
          this.active = Math.max(0, this.active - 1)
          this.notifyPool()
          const next = this.waiters.shift()
          if (next) next()
        }
      }
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = () => {
          const idx = this.waiters.indexOf(wake)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(new Error('任务已取消'))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        this.waiters.push(wake)
      })
    }
  }

  private triggerGlobalCooldown(ms: number, reason: string): void {
    const until = Date.now() + ms
    if (until > this.cooldownUntilMs) {
      this.cooldownUntilMs = until
      this.notifyPool(reason)
    }
  }

  async run(options: AgyRunOptions): Promise<AgyRunResult> {
    const maxRetries = options.maxRateLimitRetries ?? 4
    let lastError: Error | null = null

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const release = await this.acquire(options.signal)
      try {
        return await this.runOnce(options)
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        lastError = error
        const msg = error.message
        if (options.signal?.aborted || FORBIDDEN_RE.test(msg)) {
          throw error
        }
        if (RATE_LIMIT_RE.test(msg) && attempt < maxRetries) {
          const waitMs = parseRateLimitCooldownMs(msg, attempt)
          const waitSec = Math.round(waitMs / 1000)
          this.triggerGlobalCooldown(waitMs, `429 冷却 ${waitSec}s`)
          this.emitEvent(options, 'cooldown', `触发 429 限流，全池自动冷却 ${waitSec}s 后续跑（第 ${attempt + 1}/${maxRetries} 次）`)
          continue
        }
        if (TRANSIENT_RE.test(msg) && attempt < 2) {
          const waitMs = (attempt + 1) * 5_000
          this.emitEvent(options, 'retry', `瞬时网络波动，${waitMs / 1000}s 后重试：${msg.slice(0, 140)}`)
          await sleepAbortable(waitMs, options.signal)
          continue
        }
        throw error
      } finally {
        release()
      }
    }
    throw lastError ?? new Error('Agy 执行失败')
  }

  private emitEvent(options: AgyRunOptions, kind: AgyEvent['kind'], detail: string, conversationId?: string): void {
    options.onEvent?.({
      ts: new Date().toISOString(),
      stage: options.stage,
      label: options.label,
      kind,
      detail,
      ...(conversationId ? { conversationId } : {}),
    })
  }

  private async runOnce(options: AgyRunOptions): Promise<AgyRunResult> {
    const binary = resolveLocalAgyBinary()
    const env = await buildCleanEnv()
    fs.mkdirSync(options.cwd, { recursive: true })

    const model = options.model?.trim() || DEFAULT_ORCHESTRATOR_MODEL
    const timeoutSec = Math.max(60, options.timeoutSec ?? 900)
    const args: string[] = [
      '--model', model,
      '--mode', options.mode ?? 'auto',
      '--dangerously-skip-permissions',
      '--output-format', 'stream-json',
      '--print-timeout', `${timeoutSec}s`,
    ]
    if (options.effort) {
      args.push('--effort', options.effort)
    }
    if (options.conversationId) {
      args.push('--conversation', options.conversationId)
    }
    for (const dir of options.addDirs ?? []) {
      args.push('--add-dir', path.resolve(dir))
    }
    args.push('-p', options.prompt)

    this.emitEvent(options, 'init', `启动本机 agy (${model}${options.conversationId ? `, 续接 ${options.conversationId.slice(0, 8)}` : ''})`)

    return await new Promise<AgyRunResult>((resolve, reject) => {
      const child = spawn(binary, args, {
        cwd: options.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let settled = false
      let lineBuf = ''
      let stderrText = ''
      let seenConversationId = options.conversationId || ''
      const toolCalls: Array<{ name: string; durationSeconds?: number }> = []
      let finalResult: {
        conversationId: string
        status: string
        response: string
        error: string
        durationSeconds?: number
        numTurns: number
        usage: AgyUsage
      } | null = null

      const killChild = () => {
        if (child.killed || child.exitCode !== null) return
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        const t = setTimeout(() => {
          if (child.exitCode === null) {
            try { child.kill('SIGKILL') } catch { /* ignore */ }
          }
        }, 2_000)
        t.unref()
      }

      const hardTimer = setTimeout(() => {
        if (settled) return
        settled = true
        killChild()
        reject(new Error(`agy 执行超时（>${timeoutSec}s）`))
      }, (timeoutSec + 20) * 1000)
      hardTimer.unref()

      const onAbort = () => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        killChild()
        reject(new Error('任务已取消'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const handleLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) return
        let obj: Record<string, unknown>
        try {
          obj = JSON.parse(trimmed) as Record<string, unknown>
        } catch {
          return
        }
        if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
          seenConversationId = obj.conversation_id
          this.emitEvent(options, 'init', `会话就绪`, seenConversationId)
          return
        }
        if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
          const su = obj.step_update as Record<string, unknown>
          if (typeof su.conversation_id === 'string' && !seenConversationId) {
            seenConversationId = su.conversation_id
          }
          if (su.step_type === 'tool' && su.state === 'DONE' && typeof su.tool_name === 'string') {
            const dur = toNum(su.duration_seconds)
            toolCalls.push({ name: su.tool_name, durationSeconds: dur })
            this.emitEvent(options, 'tool', `工具 ${su.tool_name}${dur !== undefined ? ` (${dur.toFixed(1)}s)` : ''}`, seenConversationId)
          }
          return
        }
        if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
          const res = obj.result as Record<string, unknown>
          const u = (res.usage && typeof res.usage === 'object' ? res.usage : {}) as Record<string, unknown>
          finalResult = {
            conversationId: typeof res.conversation_id === 'string' ? res.conversation_id : seenConversationId,
            status: typeof res.status === 'string' ? res.status : '',
            response: typeof res.response === 'string' ? res.response : '',
            error: typeof res.error === 'string' ? res.error : '',
            durationSeconds: toNum(res.duration_seconds),
            numTurns: toNum(res.num_turns) ?? 1,
            usage: {
              inputTokens: toNum(u.input_tokens),
              outputTokens: toNum(u.output_tokens),
              thinkingTokens: toNum(u.thinking_tokens),
              cacheReadTokens: toNum(u.cache_read_tokens),
              totalTokens: toNum(u.total_tokens),
            },
          }
        }
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        lineBuf += chunk
        const parts = lineBuf.split('\n')
        lineBuf = parts.pop() ?? ''
        for (const p of parts) handleLine(p)
      })

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (stderrText.length < 10_000) stderrText += chunk
      })

      child.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        options.signal?.removeEventListener('abort', onAbort)
        reject(new Error(`无法启动本机 agy：${err.message}`))
      })

      child.on('close', (code) => {
        if (lineBuf.trim()) handleLine(lineBuf)
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        options.signal?.removeEventListener('abort', onAbort)

        if (finalResult && finalResult.status === 'SUCCESS') {
          this.emitEvent(
            options,
            'done',
            `完成 (${finalResult.durationSeconds?.toFixed(1) ?? '?'}s, ${toolCalls.length} 次工具调用)`,
            finalResult.conversationId,
          )
          resolve({
            conversationId: finalResult.conversationId || seenConversationId,
            status: finalResult.status,
            response: finalResult.response,
            durationSeconds: finalResult.durationSeconds,
            numTurns: finalResult.numTurns,
            usage: finalResult.usage,
            toolCalls,
          })
          return
        }

        const detail = (finalResult?.error || stderrText || `agy 异常退出 (code=${code ?? 'null'})`).trim()
        this.emitEvent(options, 'error', detail.slice(0, 260), seenConversationId)
        reject(new Error(detail))
      })
    })
  }
}
