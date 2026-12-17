import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ffmpeg } from '../utils/ffmpeg.js'
import { STORAGE_ROOT } from '../utils/paths.js'

export type CheckedVoiceAudioRef = {
  url: string
  local: string
  ext: string
  duration: number
  name?: string
}

export type FittedVoiceAudioRef = {
  url: string
  duration: number
  trimmed: boolean
}

const EPS = 1e-6

/**
 * Greedy longest-first minimal-cut duration allocator for reference audio clips.
 * - Trims the fewest possible clips starting from the longest clip (down to safeFloor >= minDuration),
 *   so the maximum number of characters keep 100% of their original full voice duration untouched (`null`).
 * - When two clips share the same duration, trims the later speaker first to preserve earlier leads.
 */
export function planVoiceTrimDurations(
  durations: readonly number[],
  minDuration: number,
  maxTotalDuration: number,
): Array<number | null> {
  if (!durations.length || maxTotalDuration <= 0) return durations.map(() => null)
  if (durations.some(d => !Number.isFinite(d) || d < minDuration - EPS)) {
    throw new Error(`所选模型要求每段参考音频为 ${minDuration}–${maxTotalDuration} 秒`)
  }
  const total = durations.reduce((sum, d) => sum + d, 0)
  const anySingleOver = durations.some(d => d > maxTotalDuration + EPS)
  if (total <= maxTotalDuration + EPS && !anySingleOver) {
    return durations.map(() => null)
  }
  if (durations.length * minDuration > maxTotalDuration + EPS) {
    throw new Error(
      `所选模型要求参考音频总时长不超过 ${maxTotalDuration} 秒（当前 ${durations.length} 段音频，即使每段裁至 ${minDuration} 秒仍超出上限）`,
    )
  }

  // Reserve a small safety buffer against MP3 frame-padding / upstream ffprobe rounding.
  const maxHeadroom = maxTotalDuration - durations.length * minDuration
  const safetyMargin = Math.min(0.6, Math.max(0, maxHeadroom * 0.5), Math.max(0.15, durations.length * 0.08))
  const rawFloor = Math.min(maxTotalDuration / durations.length, minDuration + Math.min(0.15, maxHeadroom / durations.length / 2))
  const safeFloor = Math.min(maxTotalDuration / durations.length, Math.ceil(rawFloor * 20) / 20)
  const targetTotal = Math.max(durations.length * safeFloor, maxTotalDuration - safetyMargin)

  const plan: Array<number | null> = durations.map(d => (d > targetTotal + EPS ? Math.max(safeFloor, Math.floor(targetTotal * 20) / 20) : null))
  const currentDur = (idx: number) => plan[idx] ?? durations[idx]!
  let excess = durations.reduce((sum, _, idx) => sum + currentDur(idx), 0) - targetTotal

  // Longest clips first (tie-break: later index first so earlier/lead speakers stay full length).
  const order = durations
    .map((_, index) => ({ index, d: currentDur(index) }))
    .sort((a, b) => (b.d - a.d) || (b.index - a.index))

  for (const { index } of order) {
    if (excess <= EPS) break
    const cur = currentDur(index)
    const maxCut = cur - safeFloor
    if (maxCut <= EPS) continue
    const cut = Math.min(maxCut, excess)
    const nextVal = Math.max(safeFloor, Math.floor((cur - cut) * 20) / 20)
    if (nextVal < cur - EPS) {
      plan[index] = nextVal
      excess -= cur - nextVal
    }
  }
  return plan
}

async function probeAudioDuration(localPath: string): Promise<number> {
  const metadata = await new Promise<any>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('裁切后参考音频检测超时')), 10_000)
    ffmpeg.ffprobe(localPath, (error, result) => {
      clearTimeout(timeout)
      if (error) reject(error)
      else resolve(result)
    })
  })
  const audio = metadata?.streams?.find((stream: any) => stream.codec_type === 'audio')
  const duration = Number(metadata?.format?.duration || audio?.duration)
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('裁切后参考音频时长不可读取')
  }
  return duration
}

