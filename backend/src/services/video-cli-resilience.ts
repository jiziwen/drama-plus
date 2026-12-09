import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

export interface TransientRetryOptions {
  maxAttempts?: number
  baseDelayMs?: number
  signal?: AbortSignal
  shouldRetry: (error: unknown, attempt: number) => boolean
  onBeforeRetry?: (error: unknown, attempt: number) => Promise<void> | void
}

function resolveBaseDelayMs(defaultDelayMs: number): number {
  const configured = Number(process.env.VIDEO_CLI_RETRY_DELAY_MS)
  if (Number.isFinite(configured) && configured >= 0 && configured <= 30_000) return configured
  return defaultDelayMs
}

export async function retryTransientVideoCli<T>(
  action: (attempt: number) => Promise<T>,
  options: TransientRetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 2)
  const baseDelayMs = resolveBaseDelayMs(options.baseDelayMs ?? 800)
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted()
    try {
      return await action(attempt)
    } catch (error) {
      if (attempt >= maxAttempts || options.signal?.aborted || !options.shouldRetry(error, attempt)) {
        throw error
      }
      await options.onBeforeRetry?.(error, attempt)
      const waitMs = baseDelayMs * attempt
      if (waitMs > 0) await sleep(waitMs, undefined, { signal: options.signal })
    }
  }
}

export async function hashLocalMediaFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

export class CanvasMediaCache {
  private readonly entries = new Map<string, Promise<string>>()
  constructor(private readonly maxEntries = 500) {}

  getOrUpload(key: string, upload: () => Promise<string>): Promise<string> {
    const existing = this.entries.get(key)
    if (existing) {
      // Refresh insertion order for simple LRU eviction.
      this.entries.delete(key)
      this.entries.set(key, existing)
      return existing
    }
    const pending = upload().catch(error => {
      if (this.entries.get(key) === pending) this.entries.delete(key)
      throw error
    })
    this.entries.set(key, pending)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (!oldest) break
      this.entries.delete(oldest)
    }
    return pending
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  evict(keys: Iterable<string>): void {
    for (const key of keys) this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

export function resolvePositiveIntEnv(name: string, fallback: number, max = 64): number {
  const value = Number(process.env[name])
  return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback
}

export class ConcurrencyLimiter {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(
    task: () => Promise<T>,
    options: { signal?: AbortSignal; timeoutMs?: number; onTimeout?: () => Error } = {},
  ): Promise<T> {
    await this.acquire(options)
    try {
      return await task()
    } finally {
      this.release()
    }
  }

  private acquire(options: { signal?: AbortSignal; timeoutMs?: number; onTimeout?: () => Error }): Promise<void> {
    options.signal?.throwIfAborted()
    if (this.active < this.maxConcurrency) {
      this.active++
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
      const removeWaiter = () => {
        const index = this.waiters.indexOf(grant)
        if (index >= 0) this.waiters.splice(index, 1)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        removeWaiter()
        reject(options.signal?.reason ?? new DOMException('已取消排队等待', 'AbortError'))
      }
      const grant = () => {
        if (settled) return
        settled = true
        cleanup()
        this.active++
        resolve()
      }
      if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true })
      if (typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          removeWaiter()
          reject(options.onTimeout ? options.onTimeout() : new Error('并发排队等待超时'))
        }, options.timeoutMs)
      }
      this.waiters.push(grant)
    })
  }

  private release() {
    this.active = Math.max(0, this.active - 1)
    const next = this.waiters.shift()
    if (next) next()
  }
}
