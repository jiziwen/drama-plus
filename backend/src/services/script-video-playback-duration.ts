import { resolveStoredVideo } from '../utils/video-poster.js'
import { probePlaybackEnd } from '../utils/video-reference-frame.js'
import { ConcurrencyLimiter } from './video-cli-resilience.js'

export type PlaybackDuration = {
  seconds: number
  measured: number
  unavailable: number
  pending: number
}

const probes = new ConcurrencyLimiter(2)
const files = new Map<string, { stamp: string; seconds: number }>()

async function measureFile(url: string) {
  const file = await resolveStoredVideo(url)
  if (!file) return null
  const { input, stat } = file
  const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
  const cached = files.get(input)
  if (cached?.stamp === stamp) return cached.seconds
  const playback = await probePlaybackEnd(input)
  if (!playback) return null
  if (files.size >= 20_000) files.delete(files.keys().next().value!)
  files.set(input, { stamp, seconds: playback.duration })
  return playback.duration
}

type Scan = {
  key: string
  result: PlaybackDuration
  finishedAt: number
  lastRead: number
  working: boolean
  remaining: Map<string, number>
}

// 不把整部剧的所有视频一次塞进全局队列。每个项目一次排一个，离开后暂停，回来续算。
export class ProjectPlaybackMeter {
  private scans = new Map<string, Scan>()

  constructor(private readonly measure: (url: string) => Promise<number | null> = measureFile,
    private readonly now: () => number = Date.now) {}

  read(projectId: string, urls: string[]): PlaybackDuration {
    const key = JSON.stringify(urls)
    const now = this.now()
    let scan = this.scans.get(projectId)
    if (!scan || scan.key !== key || (!scan.result.pending && now - scan.finishedAt >= 60_000)) {
      const remaining = new Map<string, number>()
      for (const url of urls) remaining.set(url, (remaining.get(url) ?? 0) + 1)
      scan = { key, remaining, finishedAt: now, lastRead: now, working: false,
        result: { seconds: 0, measured: 0, unavailable: 0, pending: urls.length } }
    }
    scan.lastRead = now
    this.scans.delete(projectId)
    this.scans.set(projectId, scan)
    if (this.scans.size > 128) this.scans.delete(this.scans.keys().next().value!)
    if (!scan.working && scan.result.pending) void this.resume(projectId, scan)
    return { ...scan.result }
  }

  private async resume(projectId: string, scan: Scan) {
    scan.working = true
    const wanted = () => this.scans.get(projectId) === scan && this.now() - scan.lastRead < 10_000
    try {
      for (const [url, count] of scan.remaining) {
        if (!wanted()) break
        const seconds = await probes.run(async () => {
          if (!wanted()) return undefined
          try { return await this.measure(url) } catch { return null }
        })
        if (seconds === undefined) break
        const { result } = scan
        if (seconds && Number.isFinite(seconds) && seconds > 0) {
          result.seconds += seconds * count
          result.measured += count
        } else result.unavailable += count
        result.pending -= count
        scan.remaining.delete(url)
        if (!result.pending) scan.finishedAt = this.now()
      }
    } finally {
      scan.working = false
    }
  }
}
