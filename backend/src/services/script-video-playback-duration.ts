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

// 同一片段只取选用版本。同一文件在不同片段重复播放时，按出现次数累加，仅读取一次。
export class ProjectPlaybackMeter {
  private scans = new Map<string, { key: string; result: PlaybackDuration; finishedAt: number }>()

  constructor(private readonly measure: (url: string) => Promise<number | null> = measureFile) {}

  read(projectId: string, urls: string[]): PlaybackDuration {
    const key = JSON.stringify(urls)
    const previous = this.scans.get(projectId)
    if (previous?.key === key && (previous.result.pending || Date.now() - previous.finishedAt < 60_000)) {
      return { ...previous.result }
    }

    const result = { seconds: 0, measured: 0, unavailable: 0, pending: urls.length }
    const scan = { key, result, finishedAt: Date.now() }
    if (this.scans.size >= 128) {
      for (const [id, old] of this.scans) {
        if (!old.result.pending) { this.scans.delete(id); break }
      }
    }
    this.scans.set(projectId, scan)
    const counts = new Map<string, number>()
    for (const url of urls) counts.set(url, (counts.get(url) ?? 0) + 1)
    for (const [url, count] of counts) {
      void probes.run(async () => {
        if (this.scans.get(projectId) !== scan) return
        const seconds = await this.measure(url).catch(() => null)
        if (seconds && Number.isFinite(seconds) && seconds > 0) {
          result.seconds += seconds * count
          result.measured += count
        } else result.unavailable += count
        result.pending -= count
        if (!result.pending) scan.finishedAt = Date.now()
      })
    }
    return { ...result }
  }
}
