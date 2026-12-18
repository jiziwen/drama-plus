import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ContactSheetCandidate, ContactSheetResult } from './types.js'

const execFileAsync = promisify(execFile)
/** Style references must never come from a clip's opening frame. */
export const MIN_STYLE_FRAME_SEC = 0.5
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..')
const backendRequire = createRequire(path.join(REPO_ROOT, 'backend', 'package.json'))

type SharpFn = (input?: Buffer | string | { create: { width: number; height: number; channels: 4; background: { r: number; g: number; b: number; alpha: number } } }) => {
  stats: () => Promise<{ channels: Array<{ mean: number }> }>
  resize: (w: number, h: number, opts?: { fit?: string }) => ReturnType<SharpFn>
  composite: (layers: Array<{ input: Buffer; left?: number; top?: number }>) => ReturnType<SharpFn>
  jpeg: (opts?: { quality?: number }) => ReturnType<SharpFn>
  png: () => ReturnType<SharpFn>
  toBuffer: () => Promise<Buffer>
  toFile: (dest: string) => Promise<unknown>
}

function loadBinaryTools(): { ffmpegPath: string; ffprobePath: string; sharp: SharpFn } {
  // ffmpeg-static downloads its binary in a postinstall step that can be skipped;
  // fall back to the system binaries on PATH instead of failing every extraction.
  const bundledFfmpeg = backendRequire('ffmpeg-static') as string | null
  const ffprobeObj = backendRequire('ffprobe-static') as { path: string }
  const sharp = backendRequire('sharp') as SharpFn
  return {
    ffmpegPath: bundledFfmpeg && existsSync(bundledFfmpeg) ? bundledFfmpeg : 'ffmpeg',
    ffprobePath: ffprobeObj?.path && existsSync(ffprobeObj.path) ? ffprobeObj.path : 'ffprobe',
    sharp,
  }
}

export async function probeVideoDuration(videoPath: string): Promise<number> {
  const { ffprobePath } = loadBinaryTools()
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ])
  const duration = Number(stdout.trim())
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`无法解析视频时长: ${videoPath}`)
  }
  return duration
}

async function extractFramePng(ffmpegPath: string, videoPath: string, seconds: number, outFile: string): Promise<void> {
  await execFileAsync(ffmpegPath, [
    '-y',
    '-ss', seconds.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-q:v', '2',
    outFile,
  ])
}

function buildSampleTimestamps(durationSec: number, mode: 'tail' | 'style', sampleCount = 12): number[] {
  const safeEnd = Math.max(0.1, durationSec - 0.08)
  // Style candidates never include the opening frame: a clip's first picture is
  // rarely representative and the frame-audit rules forbid locking 0.00s.
  const start = mode === 'tail'
    ? Math.max(0.1, durationSec - Math.min(3.0, Math.max(1.6, durationSec * 0.12)))
    : Math.min(safeEnd, Math.max(MIN_STYLE_FRAME_SEC, Math.min(safeEnd * 0.08, 1.0)))
  const end = mode === 'tail' ? safeEnd : Math.max(start + 0.2, durationSec * 0.90)
  const step = sampleCount > 1 ? (end - start) / (sampleCount - 1) : 0
  const points: number[] = []
  for (let i = 0; i < sampleCount; i++) {
    points.push(Number(Math.min(safeEnd, start + step * i).toFixed(3)))
  }
  return points
}

function pickEvenly<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  if (count <= 1) return items.slice(0, Math.max(0, count))
  const picked: T[] = []
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i * (items.length - 1)) / (count - 1))
    picked.push(items[idx]!)
  }
  return picked
}

