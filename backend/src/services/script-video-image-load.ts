import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { availableParallelism, cpus, freemem, totalmem } from 'node:os'

export const MAX_ASSET_IMAGES = 40
export const MIN_ASSET_IMAGE_DISPATCH = 1
type Pressure = 'cpu' | 'memory' | 'latency' | 'recovering'

// 独立于中转商配额。任何压力下至少保留 1 路保底派发，彻底杜绝「运行 0 · 排队 N」死锁。
export class ImageServerLoad {
  private capacity = MAX_ASSET_IMAGES
  private busySamples = 0
  private nextDrop = 0
  private nextRaise = 0
  private throttledUntil = 0
  private lastSlowRead = -Infinity
  reason?: Pressure

  get limit() { return this.throttledUntil ? MIN_ASSET_IMAGE_DISPATCH : this.capacity }

  private reduce(reason: Pressure, now: number) {
    if (now >= this.nextDrop) {
      this.capacity = Math.max(MIN_ASSET_IMAGE_DISPATCH, this.capacity - 5)
      this.nextDrop = now + 6_000
    }
    this.reason = reason
    this.nextRaise = now + 10_000
  }

  private throttleToMinimum(reason: Pressure, now: number) {
    this.reduce(reason, now)
    this.throttledUntil = now + 6_000
  }

  observeLag(delayMs: number, now: number) {
    if (delayMs >= 500) this.throttleToMinimum('latency', now)
  }

  observeRead(durationMs: number, now: number) {
    if (durationMs < 1_500) return
    if (durationMs >= 3_000 || now - this.lastSlowRead <= 10_000) this.throttleToMinimum('latency', now)
    this.lastSlowRead = now
  }

  sample(cpu: number, memory: number, now: number) {
    this.busySamples = cpu > 0.8 ? this.busySamples + 1 : 0
    if (memory >= 0.93) return this.throttleToMinimum('memory', now)
    if (now < this.throttledUntil) return
    this.throttledUntil = 0
    if (memory > 0.8 || this.busySamples >= 3) return this.reduce(memory > 0.8 ? 'memory' : 'cpu', now)
    if (this.capacity === MAX_ASSET_IMAGES) {
      this.reason = undefined
      return
    }
    this.reason = 'recovering'
    if (cpu > 0.8) this.nextRaise = now + 10_000
    if (now < this.nextRaise) return
    this.capacity = Math.min(MAX_ASSET_IMAGES, this.capacity + 5)
    this.nextRaise = now + 10_000
    if (this.capacity === MAX_ASSET_IMAGES) this.reason = undefined
  }
}

export const imageServerLoad = new ImageServerLoad()

// Linux 使用可用内存，容器按工作集计算，避免把可回收文件缓存误当成内存耗尽。
async function readMetric(path: string) {
  return readFile(path, 'utf8').catch(() => '')
}

export async function linuxImageMetrics(read = readMetric) {
  const root = '/sys/fs/cgroup/'
  const [info, controllers] = await Promise.all([read('/proc/meminfo'), read(root + 'cgroup.controllers')])
  const v2 = !!controllers.trim()
  const [usage, quota, period, current, max, stat] = await Promise.all((v2
    ? ['cpu.stat', 'cpu.max', '', 'memory.current', 'memory.max', 'memory.stat']
    : ['cpuacct/cpuacct.usage', 'cpu/cpu.cfs_quota_us', 'cpu/cpu.cfs_period_us',
      'memory/memory.usage_in_bytes', 'memory/memory.limit_in_bytes', 'memory/memory.stat'])
    .map(path => path ? read(root + path) : ''))
  const [budget, interval] = (quota + ' ' + period).trim().split(/\s+/).map(Number)
  const cpuMicros = v2 ? Number(/^usage_usec\s+(\d+)/m.exec(usage)?.[1]) : Number(usage) / 1000
  const cores = budget > 0 && interval > 0 ? Math.min(availableParallelism(), budget / interval) : availableParallelism()
  const cache = Number(/^(?:total_)?inactive_file\s+(\d+)/m.exec(stat)?.[1] ?? 0)
  const available = Number(/^MemAvailable:\s+(\d+)/m.exec(info)?.[1]) * 1024
  const containerMemory = Number(max) > 0 ? Math.max(0, Number(current) - cache) / Number(max) : 0
  return { cpuMicros, cores, available, containerMemory }
}

// macOS 的 os.freemem() 仅含完全未用页，忽略了可随时回收的 inactive/speculative/purgeable 缓存页。
export function parseDarwinVmStatAvailable(output: string): number {
  const pageSize = Number(/page size of (\d+) bytes/u.exec(output)?.[1] ?? 0)
  if (!Number.isFinite(pageSize) || pageSize <= 0) return 0
  const pages = (label: string) => Number(new RegExp(`^Pages ${label}:\\s+(\\d+)`, 'mu').exec(output)?.[1] ?? 0)
  const reclaimable = pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')
  return reclaimable > 0 ? reclaimable * pageSize : 0
}

async function darwinAvailableMemory(): Promise<number> {
  return new Promise(resolve => {
    execFile('/usr/bin/vm_stat', { timeout: 1_500 }, (err, stdout) => {
      if (err || !stdout) return resolve(0)
      resolve(parseDarwinVmStatAvailable(stdout))
    })
  })
}

async function readResources() {
  const linux = process.platform === 'linux' ? await linuxImageMetrics() : undefined
  const darwinAvailable = process.platform === 'darwin' ? await darwinAvailableMemory() : 0
  let total = 0, idle = 0
  for (const { times } of cpus()) {
    total += times.user + times.nice + times.sys + times.irq + times.idle
    idle += times.idle
  }
  const available = linux?.available || Math.max(darwinAvailable, freemem())
  const memory = Math.max(1 - available / totalmem(), linux?.containerMemory || 0)
  return { total, idle, memory, linux, time: performance.now() }
}

export async function startImageLoadMonitor(load = imageServerLoad) {
  let last = await readResources()
  load.sample(0, last.memory, last.time)
  let tick = last.time
  const heartbeat = setInterval(() => {
    const now = performance.now()
    load.observeLag(now - tick - 250, now)
    tick = now
  }, 250).unref()
  let sampling = false
  const sampler = setInterval(async () => {
    if (sampling) return
    sampling = true
    try {
      const next = await readResources()
      const cpu = next.total > last.total ? 1 - (next.idle - last.idle) / (next.total - last.total) : 0
      const containerCpu = next.linux && last.linux
        ? (next.linux.cpuMicros - last.linux.cpuMicros) / ((next.time - last.time) * 1000 * next.linux.cores) : 0
      load.sample(Math.max(cpu, containerCpu || 0), next.memory, next.time)
      last = next
    } finally {
      sampling = false
    }
  }, 2_000).unref()
  return () => { clearInterval(heartbeat); clearInterval(sampler) }
}
