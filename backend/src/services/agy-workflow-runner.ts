import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_AGY_CLI_MODEL, resolveAgyCliBinary } from './agy-cli-access.js'
import { AGY_PROCESS_ENV_KEYS, applyAgyProxyEnv, parseMacScutilProxyOutput } from './agy-cli-protocol.js'

export interface AgyWorkflowEvent {
  ts: string
  label: string
  kind: 'init' | 'tool' | 'info' | 'retry' | 'cooldown' | 'done' | 'error'
  detail: string
  conversationId?: string
}

export interface AgyWorkflowToolTrace {
  ts: string
  name: string
  target?: string
  durationSeconds?: number
}

export interface AgyWorkflowUsage {
  inputTokens?: number
  outputTokens?: number
  thinkingTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
  contextTokens?: number
  contextRatio?: number
}

export const AGY_CONTEXT_WINDOW_TOKENS = 260_000
export const AGY_MAX_CONTEXT_RATIO = 0.60

export function shouldRotateAgyContext(usage?: AgyWorkflowUsage, maxRatio = AGY_MAX_CONTEXT_RATIO): boolean {
  return Boolean(usage?.contextRatio !== undefined && usage.contextRatio >= maxRatio)
}

export interface AgyAgentRunOptions {
  label: string
  prompt: string
  cwd: string
  model?: string
  mode?: 'auto' | 'accept-edits' | 'plan'
  disableCommands?: boolean
  addDirs?: string[]
  conversationId?: string
  timeoutSec?: number
  maxRateLimitRetries?: number
  signal?: AbortSignal
  onEvent?: (ev: AgyWorkflowEvent) => void
  onDelta?: (delta: string, cid: string) => void
  onTool?: (trace: AgyWorkflowToolTrace, cid: string) => void
  onUsage?: (usage: AgyWorkflowUsage, cid: string) => void
}

export interface AgyAgentRunResult {
  conversationId: string
  response: string
  durationSeconds?: number
  toolCount: number
  usage?: AgyWorkflowUsage
}

const RATE_LIMIT_RE = /429|rate[_\s-]?limit|quota|exhausted|too many requests|resource_exhausted|individual quota reached/iu
const TRANSIENT_RE = /503|unavailable|overloaded|eof|econnreset|tls|ssl_error|connection reset|unexpected eof|network issue|timed?\s*out|unauthenticated|code\s+401|上游响应超过/iu
const FORBIDDEN_RE = /403|permission_denied|tos_violation|suspended|disabled in this account/iu

let macProxyCache: { expiresAt: number; value: string | null } | null = null

export function parseAgyCooldownMs(message: string, attempt: number): number {
  const m = /resets?\s+in\s+(?:(\d+)\s*h\s*)?(?:(\d+)\s*m\s*)?(?:(\d+)\s*s)?/iu.exec(message)
  if (m && (m[1] || m[2] || m[3])) {
    const secs = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)
    if (secs > 0) return Math.min(10 * 60_000, Math.max(15_000, (secs + 8) * 1000))
  }
  const secMatch = /retry[\s-]*after[:\s]+(\d+)/iu.exec(message)
  if (secMatch) {
    const secs = Number(secMatch[1])
    if (secs > 0) return Math.min(10 * 60_000, Math.max(15_000, (secs + 5) * 1000))
  }
  return Math.min(300, 30 * (2 ** Math.min(attempt, 3))) * 1000
}

async function detectMacProxy(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const now = Date.now()
  if (macProxyCache && macProxyCache.expiresAt > now) return macProxyCache.value
  const value = await new Promise<string | null>((resolve) => {
    execFile('/usr/sbin/scutil', ['--proxy'], { timeout: 2_000 }, (err, stdout) => {
      if (err || !stdout) return resolve(null)
      resolve(parseMacScutilProxyOutput(stdout))
    })
  })
  macProxyCache = { expiresAt: now + 60_000, value }
  return value
}

async function buildEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {}
  for (const key of AGY_PROCESS_ENV_KEYS) {
    const v = process.env[key]
    if (v !== undefined) env[key] = v
  }
  const macProxy = process.env.AGY_HTTPS_PROXY?.trim() ? null : await detectMacProxy()
  applyAgyProxyEnv(env, process.env, macProxy)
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

