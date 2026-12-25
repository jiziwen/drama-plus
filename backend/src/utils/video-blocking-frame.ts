import fs from 'node:fs/promises'
import path from 'node:path'
import { checkFfmpegSuite, ffmpeg } from './ffmpeg.js'
import { resolveStoredVideo } from './video-poster.js'
import { extractVideoReferenceFrame, probePlaybackEnd } from './video-reference-frame.js'

export const AUTO_BLOCKING_FRAME_ID = 'frame-auto-blocking'

export const LEGACY_AUTO_BLOCKING_FRAME_INSTRUCTION =
  '为上一段同场景收尾实拍全景站位参考图：严格沿用图中的空间朝向、各人物相对左右站位、服装道具状态与现场光影衔接（严禁越轴或人物站位突变），本段开场景别与机位运动按本段分镜执行。'

export const AUTO_BLOCKING_FRAME_INSTRUCTION =
  '为上一段同场景收尾实拍全景站位参考图：仅用于锁定本段开场首镜的人物初始相对站位、姿态、服装道具状态与现场光影基调；本段后续镜头的机位变化、人物转身离场、反打换向或跨场景切换一律按各镜分镜描述执行，严禁将本图背景墙面陈设强行套用到后续反打或异场镜头。'

export function resolveAutoBlockingFrameInstruction(existing?: string): string {
  if (!existing || existing === LEGACY_AUTO_BLOCKING_FRAME_INSTRUCTION) {
    return AUTO_BLOCKING_FRAME_INSTRUCTION
  }
  return existing
}

const SAMPLE_WIDTH = 48
const SAMPLE_HEIGHT = 32
const PIXEL_COUNT = SAMPLE_WIDTH * SAMPLE_HEIGHT
const FRAME_BYTES = PIXEL_COUNT * 3
const SAMPLE_FPS = 12
const TAIL_SCAN_WINDOW_SEC = 1.4
const LOCAL_VIDEO_OPTS = [
  '-protocol_whitelist file',
  '-format_whitelist mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
]

function computeFrameMetrics(frame: Buffer): { isBlackOrBlank: boolean; meanLuma: number } {
  const insetX = 4
  const insetY = 4
  let dark = 0
  let light = 0
  let visible = 0
  let lumaSum = 0
  let count = 0
  for (let y = insetY; y < SAMPLE_HEIGHT - insetY; y++) {
    for (let x = insetX; x < SAMPLE_WIDTH - insetX; x++) {
      const i = (y * SAMPLE_WIDTH + x) * 3
      const r = frame[i]!
      const g = frame[i + 1]!
      const b = frame[i + 2]!
      const maxCh = Math.max(r, g, b)
      const minCh = Math.min(r, g, b)
      if (maxCh < 36) dark++
      if (maxCh >= 42) visible++
      if (minCh > 235) light++
      lumaSum += 0.299 * r + 0.587 * g + 0.114 * b
      count++
    }
  }
  const meanLuma = count > 0 ? lumaSum / count : 0
  const isBlackOrBlank = count === 0
    || light >= count * 0.92
    || (meanLuma < 9 && visible < count * 0.015)
    || (dark >= count * 0.985 && visible < count * 0.005)
  return { isBlackOrBlank, meanLuma }
}

function frameDiff(a: Buffer, b: Buffer): number {
  let sum = 0
  for (let i = 0; i < FRAME_BYTES; i++) {
    sum += Math.abs(a[i]! - b[i]!)
  }
  return sum / FRAME_BYTES
}

