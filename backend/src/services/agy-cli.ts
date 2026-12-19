import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT } from '../utils/paths.js'
import { logTaskError, logTaskProgress, logTaskWarn } from '../utils/task-logger.js'
import { AGY_CONTEXT_WINDOW_TOKENS } from './agy-workflow-runner.js'
import { DEFAULT_AGY_CLI_MODEL, resolveAgyCliBinary } from './agy-cli-access.js'
import {
  AGY_PROCESS_ENV_KEYS,
  AgyCliError,
  applyAgyProxyEnv,
  classifyAgyError,
  createAgyConcurrencyLimiter,
  FALLBACK_AGY_MODELS,
  isRetryablePreTurnError,
  parseAgyModelsOutput,
  parseMacScutilProxyOutput,
  type AgyCliModelOption,
  type AgyCliStreamResult,
  type AgyCliUsage,
} from './agy-cli-protocol.js'

export {
  AgyCliError,
  classifyAgyError,
  parseAgyModelsOutput,
  parseMacScutilProxyOutput,
  type AgyCliModelOption,
  type AgyCliStreamResult,
  type AgyCliUsage,
}

export interface AgyCliRunOptions {
  model: string
  prompt: string
  conversationId?: string
  signal?: AbortSignal
  timeoutMs?: number
  onInit?: (conversationId: string) => void
  onDelta?: (delta: string) => void
  onUsage?: (usage: AgyCliUsage) => void
  onStepReset?: () => void
}

const MODEL_CACHE_TTL_MS = 10 * 60_000
const PROXY_CACHE_TTL_MS = 60_000
const PRE_TURN_MAX_RETRIES = 4
const DEFAULT_RUN_TIMEOUT_MS = 15 * 60_000

let modelCache: { expiresAt: number; models: AgyCliModelOption[] } | null = null
let proxyCache: { expiresAt: number; proxyUrl: string | null } | null = null
const concurrencyLimiter = createAgyConcurrencyLimiter()

async function detectMacSystemProxy(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const now = Date.now()
  if (proxyCache && proxyCache.expiresAt > now) return proxyCache.proxyUrl
  const proxyUrl = await new Promise<string | null>((resolve) => {
    execFile('/usr/sbin/scutil', ['--proxy'], { timeout: 2_000 }, (err, stdout) => {
      if (err || !stdout) return resolve(null)
      resolve(parseMacScutilProxyOutput(stdout))
    })
  })
  proxyCache = { expiresAt: now + PROXY_CACHE_TTL_MS, proxyUrl }
  return proxyUrl
}

async function buildAgyProcessEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {}
  for (const key of AGY_PROCESS_ENV_KEYS) {
    const val = process.env[key]
    if (val !== undefined) env[key] = val
  }
  const macProxy = process.env.AGY_HTTPS_PROXY?.trim() ? null : await detectMacSystemProxy()
  applyAgyProxyEnv(env, process.env, macProxy)
  return env
}

function ensureSandboxCwd(): string {
  const sandboxDir = path.join(DATA_ROOT, 'workspace', 'agy-cli-sandbox')
  fs.mkdirSync(sandboxDir, { recursive: true })
  return sandboxDir
}

export async function listAgyCliModels(forceRefresh = false): Promise<AgyCliModelOption[]> {
  const now = Date.now()
  if (!forceRefresh && modelCache && modelCache.expiresAt > now) {
    return modelCache.models
  }
  const binary = resolveAgyCliBinary()
  const env = await buildAgyProcessEnv()

  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const output = await new Promise<string>((resolve, reject) => {
        execFile(binary, ['models'], { env, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
          const parsed = parseAgyModelsOutput(stdout || '')
          if (parsed.length > 0) return resolve(stdout)
          const detail = (stderr || stdout || err?.message || '无法获取模型列表').trim()
          reject(classifyAgyError(detail))
        })
      })
      const models = parseAgyModelsOutput(output)
      if (models.length > 0) {
        modelCache = { expiresAt: Date.now() + MODEL_CACHE_TTL_MS, models }
        return models
      }
    } catch (error) {
      if (attempt === 0 && isRetryablePreTurnError(error)) continue
      logTaskWarn('AgyCLI', 'list-models-fallback', {
        message: error instanceof Error ? error.message : String(error),
      })
      break
    }
  }
  const fallback = [...FALLBACK_AGY_MODELS]
  if (!modelCache) {
    modelCache = { expiresAt: Date.now() + 60_000, models: fallback }
  }
  return modelCache.models
}

export function resetAgyCliCaches() {
  modelCache = null
  proxyCache = null
}

function toNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