/**
 * Generates a content-addressed trimmed submission copy under `STORAGE_ROOT/seedance-refs/`.
 * Never modifies the original asset audio file or database record.
 */
async function trimVoiceAudioCopy(
  ref: CheckedVoiceAudioRef,
  targetSeconds: number,
  minDuration: number,
  maxTotalDuration: number,
): Promise<FittedVoiceAudioRef> {
  const ext = ref.ext.toLowerCase() === '.wav' ? '.wav' : '.mp3'
  const sourceStat = await fs.stat(ref.local)
  const key = createHash('sha256')
    .update(JSON.stringify(['voice-trim-v1', ref.url, sourceStat.size, sourceStat.mtimeMs, targetSeconds.toFixed(2)]))
    .digest('hex')
  const relative = `seedance-refs/voice-${key}${ext}`
  const output = path.join(STORAGE_ROOT, relative)

  if ((await fs.stat(output).catch(() => null))?.size) {
    const cachedDuration = await probeAudioDuration(output).catch(() => null)
    if (cachedDuration && cachedDuration >= minDuration - EPS && cachedDuration <= maxTotalDuration + EPS) {
      return { url: '/static/' + relative, duration: cachedDuration, trimmed: true }
    }
  }

  await fs.mkdir(path.dirname(output), { recursive: true })
  const tmp = path.join(path.dirname(output), `.voice-${key}.${randomUUID()}.tmp${ext}`)
  const fadeStart = Math.max(0, targetSeconds - 0.03)
  try {
    await new Promise<void>((resolve, reject) => {
      const cmd = ffmpeg(ref.local)
        .noVideo()
        .duration(targetSeconds)
        .audioFilters(`afade=t=out:st=${fadeStart.toFixed(3)}:d=0.03`)
      if (ext === '.wav') {
        cmd.audioCodec('pcm_s16le').format('wav')
      } else {
        cmd.audioCodec('libmp3lame').outputOptions(['-q:a', '2']).format('mp3')
      }
      cmd
        .on('end', () => resolve())
        .on('error', err => reject(err))
        .save(tmp)
    })
    await fs.rename(tmp, output)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw new Error(`${ref.name ? `@${ref.name} ` : ''}参考音频临时裁切失败：${(err as Error).message}`)
  }

  const actualDuration = await probeAudioDuration(output)
  if (actualDuration < minDuration - EPS || actualDuration > maxTotalDuration + EPS) {
    throw new Error(`所选模型要求每段参考音频为 ${minDuration}–${maxTotalDuration} 秒`)
  }
  return { url: '/static/' + relative, duration: actualDuration, trimmed: true }
}

/**
 * Ensures all submission reference audio clips fit within the model's total duration budget.
 * When within limits, returns original URLs untouched. When over budget, generates cached
 * trimmed submission copies under `/static/seedance-refs/` without altering project assets.
 */
export async function fitReferenceVoicesToDurationLimit(
  references: readonly CheckedVoiceAudioRef[],
  opts: { minDuration: number; maxTotalDuration: number },
): Promise<FittedVoiceAudioRef[]> {
  const { minDuration, maxTotalDuration } = opts
  const plan = planVoiceTrimDurations(
    references.map(r => r.duration),
    minDuration,
    maxTotalDuration,
  )
  const fitted = await Promise.all(
    references.map((ref, idx) => {
      const target = plan[idx]
      if (target === null) {
        return Promise.resolve<FittedVoiceAudioRef>({ url: ref.url, duration: ref.duration, trimmed: false })
      }
      return trimVoiceAudioCopy(ref, target, minDuration, maxTotalDuration)
    }),
  )
  const finalTotal = fitted.reduce((sum, item) => sum + item.duration, 0)
  if (finalTotal > maxTotalDuration + EPS) {
    throw new Error(`所选模型要求参考音频总时长不超过 ${maxTotalDuration} 秒`)
  }
  return fitted
}