export function pickBestNonBlackTailFrameIndex(buf: Buffer): number {
  const frameCount = Math.floor(buf.length / FRAME_BYTES)
  if (frameCount < 1) return -1
  if (frameCount === 1) {
    return computeFrameMetrics(buf.subarray(0, FRAME_BYTES)).isBlackOrBlank ? -1 : 0
  }
  const frames: Buffer[] = []
  const metrics: Array<{ isBlackOrBlank: boolean; meanLuma: number }> = []
  let lastValidIdx = -1
  for (let i = 0; i < frameCount; i++) {
    const f = buf.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES)
    const m = computeFrameMetrics(f)
    frames.push(f)
    metrics.push(m)
    if (!m.isBlackOrBlank) lastValidIdx = i
  }
  if (lastValidIdx < 0) return -1

  // Detect the last hard cut into a settled non-fading tail shot so dark wide shots
  // never step back across a cut into a brighter preceding close-up.
  let shotStartIdx = 0
  for (let c = lastValidIdx; c >= 1; c--) {
    const cutDiff = frameDiff(frames[c - 1]!, frames[c]!)
    if (cutDiff < 14) continue
    const tailLen = lastValidIdx - c + 1
    if (tailLen < 3) continue
    let tailPeak = 0
    let stablePairs = 0
    for (let k = c; k <= lastValidIdx; k++) {
      const m = metrics[k]!
      if (!m.isBlackOrBlank && m.meanLuma > tailPeak) tailPeak = m.meanLuma
      if (k > c && !m.isBlackOrBlank && !metrics[k - 1]!.isBlackOrBlank && frameDiff(frames[k - 1]!, frames[k]!) < 8) {
        stablePairs++
      }
    }
    const endLuma = metrics[lastValidIdx]!.meanLuma
    if (tailPeak > 0 && stablePairs >= 2 && endLuma >= tailPeak * 0.75) {
      shotStartIdx = c
      break
    }
  }

  let peakLuma = 0
  for (let i = shotStartIdx; i <= lastValidIdx; i++) {
    const m = metrics[i]!
    if (!m.isBlackOrBlank && m.meanLuma > peakLuma) peakLuma = m.meanLuma
  }
  if (peakLuma <= 0) return -1

  const fadeThreshold = peakLuma * 0.65
  const startIdx = frameCount >= 4 ? Math.min(lastValidIdx, frameCount - 2) : lastValidIdx
  let bestIdx = -1
  let fallbackNonBlackIdx = -1

  for (let i = Math.max(shotStartIdx, startIdx); i >= shotStartIdx; i--) {
    const m = metrics[i]!
    if (m.isBlackOrBlank || m.meanLuma < fadeThreshold) continue
    if (fallbackNonBlackIdx < 0) fallbackNonBlackIdx = i
    const prevDiff = i > shotStartIdx ? frameDiff(frames[i - 1]!, frames[i]!) : 0
    if (prevDiff < 18) {
      bestIdx = i
      break
    }
  }
  return bestIdx >= 0 ? bestIdx : fallbackNonBlackIdx
}

function runFfmpegSample(cmd: ReturnType<typeof ffmpeg>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cmd.kill('SIGKILL')
      reject(new Error('blocking tail scan timed out'))
    }, 20_000)
    cmd
      .on('end', () => { clearTimeout(timer); resolve() })
      .on('error', (err) => { clearTimeout(timer); reject(err) })
      .run()
  })
}

export async function selectNonBlackPanoramicTailTimestamp(
  videoUrl: string,
  fallbackDurationSec?: number,
): Promise<{ seconds: number; imageUrl: string | null }> {
  const defaultSec = Number(Math.max(0.1, (fallbackDurationSec && fallbackDurationSec > 0.6 ? fallbackDurationSec - 0.35 : 4.65)).toFixed(3))
  try {
    const local = await resolveStoredVideo(videoUrl)
    if (!local || !(await checkFfmpegSuite()).ffmpeg) {
      return { seconds: defaultSec, imageUrl: null }
    }
    const playback = await probePlaybackEnd(local.input)
    const endSec = playback ? (playback.videoEnd ?? playback.duration) : (fallbackDurationSec || 5)
    if (!Number.isFinite(endSec) || endSec <= 0.15) {
      const imageUrl = await extractVideoReferenceFrame(videoUrl, 0)
      return { seconds: 0, imageUrl }
    }

    const seekStart = Math.max(0, endSec - TAIL_SCAN_WINDOW_SEC)
    const tmpDir = await fs.mkdtemp(path.join(local.videos, '.blk-'))
    const sampleFile = path.join(tmpDir, 'tail.rgb')
    let chosenSec = Number(Math.max(0, endSec - 0.25).toFixed(3))

    try {
      const cmd = ffmpeg(local.input)
        .inputOptions(LOCAL_VIDEO_OPTS)
        .seekInput(seekStart)
        .outputOptions([
          '-map 0:V:0',
          `-vf fps=${SAMPLE_FPS},scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}:flags=area,format=rgb24`,
          '-c:v rawvideo',
          '-fs 4194304',
        ])
        .format('rawvideo')
        .output(sampleFile)

      await runFfmpegSample(cmd)
      const buf = await fs.readFile(sampleFile)
      const pickIdx = pickBestNonBlackTailFrameIndex(buf)
      if (pickIdx >= 0) {
        const rawSec = seekStart + pickIdx / SAMPLE_FPS
        chosenSec = Number(Math.max(0, Math.min(endSec - 0.06, rawSec)).toFixed(3))
      }
    } catch {
      // Fall back to safe near-tail timestamp if rawvideo scan fails
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }

    const imageUrl = await extractVideoReferenceFrame(videoUrl, chosenSec)
    return { seconds: chosenSec, imageUrl }
  } catch {
    return { seconds: defaultSec, imageUrl: null }
  }
}