class GlobalAgyWorkflowPool {
  private maxConcurrent = 5
  private active = 0
  private waiters: Array<() => void> = []
  private cooldownUntilMs = 0

  setMaxConcurrency(limit: number): void {
    this.maxConcurrent = Math.min(8, Math.max(1, Math.floor(limit)))
    this.drainWaiters()
  }

  snapshot() {
    return {
      activeWorkers: this.active,
      maxConcurrency: this.maxConcurrent,
      cooldownUntil: this.cooldownUntilMs > Date.now() ? new Date(this.cooldownUntilMs).toISOString() : undefined,
    }
  }

  private drainWaiters(): void {
    while (this.active < this.maxConcurrent && this.waiters.length > 0 && this.cooldownUntilMs <= Date.now()) {
      const wake = this.waiters.shift()
      if (wake) wake()
    }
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
        return () => {
          this.active = Math.max(0, this.active - 1)
          this.drainWaiters()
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

  async run(options: AgyAgentRunOptions): Promise<AgyAgentRunResult> {
    const maxRetries = options.maxRateLimitRetries ?? 4
    let lastError: Error | null = null
    let resumeCid = options.conversationId

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const release = await this.acquire(options.signal)
      try {
        const isResumingAfterRetry = attempt > 0 && Boolean(resumeCid)
        return await this.runOnce({
          ...options,
          ...(resumeCid ? { conversationId: resumeCid } : {}),
          ...(isResumingAfterRetry
            ? { prompt: options.disableCommands
              ? '连接中断，请继续上一轮的文件编辑任务。写入指定文件后结束，后台自动校验，禁止执行终端命令。'
              : '刚才上游连接中断。你已完成前序阅读，请不要重复读取文件或冗长推演，直接把目标产物写入指定文件并执行校验脚本！' }
            : {}),
          onConversationId(cid) {
            if (cid) resumeCid = cid
          },
        })
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        lastError = error
        if (options.signal?.aborted || FORBIDDEN_RE.test(error.message)) throw error
        if (RATE_LIMIT_RE.test(error.message) && attempt < maxRetries) {
          const waitMs = parseAgyCooldownMs(error.message, attempt)
          this.cooldownUntilMs = Math.max(this.cooldownUntilMs, Date.now() + waitMs)
          this.emit(options, 'cooldown', `触发 429 限流，全池冷却 ${Math.round(waitMs / 1000)}s 后续跑（第 ${attempt + 1}/${maxRetries} 次）`)
          continue
        }
        if (TRANSIENT_RE.test(error.message) && attempt < 2) {
          this.emit(options, 'retry', `瞬时网络/认证波动，5s 后自动重试：${error.message.slice(0, 140)}`)
          await sleepAbortable(5_000, options.signal)
          continue
        }
        throw error
      } finally {
        release()
      }
    }
    throw lastError ?? new Error('本机 Agy Agent 执行失败')
  }

  private emit(options: AgyAgentRunOptions, kind: AgyWorkflowEvent['kind'], detail: string, conversationId?: string): void {
    options.onEvent?.({
      ts: new Date().toISOString(),
      label: options.label,
      kind,
      detail,
      ...(conversationId ? { conversationId } : {}),
    })
  }

  private async runOnce(options: AgyAgentRunOptions & { onConversationId?: (cid: string) => void }): Promise<AgyAgentRunResult> {
    const binary = resolveAgyCliBinary()
    const env = await buildEnv()
    fs.mkdirSync(options.cwd, { recursive: true })
    const model = options.model?.trim() || DEFAULT_AGY_CLI_MODEL
    const timeoutSec = Math.max(60, options.timeoutSec ?? 900)

    const args = [
      '--model', model,
      '--mode', options.mode ?? 'auto',
      ...(options.disableCommands
        ? ['--settings', JSON.stringify({ permissions: { deny: ['command(*)'] } })]
        : ['--dangerously-skip-permissions']),
      '--output-format', 'stream-json',
      '--print-timeout', `${timeoutSec}s`,
    ]
    if (options.conversationId) args.push('--conversation', options.conversationId)
    for (const dir of options.addDirs ?? []) args.push('--add-dir', path.resolve(dir))
    args.push('-p', options.prompt)

    this.emit(options, 'init', `启动本机 agy (${model}${options.conversationId ? `, 续接 ${options.conversationId.slice(0, 8)}` : ''})`)

    return await new Promise<AgyAgentRunResult>((resolve, reject) => {
      const child = spawn(binary, args, { cwd: options.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let settled = false
      let buf = ''
      let stderr = ''
      let cid = options.conversationId || ''
      let toolCount = 0
      let latestContextTokens = 0
      let lastActivityMs = Date.now()
      let lastThinkingEmitMs = 0
      let finalResult: { status: string; response: string; error: string; durationSeconds?: number; conversationId: string; usage?: AgyWorkflowUsage } | null = null

      const killChild = () => {
        if (child.killed || child.exitCode !== null) return
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        const t = setTimeout(() => { if (child.exitCode === null) try { child.kill('SIGKILL') } catch { /* ignore */ } }, 2_000)
        t.unref()
      }

      const hardTimer = setTimeout(() => {
        if (settled) return
        settled = true
        clearInterval(stallTimer)
        killChild()
        reject(new Error(`本机 Agy 执行超时（>${timeoutSec}s）`))
      }, (timeoutSec + 20) * 1000)
      hardTimer.unref()

      // Watchdog: detect silent upstream HTTP 503 hangs (>360s with zero stream events)
      const stallTimer = setInterval(() => {
        if (settled) return
        const idleSec = Math.round((Date.now() - lastActivityMs) / 1000)
        if (idleSec >= 360) {
          settled = true
          clearTimeout(hardTimer)
          clearInterval(stallTimer)
          killChild()
          this.emit(options, 'retry', `上游响应超过 ${idleSec}s 无返回（疑似 503 挂起），自动中止并续接重试`, cid)
          reject(new Error(`上游响应超过 ${idleSec}s 无返回（503 挂起）`))
        } else if (idleSec >= 45 && idleSec % 45 < 15) {
          this.emit(options, 'info', `模型深度思考/生成中（已等待 ${idleSec}s）…`, cid)
        }
      }, 15_000)
      stallTimer.unref()

      const onAbort = () => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        clearInterval(stallTimer)
        killChild()
        reject(new Error('任务已取消'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const handleLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) return
        let obj: Record<string, unknown>
        try { obj = JSON.parse(trimmed) as Record<string, unknown> } catch { return }
        lastActivityMs = Date.now()
        if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
          cid = obj.conversation_id
          options.onConversationId?.(cid)
          this.emit(options, 'init', '会话就绪', cid)
        } else if (obj.event === 'error') {
          const errMsg = typeof obj.error === 'string' ? obj.error : JSON.stringify(obj).slice(0, 180)
          this.emit(options, 'error', `上游事件报错：${errMsg.slice(0, 180)}`, cid)
        } else if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
          const su = obj.step_update as Record<string, unknown>
          if (typeof su.conversation_id === 'string' && !cid) cid = su.conversation_id
          if (typeof su.error === 'string' && su.error.trim()) {
            this.emit(options, 'retry', `上游波动：${su.error.trim().slice(0, 180)}`, cid)
          }
          if (su.step_type === 'thinking' && Date.now() - lastThinkingEmitMs > 12_000) {
            lastThinkingEmitMs = Date.now()
            this.emit(options, 'info', '模型深度思考规划中…', cid)
          }
          if (su.usage && typeof su.usage === 'object') {
            const suU = su.usage as Record<string, unknown>
            const turnCtx =
              (typeof suU.input_tokens === 'number' ? suU.input_tokens : 0) +
              (typeof suU.cache_read_tokens === 'number' ? suU.cache_read_tokens : 0) +
              (typeof suU.output_tokens === 'number' ? suU.output_tokens : 0)
            if (turnCtx > 0) {
              latestContextTokens = turnCtx
              options.onUsage?.({
                contextTokens: latestContextTokens,
                contextRatio: Math.min(1, latestContextTokens / AGY_CONTEXT_WINDOW_TOKENS),
              }, cid)
            }
          }
          if (su.step_type === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta.length > 0) {
            options.onDelta?.(su.text_delta, cid)
          }
          if (su.step_type === 'tool' && (su.state === 'RUNNING' || su.state === 'IN_PROGRESS') && typeof su.tool_name === 'string') {
            this.emit(options, 'info', `正在执行工具 ${su.tool_name}…`, cid)
          }
          if (su.step_type === 'tool' && su.state === 'DONE' && typeof su.tool_name === 'string') {
            toolCount++
            const dur = typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined
            const info = (su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : {}) as Record<string, unknown>
            const params = (info.parameters && typeof info.parameters === 'object' ? info.parameters : {}) as Record<string, unknown>
            const rawTarget = params.Path || params.path || params.CommandLine || params.command || params.query
            const target = typeof rawTarget === 'string' ? rawTarget.slice(0, 120) : undefined
            const trace: AgyWorkflowToolTrace = { ts: new Date().toISOString(), name: su.tool_name, target, durationSeconds: dur }
            options.onTool?.(trace, cid)
            const durLabel = dur !== undefined ? ` (${dur.toFixed(1)}s)` : ''
            this.emit(options, 'tool', `工具 ${su.tool_name}${target ? ` · ${target}` : ''}${durLabel}`, cid)
          }
        } else if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
          const res = obj.result as Record<string, unknown>
          const u = (res.usage && typeof res.usage === 'object' ? res.usage : {}) as Record<string, unknown>
          const fallbackCtx =
            (typeof u.input_tokens === 'number' ? u.input_tokens : 0) +
            (typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : 0)
          const contextTokens = latestContextTokens > 0 ? latestContextTokens : (fallbackCtx > 0 ? fallbackCtx : undefined)
          const contextRatio = contextTokens !== undefined ? Math.min(1, contextTokens / AGY_CONTEXT_WINDOW_TOKENS) : undefined
          const usage: AgyWorkflowUsage = {
            inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
            thinkingTokens: typeof u.thinking_tokens === 'number' ? u.thinking_tokens : undefined,
            cacheReadTokens: typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : undefined,
            totalTokens: typeof u.total_tokens === 'number' ? u.total_tokens : undefined,
            contextTokens,
            contextRatio,
          }
          options.onUsage?.(usage, typeof res.conversation_id === 'string' ? res.conversation_id : cid)
          finalResult = {
            conversationId: typeof res.conversation_id === 'string' ? res.conversation_id : cid,
            status: typeof res.status === 'string' ? res.status : '',
            response: typeof res.response === 'string' ? res.response : '',
            error: typeof res.error === 'string' ? res.error : '',
            durationSeconds: typeof res.duration_seconds === 'number' ? res.duration_seconds : undefined,
            usage,
          }
        }
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buf += chunk
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const l of lines) handleLine(l)
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => { if (stderr.length < 8_000) stderr += chunk })

      child.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        clearInterval(stallTimer)
        options.signal?.removeEventListener('abort', onAbort)
        reject(new Error(`无法启动本机 agy：${err.message}`))
      })
      child.on('close', (code) => {
        if (buf.trim()) handleLine(buf)
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        clearInterval(stallTimer)
        options.signal?.removeEventListener('abort', onAbort)
        if (finalResult && finalResult.status === 'SUCCESS') {
          this.emit(options, 'done', `完成 (${finalResult.durationSeconds?.toFixed(1) ?? '?'}s, ${toolCount} 次工具)`, finalResult.conversationId)
          resolve({
            conversationId: finalResult.conversationId || cid,
            response: finalResult.response,
            durationSeconds: finalResult.durationSeconds,
            toolCount,
            usage: finalResult.usage,
          })
          return
        }
        const detail = (finalResult?.error || stderr || `agy 异常退出 (code=${code ?? 'null'})`).trim()
        this.emit(options, 'error', detail.slice(0, 240), cid)
        reject(new Error(detail))
      })
    })
  }
}

export const agyWorkflowPool = new GlobalAgyWorkflowPool()