function makeBadgeSvg(label: string, width: number, height: number): Buffer {
  const safe = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="8" y="8" width="260" height="34" rx="6" fill="rgba(0,0,0,0.78)" stroke="#38bdf8" stroke-width="1.5"/>
    <text x="18" y="31" font-family="Menlo, Monaco, Consolas, monospace" font-size="18" font-weight="700" fill="#f8fafc">${safe}</text>
  </svg>`
  return Buffer.from(svg)
}

export type MeasuredFrame = { seconds: number; file: string; meanLuma: number }

/** Extracts sampled frames into `tmpDir` and keeps the non-black ones when possible. */
export async function collectFrames(params: {
  videoPath: string
  tmpDir: string
  mode: 'tail' | 'style'
  prefix?: string
  blackLumaThreshold?: number
  customTimestamps?: number[]
}): Promise<{ durationSec: number; frames: MeasuredFrame[]; skippedBlackFrames: number }> {
  const { ffmpegPath, sharp } = loadBinaryTools()
  const threshold = params.blackLumaThreshold ?? 14
  const durationSec = await probeVideoDuration(params.videoPath)
  const rawTimestamps = params.customTimestamps?.length
    ? params.customTimestamps
    : buildSampleTimestamps(durationSec, params.mode, 12)
  const measured: MeasuredFrame[] = []
  for (let i = 0; i < rawTimestamps.length; i++) {
    const sec = rawTimestamps[i]!
    const framePath = path.join(params.tmpDir, `${params.prefix ?? 'f'}_${i}.png`)
    try {
      await extractFramePng(ffmpegPath, params.videoPath, sec, framePath)
      const stats = await sharp(framePath).stats()
      const r = stats.channels[0]?.mean ?? 0
      const g = stats.channels[1]?.mean ?? r
      const b = stats.channels[2]?.mean ?? r
      const meanLuma = Number((0.299 * r + 0.587 * g + 0.114 * b).toFixed(1))
      measured.push({ seconds: sec, file: framePath, meanLuma })
    } catch {
      // Ignore single-frame seek misses near EOF.
    }
  }
  const bright = measured.filter(m => m.meanLuma >= threshold)
  return { durationSec, frames: bright.length ? bright : measured, skippedBlackFrames: measured.length - bright.length }
}

export { pickEvenly }

/** Lays out up to six labelled frames as one 2x3 JPEG sheet. */
export async function composeContactSheet(items: Array<{ file: string; label: string }>, outSheetPath: string): Promise<void> {
  const { sharp } = loadBinaryTools()
  const tileW = 426
  const tileH = 240
  const gap = 8
  const cols = 3
  const rows = 2
  const canvasW = cols * tileW + (cols + 1) * gap
  const canvasH = rows * tileH + (rows + 1) * gap
  const composites: Array<{ input: Buffer; left: number; top: number }> = []
  for (let i = 0; i < items.length; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const tileBuf = await sharp(items[i]!.file)
      .resize(tileW, tileH, { fit: 'cover' })
      .composite([{ input: makeBadgeSvg(items[i]!.label, tileW, tileH), left: 0, top: 0 }])
      .png()
      .toBuffer()
    composites.push({ input: tileBuf, left: gap + col * (tileW + gap), top: gap + row * (tileH + gap) })
  }
  mkdirSync(path.dirname(outSheetPath), { recursive: true })
  const outBuf = await sharp({
    create: { width: canvasW, height: canvasH, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
  })
    .composite(composites)
    .jpeg({ quality: 88 })
    .toBuffer()
  writeFileSync(outSheetPath, outBuf)
}

/**
 * Generates a brightness-filtered 2x3 labeled candidate contact sheet for 1-image Neon High frame auditing.
 */
export async function generateContactSheet(params: {
  videoPath: string
  outSheetPath: string
  mode?: 'tail' | 'style'
  blackLumaThreshold?: number
  customTimestamps?: number[]
}): Promise<ContactSheetResult> {
  const mode = params.mode ?? 'tail'
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'drama-sheet-'))
  try {
    const { durationSec, frames, skippedBlackFrames } = await collectFrames({
      videoPath: params.videoPath, tmpDir, mode,
      blackLumaThreshold: params.blackLumaThreshold, customTimestamps: params.customTimestamps,
    })
    const chosen = pickEvenly(frames, Math.min(6, frames.length))
    if (!chosen.length) {
      throw new Error(`未能从视频中提取到有效帧: ${params.videoPath}`)
    }
    const candidates: ContactSheetCandidate[] = chosen.map((item, i) => ({
      index: i + 1, seconds: item.seconds, meanLuma: item.meanLuma, label: `#${i + 1}  ${item.seconds.toFixed(2)}s`,
    }))
    await composeContactSheet(chosen.map((item, i) => ({ file: item.file, label: candidates[i]!.label })), params.outSheetPath)
    return {
      videoPath: params.videoPath,
      sheetPath: params.outSheetPath,
      mode,
      durationSec: Number(durationSec.toFixed(3)),
      skippedBlackFrames,
      candidates,
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