async function runAgyCliOnce(options: AgyCliRunOptions): Promise<AgyCliStreamResult> {
  const binary = resolveAgyCliBinary()
  const model = options.model.trim() || DEFAULT_AGY_CLI_MODEL
  const timeoutMs = options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS
  const timeoutSeconds = Math.max(10, Math.ceil(timeoutMs / 1000))
  const env = await buildAgyProcessEnv()
  const cwd = ensureSandboxCwd()

  const args = [
    '--model', model,
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--sandbox',
    '--print-timeout', `${timeoutSeconds}s`,
  ]
  if (options.conversationId) {
    args.push('--conversation', options.conversationId)
  }

  logTaskProgress('AgyCLI', 'run-start', {
    model,
    promptLength: options.prompt.length,
    proxy: env.HTTPS_PROXY || 'direct',
  })

  return await new Promise<AgyCliStreamResult>((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let settled = false
    let emittedAnyDelta = false
    let activeStepIndex: number | undefined
    let resetBeforeNextDelta = false
    let latestContextTokens = 0
    let lineBuffer = ''
    let stderrText = ''
    let deltaChunks: string[] = []
    let finalResult: {
      conversationId: string
      status: string
      response: string
      error: string
      finishedReason?: string
      numTurns: number
      durationSeconds?: number
      usage: AgyCliUsage
    } | null = null

    const killChild = () => {
      if (child.killed || child.exitCode !== null) return
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      const forceTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill('SIGKILL') } catch { /* ignore */ }
        }
      }, 2_000)
      forceTimer.unref()
    }

    const cleanup = () => {
      clearTimeout(hardTimer)
      if (options.signal) options.signal.removeEventListener('abort', onAbort)
    }

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      killChild()
      reject(error)
    }

    const succeed = (result: AgyCliStreamResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const onAbort = () => fail(new AgyCliError('任务已取消', 'ABORTED', 499))
    if (options.signal) {
      if (options.signal.aborted) {
        fail(new AgyCliError('任务已取消', 'ABORTED', 499))
        return
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    const hardTimer = setTimeout(() => {
      fail(new AgyCliError(`Antigravity CLI 响应超时（>${timeoutSeconds}s）`, 'FAILED', 504))
    }, timeoutMs + 15_000)
    hardTimer.unref()

    const handleNdjsonLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.startsWith('{')) return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        return
      }
      if (parsed.event === 'init') {
        const initCid = typeof parsed.conversation_id === 'string'
          ? parsed.conversation_id
          : (parsed.init && typeof parsed.init === 'object' && typeof (parsed.init as Record<string, unknown>).conversation_id === 'string'
            ? (parsed.init as Record<string, unknown>).conversation_id as string
            : '')
        if (initCid) options.onInit?.(initCid)
        return
      }
      if (parsed.event === 'step_update' && parsed.step_update && typeof parsed.step_update === 'object') {
        const update = parsed.step_update as Record<string, unknown>
        const stepType = typeof update.step_type === 'string' ? update.step_type : ''
        const state = typeof update.state === 'string' ? update.state.toUpperCase() : ''
        if (stepType === 'error_message' || state === 'ERROR' || state === 'CANCELED') {
          resetBeforeNextDelta = true
          return
        }
        if (update.usage && typeof update.usage === 'object') {
          const suU = update.usage as Record<string, unknown>
          const turnCtx =
            (toNumber(suU.input_tokens) ?? 0) +
            (toNumber(suU.cache_read_tokens) ?? 0) +
            (toNumber(suU.output_tokens) ?? 0)
          if (turnCtx > 0) {
            latestContextTokens = turnCtx
            options.onUsage?.({
              inputTokens: toNumber(suU.input_tokens),
              outputTokens: toNumber(suU.output_tokens),
              thinkingTokens: toNumber(suU.thinking_tokens),
              cacheReadTokens: toNumber(suU.cache_read_tokens),
              totalTokens: toNumber(suU.total_tokens),
              contextTokens: turnCtx,
              contextRatio: Math.min(1, turnCtx / AGY_CONTEXT_WINDOW_TOKENS),
            })
          }
        }
        if (stepType === 'agent_response') {
          const stepIndex = toNumber(update.step_index)
          const hasDelta = typeof update.text_delta === 'string' && update.text_delta.length > 0
          const stepChanged = stepIndex !== undefined && activeStepIndex !== undefined && stepIndex !== activeStepIndex
          if (stepChanged || (resetBeforeNextDelta && hasDelta)) {
            deltaChunks = []
            resetBeforeNextDelta = false
            options.onStepReset?.()
          }
          if (stepIndex !== undefined) activeStepIndex = stepIndex
          if (hasDelta) {
            emittedAnyDelta = true
            deltaChunks.push(update.text_delta as string)
            options.onDelta?.(update.text_delta as string)
          }
        }
        return
      }
      if (parsed.event === 'result' && parsed.result && typeof parsed.result === 'object') {
        const res = parsed.result as Record<string, unknown>
        const rawUsage = res.usage && typeof res.usage === 'object' ? res.usage as Record<string, unknown> : {}
        const fallbackCtx = (toNumber(rawUsage.input_tokens) ?? 0) + (toNumber(rawUsage.cache_read_tokens) ?? 0)
        const contextTokens = latestContextTokens > 0 ? latestContextTokens : (fallbackCtx > 0 ? fallbackCtx : undefined)
        const contextRatio = contextTokens !== undefined ? Math.min(1, contextTokens / AGY_CONTEXT_WINDOW_TOKENS) : undefined
        finalResult = {
          conversationId: typeof res.conversation_id === 'string' ? res.conversation_id : '',
          status: typeof res.status === 'string' ? res.status : '',
          response: typeof res.response === 'string' ? res.response : '',
          error: typeof res.error === 'string' ? res.error : '',
          finishedReason: typeof res.finished_reason === 'string' ? res.finished_reason : undefined,
          numTurns: toNumber(res.num_turns) ?? 0,
          durationSeconds: toNumber(res.duration_seconds),
          usage: {
            inputTokens: toNumber(rawUsage.input_tokens),
            outputTokens: toNumber(rawUsage.output_tokens),
            thinkingTokens: toNumber(rawUsage.thinking_tokens),
            cacheReadTokens: toNumber(rawUsage.cache_read_tokens),
            totalTokens: toNumber(rawUsage.total_tokens),
            contextTokens,
            contextRatio,
          },
        }
      }
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      lineBuffer += chunk
      const lines = lineBuffer.split('\n')
      lineBuffer = lines.pop() ?? ''
      for (const line of lines) handleNdjsonLine(line)
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (stderrText.length < 8_000) stderrText += chunk
    })

    child.on('error', (error) => {
      fail(new AgyCliError(`无法启动 Antigravity CLI：${error.message}`, 'UNAVAILABLE', 502))
    })

    child.on('close', (code) => {
      if (lineBuffer.trim()) handleNdjsonLine(lineBuffer)
      if (settled) return
      if (finalResult && finalResult.status === 'SUCCESS') {
        // Prefer the authoritative final result over streamed chunks so internal
        // retries after mid-stream EOF can never concatenate partial + full outputs.
        const text = finalResult.response || deltaChunks.join('')
        logTaskProgress('AgyCLI', 'run-done', {
          model,
          durationSeconds: finalResult.durationSeconds,
          outputTokens: finalResult.usage.outputTokens,
        })
        succeed({
          conversationId: finalResult.conversationId,
          status: finalResult.status,
          text,
          finishedReason: finalResult.finishedReason,
          usage: finalResult.usage,
          durationSeconds: finalResult.durationSeconds,
        })
        return
      }

      const detail = (finalResult?.error || stderrText || `进程异常退出（exit=${code ?? 'unknown'}）`).trim()
      const classified = classifyAgyError(detail)
      logTaskError('AgyCLI', 'run-failed', {
        model,
        code: classified.code,
        emittedAnyDelta,
        numTurns: finalResult?.numTurns ?? 0,
        detail: detail.slice(0, 400),
      })
      if (classified.code === 'TRANSIENT' && (emittedAnyDelta || (finalResult?.numTurns ?? 0) > 0)) {
        fail(new AgyCliError(classified.message, 'FAILED', 502))
        return
      }
      fail(classified)
    })

    const payload = JSON.stringify({
      event: 'user',
      message: { content: options.prompt },
    }) + '\n'
    child.stdin.on('error', () => { /* child exit handler reports the error */ })
    child.stdin.end(payload, 'utf8')
  })
}

export async function runAgyCliStream(options: AgyCliRunOptions): Promise<AgyCliStreamResult> {
  const release = await concurrencyLimiter.acquire(options.signal)
  try {
    let lastError: unknown
    for (let attempt = 0; attempt <= PRE_TURN_MAX_RETRIES; attempt++) {
      let emittedInAttempt = false
      try {
        return await runAgyCliOnce({
          ...options,
          onDelta: (delta) => {
            emittedInAttempt = true
            options.onDelta?.(delta)
          },
        })
      } catch (error) {
        lastError = error
        if (options.signal?.aborted) throw error
        if (emittedInAttempt || attempt >= PRE_TURN_MAX_RETRIES || !isRetryablePreTurnError(error)) {
          throw error
        }
        logTaskWarn('AgyCLI', 'pre-turn-retry', {
          model: options.model,
          attempt: attempt + 1,
          reason: error instanceof Error ? error.message : String(error),
        })
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
      }
    }
    throw lastError
  } finally {
    release()
  }
}
